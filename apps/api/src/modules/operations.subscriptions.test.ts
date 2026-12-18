import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from "@nestjs/common";
import { describe, expect, it, vi } from "vitest";
vi.mock("../prisma.service", () => ({ PrismaService: class {} }));
vi.mock("../soroban.service", () => ({ SorobanService: class {} }));
vi.mock("../audit.service", () => ({ AuditService: class {} }));
vi.mock("../webhooks/webhooks.service", () => ({ WebhooksService: class {} }));
vi.mock("../webhooks/webhooks.controller", () => ({ WebhooksModule: class {} }));

import { SubscriptionsService } from "./operations";
import type { AuthUser } from "../common";
import type { PrismaService } from "../prisma.service";
import type { SorobanService } from "../soroban.service";
import type { AuditService } from "../audit.service";

const SUBSCRIBER = `G${"A".repeat(55)}`;
const OUTSIDER = `G${"B".repeat(55)}`;
const MERCHANT = { id: "m_1", status: "ACTIVE" };
const PLAN = { id: "plan_1", amount: 1_000n, active: true, merchant: MERCHANT };
const NOW = new Date("2026-12-18T00:00:00.000Z");

function user(overrides: Partial<AuthUser> = {}): AuthUser {
  return {
    id: "u_subscriber",
    email: "subscriber@example.com",
    role: "USER",
    stellarAddress: SUBSCRIBER,
    scopedMerchantId: null,
    viaApiKey: false,
    ...overrides,
  };
}

function subscriptionRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "sub_1",
    planId: PLAN.id,
    subscriber: SUBSCRIBER,
    prepaid: 500n,
    cyclesCharged: 1,
    nextDueAt: NOW,
    status: "LAPSED",
    contractSubId: 42n,
    txHash: null,
    createdAt: NOW,
    updatedAt: NOW,
    plan: PLAN,
    ...overrides,
  };
}

function build(row = subscriptionRow()) {
  const transaction = { xid: "intent_1" };
  const prisma = {
    subscription: {
      findUnique: vi.fn(async () => row),
      update: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({
        ...row,
        ...data,
      })),
    },
  };
  const soroban = {
    topUpSubscriptionIntent: vi.fn(async () => transaction),
  };
  const audit = { record: vi.fn(async () => undefined) };
  const service = new SubscriptionsService(
    prisma as unknown as PrismaService,
    soroban as unknown as SorobanService,
    audit as unknown as AuditService,
  );
  return { service, prisma, soroban, audit, transaction };
}

function buildPlanService(stellarAddress: string | null, viaApiKey = false) {
  const merchant = {
    id: "m_1",
    ownerUserId: "u_owner",
    ownerAddress: SUBSCRIBER,
    registryId: 7n,
    status: "ACTIVE",
  };
  const prisma = {
    merchant: { findUnique: vi.fn(async () => merchant) },
    subscriptionPlan: {
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({
        id: "plan_new",
        planIdOnChain: null,
        createdAt: NOW,
        ...data,
      })),
    },
  };
  const soroban = { createPlanIntent: vi.fn(async () => ({ xid: "plan_intent" })) };
  const audit = { record: vi.fn(async () => undefined) };
  const service = new SubscriptionsService(
    prisma as unknown as PrismaService,
    soroban as unknown as SorobanService,
    audit as unknown as AuditService,
  );
  const actor = user({
    id: "u_owner",
    role: "MERCHANT",
    stellarAddress,
    viaApiKey,
    scopedMerchantId: viaApiKey ? "m_1" : null,
  });
  return { service, prisma, soroban, audit, actor };
}

describe("SubscriptionsService plan creation signer", () => {
  it.each([
    ["missing wallet", null, false, BadRequestException],
    ["API key without a wallet", null, true, BadRequestException],
    ["different wallet", OUTSIDER, false, ForbiddenException],
  ] as const)("rejects %s before creating a plan", async (_name, address, viaApiKey, error) => {
    const { service, prisma, soroban, audit, actor } = buildPlanService(address, viaApiKey);
    await expect(
      service.createPlan(actor, {
        merchantId: "m_1",
        token: SUBSCRIBER,
        amount: "1000",
        intervalSecs: 60,
      }),
    ).rejects.toBeInstanceOf(error);
    expect(prisma.subscriptionPlan.create).not.toHaveBeenCalled();
    expect(soroban.createPlanIntent).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });

  it("uses and audits the authenticated merchant-owner wallet", async () => {
    const { service, soroban, audit, actor } = buildPlanService(SUBSCRIBER);
    const result = await service.createPlan(actor, {
      merchantId: "m_1",
      token: SUBSCRIBER,
      amount: "1000",
      intervalSecs: 60,
    });
    expect(soroban.createPlanIntent).toHaveBeenCalledWith({
      owner: SUBSCRIBER,
      merchantId: 7n,
      token: SUBSCRIBER,
      amount: 1_000n,
      intervalSecs: 60,
    });
    expect(audit.record).toHaveBeenCalledWith(
      actor,
      "subscription.plan_created",
      "SubscriptionPlan",
      "plan_new",
      { ownerAddress: SUBSCRIBER },
    );
    expect(result.id).toBe("plan_new");
  });
});

describe("SubscriptionsService top-up", () => {
  it("adds prepaid cycles and reactivates a lapsed subscription", async () => {
    const { service, prisma, soroban, audit, transaction } = build();
    const result = await service.topUp(user(), "sub_1", { cycles: 2 });
    expect(soroban.topUpSubscriptionIntent).toHaveBeenCalledWith(SUBSCRIBER, 42n, 2);
    expect(prisma.subscription.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "sub_1" },
        data: { prepaid: 2_500n, status: "ACTIVE" },
      }),
    );
    expect(result.subscription.prepaid).toBe("2500");
    expect(result.subscription.status).toBe("ACTIVE");
    expect(result.transaction).toBe(transaction);
    expect(audit.record).toHaveBeenCalledWith(
      user(),
      "subscription.top_up_requested",
      "Subscription",
      "sub_1",
      { cycles: 2, prepaid: "2500" },
    );
  });

  it("keeps an active subscription active", async () => {
    const { service, prisma } = build(subscriptionRow({ status: "ACTIVE", prepaid: 2_000n }));
    const result = await service.topUp(user(), "sub_1", { cycles: 1 });
    expect(prisma.subscription.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { prepaid: 3_000n, status: "ACTIVE" } }),
    );
    expect(result.subscription.status).toBe("ACTIVE");
  });

  it("rejects cancelled subscriptions, other subscribers and unlinked rows", async () => {
    const cancelled = build(subscriptionRow({ status: "CANCELLED" }));
    await expect(cancelled.service.topUp(user(), "sub_1", { cycles: 1 })).rejects.toBeInstanceOf(
      ConflictException,
    );

    const owned = build();
    await expect(
      owned.service.topUp(user({ stellarAddress: OUTSIDER }), "sub_1", { cycles: 1 }),
    ).rejects.toBeInstanceOf(ForbiddenException);

    const unlinked = build(subscriptionRow({ contractSubId: null }));
    await expect(unlinked.service.topUp(user(), "sub_1", { cycles: 1 })).rejects.toBeInstanceOf(
      ConflictException,
    );

    const inactivePlan = build(subscriptionRow({ plan: { ...PLAN, active: false } }));
    await expect(inactivePlan.service.topUp(user(), "sub_1", { cycles: 1 })).rejects.toBeInstanceOf(
      ConflictException,
    );

    const missing = build();
    missing.prisma.subscription.findUnique.mockResolvedValueOnce(null);
    await expect(missing.service.topUp(user(), "sub_1", { cycles: 1 })).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it("requires the linked subscriber wallet before creating a subscription", async () => {
    const prisma = {
      subscriptionPlan: {
        findUnique: vi.fn(async () => ({
          ...PLAN,
          planIdOnChain: 12n,
          token: SUBSCRIBER,
          intervalSecs: 60,
          merchant: MERCHANT,
        })),
      },
      subscription: { create: vi.fn() },
    };
    const soroban = { subscribeIntent: vi.fn() };
    const audit = { record: vi.fn() };
    const service = new SubscriptionsService(
      prisma as unknown as PrismaService,
      soroban as unknown as SorobanService,
      audit as unknown as AuditService,
    );
    await expect(
      service.subscribe(user({ stellarAddress: null }), {
        planId: PLAN.id,
        subscriber: SUBSCRIBER,
        cycles: 1,
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.subscription.create).not.toHaveBeenCalled();
    expect(soroban.subscribeIntent).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });

  it("does not update prepaid when the intent cannot be built", async () => {
    const { service, prisma, soroban } = build();
    soroban.topUpSubscriptionIntent.mockResolvedValueOnce(null);
    await expect(service.topUp(user(), "sub_1", { cycles: 1 })).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(prisma.subscription.update).not.toHaveBeenCalled();
  });
});

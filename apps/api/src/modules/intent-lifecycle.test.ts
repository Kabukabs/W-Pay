import { ConflictException, ServiceUnavailableException } from "@nestjs/common";
import { describe, expect, it, vi } from "vitest";
import type { AuthUser } from "../common";
import type { PrismaService } from "../prisma.service";
import type { SorobanService } from "../soroban.service";
import type { AuditService } from "../audit.service";
import { EscrowsService, SubscriptionsService } from "./operations";
import { PlatformService } from "./platform";

const ACCOUNT = `G${"A".repeat(55)}`;
const PAYEE = `G${"B".repeat(55)}`;
const ARBITER = `G${"C".repeat(55)}`;
const TOKEN = `C${"D".repeat(55)}`;
const NOW = new Date("2026-12-20T00:00:00.000Z");

function user(overrides: Partial<AuthUser> = {}): AuthUser {
  return {
    id: "u_1",
    email: "owner@example.test",
    role: "MERCHANT",
    stellarAddress: ACCOUNT,
    scopedMerchantId: null,
    viaApiKey: false,
    ...overrides,
  };
}

const merchant = {
  id: "m_1",
  ownerUserId: "u_1",
  ownerAddress: ACCOUNT,
  settlementAddress: ACCOUNT,
  registryId: 7n,
  status: "ACTIVE",
};

const intent = { xdr: "unsigned", networkPassphrase: "Test", contractId: TOKEN, method: "m", description: "d" };

describe("escrow creation intent atomicity", () => {
  function build(escrowIntent: () => Promise<unknown>) {
    const prisma = {
      merchant: { findUnique: vi.fn(async () => merchant) },
      escrow: { create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({ id: "esc_1", contractEscrowId: null, createdAt: NOW, ...data })) },
    };
    const soroban = { escrowIntent: vi.fn(escrowIntent) };
    const audit = { record: vi.fn(async () => undefined) };
    const service = new EscrowsService(
      prisma as unknown as PrismaService,
      soroban as unknown as SorobanService,
      audit as unknown as AuditService,
    );
    return { service, prisma, audit };
  }
  const input = {
    merchantId: "m_1",
    payerAddress: ACCOUNT,
    payeeAddress: PAYEE,
    arbiterAddress: ARBITER,
    token: TOKEN,
    amount: "1000",
    releaseAt: new Date(Date.now() + 60_000),
  };

  it("creates no row when the intent is null", async () => {
    const { service, prisma } = build(async () => null);
    await expect(service.create(user(), input)).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
    expect(prisma.escrow.create).not.toHaveBeenCalled();
  });

  it("creates no row when the intent builder throws", async () => {
    const { service, prisma } = build(async () => {
      throw new Error("simulation failed");
    });
    await expect(service.create(user(), input)).rejects.toThrow("simulation failed");
    expect(prisma.escrow.create).not.toHaveBeenCalled();
  });

  it("creates a pending CREATED escrow only after the intent succeeds", async () => {
    const { service, prisma } = build(async () => intent);
    const result = await service.create(user(), input);
    expect(result.transaction).toEqual(intent);
    expect(prisma.escrow.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: "CREATED" }) }),
    );
  });
});

describe("subscription plan and subscription pending lifecycle", () => {
  function plans(overrides: { registryId?: bigint | null; intent?: () => Promise<unknown> } = {}) {
    const prisma = {
      merchant: {
        findUnique: vi.fn(async () => ({
          ...merchant,
          registryId: "registryId" in overrides ? overrides.registryId : merchant.registryId,
        })),
      },
      subscriptionPlan: {
        create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({
          id: "plan_1",
          planIdOnChain: null,
          createdAt: NOW,
          ...data,
        })),
      },
    };
    const soroban = {
      createPlanIntent: vi.fn(overrides.intent ?? (async () => intent)),
    };
    const service = new SubscriptionsService(
      prisma as unknown as PrismaService,
      soroban as unknown as SorobanService,
      { record: vi.fn(async () => undefined) } as unknown as AuditService,
    );
    return { service, prisma, soroban };
  }
  const input = { merchantId: "m_1", token: TOKEN, amount: "1000", intervalSecs: 60 };

  it("rejects a merchant without a registry id before creating a plan", async () => {
    const { service, prisma, soroban } = plans({ registryId: null });
    await expect(service.createPlan(user(), input)).rejects.toBeInstanceOf(ConflictException);
    expect(soroban.createPlanIntent).not.toHaveBeenCalled();
    expect(prisma.subscriptionPlan.create).not.toHaveBeenCalled();
  });

  it("creates no plan when the intent is null or throws", async () => {
    const nullIntent = plans({ intent: async () => null });
    await expect(nullIntent.service.createPlan(user(), input)).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
    expect(nullIntent.prisma.subscriptionPlan.create).not.toHaveBeenCalled();

    const throwing = plans({
      intent: async () => {
        throw new Error("rpc down");
      },
    });
    await expect(throwing.service.createPlan(user(), input)).rejects.toThrow("rpc down");
    expect(throwing.prisma.subscriptionPlan.create).not.toHaveBeenCalled();
  });

  it("creates an inactive pending plan until the indexer confirms it", async () => {
    const { service, prisma } = plans();
    const result = await service.createPlan(user(), input);
    expect(result.transaction).toEqual(intent);
    expect(prisma.subscriptionPlan.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ active: false }) }),
    );
  });

  function subscriptions(options: {
    planIdOnChain?: bigint | null;
    intent?: () => Promise<unknown>;
  } = {}) {
    const prisma = {
      subscriptionPlan: {
        findUnique: vi.fn(async () => ({
          id: "plan_1",
          merchantId: "m_1",
          token: TOKEN,
          amount: 1_000n,
          intervalSecs: 60,
          active: true,
          planIdOnChain:
            "planIdOnChain" in options ? options.planIdOnChain : 12n,
          merchant,
        })),
      },
      subscription: {
        create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({
          id: "sub_1",
          contractSubId: null,
          createdAt: NOW,
          ...data,
        })),
      },
    };
    const soroban = {
      subscribeIntent: vi.fn(options.intent ?? (async () => intent)),
    };
    const service = new SubscriptionsService(
      prisma as unknown as PrismaService,
      soroban as unknown as SorobanService,
      { record: vi.fn(async () => undefined) } as unknown as AuditService,
    );
    return { service, prisma, soroban };
  }
  const subscribeInput = { planId: "plan_1", subscriber: ACCOUNT, cycles: 2 };

  it("rejects an unconfirmed plan before creating a subscription", async () => {
    const { service, prisma, soroban } = subscriptions({ planIdOnChain: null });
    await expect(service.subscribe(user(), subscribeInput)).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(soroban.subscribeIntent).not.toHaveBeenCalled();
    expect(prisma.subscription.create).not.toHaveBeenCalled();
  });

  it("creates no subscription when the intent is null or throws", async () => {
    const nullIntent = subscriptions({ intent: async () => null });
    await expect(nullIntent.service.subscribe(user(), subscribeInput)).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
    expect(nullIntent.prisma.subscription.create).not.toHaveBeenCalled();

    const throwing = subscriptions({
      intent: async () => {
        throw new Error("rpc down");
      },
    });
    await expect(throwing.service.subscribe(user(), subscribeInput)).rejects.toThrow("rpc down");
    expect(throwing.prisma.subscription.create).not.toHaveBeenCalled();
  });

  it("creates a PENDING subscription until the indexer confirms it", async () => {
    const { service, prisma } = subscriptions();
    const result = await service.subscribe(user(), subscribeInput);
    expect(result.transaction).toEqual(intent);
    expect(prisma.subscription.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: "PENDING" }) }),
    );
  });
});

describe("settlement batch pending lifecycle", () => {
  it("creates a PENDING batch only after the intent succeeds", async () => {
    const prisma = {
      merchant: { findUnique: vi.fn(async () => merchant) },
      settlementWindow: {
        create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({
          id: "batch_1",
          periodStart: new Date(String(data.periodStart)),
          periodEnd: new Date(String(data.periodEnd)),
          windowIdOnChain: null,
          txHash: null,
          createdAt: NOW,
          executedAt: null,
          ...data,
          entries: [{ payee: ACCOUNT, amount: 1n, merchantId: null }],
        })),
      },
    };
    const soroban = { openSettlementWindowIntent: vi.fn(async () => intent) };
    const service = new PlatformService(
      prisma as unknown as PrismaService,
      soroban as unknown as SorobanService,
      { record: vi.fn(async () => undefined) } as unknown as AuditService,
    );
    const result = await service.createSettlementBatch(
      user({ role: "OPERATOR" }),
      {
        token: TOKEN,
        periodStart: "2026-11-01T00:00:00.000Z",
        periodEnd: "2026-11-02T00:00:00.000Z",
        entries: [{ payee: ACCOUNT, amount: "1" }],
      },
    );
    expect(result.intent).toEqual(intent);
    expect(prisma.settlementWindow.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: "PENDING" }) }),
    );
  });

  it("creates no settlement batch when the intent builder throws", async () => {
    const prisma = {
      merchant: { findUnique: vi.fn(async () => merchant) },
      settlementWindow: { create: vi.fn() },
    };
    const service = new PlatformService(
      prisma as unknown as PrismaService,
      {
        openSettlementWindowIntent: vi.fn(async () => {
          throw new Error("rpc down");
        }),
      } as unknown as SorobanService,
      { record: vi.fn(async () => undefined) } as unknown as AuditService,
    );
    await expect(
      service.createSettlementBatch(user({ role: "OPERATOR" }), {
        token: TOKEN,
        periodStart: "2026-11-01T00:00:00.000Z",
        periodEnd: "2026-11-02T00:00:00.000Z",
        entries: [{ payee: ACCOUNT, amount: "1" }],
      }),
    ).rejects.toThrow("rpc down");
    expect(prisma.settlementWindow.create).not.toHaveBeenCalled();
  });
});

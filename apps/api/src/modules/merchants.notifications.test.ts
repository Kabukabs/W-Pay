import { BadRequestException } from "@nestjs/common";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PrismaService } from "../prisma.service";
import type { SorobanService } from "../soroban.service";
import type { AuditService } from "../audit.service";
import type { AuthUser } from "../common";
import { MerchantsService } from "./merchants";

const OWNER = `G${"A".repeat(55)}`;

const USER: AuthUser = {
  id: "u_1",
  email: "owner@example.com",
  role: "MERCHANT",
  stellarAddress: OWNER,
  scopedMerchantId: null,
  viaApiKey: false,
};

const INTENT = {
  xdr: "AAAA",
  networkPassphrase: "Test SDF Network ; September 2015",
  contractId: `C${"A".repeat(55)}`,
  method: "update_settlement",
  description: "update settlement",
};

function row(overrides: Record<string, unknown> = {}) {
  return {
    id: "m_1",
    registryId: 7n,
    name: "Acme",
    ownerAddress: OWNER,
    settlementAddress: OWNER,
    feeBps: 250,
    status: "ACTIVE",
    website: "https://acme.test",
    description: "Store",
    createdAt: new Date(),
    updatedAt: new Date("2026-12-17T00:00:00.000Z"),
    ownerUserId: "u_1",
    ...overrides,
  };
}

function build(merchantRow = row()) {
  const notification = {
    create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({
      id: "n_1",
      ...data,
    })),
  };
  const merchant = {
    findUnique: vi.fn(async () => merchantRow),
    update: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({
      ...merchantRow,
      ...data,
    })),
  };
  const webhookEndpoint = {
    findMany: vi.fn(async () => [{ id: "wh_1" }]),
  };
  const webhookDelivery = {
    createMany: vi.fn(async () => ({ count: 1 })),
  };
  const tx = { merchant, webhookEndpoint, webhookDelivery };
  const prisma = {
    merchant,
    $transaction: vi.fn(async (callback: (client: typeof tx) => Promise<unknown>) =>
      callback(tx),
    ),
    notification,
  };
  const soroban = {
    registerMerchantIntent: vi.fn(async () => INTENT),
    approveMerchantIntent: vi.fn(async () => INTENT),
    suspendMerchantIntent: vi.fn(async () => INTENT),
    reactivateMerchantIntent: vi.fn(async () => INTENT),
    effectiveFeeBps: vi.fn(async (merchant: { registryId: bigint | null; feeBps: number }) =>
      merchant.registryId === null ? merchant.feeBps : 125,
    ),
    updateMerchantSettlementIntent: vi.fn(async () => INTENT),
  };
  const audit = { record: vi.fn(async () => undefined) };
  const service = new MerchantsService(
    prisma as unknown as PrismaService,
    soroban as unknown as SorobanService,
    audit as unknown as AuditService,
  );
  return { service, prisma, soroban, audit, notification, webhookDelivery };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("MerchantsService status notifications", () => {
  it("reports the live FeeManager rate for registered merchants and the DB fallback otherwise", async () => {
    const registered = build(row({ feeBps: 250 }));
    await expect(registered.service.effectiveFee(USER, "m_1")).resolves.toEqual({
      feeBps: 125,
      source: "fee_manager",
    });

    const unregistered = build(row({ registryId: null }));
    await expect(unregistered.service.effectiveFee(USER, "m_1")).resolves.toEqual({
      feeBps: 250,
      source: "database_fallback",
    });
  });

  it("emits lifecycle notifications for unregistered merchant approvals, suspensions and reactivations", async () => {
    const approved = build(row({ registryId: null, status: "PENDING" }));
    await approved.service.setStatus(USER, "m_1", "ACTIVE");
    expect(approved.webhookDelivery.createMany).toHaveBeenCalledWith(
      expect.objectContaining({
        skipDuplicates: true,
        data: [
          expect.objectContaining({
            event: "merchant.status_changed",
            dedupeKey: expect.stringMatching(/^merchant\.status_changed:m_1:/),
            payload: {
              merchantId: "m_1",
              registryId: null,
              previousStatus: "PENDING",
              status: "ACTIVE",
            },
          }),
        ],
      }),
    );
    expect(approved.notification.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        type: "merchant.approved",
        title: "Merchant approved",
        merchantId: "m_1",
        entityType: "Merchant",
        entityId: "m_1",
        dedupeKey: expect.stringMatching(/^merchant\.approved:m_1:/),
        metadata: { merchantId: "m_1", previousStatus: "PENDING", status: "ACTIVE" },
      }),
    });

    const suspended = build(row({ registryId: null, status: "ACTIVE" }));
    await suspended.service.setStatus(USER, "m_1", "SUSPENDED");
    expect(suspended.notification.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        type: "merchant.suspended",
        dedupeKey: expect.stringMatching(/^merchant\.suspended:m_1:/),
        metadata: { merchantId: "m_1", previousStatus: "ACTIVE", status: "SUSPENDED" },
      }),
    });

    const reactivated = build(row({ registryId: null, status: "SUSPENDED" }));
    await reactivated.service.setStatus(USER, "m_1", "ACTIVE");
    expect(reactivated.notification.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        type: "merchant.reactivated",
        title: "Merchant reactivated",
        dedupeKey: expect.stringMatching(/^merchant\.reactivated:m_1:/),
        metadata: { merchantId: "m_1", previousStatus: "SUSPENDED", status: "ACTIVE" },
      }),
    });
  });

  it("leaves registered-merchant status notifications to the chain indexer", async () => {
    const { service, notification, audit } = build(row({ status: "ACTIVE" }));
    const result = await service.setStatus(USER, "m_1", "SUSPENDED");
    expect(result.transaction).toEqual(INTENT);
    expect(audit.record).toHaveBeenCalledWith(
      USER,
      "merchant.suspended_requested",
      "Merchant",
      "m_1",
      { registryId: "7", callerAddress: OWNER },
    );
    expect(notification.create).not.toHaveBeenCalled();
  });

  it("rejects registered status intents without a linked wallet before audit", async () => {
    const { service, soroban, audit } = build(row({ status: "ACTIVE" }));
    await expect(
      service.setStatus({ ...USER, stellarAddress: null }, "m_1", "SUSPENDED"),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(soroban.suspendMerchantIntent).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });

  it("uses the authenticated owner wallet for settlement intents", async () => {
    const { service, soroban, audit } = build();
    await service.settlementIntent(USER, "m_1", { settlementAddress: `G${"B".repeat(55)}` });
    expect(soroban.updateMerchantSettlementIntent).toHaveBeenCalledWith(
      OWNER,
      7n,
      `G${"B".repeat(55)}`,
    );
    expect(audit.record).toHaveBeenCalledWith(
      USER,
      "merchant.settlement_requested",
      "Merchant",
      "m_1",
      { settlementAddress: `G${"B".repeat(55)}`, callerAddress: OWNER },
    );
  });

  it("rejects settlement intents for API keys without a linked wallet", async () => {
    const { service, soroban, audit } = build();
    await expect(
      service.settlementIntent({ ...USER, stellarAddress: null, viaApiKey: true }, "m_1", {
        settlementAddress: `G${"B".repeat(55)}`,
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(soroban.updateMerchantSettlementIntent).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });

  it("still updates unregistered status when notification storage fails", async () => {
    const { service, notification, audit } = build(row({ registryId: null, status: "ACTIVE" }));
    notification.create.mockRejectedValueOnce(new Error("notification store down"));
    const result = await service.setStatus(USER, "m_1", "SUSPENDED");
    expect(result.merchant.status).toBe("SUSPENDED");
    expect(result.transaction).toBeNull();
    expect(audit.record).toHaveBeenCalledWith(USER, "merchant.suspended", "Merchant", "m_1", {});
  });
});

describe("MerchantsService additional lifecycle coverage", () => {
  it("reads visible merchants, rejects invalid status transitions, and enforces registry requirements", async () => {
    const access = build();
    await expect(access.service.get(USER, "m_1")).resolves.toMatchObject({ id: "m_1" });
    await expect(
      access.service.get({ ...USER, id: "someone_else" }, "m_1"),
    ).rejects.toThrow();

    const closed = build(row({ status: "CLOSED" }));
    await expect(closed.service.setStatus(USER, "m_1", "ACTIVE")).rejects.toThrow();
    const pending = build(row({ status: "PENDING" }));
    await expect(pending.service.setStatus(USER, "m_1", "SUSPENDED")).rejects.toThrow();

    const approved = build(row({ status: "PENDING" }));
    await expect(approved.service.setStatus(USER, "m_1", "ACTIVE")).resolves.toMatchObject({
      transaction: INTENT,
    });
    expect(approved.soroban.approveMerchantIntent).toHaveBeenCalled();

    const reactivated = build(row({ status: "SUSPENDED" }));
    await expect(reactivated.service.setStatus(USER, "m_1", "ACTIVE")).resolves.toMatchObject({
      transaction: INTENT,
    });
    expect(reactivated.soroban.reactivateMerchantIntent).toHaveBeenCalled();

    const unlinked = build(row({ registryId: null }));
    await expect(
      unlinked.service.settlementIntent(USER, "m_1", { settlementAddress: OWNER }),
    ).rejects.toThrow(/not registered on chain/);

    const missing = build();
    missing.prisma.merchant.findUnique.mockResolvedValueOnce(null);
    await expect(missing.service.settlementIntent(USER, "missing", { settlementAddress: OWNER }))
      .rejects.toThrow(/merchant not found/);
  });

  it("builds merchant registration intents for unregistered owners and rejects invalid cases", async () => {
    const unregistered = build(row({ registryId: null, status: "PENDING" }));
    await expect(unregistered.service.registrationIntent(USER, "m_1")).resolves.toEqual(INTENT);
    expect(unregistered.soroban.registerMerchantIntent).toHaveBeenCalledWith({
      owner: OWNER,
      settlement: OWNER,
      name: "Acme",
      feeBps: 250,
    });
    expect(unregistered.audit.record).toHaveBeenCalledWith(
      USER,
      "merchant.registration_requested",
      "Merchant",
      "m_1",
      { callerAddress: OWNER },
    );

    const registered = build();
    await expect(registered.service.registrationIntent(USER, "m_1")).rejects.toThrow(
      /already registered on chain/,
    );

    const missing = build();
    missing.prisma.merchant.findUnique.mockResolvedValueOnce(null);
    await expect(missing.service.registrationIntent(USER, "missing")).rejects.toThrow(
      /merchant not found/,
    );

    const apiKey = build(row({ registryId: null, status: "PENDING" }));
    await expect(
      apiKey.service.registrationIntent({ ...USER, stellarAddress: null, viaApiKey: true }, "m_1"),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(apiKey.soroban.registerMerchantIntent).not.toHaveBeenCalled();

    const unconfigured = build(row({ registryId: null, status: "PENDING" }));
    unconfigured.soroban.registerMerchantIntent.mockResolvedValueOnce(null);
    await expect(unconfigured.service.registrationIntent(USER, "m_1")).rejects.toThrow(
      /registry is not configured/,
    );
  });

  it("delegates the registration intent controller route", async () => {
    const { MerchantsController } = await import("./merchants");
    const service = { registrationIntent: vi.fn(async () => INTENT) };
    const controller = new MerchantsController(service as never);
    await expect(controller.registrationIntent(USER, "m_1")).resolves.toEqual(INTENT);
    expect(service.registrationIntent).toHaveBeenCalledWith(USER, "m_1");
  });

  it("delegates the effective fee controller route", async () => {
    const { MerchantsController } = await import("./merchants");
    const service = { effectiveFee: vi.fn(async () => ({ feeBps: 250, source: "database_fallback" })) };
    const controller = new MerchantsController(service as never);
    await expect(controller.effectiveFee(USER, "m_1")).resolves.toEqual({
      feeBps: 250,
      source: "database_fallback",
    });
    expect(service.effectiveFee).toHaveBeenCalledWith(USER, "m_1");
  });
});

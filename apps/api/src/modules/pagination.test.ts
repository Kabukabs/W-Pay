import { beforeEach, describe, expect, it, vi } from "vitest";
import { BadRequestException } from "@nestjs/common";
import { encodeCursor } from "@wpay/shared";
import type { PrismaService } from "../prisma.service";
import type { AppConfig } from "../config";
import type { AuditService } from "../audit.service";
import type { SorobanService } from "../soroban.service";
import type { AuthUser } from "../common";
import { PlatformService, AdminController } from "./platform";
import { AuditService as RealAuditService } from "../audit.service";
import { WebhooksService } from "../webhooks/webhooks.service";
import { MerchantsService } from "./merchants";
import { EscrowsService, RefundsService, SubscriptionsService } from "./operations";

const USER: AuthUser = {
  id: "u_1",
  email: "owner@example.com",
  role: "MERCHANT",
  stellarAddress: `G${"A".repeat(55)}`,
  scopedMerchantId: null,
  viaApiKey: false,
};

const STAFF: AuthUser = {
  ...USER,
  id: "op_1",
  email: "operator@example.com",
  role: "OPERATOR",
};

const TOKEN = `C${"A".repeat(55)}`;

function at(seconds: number): Date {
  return new Date(Date.UTC(2026, 0, 1, 0, 0, seconds));
}

async function expectInvalidCursor(promise: Promise<unknown>): Promise<void> {
  try {
    await promise;
  } catch (error) {
    expectValidationError(error);
    return;
  }
  throw new Error("expected invalid cursor error");
}

function expectValidationError(error: unknown): void {
  expect(error).toBeInstanceOf(BadRequestException);
  const body = (error as BadRequestException).getResponse() as {
    code: string;
    message: string;
    statusCode: number;
  };
  expect(body).toMatchObject({
    statusCode: 400,
    code: "VALIDATION_FAILED",
    message: "invalid cursor",
  });
}

type Model = {
  findUnique: ReturnType<typeof vi.fn>;
  findMany: ReturnType<typeof vi.fn>;
};

function model(rows: Array<Record<string, unknown>>): Model {
  return {
    findUnique: vi.fn(async ({ where }: { where: { id: string } }) =>
      rows.find((row) => row.id === where.id)
        ? {
            id: rows.find((row) => row.id === where.id)!.id,
            createdAt: rows.find((row) => row.id === where.id)!.createdAt,
          }
        : null,
    ),
    findMany: vi.fn(async ({ take }: { take: number }) => rows.slice(0, take)),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("cursor pagination helpers", () => {
  it("returns at most limit items and emits a cursor only when another page exists", async () => {
    const rows = [
      { id: "row_c", createdAt: at(3) },
      { id: "row_b", createdAt: at(2) },
      { id: "row_a", createdAt: at(1) },
    ];
    const auditModel = model(rows);
    const audit = new RealAuditService({ auditLog: auditModel } as unknown as PrismaService);

    const first = await audit.list({ limit: 2 });
    expect(first.items.map((item) => item.id)).toEqual(["row_c", "row_b"]);
    expect(first.nextCursor).toBe(encodeCursor("row_b"));
    expect(auditModel.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: 3,
      }),
    );

    const second = await audit.list({ limit: 2, cursor: first.nextCursor ?? undefined });
    expect(second.items).toHaveLength(2);
    const anchorCall = auditModel.findUnique.mock.calls[0]?.[0] as { where: { id: string } };
    expect(anchorCall.where.id).toBe("row_b");
    const secondWhere = auditModel.findMany.mock.calls[1]?.[0]?.where as {
      AND?: unknown[];
    };
    expect(secondWhere.AND?.[1]).toEqual({
      OR: [
        { createdAt: { lt: at(2) } },
        { createdAt: at(2), id: { lt: "row_b" } },
      ],
    });
  });

  it("applies the branch tie-breaker when timestamps are equal", async () => {
    const auditModel = model([{ id: "row_a", createdAt: at(5) }]);
    auditModel.findUnique.mockResolvedValueOnce({ id: "row_b", createdAt: at(5) });
    const audit = new RealAuditService({ auditLog: auditModel } as unknown as PrismaService);

    const page = await audit.list({ limit: 1, cursor: encodeCursor("row_b") });
    expect(page.items.map((item) => item.id)).toEqual(["row_a"]);
    expect(page.nextCursor).toBeNull();
    expect(auditModel.findMany.mock.calls[0]?.[0]?.where).toEqual({
      AND: [
        {},
        {
          OR: [
            { createdAt: { lt: at(5) } },
            { createdAt: at(5), id: { lt: "row_b" } },
          ],
        },
      ],
    });
  });

  it("preserves filters on pages after the first", async () => {
    const auditModel = model([{ id: "row_a", createdAt: at(1) }]);
    const audit = new RealAuditService({ auditLog: auditModel } as unknown as PrismaService);
    await audit.list({ action: "merchant.updated", entity: "Merchant" });
    expect(auditModel.findMany.mock.calls[0]?.[0]?.where).toEqual({
      action: "merchant.updated",
      entity: "Merchant",
    });
  });

  it("rejects malformed cursors before querying rows", async () => {
    const auditModel = model([]);
    const audit = new RealAuditService({ auditLog: auditModel } as unknown as PrismaService);
    await expectInvalidCursor(audit.list({ cursor: "not-base64!" }));
    expect(auditModel.findUnique).not.toHaveBeenCalled();
    expect(auditModel.findMany).not.toHaveBeenCalled();
  });

  it("rejects cursors that do not resolve to an existing row", async () => {
    const auditModel = model([]);
    const audit = new RealAuditService({ auditLog: auditModel } as unknown as PrismaService);
    await expectInvalidCursor(audit.list({ cursor: encodeCursor("missing") }));
    expect(auditModel.findMany).not.toHaveBeenCalled();
  });

  it("returns null nextCursor on the final page", async () => {
    const rows = [{ id: "row_a", createdAt: at(1) }];
    const auditModel = model(rows);
    const audit = new RealAuditService({ auditLog: auditModel } as unknown as PrismaService);
    const page = await audit.list({ limit: 5 });
    expect(page.items).toHaveLength(1);
    expect(page.nextCursor).toBeNull();
  });
});

describe("merchant-scoped list pagination", () => {
  it("paginates settlements while scoping to the merchant owner", async () => {
    const rows = [
      { id: "s_2", token: TOKEN, periodStart: at(1), periodEnd: at(2), status: "OPEN", total: 10n, merchantId: "m_1", createdAt: at(2) },
      { id: "s_1", token: TOKEN, periodStart: at(1), periodEnd: at(2), status: "OPEN", total: 5n, merchantId: "m_1", createdAt: at(1) },
    ];
    const settlementWindow = model(rows);
    const platform = new PlatformService(
      { settlementWindow } as unknown as PrismaService,
      {} as SorobanService,
      {} as AuditService,
    );
    await platform.settlements(USER, { merchantId: "m_1", limit: 1 });
    const args = settlementWindow.findMany.mock.calls[0]?.[0] as { where: unknown; take: number };
    expect(args.take).toBe(2);
    expect(args.where).toEqual({
      merchantId: "m_1",
      merchant: { ownerUserId: "u_1" },
    });
  });

  it("preserves filters for notifications and rejects malformed cursors", async () => {
    const notification = model([{ id: "n_1", createdAt: at(1), amount: 5n }]);
    const platform = new PlatformService(
      { notification } as unknown as PrismaService,
      {} as SorobanService,
      {} as AuditService,
    );
    const page = await platform.notifications(USER, { unreadOnly: true, limit: 1 });
    expect(page.nextCursor).toBeNull();
    expect(notification.findMany.mock.calls[0]?.[0]?.where).toEqual({
      AND: [
        { OR: [{ userId: "u_1" }, { merchant: { ownerUserId: "u_1" } }] },
        { readAt: null },
      ],
    });
    await expectInvalidCursor(platform.notifications(USER, { cursor: "%%%" }));
    expect(notification.findMany).toHaveBeenCalledTimes(1);
  });

  it("paginates API keys only for the authenticated owner", async () => {
    const rows = [
      { id: "k_2", name: "b", prefix: "wpay_1234567", merchantId: null, createdAt: at(2), lastUsedAt: null, revokedAt: null },
      { id: "k_1", name: "a", prefix: "wpay_abcdefg", merchantId: null, createdAt: at(1), lastUsedAt: null, revokedAt: null },
    ];
    const apiKey = model(rows);
    const platform = new PlatformService(
      { apiKey } as unknown as PrismaService,
      {} as SorobanService,
      {} as AuditService,
    );
    const first = await platform.listApiKeys(USER, { limit: 1 });
    expect(first.items.map((key) => key.id)).toEqual(["k_2"]);
    expect(first.nextCursor).toBe(encodeCursor("k_2"));
    expect(apiKey.findMany.mock.calls[0]?.[0]?.where).toEqual({ userId: "u_1" });
  });

  it("paginates webhooks and deliveries with access checks", async () => {
    const merchant = { id: "m_1", ownerUserId: "u_1" };
    const endpoint = {
      id: "w_1",
      merchantId: "m_1",
      url: "https://example.test/hook",
      events: [],
      active: true,
      createdAt: at(1),
      merchant,
    };
    const deliveryRow = {
      id: "d_1",
      endpointId: "w_1",
      event: "payment.settled",
      status: "PENDING",
      attempts: 0,
      responseStatus: null,
      lastError: null,
      nextAttemptAt: at(1),
      createdAt: at(1),
      deliveredAt: null,
    };
    const prisma = {
      merchant: { findUnique: vi.fn(async () => merchant) },
      webhookEndpoint: {
        findUnique: vi.fn(async () => endpoint),
        findMany: vi.fn(async () => [endpoint]),
      },
      webhookDelivery: {
        findUnique: vi.fn(async () => ({ id: "d_1", createdAt: at(1) })),
        findMany: vi.fn(async () => [deliveryRow]),
      },
    };
    const webhooks = new WebhooksService(prisma as unknown as PrismaService);
    const list = await webhooks.list(USER, "m_1", { limit: 5 });
    expect(list.nextCursor).toBeNull();
    expect(prisma.webhookEndpoint.findMany.mock.calls[0]?.[0]?.where).toEqual({ merchantId: "m_1" });

    const deliveries = await webhooks.deliveries(USER, "w_1", {
      limit: 5,
      cursor: encodeCursor("d_1"),
    });
    expect(deliveries.nextCursor).toBeNull();
    expect(prisma.webhookDelivery.findUnique).toHaveBeenCalled();

    await expect(
      webhooks.list({ ...USER, id: "other" }, "m_1", { limit: 5 }),
    ).rejects.toThrow(/access denied/);
    await expectInvalidCursor(webhooks.list(USER, "m_1", { cursor: "bad!" }));
  });

  it("paginates escrow, refund, subscription and plan lists with scope filters", async () => {
    const escrowRow = {
      id: "e_1",
      merchantId: "m_1",
      payerAddress: USER.stellarAddress,
      payeeAddress: `G${"B".repeat(55)}`,
      arbiterAddress: `G${"C".repeat(55)}`,
      token: TOKEN,
      amount: 100n,
      releaseAt: at(10),
      status: "FUNDED",
      contractEscrowId: 7n,
      createdAt: at(1),
    };
    const refundRow = {
      id: "r_1",
      paymentId: "p_1",
      merchantId: "m_1",
      payerAddress: USER.stellarAddress,
      amount: 50n,
      reason: "duplicate",
      status: "PENDING",
      contractRefundId: null,
      txHash: null,
      createdAt: at(1),
      decidedAt: null,
      payment: { token: TOKEN },
    };
    const subscriptionRow = {
      id: "sub_1",
      planId: "plan_1",
      subscriber: USER.stellarAddress,
      prepaid: 100n,
      cyclesCharged: 1,
      nextDueAt: at(100),
      status: "ACTIVE",
      createdAt: at(1),
    };
    const planRow = {
      id: "plan_1",
      merchantId: "m_1",
      token: TOKEN,
      amount: 100n,
      intervalSecs: 3600,
      active: true,
      planIdOnChain: null,
      createdAt: at(1),
    };
    const prisma = {
      merchant: { findUnique: vi.fn(async () => ({ id: "m_1", ownerUserId: "u_1" })) },
      escrow: { findUnique: vi.fn(async () => null), findMany: vi.fn(async () => [escrowRow]) },
      payment: { findUnique: vi.fn(), findMany: vi.fn(async () => [refundRow]) },
      refund: {
        findUnique: vi.fn(async () => ({ id: "r_1", createdAt: at(1) })),
        findMany: vi.fn(async () => [refundRow]),
      },
      subscription: {
        findUnique: vi.fn(async () => null),
        findMany: vi.fn(async () => [subscriptionRow]),
      },
      subscriptionPlan: {
        findUnique: vi.fn(async () => null),
        findMany: vi.fn(async () => [planRow]),
      },
    };
    const soroban = {} as SorobanService;
    const audit = { record: vi.fn(async () => undefined) } as unknown as AuditService;
    const webhooks = { enqueueForMerchant: vi.fn(async () => undefined) } as unknown as WebhooksService;
    const config = { network: { name: "testnet" } } as unknown as AppConfig;

    const escrows = new EscrowsService(prisma as unknown as PrismaService, soroban, audit);
    const escrowPage = await escrows.list(USER, { limit: 10, status: "FUNDED" });
    expect(escrowPage.items).toHaveLength(1);
    expect(escrowPage.nextCursor).toBeNull();
    expect(prisma.escrow.findMany.mock.calls[0]?.[0]?.where).toEqual({
      status: "FUNDED",
      OR: [
        { merchant: { ownerUserId: "u_1" } },
        { payerAddress: USER.stellarAddress },
        { payeeAddress: USER.stellarAddress },
        { arbiterAddress: USER.stellarAddress },
      ],
    });
    await expectInvalidCursor(escrows.list(USER, { cursor: "bad!" }));

    const refunds = new RefundsService(
      prisma as unknown as PrismaService,
      soroban,
      audit,
      webhooks,
    );
    const refundPage = await refunds.list(USER, { limit: 10 });
    expect(refundPage.items[0]?.id).toBe("r_1");
    expect(prisma.refund.findMany.mock.calls[0]?.[0]?.where).toEqual({
      merchant: { ownerUserId: "u_1" },
    });
    await expectInvalidCursor(refunds.list(USER, { cursor: "bad!" }));

    const subscriptions = new SubscriptionsService(
      prisma as unknown as PrismaService,
      soroban,
      audit,
      config,
    );
    const subPage = await subscriptions.list(USER, { merchantId: "m_1", limit: 10 });
    expect(subPage.items[0]?.id).toBe("sub_1");
    // Merchant filter must not broaden ownership scoping.
    expect(prisma.subscription.findMany.mock.calls[0]?.[0]?.where).toEqual({
      plan: { merchantId: "m_1" },
      OR: [
        { plan: { merchant: { ownerUserId: "u_1" } } },
        { subscriber: USER.stellarAddress },
      ],
    });
    await expectInvalidCursor(subscriptions.list(USER, { cursor: "bad!" }));

    const plans = await subscriptions.listPlans("m_1", { limit: 10 });
    expect(plans.items[0]?.id).toBe("plan_1");
    await expectInvalidCursor(subscriptions.listPlans("m_1", { cursor: "bad!" }));
  });

  it("paginates admin merchants and indexer failures for staff", async () => {
    const merchantModel = model([
      { id: "m_2", name: "Two", ownerAddress: `G${"B".repeat(55)}`, settlementAddress: `G${"B".repeat(55)}`, status: "ACTIVE", feeBps: 250, registryId: null, createdAt: at(2) },
      { id: "m_1", name: "One", ownerAddress: `G${"C".repeat(55)}`, settlementAddress: `G${"C".repeat(55)}`, status: "ACTIVE", feeBps: 250, registryId: null, createdAt: at(1) },
    ]);
    const failureModel = model([
      { id: "f_1", contractId: TOKEN, eventIndex: 1, txHash: "0x1", ledger: 10, kind: "payment", reason: "bad", attempts: 1, resolvedAt: null, createdAt: at(1) },
    ]);
    const prisma = {
      merchant: merchantModel,
      indexerFailure: failureModel,
    };
    const admin = new AdminController(
      {} as PlatformService,
      {} as AuditService,
      prisma as unknown as PrismaService,
      {} as AppConfig,
    );
    const merchants = await admin.merchants({ status: "ACTIVE", limit: "1" });
    expect(merchants.items.map((row) => row.id)).toEqual(["m_2"]);
    expect(merchants.nextCursor).toBe(encodeCursor("m_2"));
    expect(merchantModel.findMany.mock.calls[0]?.[0]?.where).toEqual({ status: "ACTIVE" });

    const failures = await admin.indexerFailures({ limit: "1" });
    expect(failures.items[0]?.id).toBe("f_1");
    expect(failures.nextCursor).toBeNull();
    expect(failureModel.findMany.mock.calls[0]?.[0]?.where).toEqual({ resolvedAt: null });
    await expectInvalidCursor(admin.merchants({ cursor: "bad!" }));
    await expectInvalidCursor(admin.indexerFailures({ cursor: "bad!" }));
  });

  it("paginates merchant-scoped merchant lists without broadening staff scope", async () => {
    const row = {
      id: "m_1",
      registryId: null,
      name: "Store",
      ownerAddress: `G${"D".repeat(55)}`,
      settlementAddress: `G${"D".repeat(55)}`,
      feeBps: 250,
      status: "ACTIVE",
      website: null,
      description: null,
      createdAt: at(1),
    };
    const merchant = {
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) =>
        where.id === "m_1" ? { id: "m_1", createdAt: at(1) } : null,
      ),
      findMany: vi.fn(async () => [row]),
    };
    const merchants = new MerchantsService(
      { merchant } as unknown as PrismaService,
      {} as SorobanService,
      {} as AuditService,
    );
    const page = await merchants.list(USER, { limit: 5 });
    expect(page.items[0]?.id).toBe("m_1");
    expect(merchant.findMany.mock.calls[0]?.[0]?.where).toEqual({ ownerUserId: "u_1" });
    await expectInvalidCursor(merchants.list(USER, { cursor: "bad!" }));
    const staffPage = await merchants.list(STAFF, { status: "ACTIVE", limit: 5 });
    expect(staffPage.items).toHaveLength(1);
    expect(merchant.findMany.mock.calls[1]?.[0]?.where).toEqual({ status: "ACTIVE" });
  });
});

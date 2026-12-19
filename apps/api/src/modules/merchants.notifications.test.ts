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
  const prisma = {
    merchant: {
      findUnique: vi.fn(async () => merchantRow),
      update: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({
        ...merchantRow,
        ...data,
      })),
    },
    notification,
  };
  const soroban = {
    approveMerchantIntent: vi.fn(async () => INTENT),
    suspendMerchantIntent: vi.fn(async () => INTENT),
    reactivateMerchantIntent: vi.fn(async () => INTENT),
    effectiveFeeBps: vi.fn(async (merchant: { registryId: bigint | null; feeBps: number }) =>
      merchant.registryId === null ? merchant.feeBps : 125,
    ),
  };
  const audit = { record: vi.fn(async () => undefined) };
  const service = new MerchantsService(
    prisma as unknown as PrismaService,
    soroban as unknown as SorobanService,
    audit as unknown as AuditService,
  );
  return { service, prisma, soroban, audit, notification };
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
      { registryId: "7" },
    );
    expect(notification.create).not.toHaveBeenCalled();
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

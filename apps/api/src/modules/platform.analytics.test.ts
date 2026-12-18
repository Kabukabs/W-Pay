import { describe, expect, it, vi } from "vitest";
import { AnalyticsService, PlatformService } from "./platform";
import type { AuthUser } from "../common";
import type { PrismaService } from "../prisma.service";
import type { SorobanService } from "../soroban.service";
import type { AuditService } from "../audit.service";

const XLM = "native";
const USDC = `C${"A".repeat(55)}`;
const ADMIN: AuthUser = {
  id: "u_admin",
  email: "admin@example.com",
  role: "ADMIN",
  stellarAddress: null,
  scopedMerchantId: null,
  viaApiKey: false,
};

function analyticsService(payments: unknown[], pendingRefunds: unknown[] = []) {
  const prisma = {
    merchant: {
      findUnique: vi.fn(async () => ({ id: "m_1", ownerUserId: "u_1", status: "ACTIVE" })),
    },
    payment: { findMany: vi.fn(async () => payments) },
    refund: { findMany: vi.fn(async () => pendingRefunds) },
  };
  return new AnalyticsService(prisma as unknown as PrismaService);
}

function treasuryService(
  rows: Array<{
    token: string;
    _sum: { fee: bigint | null; amount: bigint | null; refunded: bigint | null };
    _count: { _all: number };
  }>,
) {
  const prisma = {
    payment: { groupBy: vi.fn(async () => rows) },
  };
  const soroban = { has: vi.fn(() => true) };
  return {
    service: new PlatformService(
      prisma as unknown as PrismaService,
      soroban as unknown as SorobanService,
      { record: vi.fn() } as unknown as AuditService,
    ),
    prisma,
  };
}

describe("AnalyticsService.overview", () => {
  it("reports financial totals and daily series separately per token", async () => {
    const service = analyticsService([
      { token: XLM, amount: 1000n, fee: 25n, refunded: 0n, status: "SETTLED", createdAt: new Date("2026-12-01T10:00:00Z") },
      { token: XLM, amount: 2000n, fee: 50n, refunded: 0n, status: "PENDING", createdAt: new Date("2026-12-02T10:00:00Z") },
      { token: USDC, amount: 5000n, fee: 125n, refunded: 500n, status: "PARTIALLY_REFUNDED", createdAt: new Date("2026-12-01T12:00:00Z") },
      { token: USDC, amount: 9000n, fee: 225n, refunded: 0n, status: "FAILED", createdAt: new Date("2026-12-03T12:00:00Z") },
    ], [{ payment: { token: USDC } }, { payment: { token: USDC } }]);

    const overview = await service.overview(ADMIN, "m_1");

    expect(overview.byToken).toEqual([
      {
        token: USDC,
        grossVolume: "5000",
        feesPaid: "125",
        refundedVolume: "500",
        paymentCount: 2,
        settledCount: 1,
        refundCount: 1,
        pendingRefunds: 2,
        averagePayment: "5000",
        daily: [{ date: "2026-12-01", volume: "5000", count: 1 }],
      },
      {
        token: XLM,
        grossVolume: "1000",
        feesPaid: "25",
        refundedVolume: "0",
        paymentCount: 2,
        settledCount: 1,
        refundCount: 0,
        pendingRefunds: 0,
        averagePayment: "1000",
        daily: [{ date: "2026-12-01", volume: "1000", count: 1 }],
      },
    ]);
    expect(overview.pendingRefunds).toBe(2);
    expect("grossVolume" in overview).toBe(false);
  });

  it("keeps refunded-only and pending-refund-only tokens isolated", async () => {
    const service = analyticsService(
      [
        { token: XLM, amount: 3000n, fee: 75n, refunded: 3000n, status: "REFUNDED", createdAt: new Date("2026-12-04T00:00:00Z") },
      ],
      [{ payment: { token: USDC } }],
    );
    const overview = await service.overview(ADMIN, "m_1");
    expect(overview.byToken).toEqual([
      {
        token: USDC,
        grossVolume: "0",
        feesPaid: "0",
        refundedVolume: "0",
        paymentCount: 0,
        settledCount: 0,
        refundCount: 0,
        pendingRefunds: 1,
        averagePayment: "0",
        daily: [],
      },
      {
        token: XLM,
        grossVolume: "3000",
        feesPaid: "75",
        refundedVolume: "3000",
        paymentCount: 1,
        settledCount: 1,
        refundCount: 1,
        pendingRefunds: 0,
        averagePayment: "3000",
        daily: [{ date: "2026-12-04", volume: "3000", count: 1 }],
      },
    ]);
  });

  it("returns an empty per-token list when there is no activity", async () => {
    const service = analyticsService([]);
    await expect(service.overview(ADMIN, "m_1")).resolves.toEqual({
      merchantId: "m_1",
      pendingRefunds: 0,
      byToken: [],
    });
  });
});

describe("PlatformService.treasuryOverview", () => {
  it("groups revenue by token instead of summing mixed assets", async () => {
    const { service, prisma } = treasuryService([
      { token: USDC, _sum: { fee: 125n, amount: 5000n, refunded: 500n }, _count: { _all: 2 } },
      { token: XLM, _sum: { fee: 25n, amount: 1000n, refunded: 0n }, _count: { _all: 1 } },
    ]);
    const overview = await service.treasuryOverview(ADMIN);
    expect(overview).toEqual({
      vaultConfigured: true,
      byToken: [
        {
          token: USDC,
          feeRevenue: "125",
          grossVolume: "5000",
          refundedVolume: "500",
          paymentCount: 2,
        },
        {
          token: XLM,
          feeRevenue: "25",
          grossVolume: "1000",
          refundedVolume: "0",
          paymentCount: 1,
        },
      ],
    });
    expect(prisma.payment.groupBy).toHaveBeenCalledWith({
      by: ["token"],
      where: { status: { in: ["SETTLED", "PARTIALLY_REFUNDED", "REFUNDED"] } },
      _sum: { fee: true, amount: true, refunded: true },
      _count: { _all: true },
    });
  });

  it("returns no token entries for a merchant without settled payments", async () => {
    const { service } = treasuryService([]);
    await expect(service.treasuryOverview(ADMIN)).resolves.toEqual({
      vaultConfigured: true,
      byToken: [],
    });
  });
});

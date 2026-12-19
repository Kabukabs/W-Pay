import { Prisma } from "@wpay/database";
import {
  ConflictException,
  NotFoundException,
  ServiceUnavailableException,
} from "@nestjs/common";
import { describe, expect, it, vi } from "vitest";
import type { SettlementBatchInput, TransactionIntent } from "@wpay/types";
import { I128_MAX } from "@wpay/types";
import {
  AdminController,
  PlatformService,
  TransactionsController,
  TreasuryController,
} from "./platform";
import type { AuthUser } from "../common";
import type { AppConfig } from "../config";
import type { PrismaService } from "../prisma.service";
import type { SorobanService } from "../soroban.service";
import type { AuditService } from "../audit.service";

const OPERATOR: AuthUser = {
  id: "u_operator",
  email: "operator@example.com",
  role: "OPERATOR",
  stellarAddress: `G${"A".repeat(55)}`,
  scopedMerchantId: null,
  viaApiKey: false,
};
const ADMIN: AuthUser = { ...OPERATOR, id: "u_admin", role: "ADMIN" };
const USER: AuthUser = {
  ...OPERATOR,
  id: "u_user",
  role: "USER",
  stellarAddress: null,
};
const API_KEY: AuthUser = { ...OPERATOR, id: "u_key", role: "USER", viaApiKey: true };
const TOKEN = `C${"B".repeat(55)}`;
const PAYEE = `G${"C".repeat(55)}`;
const OTHER_PAYEE = `G${"D".repeat(55)}`;
const PERIOD_START = new Date("2026-11-01T00:00:00.000Z");
const PERIOD_END = new Date("2026-11-02T00:00:00.000Z");
const INTENT = { xdr: "unsigned" } as TransactionIntent;

function input(overrides: Partial<SettlementBatchInput> = {}): SettlementBatchInput {
  return {
    token: TOKEN,
    periodStart: PERIOD_START.toISOString(),
    periodEnd: PERIOD_END.toISOString(),
    entries: [{ payee: PAYEE, amount: "100" }],
    ...overrides,
  };
}

function build(prismaOverrides: Record<string, unknown> = {}) {
  const windowRow = {
    id: "batch_1",
    token: TOKEN,
    periodStart: PERIOD_START,
    periodEnd: PERIOD_END,
    status: "OPEN",
    total: 100n,
    windowIdOnChain: null,
    txHash: null,
    createdAt: new Date("2026-11-02T00:00:00.000Z"),
    executedAt: null,
    entries: [{ payee: PAYEE, amount: 100n, merchantId: null }],
  };
  const prisma = {
    settlementWindow: {
      findMany: vi.fn(async () => []),
      findUnique: vi.fn(async () => null),
      create: vi.fn(async () => windowRow),
      update: vi.fn(async () => windowRow),
    },
    merchant: {
      findUnique: vi.fn(async () => ({ id: "m_1", settlementAddress: PAYEE, ownerAddress: PAYEE, ownerUserId: OPERATOR.id })),
    },
    webhookEndpoint: { findMany: vi.fn(async () => []) },
    ...prismaOverrides,
  };
  const soroban = {
    has: vi.fn(() => true),
    openSettlementWindowIntent: vi.fn(async () => INTENT),
    withdrawIntent: vi.fn(async () => INTENT),
    setDefaultFeeIntent: vi.fn(async () => INTENT),
    setMerchantFeeIntent: vi.fn(async () => INTENT),
    pauseAllIntent: vi.fn(async () => INTENT),
    unpauseAllIntent: vi.fn(async () => INTENT),
    submit: vi.fn(async () => ({ hash: "abc", status: "SUCCESS" })),
  };
  const audit = { record: vi.fn(async () => undefined) };
  const service = new PlatformService(
    prisma as unknown as PrismaService,
    soroban as unknown as SorobanService,
    audit as unknown as AuditService,
  );
  return { service, prisma, soroban, audit };
}

describe("PlatformService settlements listing", () => {
  it("scopes settlement queries for staff, API keys, and owners", async () => {
    const rows = [
      {
        id: "s_1",
        token: TOKEN,
        periodStart: PERIOD_START,
        periodEnd: PERIOD_END,
        status: "OPEN",
        total: 300n,
      },
      {
        id: "s_2",
        token: TOKEN,
        periodStart: PERIOD_START,
        periodEnd: PERIOD_END,
        status: "CLOSED",
        total: 500n,
      },
    ];
    const findMany = vi.fn(async () => rows);
    const { service } = build({ settlementWindow: { findMany } });

    const page = await service.settlements(ADMIN, { limit: 1 });
    expect(findMany.mock.calls[0]?.[0]?.where).toEqual({});
    expect(page.items).toEqual([
      {
        id: "s_1",
        token: TOKEN,
        periodStart: PERIOD_START.toISOString(),
        periodEnd: PERIOD_END.toISOString(),
        status: "OPEN",
        total: "300",
      },
    ]);
    expect(page.nextCursor).toEqual(expect.any(String));

    await service.settlements({ ...API_KEY, scopedMerchantId: "m_scoped" }, {});
    expect(findMany.mock.calls[1]?.[0]?.where).toEqual({ merchantId: "m_scoped" });

    await service.settlements(API_KEY, {});
    expect(findMany.mock.calls[2]?.[0]?.where).toEqual({
      merchantId: "__no_merchant_scope__",
    });

    await service.settlements(USER, { merchantId: "m_1" });
    expect(findMany.mock.calls[3]?.[0]?.where).toEqual({
      merchantId: "m_1",
      merchant: { ownerUserId: USER.id },
    });
  });
});

describe("PlatformService settlement batch validation", () => {
  it("rejects invalid operators, periods, entries, merchants, and totals", async () => {
    const { service, prisma } = build();

    await expect(
      service.createSettlementBatch({ ...OPERATOR, stellarAddress: null }, input()),
    ).rejects.toThrow(/wallet address is required/);
    await expect(
      service.createSettlementBatch(OPERATOR, input({ periodStart: PERIOD_END.toISOString() })),
    ).rejects.toThrow(/periodStart must be before/);
    await expect(
      service.createSettlementBatch(
        OPERATOR,
        input({
          periodStart: new Date(Date.now() + 86_400_000).toISOString(),
          periodEnd: new Date(Date.now() + 2 * 86_400_000).toISOString(),
        }),
      ),
    ).rejects.toThrow(/must not be in the future/);
    await expect(
      service.createSettlementBatch(
        OPERATOR,
        input({
          periodStart: new Date("2026-01-01T00:00:00.000Z").toISOString(),
          periodEnd: new Date("2026-06-01T00:00:00.000Z").toISOString(),
        }),
      ),
    ).rejects.toThrow(/must not exceed/);
    await expect(
      service.createSettlementBatch(OPERATOR, input({ entries: [] })),
    ).rejects.toThrow(/between 1 and/);
    await expect(
      service.createSettlementBatch(
        OPERATOR,
        input({ entries: Array.from({ length: 21 }, () => ({ payee: PAYEE, amount: "1" })) }),
      ),
    ).rejects.toThrow(/between 1 and/);
    await expect(
      service.createSettlementBatch(
        OPERATOR,
        input({
          entries: [
            { payee: PAYEE, amount: "1" },
            { payee: PAYEE, amount: "2" },
          ],
        }),
      ),
    ).rejects.toThrow(/duplicate payee/);
    await expect(
      service.createSettlementBatch(OPERATOR, input({ entries: [{ payee: PAYEE, amount: "0" }] })),
    ).rejects.toThrow(/must be positive/);

    vi.mocked(prisma.merchant.findUnique).mockResolvedValueOnce(null);
    await expect(
      service.createSettlementBatch(
        OPERATOR,
        input({ entries: [{ payee: PAYEE, amount: "1", merchantId: "missing" }] }),
      ),
    ).rejects.toBeInstanceOf(NotFoundException);

    vi.mocked(prisma.merchant.findUnique).mockResolvedValueOnce({
      id: "m_1",
      settlementAddress: OTHER_PAYEE,
    } as never);
    await expect(
      service.createSettlementBatch(
        OPERATOR,
        input({ entries: [{ payee: PAYEE, amount: "1", merchantId: "m_1" }] }),
      ),
    ).rejects.toThrow(/settlement address/);

    await expect(
      service.createSettlementBatch(
        OPERATOR,
        input({ entries: [{ payee: PAYEE, amount: (I128_MAX + 1n).toString() }] }),
      ),
    ).rejects.toThrow(/i128/);
    await expect(service.createSettlementBatch(OPERATOR, input())).resolves.toBeDefined();
  });

  it("creates batches with linked merchant entries and maps duplicate constraints", async () => {
    const { service, prisma, audit } = build();
    const created = await service.createSettlementBatch(
      OPERATOR,
      input({ entries: [{ payee: PAYEE, amount: "100", merchantId: "m_1" }] }),
    );
    expect(created.intent).toEqual(INTENT);
    expect(prisma.merchant.findUnique).toHaveBeenCalledWith({ where: { id: "m_1" } });
    expect(audit.record).toHaveBeenCalledWith(
      OPERATOR,
      "settlement.batch.create",
      "SettlementWindow",
      "batch_1",
      expect.objectContaining({ total: "100", entries: 1 }),
    );

    vi.mocked(prisma.settlementWindow.create).mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError("duplicate", {
        code: "P2002",
        clientVersion: "test",
      }),
    );
    await expect(service.createSettlementBatch(OPERATOR, input())).rejects.toBeInstanceOf(
      ConflictException,
    );

    vi.mocked(prisma.settlementWindow.create).mockRejectedValueOnce(new Error("db down"));
    await expect(service.createSettlementBatch(OPERATOR, input())).rejects.toThrow("db down");
  });

  it("maps link unique constraint races", async () => {
    const row = {
      id: "batch_1",
      token: TOKEN,
      periodStart: PERIOD_START,
      periodEnd: PERIOD_END,
      status: "OPEN",
      total: 100n,
      windowIdOnChain: null,
      entries: [{ payee: PAYEE, amount: 100n, merchantId: null }],
    };
    const findUnique = vi
      .fn()
      .mockResolvedValueOnce(row)
      .mockResolvedValueOnce(null);
    const update = vi.fn().mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError("duplicate", {
        code: "P2002",
        clientVersion: "test",
      }),
    );
    const chain = {
      id: 42n,
      token: TOKEN,
      period_start: BigInt(PERIOD_START.getTime() / 1000),
      period_end: BigInt(PERIOD_END.getTime() / 1000),
      status: "Open",
      entries: [],
    };
    const { service } = build({
      settlementWindow: { findUnique, update },
    });
    const soroban = {
      has: vi.fn(() => true),
      gateway: { read: vi.fn(async () => chain) },
    };
    const isolated = new PlatformService(
      { settlementWindow: { findUnique, update } } as unknown as PrismaService,
      soroban as unknown as SorobanService,
      { record: vi.fn(async () => undefined) } as unknown as AuditService,
    );
    await expect(isolated.linkSettlementWindow(OPERATOR, "batch_1", "42")).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(service).toBeDefined();
  });
});

describe("PlatformService treasury and fee intents", () => {
  it("validates treasury withdrawals and audits successful intents", async () => {
    const { service, soroban, audit } = build();
    await expect(
      service.withdrawIntent(OPERATOR, { token: TOKEN, to: PAYEE, amount: "10" }),
    ).rejects.toThrow(/admin role required/);
    await expect(
      service.withdrawIntent(
        { ...ADMIN, stellarAddress: null },
        { token: TOKEN, to: PAYEE, amount: "10" },
      ),
    ).rejects.toThrow(/no Stellar wallet/);

    vi.mocked(soroban.withdrawIntent).mockResolvedValueOnce(null);
    await expect(
      service.withdrawIntent(ADMIN, { token: TOKEN, to: PAYEE, amount: "10" }),
    ).rejects.toThrow(/treasury vault is not configured/);

    await expect(
      service.withdrawIntent(ADMIN, { token: TOKEN, to: PAYEE, amount: "10" }),
    ).resolves.toEqual(INTENT);
    expect(soroban.withdrawIntent).toHaveBeenLastCalledWith({
      admin: ADMIN.stellarAddress,
      token: TOKEN,
      to: PAYEE,
      amount: 10n,
    });
    expect(audit.record).toHaveBeenCalledWith(
      ADMIN,
      "treasury.withdraw_intent",
      "TreasuryVault",
      null,
      { token: TOKEN, to: PAYEE, amount: "10" },
    );
  });

  it("builds emergency pause, unpause, default fee, and merchant fee intents", async () => {
    const { service, prisma, soroban, audit } = build();

    await expect(service.pauseAll(ADMIN)).resolves.toEqual(INTENT);
    await expect(service.unpauseAll(ADMIN)).resolves.toEqual(INTENT);
    expect(audit.record).toHaveBeenCalledWith(
      ADMIN,
      "emergency.pause_all",
      "EmergencyPause",
      null,
      {},
    );
    expect(audit.record).toHaveBeenCalledWith(
      ADMIN,
      "emergency.unpause_all",
      "EmergencyPause",
      null,
      {},
    );
    vi.mocked(soroban.pauseAllIntent).mockResolvedValueOnce(null);
    await expect(service.pauseAll(ADMIN)).rejects.toThrow(/EmergencyPause is not configured/);
    vi.mocked(soroban.unpauseAllIntent).mockResolvedValueOnce(null);
    await expect(service.unpauseAll(ADMIN)).rejects.toThrow(/EmergencyPause is not configured/);

    await expect(service.setDefaultFeeIntent(ADMIN, 250)).resolves.toEqual(INTENT);
    expect(audit.record).toHaveBeenCalledWith(
      ADMIN,
      "fee.default.intent_created",
      "FeeManager",
      null,
      { feeBps: 250 },
    );
    vi.mocked(soroban.setDefaultFeeIntent).mockResolvedValueOnce(null);
    await expect(service.setDefaultFeeIntent(ADMIN, 250)).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );

    vi.mocked(prisma.merchant.findUnique).mockResolvedValueOnce(null);
    await expect(service.setMerchantFeeIntent(ADMIN, "missing", 100)).rejects.toBeInstanceOf(
      NotFoundException,
    );

    vi.mocked(prisma.merchant.findUnique).mockResolvedValueOnce({
      id: "m_1",
      ownerAddress: PAYEE,
      settlementAddress: PAYEE,
      ownerUserId: ADMIN.id,
    } as never);
    await expect(service.setMerchantFeeIntent(ADMIN, "m_1", null)).resolves.toEqual(INTENT);
    expect(soroban.setMerchantFeeIntent).toHaveBeenCalledWith(
      ADMIN.stellarAddress,
      PAYEE,
      null,
    );
    expect(audit.record).toHaveBeenCalledWith(
      ADMIN,
      "fee.merchant.intent_created",
      "Merchant",
      "m_1",
      { feeBps: null },
    );
    vi.mocked(soroban.setMerchantFeeIntent).mockResolvedValueOnce(null);
    await expect(service.setMerchantFeeIntent(ADMIN, "m_1", 100)).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
  });
});

describe("platform controllers", () => {
  it("delegates treasury withdraw, admin fee controllers, and transaction submission", async () => {
    const platform = {
      withdrawIntent: vi.fn(() => INTENT),
      setDefaultFeeIntent: vi.fn(() => INTENT),
      setMerchantFeeIntent: vi.fn(() => INTENT),
    };
    const treasury = new TreasuryController(platform as unknown as PlatformService);
    expect(treasury.withdraw(ADMIN, { token: TOKEN, to: PAYEE, amount: "10" })).toEqual(INTENT);
    expect(platform.withdrawIntent).toHaveBeenCalledWith(ADMIN, {
      token: TOKEN,
      to: PAYEE,
      amount: "10",
    });

    const admin = new AdminController(
      platform as unknown as PlatformService,
      {} as AuditService,
      {} as PrismaService,
      { contracts: { paymentRouter: "C_PAY" } } as unknown as AppConfig,
    );
    expect(admin.setDefaultFee(ADMIN, { feeBps: 250 })).toEqual(INTENT);
    expect(platform.setDefaultFeeIntent).toHaveBeenCalledWith(ADMIN, 250);
    expect(admin.setMerchantFee(ADMIN, "m_1", { feeBps: null })).toEqual(INTENT);
    expect(platform.setMerchantFeeIntent).toHaveBeenCalledWith(ADMIN, "m_1", null);

    const soroban = { submit: vi.fn(async () => ({ hash: "abc", status: "SUCCESS" })) };
    const transactions = new TransactionsController(soroban as unknown as SorobanService);
    await expect(transactions.submit({ xdr: "a".repeat(64) })).resolves.toEqual({
      hash: "abc",
      status: "SUCCESS",
    });
    expect(soroban.submit).toHaveBeenCalledWith("a".repeat(64));
  });
});

import {
  ConflictException,
  NotFoundException,
  ServiceUnavailableException,
} from "@nestjs/common";
import { describe, expect, it, vi } from "vitest";
import { SorobanSimulationError } from "@wpay/sdk";
import type { SettlementBatchInput, TransactionIntent } from "@wpay/types";
import { PlatformService } from "./platform";
import type { AuthUser } from "../common";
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
const TOKEN = `C${"B".repeat(55)}`;
const PAYEE_A = `G${"C".repeat(55)}`;
const PAYEE_B = `G${"D".repeat(55)}`;
const PERIOD_START = new Date("2026-11-01T00:00:00.000Z");
const PERIOD_END = new Date("2026-11-02T00:00:00.000Z");

function batchRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "batch_1",
    token: TOKEN,
    periodStart: PERIOD_START,
    periodEnd: PERIOD_END,
    status: "OPEN",
    total: 300n,
    windowIdOnChain: 42n,
    txHash: null,
    createdAt: new Date("2026-11-02T00:00:00.000Z"),
    executedAt: null,
    entries: [
      { payee: PAYEE_A, amount: 100n, merchantId: null },
      { payee: PAYEE_B, amount: 200n, merchantId: null },
    ],
    ...overrides,
  };
}

function chainWindow(overrides: Record<string, unknown> = {}) {
  return {
    id: 42n,
    token: TOKEN,
    period_start: BigInt(PERIOD_START.getTime() / 1000),
    period_end: BigInt(PERIOD_END.getTime() / 1000),
    status: "Open",
    entries: [],
    ...overrides,
  };
}

function build(
  row = batchRow(),
  chain = chainWindow(),
  findUnique = vi.fn(async () => row),
) {
  const prisma = {
    settlementWindow: {
      findUnique,
      update: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({
        ...row,
        ...data,
      })),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({
        ...row,
        ...data,
      })),
    },
  };
  const intent = { xdr: "unsigned" } as TransactionIntent;
  const buildIntent = () => vi.fn<() => Promise<TransactionIntent | null>>(async () => intent);
  const soroban = {
    has: vi.fn(() => true),
    gateway: { read: vi.fn(async () => chain) },
    openSettlementWindowIntent: buildIntent(),
    addSettlementEntryIntent: buildIntent(),
    closeSettlementWindowIntent: buildIntent(),
    executeSettlementWindowIntent: buildIntent(),
    cancelSettlementWindowIntent: buildIntent(),
  };
  const audit = { record: vi.fn(async () => undefined) };
  const service = new PlatformService(
    prisma as unknown as PrismaService,
    soroban as unknown as SorobanService,
    audit as unknown as AuditService,
  );
  return { service, prisma, soroban, audit };
}

describe("PlatformService settlement actions", () => {
  it.each([
    ["id", chainWindow({ id: 43n })],
    ["token", chainWindow({ token: `C${"E".repeat(55)}` })],
    ["period", chainWindow({ period_end: BigInt(PERIOD_END.getTime() / 1000 + 1) })],
    ["status", chainWindow({ status: "Closed" })],
    ["entries", chainWindow({ entries: [{ payee: PAYEE_A, amount: 100n }] })],
  ])("does not link a window with mismatched %s", async (_name, chain) => {
    const row = batchRow({ windowIdOnChain: null });
    const findUnique = vi.fn().mockResolvedValueOnce(row);
    const { service, prisma, audit } = build(row, chain, findUnique);

    await expect(service.linkSettlementWindow(OPERATOR, row.id, "42")).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(prisma.settlementWindow.update).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });

  it("links a matching open, empty window and preserves indexer-compatible data", async () => {
    const row = batchRow({ windowIdOnChain: null });
    const findUnique = vi.fn().mockResolvedValueOnce(row).mockResolvedValueOnce(null);
    const { service, prisma, audit } = build(row, chainWindow(), findUnique);

    await service.linkSettlementWindow(OPERATOR, row.id, "42");

    expect(prisma.settlementWindow.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: row.id }, data: { windowIdOnChain: 42n, status: "OPEN" } }),
    );
    expect(audit.record).toHaveBeenCalledOnce();
  });

  it("reports an on-chain window that does not exist without mutating the batch", async () => {
    const row = batchRow({ windowIdOnChain: null });
    const findUnique = vi.fn().mockResolvedValueOnce(row);
    const { service, prisma, soroban } = build(row, chainWindow(), findUnique);
    vi.mocked(soroban.gateway.read).mockRejectedValueOnce(
      new SorobanSimulationError("HostError: Error(Contract, #4)"),
    );

    await expect(service.linkSettlementWindow(OPERATOR, row.id, "42")).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(prisma.settlementWindow.update).not.toHaveBeenCalled();
  });

  it("only builds intents for entries missing from the verified on-chain window", async () => {
    const row = batchRow();
    const { service, soroban } = build(
      row,
      chainWindow({ entries: [{ payee: PAYEE_A, amount: 100n }] }),
    );

    const result = await service.settlementBatchIntents(OPERATOR, row.id);

    expect(soroban.addSettlementEntryIntent).toHaveBeenCalledOnce();
    expect(soroban.addSettlementEntryIntent).toHaveBeenCalledWith({
      operator: OPERATOR.stellarAddress,
      windowId: 42n,
      payee: PAYEE_B,
      amount: 200n,
    });
    expect(soroban.closeSettlementWindowIntent).not.toHaveBeenCalled();
    expect(result.intents).toHaveLength(1);
  });

  it("fails when an add-entry intent cannot be built", async () => {
    const row = batchRow();
    const { service, soroban } = build(
      row,
      chainWindow({ entries: [{ payee: PAYEE_A, amount: 100n }] }),
    );
    vi.mocked(soroban.addSettlementEntryIntent).mockResolvedValueOnce(null);

    await expect(service.settlementBatchIntents(OPERATOR, row.id)).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
  });

  it("closes only after every exact batch entry is confirmed on chain", async () => {
    const row = batchRow();
    const { service, soroban } = build(
      row,
      chainWindow({
        entries: [
          { payee: PAYEE_A, amount: 100n },
          { payee: PAYEE_B, amount: 200n },
        ],
      }),
    );

    const result = await service.settlementBatchIntents(OPERATOR, row.id);

    expect(soroban.addSettlementEntryIntent).not.toHaveBeenCalled();
    expect(soroban.closeSettlementWindowIntent).toHaveBeenCalledOnce();
    expect(result.intents).toHaveLength(1);
  });

  it("fails when a close intent cannot be built", async () => {
    const row = batchRow();
    const { service, soroban } = build(
      row,
      chainWindow({
        entries: [
          { payee: PAYEE_A, amount: 100n },
          { payee: PAYEE_B, amount: 200n },
        ],
      }),
    );
    vi.mocked(soroban.closeSettlementWindowIntent).mockResolvedValueOnce(null);

    await expect(service.settlementBatchIntents(OPERATOR, row.id)).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
  });

  it("returns no follow-up actions for a confirmed closed window", async () => {
    const row = batchRow();
    const { service, soroban } = build(
      row,
      chainWindow({
        status: "Closed",
        entries: [
          { payee: PAYEE_A, amount: 100n },
          { payee: PAYEE_B, amount: 200n },
        ],
      }),
    );

    await expect(service.settlementBatchIntents(OPERATOR, row.id)).resolves.toMatchObject({
      windowIdOnChain: "42",
      intents: [],
    });
    expect(soroban.addSettlementEntryIntent).not.toHaveBeenCalled();
    expect(soroban.closeSettlementWindowIntent).not.toHaveBeenCalled();
  });

  it("fails explicitly when an intent builder returns null without auditing success", async () => {
    const row = batchRow({ windowIdOnChain: null });
    const { service, prisma, soroban } = build(row, chainWindow());
    vi.mocked(soroban.openSettlementWindowIntent).mockResolvedValueOnce(null);
    const input: SettlementBatchInput = {
      token: TOKEN,
      periodStart: PERIOD_START.toISOString(),
      periodEnd: PERIOD_END.toISOString(),
      entries: [{ payee: PAYEE_A, amount: "1" }],
    };

    await expect(service.createSettlementBatch(OPERATOR, input)).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
    expect(prisma.settlementWindow.create).not.toHaveBeenCalled();
  });

  it("requires linking before building entry actions instead of reopening the batch", async () => {
    const row = batchRow({ windowIdOnChain: null });
    const { service, soroban } = build(row);

    await expect(service.settlementBatchIntents(OPERATOR, row.id)).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(soroban.openSettlementWindowIntent).not.toHaveBeenCalled();
  });

  it("does not report null execute or cancel intents as success", async () => {
    const closedRow = batchRow({ status: "CLOSED" });
    const executeBuild = build(
      closedRow,
      chainWindow({
        status: "Closed",
        entries: [
          { payee: PAYEE_A, amount: 100n },
          { payee: PAYEE_B, amount: 200n },
        ],
      }),
    );
    vi.mocked(executeBuild.soroban.executeSettlementWindowIntent).mockResolvedValueOnce(null);
    await expect(
      executeBuild.service.executeSettlementIntent(OPERATOR, closedRow.id),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(executeBuild.audit.record).not.toHaveBeenCalled();

    const cancelBuild = build(batchRow());
    vi.mocked(cancelBuild.soroban.cancelSettlementWindowIntent).mockResolvedValueOnce(null);
    await expect(
      cancelBuild.service.cancelSettlementIntent(OPERATOR, "batch_1"),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(cancelBuild.audit.record).not.toHaveBeenCalled();
  });
});

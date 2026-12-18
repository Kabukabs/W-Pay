import { describe, expect, it, vi } from "vitest";
import { Keypair } from "@stellar/stellar-sdk";
import { loadConfig } from "./config";
import { AuditService } from "./audit.service";
import { SettlementAutomationService } from "./settlement.service";
import {
  SettlementExecutionError,
  type SettlementExecutionResult,
  type SettlementExecutionWindow,
  type SettlementExecutor,
} from "./settlement-executor";

interface WindowRecord {
  id: string;
  merchantId: string | null;
  token: string;
  periodStart: Date;
  periodEnd: Date;
  status: "OPEN" | "CLOSED" | "EXECUTED" | "CANCELLED";
  total: bigint;
  windowIdOnChain: bigint | null;
  txHash: string | null;
  createdAt: Date;
  executedAt: Date | null;
  auto: boolean;
  batchKey: string | null;
  attempts: number;
  lastError: string | null;
  lastAttemptAt: Date | null;
  nextAttemptAt: Date | null;
  terminalAt: Date | null;
  alertedAt: Date | null;
  entries: { payee: string; amount: bigint; merchantId: string | null }[];
}

function matchesNextAttemptOr(
  row: WindowRecord,
  orList: { nextAttemptAt?: null | { lte: Date } }[] | undefined,
): boolean {
  if (!orList) return true;
  return orList.some((clause) => {
    if (clause.nextAttemptAt === null) return row.nextAttemptAt === null;
    if (clause.nextAttemptAt?.lte) {
      return row.nextAttemptAt !== null && row.nextAttemptAt <= clause.nextAttemptAt.lte;
    }
    return false;
  });
}

function createFakePrisma(initial: WindowRecord[]) {
  const windows = new Map(initial.map((w) => [w.id, w]));
  const notifications: unknown[] = [];

  const prisma = {
    $transaction: async <T>(fn: (tx: unknown) => Promise<T>) => fn(prisma),
    payment: {
      findMany: async () => [],
      updateMany: async () => ({ count: 0 }),
    },
    settlementWindow: {
      findMany: async ({ where }: { where: Record<string, unknown> }) =>
        [...windows.values()].filter((row) => {
          if (where.auto !== undefined && row.auto !== where.auto) return false;
          if (where.terminalAt === null && row.terminalAt !== null) return false;
          if (where.status && typeof where.status === "object" && "in" in where.status) {
            const allowed = (where.status as { in: string[] }).in;
            if (!allowed.includes(row.status)) return false;
          }
          if (!matchesNextAttemptOr(row, where.OR as { nextAttemptAt?: null | { lte: Date } }[])) {
            return false;
          }
          return true;
        }),
      findUnique: async ({ where }: { where: { id: string } }) => windows.get(where.id) ?? null,
      updateMany: async ({
        where,
        data,
      }: {
        where: { id: string; terminalAt?: null; OR?: { nextAttemptAt?: null | { lte: Date } }[] };
        data: { lastAttemptAt: Date; attempts: { increment: number }; nextAttemptAt: Date };
      }) => {
        const row = windows.get(where.id);
        if (!row) return { count: 0 };
        if (where.terminalAt === null && row.terminalAt !== null) return { count: 0 };
        if (!matchesNextAttemptOr(row, where.OR)) return { count: 0 };
        row.lastAttemptAt = data.lastAttemptAt;
        row.attempts += data.attempts.increment;
        row.nextAttemptAt = data.nextAttemptAt;
        return { count: 1 };
      },
      update: async ({
        where,
        data,
      }: {
        where: { id: string };
        data: Partial<WindowRecord>;
      }) => {
        const row = windows.get(where.id);
        if (!row) throw new Error("not found");
        Object.assign(row, data);
        return row;
      },
    },
    notification: {
      create: async (args: unknown) => {
        notifications.push(args);
        return args;
      },
    },
  };

  return { prisma, windows, notifications };
}

describe("SettlementAutomationService non-retryable failure parking", () => {
  it("parks non-retryable failures until retryBatch is called", async () => {
    const t0 = new Date("2026-12-18T00:00:00.000Z");
    const t1 = new Date("2026-12-18T02:00:00.000Z");
    const config = loadConfig({
      NODE_ENV: "test",
      DATABASE_URL: "postgresql://wpay:secret@localhost:5432/wpay",
      JWT_SECRET: "test-secret-that-is-long-enough-for-validation",
      SETTLEMENT_AUTOMATION: "execute",
      SOROBAN_SOURCE_SECRET: Keypair.random().secret(),
    });

    const initial: WindowRecord = {
      id: "win_1",
      merchantId: null,
      token: "XLM",
      periodStart: new Date("2026-12-17T00:00:00.000Z"),
      periodEnd: new Date("2026-12-17T01:00:00.000Z"),
      status: "OPEN",
      total: 100n,
      windowIdOnChain: null,
      txHash: null,
      createdAt: t0,
      executedAt: null,
      auto: true,
      batchKey: "batch_1",
      attempts: 0,
      lastError: null,
      lastAttemptAt: null,
      nextAttemptAt: null,
      terminalAt: null,
      alertedAt: null,
      entries: [{ payee: Keypair.random().publicKey(), amount: 100n, merchantId: "m1" }],
    };

    const { prisma, windows } = createFakePrisma([initial]);
    const auditRecord = vi.fn(async () => undefined);
    const audit = { record: auditRecord } as unknown as AuditService;

    let failNonRetryable = true;
    const executeSpy = vi.fn(async (w: SettlementExecutionWindow): Promise<SettlementExecutionResult> => {
      if (failNonRetryable) {
        throw new SettlementExecutionError("on-chain window cancelled", false);
      }
      return {
        windowIdOnChain: w.windowIdOnChain ?? 42n,
        status: "EXECUTED",
        txHashes: ["a".repeat(64)],
        entriesOnChain: w.entries.length,
      };
    });
    const executor: SettlementExecutor = {
      available: true,
      execute: executeSpy,
    };

    const service = new SettlementAutomationService(
      prisma as never,
      { operatorSigner: () => null } as never,
      audit,
      config,
    );
    service.setExecutor(executor);

    const first = await service.run({ force: true, now: t0 });
    expect(first.execution.attempted).toBe(1);
    expect(first.execution.failed).toBe(1);
    expect(executeSpy).toHaveBeenCalledTimes(1);

    const parked = windows.get("win_1")!;
    expect(parked.attempts).toBe(1);
    expect(parked.nextAttemptAt).toBeNull();
    expect(parked.terminalAt).toEqual(t0);
    expect(parked.lastError).toContain("on-chain window cancelled");

    // Second pass much later must not pick up the parked window.
    const second = await service.run({ force: true, now: t1 });
    expect(second.execution.attempted).toBe(0);
    expect(second.execution.failed).toBe(0);
    expect(executeSpy).toHaveBeenCalledTimes(1);
    expect(parked.attempts).toBe(1);
    expect(
      auditRecord.mock.calls.filter((call) => call[1] === "settlement.auto.failed"),
    ).toHaveLength(1);

    // Manual retry unparks the window.
    await service.retryBatch(
      { id: "admin", role: "ADMIN", viaApiKey: false, stellarAddress: Keypair.random().publicKey() },
      "win_1",
    );
    expect(parked.terminalAt).toBeNull();
    expect(parked.nextAttemptAt).not.toBeNull();

    failNonRetryable = false;
    const third = await service.run({
      force: true,
      now: new Date(Date.now() + 60_000),
    });
    expect(third.execution.attempted).toBe(1);
    expect(third.execution.executed).toBe(1);
    expect(executeSpy).toHaveBeenCalledTimes(2);
    expect(parked.status).toBe("EXECUTED");
    expect(parked.terminalAt).toBeNull();
  });
});

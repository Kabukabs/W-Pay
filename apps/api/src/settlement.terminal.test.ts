import { describe, expect, it, vi } from "vitest";
import type { PrismaService } from "./prisma.service";
import type { SorobanService } from "./soroban.service";
import type { AppConfig } from "./config";
import { SettlementAutomationService } from "./settlement.service";
import { SettlementExecutionError, type SettlementExecutor } from "./settlement-executor";
import type { AuditService } from "./audit.service";

describe("SettlementAutomationService terminal failure handling (#124)", () => {
  it("marks non-retryable failures autoRetryable=false, skips them on subsequent runs, and resets via retryTerminalWindow", async () => {
    const windows = new Map<string, Record<string, unknown>>([
      [
        "win_1",
        {
          id: "win_1",
          auto: true,
          autoRetryable: true,
          status: "CLOSED",
          token: "USDC",
          periodStart: new Date("2026-12-01T00:00:00Z"),
          periodEnd: new Date("2026-12-02T00:00:00Z"),
          windowIdOnChain: null,
          txHash: null,
          executedAt: null,
          attempts: 0,
          lastError: null,
          lastAttemptAt: null,
          nextAttemptAt: null,
          alertedAt: null,
          createdAt: new Date("2026-12-01T00:00:00Z"),
          entries: [{ payee: "GAAA", amount: 100n }],
        },
      ],
    ]);

    const prisma = {
      settlementWindow: {
        findMany: vi.fn(
          async ({
            where,
          }: {
            where: { autoRetryable?: boolean; status?: { in: string[] } };
          }) => {
            return [...windows.values()].filter(
              (w) =>
                w.auto === true &&
                (where.autoRetryable === undefined || w.autoRetryable === where.autoRetryable) &&
                (!where.status?.in || where.status.in.includes(w.status as string)),
            );
          },
        ),
        updateMany: vi.fn(
          async ({
            where,
            data,
          }: {
            where: { id: string; autoRetryable?: boolean };
            data: Record<string, unknown>;
          }) => {
            const w = windows.get(where.id);
            if (!w || (where.autoRetryable !== undefined && w.autoRetryable !== where.autoRetryable)) {
              return { count: 0 };
            }
            if (typeof (data.attempts as { increment?: number })?.increment === "number") {
              w.attempts = Number(w.attempts) + (data.attempts as { increment: number }).increment;
            }
            w.lastAttemptAt = data.lastAttemptAt;
            w.nextAttemptAt = data.nextAttemptAt;
            return { count: 1 };
          },
        ),
        update: vi.fn(
          async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
            const w = windows.get(where.id)!;
            Object.assign(w, data);
            return w;
          },
        ),
      },
      payment: {
        findMany: vi.fn().mockResolvedValue([]),
        updateMany: vi.fn().mockResolvedValue({ count: 0 }),
      },
      user: {
        findMany: vi.fn().mockResolvedValue([]),
      },
      notification: {
        createMany: vi.fn().mockResolvedValue({ count: 0 }),
      },
    } as unknown as PrismaService;

    const executor: SettlementExecutor = {
      available: true,
      execute: vi
        .fn()
        .mockRejectedValue(new SettlementExecutionError("on-chain window mismatch", false)),
    };

    const audit = {
      record: vi.fn().mockResolvedValue(undefined),
    } as unknown as AuditService;

    const soroban = {
      operatorSigner: vi.fn().mockReturnValue(null),
    } as unknown as SorobanService;
    const config = {
      env: {
        SETTLEMENT_AUTOMATION: "execute",
        SETTLEMENT_HOLD_HOURS: 0,
        SETTLEMENT_MAX_ENTRIES: 50,
        SETTLEMENT_MAX_STEPS: 5,
        SETTLEMENT_RETRY_MINUTES: 5,
        SETTLEMENT_DELAY_ALERT_MINUTES: 120,
      },
      contracts: {},
    } as unknown as AppConfig;

    const service = new SettlementAutomationService(prisma, soroban, audit, config);
    service.setExecutor(executor);

    const first = await service.run({
      force: true,
      execute: true,
      now: new Date("2026-12-18T00:00:00Z"),
    });
    expect(first.execution).toEqual({ attempted: 1, executed: 0, pending: 0, failed: 1 });
    expect(windows.get("win_1")!.autoRetryable).toBe(false);
    expect(windows.get("win_1")!.nextAttemptAt).toBeNull();
    expect(windows.get("win_1")!.attempts).toBe(1);

    // Second run must not claim, execute, or increment attempts again.
    const second = await service.run({
      force: true,
      execute: true,
      now: new Date("2026-12-18T01:00:00Z"),
    });
    expect(second.execution).toEqual({ attempted: 0, executed: 0, pending: 0, failed: 0 });
    expect(executor.execute).toHaveBeenCalledTimes(1);
    expect(windows.get("win_1")!.attempts).toBe(1);

    // Operator resets terminal window.
    const actor = { id: "admin_1", stellarAddress: "GADMIN" };
    await service.retryTerminalWindow("win_1", actor);
    expect(windows.get("win_1")!.autoRetryable).toBe(true);
    expect(windows.get("win_1")!.attempts).toBe(0);
    expect(audit.record).toHaveBeenCalledWith(
      actor,
      "settlement.auto.retry_reset",
      "SettlementWindow",
      "win_1",
      expect.any(Object),
    );
  });
});

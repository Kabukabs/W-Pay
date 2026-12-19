import { afterEach, describe, expect, it, vi } from "vitest";
import { HttpException, NotFoundException, UnauthorizedException } from "@nestjs/common";
import {
  MaintenanceController,
  MaintenanceService,
  type MaintenanceService as MaintenanceServiceType,
} from "./maintenance";
import type { AppConfig } from "./config";
import type { PrismaService } from "./prisma.service";
import type { WebhooksService } from "./webhooks/webhooks.service";
import type { RetentionService } from "./retention";

const indexerResults = [
  { fetched: 3, inserted: 2, skipped: 0, applied: 1, failed: 0, lastLedger: 42 },
];

const indexerOptions: Record<string, unknown>[] = [];

vi.mock("@wpay/indexer/indexer", () => ({
  Indexer: class {
    constructor(_prisma: unknown, options: Record<string, unknown>) {
      indexerOptions.push(options);
    }
    async runOnce() {
      return indexerResults;
    }
  },
}));

function service(
  overrides: {
    drain?: () => Promise<number>;
    invoice?: Record<string, unknown>;
    notification?: Record<string, unknown>;
    retention?: RetentionService;
  } = {},
) {
  const drain = vi.fn(overrides.drain ?? (async () => 2));
  const updateMany = vi.fn().mockResolvedValue({ count: 0 });
  const invoice = { findMany: vi.fn(async () => []), updateMany, ...overrides.invoice };
  const transactionClient = {
    invoice,
    webhookEndpoint: { findMany: vi.fn(async () => []) },
    webhookDelivery: { createMany: vi.fn(async () => ({ count: 0 })) },
  };
  const instance = new MaintenanceService(
    {
      invoice,
      $transaction: vi.fn(
        async (fn: (client: typeof transactionClient) => Promise<unknown>) =>
          fn(transactionClient),
      ),
      ...(overrides.notification ? { notification: overrides.notification } : {}),
    } as unknown as PrismaService,
    { drain } as unknown as WebhooksService,
    {
      env: {
        STELLAR_RPC_URL: "https://rpc.example",
        INDEXER_START_LEDGER: 42,
        INDEXER_BATCH_SIZE: 250,
      },
      network: { rpcUrl: "https://fallback.example" },
      contracts: { paymentRouter: "C_PAYMENT" },
    } as unknown as AppConfig,
    undefined,
    overrides.retention,
  );
  return { drain, updateMany, instance };
}

function controller() {
  const run = vi.fn().mockResolvedValue({ ok: true, webhooks: { delivered: 0 } });
  return {
    run,
    instance: new MaintenanceController({ run } as unknown as MaintenanceServiceType),
  };
}

afterEach(() => {
  delete process.env.CRON_SECRET;
});

describe("MaintenanceService", () => {
  it("drains webhooks and summarizes the indexer pass", async () => {
    indexerOptions.length = 0;
    const { instance } = service();
    await expect(instance.run()).resolves.toMatchObject({
      ok: true,
      webhooks: { delivered: 2, error: null },
      indexer: { contracts: 1, fetched: 3, inserted: 2, applied: 1, failed: 0 },
    });
    expect(indexerOptions[0]).toMatchObject({ startLedger: 42, batchSize: 250 });
  });

  it("expires overdue invoices and emits one invoice.expired notification per transition", async () => {
    const findMany = vi.fn(async () => [
      {
        id: "inv_1",
        merchantId: "m_1",
        number: "INV-202612-ONE",
        amount: 5000n,
        dueAt: new Date("2026-01-01T00:00:00.000Z"),
      },
      {
        id: "inv_2",
        merchantId: "m_2",
        number: "INV-202612-TWO",
        amount: 7000n,
        dueAt: new Date("2026-01-01T00:00:00.000Z"),
      },
    ]);
    const updateMany = vi
      .fn()
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 0 });
    const create = vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({
      id: "n_1",
      ...data,
    }));
    const { instance } = service({
      invoice: { findMany, updateMany },
      notification: { create },
    });

    const result = await instance.run();
    expect(result.invoices).toEqual({ expired: 1, error: null });
    expect(findMany).toHaveBeenCalledWith({
      where: { status: "OPEN", dueAt: { lt: expect.any(Date) } },
      select: { id: true, merchantId: true, number: true, amount: true, dueAt: true },
    });
    expect(updateMany).toHaveBeenNthCalledWith(1, {
      where: { id: "inv_1", status: "OPEN", dueAt: { lt: expect.any(Date) } },
      data: { status: "EXPIRED" },
    });
    expect(updateMany).toHaveBeenNthCalledWith(2, {
      where: { id: "inv_2", status: "OPEN", dueAt: { lt: expect.any(Date) } },
      data: { status: "EXPIRED" },
    });
    expect(create).toHaveBeenCalledTimes(1);
    expect(create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        type: "invoice.expired",
        merchantId: "m_1",
        entityType: "Invoice",
        entityId: "inv_1",
        dedupeKey: "invoice.expired:inv_1",
        metadata: expect.objectContaining({
          invoiceId: "inv_1",
          number: "INV-202612-ONE",
          merchantId: "m_1",
          amount: "5000",
        }),
      }),
    });
  });

  it("keeps the sweep successful when a notification write fails", async () => {
    const findMany = vi.fn(async () => [
      {
        id: "inv_1",
        merchantId: "m_1",
        number: "INV-202612-ONE",
        amount: 5000n,
        dueAt: new Date("2026-01-01T00:00:00.000Z"),
      },
    ]);
    const updateMany = vi.fn().mockResolvedValue({ count: 1 });
    const create = vi.fn().mockRejectedValue(new Error("notification store down"));
    const { instance } = service({
      invoice: { findMany, updateMany },
      notification: { create },
    });

    const result = await instance.run();
    expect(result.ok).toBe(true);
    expect(result.invoices).toEqual({ expired: 1, error: null });
    expect(create).toHaveBeenCalledOnce();
  });

  it("reports a webhook failure without skipping the indexer", async () => {
    const { instance } = service({
      drain: async () => {
        throw new Error("database unavailable");
      },
    });
    const result = await instance.run();
    expect(result.ok).toBe(false);
    expect(result.webhooks).toMatchObject({ delivered: 0, error: "database unavailable" });
    expect(result.indexer).toMatchObject({ fetched: 3 });
  });

  it("marks the pass degraded when the indexer records failed event projections", async () => {
    const original = [...indexerResults];
    indexerResults.splice(
      0,
      indexerResults.length,
      { fetched: 4, inserted: 3, skipped: 0, applied: 2, failed: 1, lastLedger: 43 },
      { fetched: 1, inserted: 1, skipped: 0, applied: 1, failed: 0, lastLedger: 43 },
    );
    try {
      const { instance } = service();
      const result = await instance.run();
      expect(result.ok).toBe(false);
      expect(result.indexer).toEqual({
        contracts: 2,
        fetched: 5,
        inserted: 4,
        applied: 3,
        failed: 1,
      });

      process.env.CRON_SECRET = "cron-secret-value";
      const ctrl = new MaintenanceController(instance);
      const error = await ctrl.run("Bearer cron-secret-value").catch((cause) => cause);
      expect(error).toBeInstanceOf(HttpException);
      expect(error.getStatus()).toBe(502);
      expect(error.getResponse()).toMatchObject({
        code: "MAINTENANCE_DEGRADED",
        details: {
          ok: false,
          indexer: { contracts: 2, fetched: 5, inserted: 4, applied: 3, failed: 1 },
        },
      });
    } finally {
      indexerResults.splice(0, indexerResults.length, ...original);
    }
  });

  it("marks the pass degraded when a retention step fails", async () => {
    const report = {
      ok: false,
      dryRun: false,
      batchSize: 250,
      maxBatchesPerRun: 4,
      steps: {
        walletNonces: {
          scanned: 0,
          deleted: 0,
          archived: 0,
          remaining: 0,
          limited: false,
          dryRun: false,
          error: "database unavailable",
        },
      },
    };
    const retention = { run: vi.fn().mockResolvedValue(report) };
    const { instance } = service({
      retention: retention as unknown as RetentionService,
    });

    await expect(instance.run()).resolves.toMatchObject({
      ok: false,
      retention: report,
    });
    expect(retention.run).toHaveBeenCalledOnce();
  });
});

describe("MaintenanceController", () => {
  it("is hidden when no cron secret is configured", async () => {
    const { instance } = controller();
    await expect(instance.run(undefined)).rejects.toBeInstanceOf(NotFoundException);
  });

  it("rejects a caller without the cron credential", async () => {
    process.env.CRON_SECRET = "cron-secret-value";
    const { instance, run } = controller();
    await expect(instance.run(undefined)).rejects.toBeInstanceOf(UnauthorizedException);
    await expect(instance.run("Bearer wrong")).rejects.toBeInstanceOf(UnauthorizedException);
    expect(run).not.toHaveBeenCalled();
  });

  it("runs the maintenance pass with the matching bearer token", async () => {
    process.env.CRON_SECRET = "cron-secret-value";
    const { instance, run } = controller();
    await expect(instance.run("Bearer cron-secret-value")).resolves.toMatchObject({ ok: true });
    expect(run).toHaveBeenCalledOnce();
  });

  it("surfaces degraded passes with their diagnostics", async () => {
    process.env.CRON_SECRET = "cron-secret-value";
    const details = { ok: false, webhooks: { delivered: 0, error: "db down" } };
    const instance = new MaintenanceController({
      run: vi.fn().mockResolvedValue(details),
    } as unknown as MaintenanceServiceType);
    const error = await instance.run("Bearer cron-secret-value").catch((cause) => cause);
    expect(error).toBeInstanceOf(HttpException);
    expect(error.getStatus()).toBe(502);
    expect(error.getResponse()).toMatchObject({ code: "MAINTENANCE_DEGRADED", details });
  });
});

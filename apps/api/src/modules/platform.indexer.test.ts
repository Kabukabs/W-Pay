import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AppConfig } from "../config";
import type { AuditService } from "../audit.service";
import type { PrismaService } from "../prisma.service";
import type { PlatformService } from "./platform";

const captured: Record<string, unknown>[] = [];
const replay = vi.fn();
const consistency = vi.fn();

vi.mock("@wpay/indexer/indexer", () => ({
  Indexer: class {
    constructor(_prisma: unknown, options: Record<string, unknown>) {
      captured.push(options);
    }
    replay(...args: unknown[]) {
      return replay(...args);
    }
    consistency() {
      return consistency();
    }
  },
}));

describe("AdminController indexer replay", () => {
  beforeEach(() => {
    captured.length = 0;
  });

  it("uses validated indexer settings from the injected config", async () => {
    const { AdminController } = await import("./platform");
    const config = {
      env: {
        STELLAR_RPC_URL: "https://rpc.example",
        INDEXER_START_LEDGER: 1234,
        INDEXER_BATCH_SIZE: 250,
      },
      network: { rpcUrl: "https://fallback.example" },
      contracts: { paymentRouter: "C_PAYMENT" },
    } as unknown as AppConfig;
    const controller = new AdminController(
      {} as PlatformService,
      {} as AuditService,
      {} as PrismaService,
      config,
    );
    (controller as unknown as { indexer: () => unknown }).indexer();
    expect(captured[0]).toMatchObject({
      rpcUrl: "https://rpc.example",
      startLedger: 1234,
      batchSize: 250,
    });
  });

  it("replays configured contracts and audits the result", async () => {
    const { AdminController } = await import("./platform");
    const config = {
      env: { STELLAR_RPC_URL: "https://rpc.example" },
      network: { rpcUrl: "https://fallback.example" },
      contracts: { paymentRouter: "C_PAYMENT" },
    } as unknown as AppConfig;
    const audit = { record: vi.fn(async () => undefined) };
    const controller = new AdminController(
      {} as PlatformService,
      audit as unknown as AuditService,
      {} as PrismaService,
      config,
    );
    const admin = { id: "admin_1", role: "ADMIN" } as never;
    const result = {
      contractId: "C_PAYMENT",
      fromLedger: 10,
      pages: 2,
      fetched: 4,
      inserted: 3,
      skipped: 1,
      failed: 0,
      done: true,
    };
    replay.mockResolvedValueOnce(result);

    await expect(
      controller.replayIndexer(admin, { contract: "paymentRouter", fromLedger: 10, maxPages: 2 }),
    ).resolves.toEqual(result);
    expect(replay).toHaveBeenCalledWith("paymentRouter", { fromLedger: 10, maxPages: 2 });
    expect(audit.record).toHaveBeenCalledWith(admin, "indexer.replay", "IndexerCheckpoint", "C_PAYMENT", {
      fromLedger: 10,
      pages: 2,
      fetched: 4,
      inserted: 3,
      skipped: 1,
      failed: 0,
      done: true,
    });

    await expect(
      controller.replayIndexer(admin, { contract: "unknown", maxPages: 2 }),
    ).rejects.toThrow(/not configured/);
  });
});

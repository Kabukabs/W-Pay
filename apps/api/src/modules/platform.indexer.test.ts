import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AppConfig } from "../config";
import type { AuditService } from "../audit.service";
import type { PrismaService } from "../prisma.service";
import type { PlatformService } from "./platform";

const captured: Record<string, unknown>[] = [];

vi.mock("@wpay/indexer/indexer", () => ({
  Indexer: class {
    constructor(_prisma: unknown, options: Record<string, unknown>) {
      captured.push(options);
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
});

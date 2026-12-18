import { describe, expect, it } from "vitest";
import type { AppConfig } from "../config";
import type { PrismaService } from "../prisma.service";
import type { HostResolver } from "./url-guard";
import { WebhooksService } from "./webhooks.service";

function service(env: Record<string, unknown>, resolver?: HostResolver) {
  return new WebhooksService({} as PrismaService, { env } as unknown as AppConfig, undefined, resolver);
}

describe("WebhooksService configuration", () => {
  it("consumes validated retry and timeout settings", () => {
    const instance = service({
      NODE_ENV: "test",
      WEBHOOK_MAX_ATTEMPTS: 2,
      WEBHOOK_TIMEOUT_MS: 1_500,
    });
    expect(instance.maxAttempts).toBe(2);
    expect(instance.timeoutMs).toBe(1_500);
  });

  it("falls back to documented defaults when settings are absent", () => {
    const instance = service({ NODE_ENV: "test" });
    expect(instance.maxAttempts).toBe(6);
    expect(instance.timeoutMs).toBe(5_000);
  });

  it("accepts an injectable DNS resolver for deterministic delivery tests", () => {
    const resolver: HostResolver = async () => [{ address: "93.184.216.34", family: 4 }];
    const instance = service({ NODE_ENV: "test" }, resolver);
    expect(instance).toBeInstanceOf(WebhooksService);
  });

  it("ignores ambient process.env overrides", () => {
    const previous = process.env.WEBHOOK_MAX_ATTEMPTS;
    process.env.WEBHOOK_MAX_ATTEMPTS = "99";
    try {
      const instance = service({
        NODE_ENV: "test",
        WEBHOOK_MAX_ATTEMPTS: 3,
        WEBHOOK_TIMEOUT_MS: 2_000,
      });
      expect(instance.maxAttempts).toBe(3);
    } finally {
      if (previous === undefined) delete process.env.WEBHOOK_MAX_ATTEMPTS;
      else process.env.WEBHOOK_MAX_ATTEMPTS = previous;
    }
  });
});

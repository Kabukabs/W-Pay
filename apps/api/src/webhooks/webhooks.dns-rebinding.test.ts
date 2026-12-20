/**
 * Delivery-time DNS rebinding regression. The test drives the private
 * `attempt()` through `drain()` with a fake Prisma layer and a local HTTP
 * server, using an injectable resolver whose answer changes between calls.
 */
import { afterEach, describe, expect, it } from "vitest";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { AppConfig } from "../config";
import type { PrismaService } from "../prisma.service";
import type { HostResolver } from "./url-guard";
import { WebhooksService } from "./webhooks.service";

const previousAllowPrivate = process.env.WEBHOOK_ALLOW_PRIVATE_TARGETS;
afterEach(() => {
  if (previousAllowPrivate === undefined) delete process.env.WEBHOOK_ALLOW_PRIVATE_TARGETS;
  else process.env.WEBHOOK_ALLOW_PRIVATE_TARGETS = previousAllowPrivate;
});

interface DeliveryState {
  id: string;
  status: string;
  attempts: number;
  nextAttemptAt: Date;
  endpoint: {
    id: string;
    url: string;
    secret: string | null;
    merchantId: string;
    active: boolean;
    deletedAt: Date | null;
    secretCiphertext?: string | null;
    secretIv?: string | null;
    secretTag?: string | null;
    secretKeyVersion?: string | null;
    previousSecretCiphertext?: string | null;
    previousSecretIv?: string | null;
    previousSecretTag?: string | null;
    previousSecretKeyVersion?: string | null;
    previousSecretExpiresAt?: Date | null;
  };
  lastError: string | null;
  responseStatus: number | null;
}

async function withServer(
  handler: (request: import("node:http").IncomingMessage, response: import("node:http").ServerResponse) => void,
  run: (url: string) => Promise<void>,
): Promise<void> {
  const server: Server = createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  try {
    await run(`http://hooks.test:${port}/hook`);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

function fakePrisma(state: DeliveryState) {
  const prisma = {
    webhookDelivery: {
      findMany: async () => state.status === "PENDING" ? [state] : [],
      findUnique: async () => state,
      updateMany: async () => ({ count: 1 }),
      update: async (args: { data: Partial<DeliveryState> }) => {
        Object.assign(state, args.data);
        return state;
      },
    },
    webhookEndpoint: {
      update: async (args: { data: Record<string, unknown> }) => {
        Object.assign(state.endpoint, args.data);
        return state.endpoint;
      },
    },
  };
  return { prisma: prisma as unknown as PrismaService };
}

function createService(
  prisma: PrismaService,
  resolver: HostResolver,
  timeoutMs = 2_000,
): WebhooksService {
  const config = {
    env: {
      NODE_ENV: "test",
      WEBHOOK_TIMEOUT_MS: timeoutMs,
      WEBHOOK_SECRET_ENCRYPTION_KEY: "d".repeat(64),
      WEBHOOK_SECRET_KEY_VERSION: "v1",
    },
  } as unknown as AppConfig;
  return new WebhooksService(prisma, config, undefined, resolver);
}

describe("delivery-time DNS pinning", () => {
  it("connects to the validated address even when a later lookup changes", async () => {
    let reached = 0;
    let calls = 0;
    const state: DeliveryState = {
      id: "delivery-1",
      status: "PENDING",
      attempts: 0,
      nextAttemptAt: new Date(0),
      endpoint: {
        id: "endpoint-1",
        url: "",
        secret: "whsec_test",
        merchantId: "merchant-1",
        active: true,
        deletedAt: null,
      },
      lastError: null,
      responseStatus: null,
    };
    const resolver: HostResolver = async () => {
      calls += 1;
      return [{ address: "127.0.0.1", family: 4 }];
    };
    process.env.WEBHOOK_ALLOW_PRIVATE_TARGETS = "1";

    await withServer(
      (request, response) => {
        request.resume();
        request.on("end", () => {
          reached += 1;
          calls += 1; // Simulate an answer change after the validation lookup.
          response.writeHead(200).end("ok");
        });
      },
      async (url) => {
        state.endpoint.url = url;
        const { prisma } = fakePrisma(state);
        const service = createService(prisma, resolver);
        const delivered = await service.drain(1);
        expect(delivered).toBe(1);
      },
    );

    expect(reached).toBe(1);
    // one resolver call at validation time plus one simulated answer change
    expect(calls).toBe(2);
    expect(state.status).toBe("DELIVERED");
    expect(state.lastError).toBeNull();
  });

  it("never dials a forbidden answer that appears after validation", async () => {
    let reached = 0;
    let calls = 0;
    const state: DeliveryState = {
      id: "delivery-2",
      status: "PENDING",
      attempts: 0,
      nextAttemptAt: new Date(0),
      endpoint: {
        id: "endpoint-2",
        url: "",
        secret: "whsec_test",
        merchantId: "merchant-1",
        active: true,
        deletedAt: null,
      },
      lastError: null,
      responseStatus: null,
    };
    const resolver: HostResolver = async () => {
      calls += 1;
      // The first answer is safe (TEST-NET-1); a second lookup, if one
      // happened, would point the socket at the local test server.
      return calls === 1
        ? [{ address: "192.0.2.1", family: 4 }]
        : [{ address: "127.0.0.1", family: 4 }];
    };

    await withServer(
      (request, response) => {
        reached += 1;
        request.resume();
        response.writeHead(200).end("ok");
      },
      async (url) => {
        state.endpoint.url = url;
        const { prisma } = fakePrisma(state);
        const service = createService(prisma, resolver, 400);
        expect(await service.drain(1)).toBe(0);
      },
    );

    expect(reached).toBe(0);
    expect(calls).toBe(1);
    expect(state.status).toBe("PENDING");
    expect(state.lastError).toBeTruthy();
    expect(state.lastError).not.toContain("192.0.2.1");
    expect(state.lastError).not.toContain("127.0.0.1");
  });
});

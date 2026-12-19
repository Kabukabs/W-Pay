import "reflect-metadata";
import { Controller, Get, Module, Req, type INestApplication } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { resolveTrustProxy } from "@wpay/config";
import type { Request } from "express";
import { describe, expect, it } from "vitest";
import { loadConfig } from "./config";
import { applyTrustProxy } from "./trust-proxy";

const base = {
  DATABASE_URL: "postgresql://wpay:secret@db:5432/wpay",
  JWT_SECRET: "test-secret-that-is-long-enough-for-validation",
  REDIS_URL: "rediss://redis.internal:6379",
  API_PUBLIC_URL: "https://api.wpay.test",
  WEB_PUBLIC_URL: "https://wpay.test",
  STELLAR_NETWORK: "testnet",
  WEBHOOK_SECRET_ENCRYPTION_KEY: "a".repeat(64),
  AUTH_EMAIL_API_KEY: "re_test_email_provider_key",
  AUTH_EMAIL_FROM: "auth@wpay.test",
};

@Controller()
class IpController {
  @Get()
  ip(@Req() request: Request): { ip: string } {
    return { ip: request.ip ?? "" };
  }
}

@Module({ controllers: [IpController] })
class TrustProxyTestModule {}

interface BootResult {
  app: INestApplication;
  trustProxy: unknown;
  ipFromHeader: string;
}

async function bootWithEnv(env: NodeJS.ProcessEnv): Promise<BootResult> {
  const config = loadConfig(env);
  const app = await NestFactory.create(TrustProxyTestModule, { logger: false });
  applyTrustProxy(app, config.env);
  await app.listen(0, "127.0.0.1");
  try {
    const url = await app.getUrl();
    const response = await fetch(url, {
      headers: { "x-forwarded-for": "203.0.113.7" },
    });
    const body = (await response.json()) as { ip: string };
    const express = app.getHttpAdapter().getInstance() as { get: (key: string) => unknown };
    return { app, trustProxy: express.get("trust proxy"), ipFromHeader: body.ip };
  } catch (error) {
    await app.close();
    throw error;
  }
}

describe("TRUST_PROXY resolution", () => {
  it("preserves an explicit 0 in production", () => {
    const config = loadConfig({ ...base, NODE_ENV: "production", TRUST_PROXY: "0" });
    expect(config.env.TRUST_PROXY).toBe(0);
    expect(resolveTrustProxy(config.env)).toBe(0);
  });

  it("defaults production to 1 when the variable is unset", () => {
    const config = loadConfig({ ...base, NODE_ENV: "production" });
    expect(config.env.TRUST_PROXY).toBeUndefined();
    expect(resolveTrustProxy(config.env)).toBe(1);
  });

  it("defaults development to 0 when unset and honors explicit values", () => {
    const development = { ...base, NODE_ENV: "development", REDIS_URL: undefined };
    const unset = loadConfig(development);
    expect(resolveTrustProxy(unset.env)).toBe(0);

    const zero = loadConfig({ ...development, TRUST_PROXY: "0" });
    expect(resolveTrustProxy(zero.env)).toBe(0);

    const hops = loadConfig({ ...development, TRUST_PROXY: "2" });
    expect(resolveTrustProxy(hops.env)).toBe(2);
  });
});

describe("Express trust proxy setting", () => {
  it("does not trust X-Forwarded-For when production sets TRUST_PROXY=0", async () => {
    const { app, trustProxy, ipFromHeader } = await bootWithEnv({
      ...base,
      NODE_ENV: "production",
      TRUST_PROXY: "0",
    });
    await app.close();
    expect(trustProxy).toBeFalsy();
    expect(ipFromHeader).not.toBe("203.0.113.7");
    expect(ipFromHeader).toContain("127.0.0.1");
  });

  it("uses the production default of one hop when TRUST_PROXY is unset", async () => {
    const { app, trustProxy, ipFromHeader } = await bootWithEnv({
      ...base,
      NODE_ENV: "production",
    });
    await app.close();
    expect(trustProxy).toBe(1);
    expect(ipFromHeader).toBe("203.0.113.7");
  });

  it("does not trust forwarding headers in development when unset", async () => {
    const { app, trustProxy, ipFromHeader } = await bootWithEnv({
      ...base,
      NODE_ENV: "development",
      REDIS_URL: undefined,
    });
    await app.close();
    expect(trustProxy).toBeFalsy();
    expect(ipFromHeader).not.toBe("203.0.113.7");
  });
});

import { describe, expect, it, vi } from "vitest";
import { ExecutionContext, ForbiddenException } from "@nestjs/common";
import { JwtService } from "@nestjs/jwt";
import { Reflector } from "@nestjs/core";
import type { AppConfig } from "./config";
import {
  AuthGuard,
  hasApiKeyScope,
  requiredScopesForRequest,
} from "./common";
import { CreateApiKeySchema } from "@wpay/types";

const secret = "test-secret-that-is-long-enough-for-validation";

function context(options: {
  authorization?: string;
  apiKey?: string;
  path?: string;
  method?: string;
}): ExecutionContext {
  const headers = new Map<string, string>();
  if (options.authorization) headers.set("authorization", options.authorization);
  if (options.apiKey) headers.set("x-api-key", options.apiKey);
  const request = {
    method: options.method ?? "GET",
    path: options.path ?? "/v1/payments",
    baseUrl: "",
    url: options.path ?? "/v1/payments",
    route: undefined,
    header(name: string) {
      return headers.get(name.toLowerCase());
    },
  };
  return {
    getHandler: () => ({}),
    getClass: () => ({}),
    switchToHttp: () => ({ getRequest: () => request }),
  } as unknown as ExecutionContext;
}

function guard(record: Record<string, unknown> = {}) {
  const reflector = {
    getAllAndOverride: vi.fn((key: string) =>
      key === "wpay:isPublic" ? false : undefined,
    ),
  } as unknown as Reflector;
  const prisma = {
    user: { findUnique: vi.fn().mockResolvedValue({ tokenVersion: 0 }) },
    apiKey: {
      findFirst: vi.fn().mockResolvedValue({
        id: "key_1",
        prefix: "wpay_abc1234",
        revokedAt: null,
        merchantId: "m_1",
        scopes: ["payments:read"],
        user: {
          id: "u_1",
          email: "owner@example.test",
          role: "USER",
          stellarAddress: null,
        },
        ...record,
      }),
      update: vi.fn().mockResolvedValue({}),
    },
  };
  const jwt = new JwtService({ secret, signOptions: { algorithm: "HS256" } });
  return new AuthGuard(reflector, jwt, prisma as never, {
    adminAddresses: [],
  } as unknown as AppConfig);
}

describe("API key scope policy", () => {
  it("maps resource routes to read/write scopes by method", () => {
    expect(requiredScopesForRequest("/v1/payments", "GET")).toEqual(["payments:read"]);
    expect(requiredScopesForRequest("/v1/payments", "POST")).toEqual(["payments:write"]);
    expect(requiredScopesForRequest("/v1/admin/indexer/replay", "POST")).toEqual([
      "admin:write",
    ]);
    expect(requiredScopesForRequest("/v1/admin/audit-logs", "GET")).toEqual([
      "admin:read",
    ]);
    expect(requiredScopesForRequest("/v1/auth/me", "GET")).toEqual(["profile:read"]);
  });

  it("matches exact and resource-wildcard grants only", () => {
    expect(hasApiKeyScope(["payments:read"], "payments:read")).toBe(true);
    expect(hasApiKeyScope(["payments:*"], "payments:write")).toBe(true);
    expect(hasApiKeyScope(["*"], "admin:write")).toBe(true);
    expect(hasApiKeyScope(["payments:read"], "payments:write")).toBe(false);
    expect(hasApiKeyScope([], "payments:read")).toBe(false);
  });

  it("allows a scoped key on an in-scope read and denies out-of-scope writes", async () => {
    await expect(
      guard().canActivate(context({ apiKey: "wpay_secret", path: "/v1/payments", method: "GET" })),
    ).resolves.toBe(true);

    const error = await guard()
      .canActivate(context({ apiKey: "wpay_secret", path: "/v1/payments", method: "POST" }))
      .catch((cause) => cause);
    expect(error).toBeInstanceOf(ForbiddenException);
    expect(error.getResponse()).toMatchObject({
      statusCode: 403,
      code: "INSUFFICIENT_SCOPE",
      message: expect.stringContaining("payments:write"),
    });
  });

  it("does not let an admin-owned limited key perform admin writes", async () => {
    const limitedAdminKey = guard({
      scopes: ["payments:read"],
      user: {
        id: "u_admin",
        email: "admin@example.test",
        role: "ADMIN",
        stellarAddress: null,
      },
    });
    await expect(
      limitedAdminKey.canActivate(
        context({ apiKey: "wpay_secret", path: "/v1/admin/pause", method: "POST" }),
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it("keeps JWT users exempt from API key scope checks", async () => {
    const token = new JwtService({ secret }).sign(
      { sub: "u_1", email: "a@b.c", role: "USER", address: null },
      { algorithm: "HS256", expiresIn: 60 },
    );
    await expect(
      guard().canActivate(
        context({
          authorization: `Bearer ${token}`,
          path: "/v1/admin/pause",
          method: "POST",
        }),
      ),
    ).resolves.toBe(true);
  });

  it("exposes scopes on the authenticated principal", async () => {
    const requestHolder: { user?: Record<string, unknown> } = {};
    const ctx = context({ apiKey: "wpay_secret", path: "/v1/payments" });
    const original = ctx.switchToHttp.bind(ctx);
    (ctx as unknown as { switchToHttp: () => unknown }).switchToHttp = () => ({
      getRequest: () => {
        const request = original().getRequest();
        return Object.assign(request, requestHolder);
      },
    });
    await guard().canActivate(ctx);
    expect((ctx.switchToHttp().getRequest() as { user?: { scopes?: string[] } }).user?.scopes).toEqual([
      "payments:read",
    ]);
  });

  it("rejects unknown scopes at key creation time", () => {
    expect(CreateApiKeySchema.safeParse({ name: "CI", scopes: ["payments:read"] }).success).toBe(
      true,
    );
    expect(CreateApiKeySchema.safeParse({ name: "CI", scopes: ["*"] }).success).toBe(false);
    expect(CreateApiKeySchema.safeParse({ name: "CI", scopes: ["root:all"] }).success).toBe(false);
    expect(CreateApiKeySchema.safeParse({ name: "CI", scopes: [] }).success).toBe(false);
  });
});

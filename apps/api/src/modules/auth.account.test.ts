import {
  ForbiddenException,
  UnauthorizedException,
} from "@nestjs/common";
import { Keypair } from "@stellar/stellar-sdk";
import { JwtService } from "@nestjs/jwt";
import bcrypt from "bcryptjs";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { Prisma } from "@wpay/database";
import { AuthController, AuthService, CSRF_COOKIE, REFRESH_COOKIE } from "./auth";
import type { AppConfig } from "../config";
import type { PrismaService } from "../prisma.service";
import type { AuditService } from "../audit.service";
import type { AccountEmailService } from "../account-email.service";
import type { Request, Response } from "express";

const CSRF_VALID = "a".repeat(43);
let PASSWORD_HASH = "";

beforeAll(async () => {
  PASSWORD_HASH = await bcrypt.hash("correct-password", 4);
});

function makeConfig(envOverrides: Record<string, unknown> = {}) {
  const adminAddresses = (envOverrides.ADMIN_ADDRESSES as string[] | undefined) ?? [];
  return {
    adminAddresses,
    env: {
      NODE_ENV: "test",
      JWT_EXPIRES_IN: "900",
      JWT_REFRESH_TTL_DAYS: 30,
      EMAIL_VERIFICATION_REQUIRED: false,
      PASSWORD_RESET_TOKEN_TTL_MINUTES: 30,
      EMAIL_VERIFICATION_TOKEN_TTL_HOURS: 24,
      LOGIN_MAX_ATTEMPTS: 5,
      LOGIN_LOCKOUT_MINUTES: 15,
      API_PUBLIC_URL: "https://api.wpay.test",
      ADMIN_ADDRESSES: [],
      ...envOverrides,
    },
    cookies: {
      secure: true,
      sameSite: "lax",
      domain: "example.test",
    },
  } as unknown as AppConfig;
}

function matches(row: Record<string, unknown>, where: Record<string, unknown>): boolean {
  return Object.entries(where).every(([key, value]) => {
    if (value === undefined) return true;
    if (value === null) return row[key] === null || row[key] === undefined;
    if (typeof value === "object" && value !== null && !(value instanceof Date)) {
      const range = value as { gt?: Date; lte?: Date };
      if (range.gt !== undefined) return (row[key] as Date) > range.gt;
      if (range.lte !== undefined) return (row[key] as Date) <= range.lte;
    }
    return row[key] === value;
  });
}

function createPrisma() {
  let nextId = 1;
  const state = {
    users: [] as Record<string, unknown>[],
    refreshTokens: [] as Record<string, unknown>[],
    accountTokens: [] as Record<string, unknown>[],
    walletNonces: [] as Record<string, unknown>[],
  };

  const prisma: Record<string, unknown> = {
    user: {
      findUnique: vi.fn(async ({ where }: { where: Record<string, unknown> }) => {
        return (
          state.users.find((user) =>
            Object.entries(where).every(([key, value]) => user[key] === value),
          ) ?? null
        );
      }),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        const row = {
          id: `u_${nextId++}`,
          emailVerifiedAt: null,
          stellarAddress: null,
          displayName: null,
          ...data,
        };
        state.users.push(row);
        return row;
      }),
      update: vi.fn(async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
        const row = state.users.find((user) => user.id === where.id);
        if (!row) throw new Error("user not found");
        Object.assign(row, data);
        return row;
      }),
    },
    refreshToken: {
      findUnique: vi.fn(async ({ where, include }: { where: Record<string, unknown>; include?: { user?: boolean } }) => {
        const row = state.refreshTokens.find((token) => token.tokenHash === where.tokenHash);
        if (!row) return null;
        return include?.user
          ? { ...row, user: state.users.find((user) => user.id === row.userId) }
          : { ...row };
      }),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        const row = {
          id: `rt_${nextId++}`,
          revokedAt: null,
          rotatedAt: null,
          replacedByHash: null,
          ...data,
        };
        state.refreshTokens.push(row);
        return row;
      }),
      updateMany: vi.fn(async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
        let count = 0;
        for (const row of state.refreshTokens) {
          if (matches(row, where)) {
            Object.assign(row, data);
            count += 1;
          }
        }
        return { count };
      }),
    },
    accountToken: {
      findUnique: vi.fn(async ({ where, include }: { where: Record<string, unknown>; include?: { user?: boolean } }) => {
        const row = state.accountTokens.find((token) => token.tokenHash === where.tokenHash);
        if (!row) return null;
        return include?.user
          ? { ...row, user: state.users.find((user) => user.id === row.userId) }
          : { ...row };
      }),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        const row = { id: `at_${nextId++}`, consumedAt: null, ...data };
        state.accountTokens.push(row);
        return row;
      }),
      updateMany: vi.fn(async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
        let count = 0;
        for (const row of state.accountTokens) {
          if (matches(row, where)) {
            Object.assign(row, data);
            count += 1;
          }
        }
        return { count };
      }),
    },
    walletNonce: {
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        const row = {
          id: `wn_${nextId++}`,
          createdAt: new Date(),
          usedAt: null,
          ...data,
        };
        state.walletNonces.push(row);
        return row;
      }),
      findUnique: vi.fn(async ({ where }: { where: Record<string, unknown> }) => {
        return state.walletNonces.find((nonce) => nonce.nonce === where.nonce) ?? null;
      }),
      update: vi.fn(async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
        const row = state.walletNonces.find((nonce) => nonce.id === where.id);
        if (!row) throw new Error("nonce not found");
        Object.assign(row, data);
        return row;
      }),
      updateMany: vi.fn(
        async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
          let count = 0;
          for (const row of state.walletNonces) {
            if (matches(row, where)) {
              Object.assign(row, data);
              count += 1;
            }
          }
          return { count };
        },
      ),
    },
    $executeRaw: vi.fn(async () => 1),
    $transaction: vi.fn(async (callback: (tx: unknown) => Promise<unknown>) => callback(prisma)),
  };
  return { prisma: prisma as unknown as PrismaService & Record<string, any>, state };
}

function setup(envOverrides: Record<string, unknown> = {}) {
  const config = makeConfig(envOverrides);
  const { prisma, state } = createPrisma();
  const jwt = { signAsync: vi.fn(async (payload: { sub: string }, opts: { expiresIn: number }) => `jwt-${payload.sub}-${opts.expiresIn}`) };
  const audit = { record: vi.fn(async () => undefined) };
  const email = {
    sendVerification: vi.fn(async () => undefined),
    sendPasswordReset: vi.fn(async () => undefined),
  };
  const service = new AuthService(
    prisma,
    jwt as unknown as JwtService,
    config,
    audit as unknown as AuditService,
    email as unknown as AccountEmailService,
  );
  return { service, prisma, state, audit, email, jwt, config };
}

async function addUser(
  prisma: PrismaService & Record<string, any>,
  overrides: Record<string, unknown> = {},
) {
  return prisma.user.create({
    data: {
      email: "owner@example.com",
      passwordHash: PASSWORD_HASH,
      displayName: "Owner",
      role: "USER",
      ...overrides,
    },
  });
}

const ISSUED = {
  accessToken: "access-token",
  expiresIn: 900,
  refreshToken: "refresh-token",
  refreshExpiresIn: 30 * 86_400,
  user: {
    id: "u_1",
    email: "owner@example.com",
    role: "USER",
    stellarAddress: null,
    displayName: "Owner",
    emailVerified: true,
  },
};

describe("AuthService account registration and login", () => {
  it("registers accounts, sends verification tokens, and blocks reserved or duplicate emails", async () => {
    const { service, prisma, state, audit, email } = setup();

    await expect(
      service.register({ email: "wallet@wpay.local", password: "long-enough-password" }),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    const issued = await service.register({
      email: "  Owner@Example.com ",
      password: "long-enough-password",
      displayName: "Owner",
    });
    expect(issued.user.email).toBe("owner@example.com");
    expect(issued.refreshToken).toBeTruthy();
    expect(issued.expiresIn).toBe(900);
    expect(email.sendVerification).toHaveBeenCalledOnce();
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ id: expect.any(String) }),
      "auth.register",
      "user",
      expect.any(String),
      undefined,
    );
    expect(state.accountTokens[0]?.type).toBe("EMAIL_VERIFICATION");

    await expect(
      service.register({ email: "owner@example.com", password: "long-enough-password" }),
    ).rejects.toThrow(/already registered/);

    vi.mocked(prisma.user.findUnique).mockResolvedValueOnce(null as never);
    vi.mocked(prisma.user.create).mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError("duplicate", {
        code: "P2002",
        clientVersion: "test",
      }) as never,
    );
    await expect(
      service.register({ email: "race@example.com", password: "long-enough-password" }),
    ).rejects.toThrow(/already registered/);
  });

  it("requires verification before issuing a session and swallows email delivery failures", async () => {
    const { service, audit, email } = setup({ EMAIL_VERIFICATION_REQUIRED: true });
    await expect(
      service.register({ email: "new@example.com", password: "long-enough-password" }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(audit.record).toHaveBeenCalled();

    const failing = setup();
    failing.email.sendVerification.mockRejectedValueOnce(new Error("smtp down"));
    await expect(
      failing.service.register({ email: "new@example.com", password: "long-enough-password" }),
    ).resolves.toBeTruthy();
    expect(failing.audit.record).toHaveBeenCalledWith(
      expect.anything(),
      "auth.email_verification.delivery_failed",
      "user",
      expect.any(String),
      undefined,
    );

    const failing2 = setup();
    failing2.email.sendVerification.mockRejectedValueOnce("offline");
    await expect(
      failing2.service.register({ email: "new2@example.com", password: "long-enough-password" }),
    ).resolves.toBeTruthy();
    expect(email.sendVerification).toHaveBeenCalled();
  });

  it("handles login failures, locks, unverified accounts, and wallet accounts", async () => {
    const { service, prisma, audit } = setup({ LOGIN_MAX_ATTEMPTS: 1 });
    await addUser(prisma, { email: "locked@example.com" });
    await expect(
      service.login({ email: "locked@example.com", password: "wrong-password" }),
    ).rejects.toThrow(/invalid email or password/);
    await expect(
      service.login({ email: "locked@example.com", password: "wrong-password" }),
    ).rejects.toMatchObject({ status: 429 });
    expect(audit.record).toHaveBeenCalledWith(
      null,
      "auth.login.locked",
      "user",
      null,
      expect.objectContaining({ retryAfter: expect.any(Number) }),
    );

    const verified = setup({ EMAIL_VERIFICATION_REQUIRED: true });
    await addUser(verified.prisma, { email: "unverified@example.com", emailVerifiedAt: null });
    await expect(
      verified.service.login({ email: "unverified@example.com", password: "correct-password" }),
    ).rejects.toThrow(/email verification is required/);

    await addUser(verified.prisma, {
      email: "wallet_abc@wpay.local",
      emailVerifiedAt: null,
    });
    await expect(
      verified.service.login({ email: "wallet_abc@wpay.local", password: "correct-password" }),
    ).resolves.toMatchObject({ accessToken: expect.any(String) });

    const normal = setup();
    await addUser(normal.prisma, { email: "ok@example.com", emailVerifiedAt: new Date() });
    await expect(
      normal.service.login({ email: "ok@example.com", password: "correct-password" }),
    ).resolves.toMatchObject({ refreshToken: expect.any(String) });
    expect(normal.audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ id: expect.any(String) }),
      "auth.login.success",
      "user",
      expect.any(String),
      undefined,
    );
  });
});

describe("AuthService account token and password flows", () => {
  it("handles password reset and email verification requests with rate limits", async () => {
    const { service, prisma, audit, email } = setup({ LOGIN_MAX_ATTEMPTS: 1 });
    await addUser(prisma, { email: "owner@example.com" });

    await expect(service.requestPasswordReset({ email: "owner@example.com" })).resolves.toEqual({
      accepted: true,
    });
    expect(email.sendPasswordReset).toHaveBeenCalledOnce();
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ id: expect.any(String) }),
      "auth.password_reset.requested",
      "user",
      expect.any(String),
      undefined,
    );
    await expect(service.requestPasswordReset({ email: "owner@example.com" })).rejects.toMatchObject(
      { status: 429 },
    );

    const limiter = setup({ LOGIN_MAX_ATTEMPTS: 1 });
    await limiter.service.requestPasswordReset({ email: "missing@example.com" });
    await expect(
      limiter.service.requestPasswordReset({ email: "missing@example.com" }),
    ).rejects.toMatchObject({ status: 429 });
    await limiter.service.requestEmailVerification({ email: "missing@example.com" });

    const wallet = setup();
    await addUser(wallet.prisma, { email: "wallet_x@wpay.local" });
    await wallet.service.requestPasswordReset({ email: "wallet_x@wpay.local" });
    expect(wallet.email.sendPasswordReset).not.toHaveBeenCalled();

    const verified = setup();
    await addUser(verified.prisma, { email: "verified@example.com", emailVerifiedAt: new Date() });
    await verified.service.requestEmailVerification({ email: "verified@example.com" });
    expect(verified.email.sendVerification).not.toHaveBeenCalled();

    const failing = setup();
    await addUser(failing.prisma, { email: "fail@example.com" });
    failing.email.sendPasswordReset.mockRejectedValueOnce(new Error("smtp down"));
    await expect(
      failing.service.requestPasswordReset({ email: "fail@example.com" }),
    ).resolves.toEqual({ accepted: true });
    expect(failing.audit.record).toHaveBeenCalledWith(
      expect.anything(),
      "auth.password_reset.delivery_failed",
      "user",
      expect.any(String),
      undefined,
    );
  });

  it("verifies emails once and rejects invalid, wrong-type, expired, and raced tokens", async () => {
    const { service, prisma, state, audit, email } = setup();
    const user = await addUser(prisma, { email: "verify@example.com", emailVerifiedAt: null });
    await service.requestEmailVerification({ email: "verify@example.com" });
    const token = email.sendVerification.mock.calls[0]?.[1] as string;

    await expect(service.verifyEmail(token)).resolves.toEqual({ verified: true });
    expect(state.users.find((row) => row.id === user.id)?.emailVerifiedAt).toBeInstanceOf(Date);
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ id: user.id }),
      "auth.email.verified",
      "user",
      user.id,
      undefined,
    );
    await expect(service.verifyEmail(token)).rejects.toBeInstanceOf(UnauthorizedException);
    await expect(service.verifyEmail("unknown-token")).rejects.toThrow(
      /invalid or expired account token/,
    );

    await service.requestPasswordReset({ email: "verify@example.com" });
    const resetToken = email.sendPasswordReset.mock.calls[0]?.[1] as string;
    await expect(service.verifyEmail(resetToken)).rejects.toBeInstanceOf(UnauthorizedException);

    state.users[0]!.emailVerifiedAt = null;
    email.sendVerification.mockClear();
    await service.requestEmailVerification({ email: "verify@example.com" });
    const expiredToken = email.sendVerification.mock.calls[0]?.[1] as string;
    const expiredRecord = state.accountTokens[state.accountTokens.length - 1]!;
    expiredRecord.expiresAt = new Date(Date.now() - 1_000);
    await expect(service.verifyEmail(expiredToken)).rejects.toBeInstanceOf(UnauthorizedException);

    await service.requestEmailVerification({ email: "verify@example.com" });
    const racedToken = email.sendVerification.mock.calls[1]?.[1] as string;
    vi.mocked(prisma.accountToken.updateMany).mockResolvedValueOnce({ count: 0 } as never);
    await expect(service.verifyEmail(racedToken)).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it("resets passwords, revokes sessions, and rejects invalid reset tokens", async () => {
    const { service, prisma, state, audit, email } = setup();
    const user = await addUser(prisma, { email: "reset@example.com" });
    await service.login({ email: "reset@example.com", password: "correct-password" });
    await service.requestPasswordReset({ email: "reset@example.com" });
    const token = email.sendPasswordReset.mock.calls[0]?.[1] as string;

    await expect(
      service.resetPassword({ token, newPassword: "brand-new-password" }),
    ).resolves.toEqual({ changed: true });
    expect(await bcrypt.compare("brand-new-password", String(state.users[0]?.passwordHash))).toBe(
      true,
    );
    expect(
      state.refreshTokens.filter((row) => row.userId === user.id && row.revokedAt !== null),
    ).toHaveLength(1);
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ id: user.id }),
      "auth.password_reset.completed",
      "user",
      user.id,
      undefined,
    );
    await expect(
      service.resetPassword({ token, newPassword: "another-password" }),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    await service.requestEmailVerification({ email: "reset@example.com" });
    const verificationToken = email.sendVerification.mock.calls[0]?.[1] as string;
    await expect(
      service.resetPassword({ token: verificationToken, newPassword: "another-password" }),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    await service.requestPasswordReset({ email: "reset@example.com" });
    const expiredToken = email.sendPasswordReset.mock.calls[1]?.[1] as string;
    state.accountTokens[state.accountTokens.length - 1]!.expiresAt = new Date(Date.now() - 1_000);
    await expect(
      service.resetPassword({ token: expiredToken, newPassword: "another-password" }),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    await service.requestPasswordReset({ email: "reset@example.com" });
    const racedToken = email.sendPasswordReset.mock.calls[2]?.[1] as string;
    vi.mocked(prisma.accountToken.updateMany).mockResolvedValueOnce({ count: 0 } as never);
    await expect(
      service.resetPassword({ token: racedToken, newPassword: "another-password" }),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it("changes passwords only with the current password and for email accounts", async () => {
    const { service, prisma, state, audit } = setup();
    await expect(
      service.changePassword("missing", {
        currentPassword: "correct-password",
        newPassword: "new-password-123",
      }),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    const wallet = await addUser(prisma, { email: "wallet_c@wpay.local" });
    await expect(
      service.changePassword(String(wallet.id), {
        currentPassword: "correct-password",
        newPassword: "new-password-123",
      }),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    const user = await addUser(prisma, { email: "change@example.com" });
    await service.login({ email: "change@example.com", password: "correct-password" });
    await expect(
      service.changePassword(String(user.id), {
        currentPassword: "wrong-password",
        newPassword: "new-password-123",
      }),
    ).rejects.toThrow(/current password is incorrect/);
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ id: user.id }),
      "auth.password_change.failure",
      "user",
      user.id,
      { reason: "bad_password" },
    );

    await expect(
      service.changePassword(String(user.id), {
        currentPassword: "correct-password",
        newPassword: "new-password-123",
      }),
    ).resolves.toEqual({ changed: true });
    expect(await bcrypt.compare("new-password-123", String(state.users[1]?.passwordHash))).toBe(
      true,
    );
    expect(
      state.refreshTokens.filter((row) => row.userId === user.id && row.revokedAt !== null),
    ).toHaveLength(1);
  });
});

describe("AuthService refresh, logout, and wallet authentication", () => {
  it("rotates refresh tokens and distinguishes duplicates, reuse, and expiry", async () => {
    const { service, prisma, state, audit } = setup();
    await expect(service.refresh("missing")).rejects.toThrow(/invalid refresh token/);

    await addUser(prisma, { email: "refresh@example.com", emailVerifiedAt: new Date() });
    const login = await service.login({
      email: "refresh@example.com",
      password: "correct-password",
    });
    const rotated = await service.refresh(login.refreshToken);
    expect(rotated.refreshToken).not.toBe(login.refreshToken);
    expect(rotated.refreshExpiresIn).toBe(30 * 86_400);

    await expect(service.refresh(login.refreshToken)).rejects.toThrow(/already rotated/);

    const successor = state.refreshTokens[1];
    expect(successor).toBeDefined();
    expect(successor?.familyId).toBe(state.refreshTokens[0]?.familyId);
    const original = state.refreshTokens[0]!;
    original.rotatedAt = new Date(Date.now() - 60_000);
    const familyId = original.familyId;
    await expect(service.refresh(login.refreshToken)).rejects.toThrow(/reuse detected/);
    expect(
      state.refreshTokens
        .filter((row) => row.familyId === familyId)
        .every((row) => row.revokedAt !== null),
    ).toBe(true);
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ id: expect.any(String) }),
      "auth.refresh.reuse_detected",
      "user",
      expect.any(String),
      undefined,
    );

    const expiredFlow = setup();
    await addUser(expiredFlow.prisma, {
      email: "expired@example.com",
      emailVerifiedAt: new Date(),
    });
    const login2 = await expiredFlow.service.login({
      email: "expired@example.com",
      password: "correct-password",
    });
    const tokenRow = expiredFlow.state.refreshTokens[0]!;
    tokenRow.expiresAt = new Date(Date.now() - 1_000);
    await expect(expiredFlow.service.refresh(login2.refreshToken)).rejects.toThrow(
      /refresh token expired/,
    );

    const race = setup();
    await addUser(race.prisma, { email: "race@example.com", emailVerifiedAt: new Date() });
    const login3 = await race.service.login({
      email: "race@example.com",
      password: "correct-password",
    });
    vi.mocked(race.prisma.refreshToken.updateMany).mockResolvedValueOnce({ count: 0 } as never);
    await expect(race.service.refresh(login3.refreshToken)).rejects.toThrow(/already rotated/);

    const missingDuringTx = setup();
    await addUser(missingDuringTx.prisma, {
      email: "vanish@example.com",
      emailVerifiedAt: new Date(),
    });
    const initial = {
      id: "rt_initial",
      tokenHash: "unused",
      familyId: "fam_1",
      userId: missingDuringTx.state.users[0]!.id,
      revokedAt: null,
      replacedByHash: null,
      expiresAt: new Date(Date.now() + 60_000),
      user: missingDuringTx.state.users[0],
    };
    vi.mocked(missingDuringTx.prisma.refreshToken.findUnique).mockResolvedValueOnce(initial as never);
    await expect(missingDuringTx.service.refresh("vanished")).rejects.toThrow(
      /reuse detected/,
    );
  });

  it("rejects refresh for unverified email accounts but allows wallet accounts", async () => {
    const unverified = setup({ EMAIL_VERIFICATION_REQUIRED: true });
    const user = await addUser(unverified.prisma, {
      email: "unverified@example.com",
      emailVerifiedAt: null,
    });
    const token = "refresh-token";
    const hash = (await import("node:crypto"))
      .createHash("sha256")
      .update(token)
      .digest("hex");
    unverified.state.refreshTokens.push({
      id: "rt_1",
      tokenHash: hash,
      familyId: "fam",
      userId: user.id,
      revokedAt: null,
      expiresAt: new Date(Date.now() + 60_000),
    });
    await expect(unverified.service.refresh(token)).rejects.toThrow(
      /email verification is required/,
    );

    const wallet = setup({ EMAIL_VERIFICATION_REQUIRED: true });
    const walletUser = await addUser(wallet.prisma, {
      email: "wallet_r@wpay.local",
      emailVerifiedAt: null,
    });
    wallet.state.refreshTokens.push({
      id: "rt_w",
      tokenHash: hash,
      familyId: "fam_w",
      userId: walletUser.id,
      revokedAt: null,
      replacedByHash: null,
      expiresAt: new Date(Date.now() + 60_000),
    });
    await expect(wallet.service.refresh(token)).resolves.toMatchObject({
      accessToken: expect.any(String),
    });
  });

  it("logs out current sessions and revokes all sessions", async () => {
    const { service, prisma, state, audit } = setup();
    await addUser(prisma, { email: "logout@example.com", emailVerifiedAt: new Date() });
    const login = await service.login({
      email: "logout@example.com",
      password: "correct-password",
    });
    await expect(service.logout(undefined)).resolves.toEqual({ revoked: true });
    expect(audit.record).not.toHaveBeenCalledWith(
      expect.anything(),
      "auth.logout",
      "user",
      expect.anything(),
      undefined,
    );
    await service.logout("unknown-token");
    await service.logout(login.refreshToken);
    expect(audit.record).toHaveBeenCalledWith(
      { id: state.users[0]!.id, stellarAddress: null },
      "auth.logout",
      "user",
      state.users[0]!.id,
      undefined,
    );
    await service.logout(login.refreshToken);

    await service.login({ email: "logout@example.com", password: "correct-password" });
    const userId = String(state.users[0]!.id);
    await expect(service.logoutAll(userId)).resolves.toEqual({ revoked: true });
    expect(
      state.refreshTokens.filter((row) => row.userId === userId).every((row) => row.revokedAt),
    ).toBe(true);
    expect(audit.record).toHaveBeenCalledWith(
      { id: userId, stellarAddress: null },
      "auth.logout_all",
      "user",
      userId,
      undefined,
    );

    const revokeFamily = (
      service as unknown as { revokeFamily: (familyId: string) => Promise<void> }
    ).revokeFamily.bind(service);
    await revokeFamily("some-family");
  });

  it("authenticates wallet signatures and promotes configured admin addresses", async () => {
    const { service, prisma, audit } = setup();
    const keypair = Keypair.random();
    const address = keypair.publicKey();

    await expect(
      service.verifyWallet({ address, nonce: "missing", signature: "bad" }),
    ).rejects.toThrow(/unknown wallet challenge/);

    const challenge = await service.challenge(address);
    expect(challenge.nonce).toBeTruthy();
    await expect(
      service.verifyWallet({ address: Keypair.random().publicKey(), nonce: challenge.nonce, signature: "bad" }),
    ).rejects.toThrow(/unknown wallet challenge/);
    await expect(
      service.verifyWallet({ address, nonce: challenge.nonce, signature: "invalid" }),
    ).rejects.toThrow(/invalid wallet signature/);

    const signature = keypair.sign(Buffer.from(challenge.message, "utf8")).toString("base64");
    const issued = await service.verifyWallet({ address, nonce: challenge.nonce, signature });
    expect(issued.user.stellarAddress).toBe(address);
    expect(issued.user.email).toBe(`wallet_${address.slice(0, 16)}@wpay.local`);
    await expect(
      service.verifyWallet({ address, nonce: challenge.nonce, signature }),
    ).rejects.toThrow(/challenge already used/);

    const fresh = await service.challenge(address);
    const expiredNonce = await service.challenge(address);
    const expiredRecord = (
      await prisma.walletNonce.findUnique({ where: { nonce: expiredNonce.nonce } })
    ) as { id: string };
    await prisma.walletNonce.update({
      where: { id: expiredRecord.id },
      data: { expiresAt: new Date(Date.now() - 1_000) },
    });
    const freshSig = keypair.sign(Buffer.from(fresh.message, "utf8")).toString("base64");
    await expect(
      service.verifyWallet({ address, nonce: expiredNonce.nonce, signature: freshSig }),
    ).rejects.toThrow(/challenge expired/);

    await expect(
      service.verifyWallet({ address, nonce: fresh.nonce, signature: freshSig }),
    ).resolves.toMatchObject({ accessToken: expect.any(String) });

    const admin = setup({ ADMIN_ADDRESSES: [address] });
    const adminKeypair = Keypair.random();
    const adminAddress = adminKeypair.publicKey();
    const adminSetup = setup({ ADMIN_ADDRESSES: [adminAddress] });
    await addUser(adminSetup.prisma, {
      email: "wallet_admin@wpay.local",
      stellarAddress: adminAddress,
      role: "USER",
    });
    const adminChallenge = await adminSetup.service.challenge(adminAddress);
    const adminSig = adminKeypair.sign(
      Buffer.from(adminChallenge.message, "utf8"),
    ).toString("base64");
    await expect(
      adminSetup.service.verifyWallet({
        address: adminAddress,
        nonce: adminChallenge.nonce,
        signature: adminSig,
      }),
    ).resolves.toMatchObject({ user: { role: "ADMIN" } });
    expect(adminSetup.audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ id: expect.any(String), stellarAddress: adminAddress }),
      "auth.admin_promoted",
      "user",
      expect.any(String),
      { source: "ADMIN_ADDRESSES" },
    );
    expect((await admin.service.challenge(address)).nonce).toBeTruthy();

    const concurrent = setup();
    const cp = Keypair.random();
    const cpAddress = cp.publicKey();
    const existing = await addUser(concurrent.prisma, {
      email: "wallet_existing@wpay.local",
      stellarAddress: cpAddress,
    });
    const cpChallenge = await concurrent.service.challenge(cpAddress);
    const cpSig = cp.sign(Buffer.from(cpChallenge.message, "utf8")).toString("base64");
    vi.mocked(concurrent.prisma.user.findUnique).mockResolvedValueOnce(null as never);
    vi.mocked(concurrent.prisma.user.create).mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError("duplicate", {
        code: "P2002",
        clientVersion: "test",
      }) as never,
    );
    await expect(
      concurrent.service.verifyWallet({ address: cpAddress, nonce: cpChallenge.nonce, signature: cpSig }),
    ).resolves.toMatchObject({ user: { id: existing.id } });

    const missingConcurrent = setup();
    const mc = Keypair.random();
    const mcAddress = mc.publicKey();
    const mcChallenge = await missingConcurrent.service.challenge(mcAddress);
    const mcSig = mc.sign(Buffer.from(mcChallenge.message, "utf8")).toString("base64");
    vi.mocked(missingConcurrent.prisma.user.findUnique).mockResolvedValueOnce(null as never);
    vi.mocked(missingConcurrent.prisma.user.create).mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError("duplicate", {
        code: "P2002",
        clientVersion: "test",
      }) as never,
    );
    await expect(
      missingConcurrent.service.verifyWallet({
        address: mcAddress,
        nonce: mcChallenge.nonce,
        signature: mcSig,
      }),
    ).rejects.toThrow(/wallet identity is unavailable/);

    const broken = setup();
    const bk = Keypair.random();
    const bkAddress = bk.publicKey();
    const bkChallenge = await broken.service.challenge(bkAddress);
    const bkSig = bk.sign(Buffer.from(bkChallenge.message, "utf8")).toString("base64");
    vi.mocked(broken.prisma.user.create).mockRejectedValueOnce(new Error("db down"));
    await expect(
      broken.service.verifyWallet({ address: bkAddress, nonce: bkChallenge.nonce, signature: bkSig }),
    ).rejects.toThrow("db down");
    expect(audit.record).toHaveBeenCalled();
    expect(prisma).toBeDefined();
  });

  it("lets only one of two racing verifications consume a challenge", async () => {
    const { service, state } = setup();
    const keypair = Keypair.random();
    const address = keypair.publicKey();
    const challenge = await service.challenge(address);
    const signature = keypair.sign(Buffer.from(challenge.message, "utf8")).toString("base64");
    const input = { address, nonce: challenge.nonce, signature };

    const results = await Promise.allSettled([
      service.verifyWallet(input),
      service.verifyWallet(input),
    ]);

    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    const failed = results.find((result) => result.status === "rejected") as PromiseRejectedResult;
    expect(String(failed.reason)).toMatch(/challenge already used/);
    expect(state.walletNonces[0]?.usedAt).toBeInstanceOf(Date);
  });
});

function fakeRequest(cookie?: string): Request {
  return { headers: cookie ? { cookie } : {} } as unknown as Request;
}

function fakeResponse() {
  const cookies: Array<{ name: string; value: string; options: unknown }> = [];
  const cleared: string[] = [];
  const response = {
    cookie: vi.fn((name: string, value: string, options: unknown) => {
      cookies.push({ name, value, options });
      return response;
    }),
    clearCookie: vi.fn((name: string) => {
      cleared.push(name);
      return response;
    }),
  } as unknown as Response;
  return { response, cookies, cleared };
}

describe("AuthController account routes and CSRF", () => {
  function controller(authOverrides: Record<string, unknown> = {}) {
    const auth = {
      register: vi.fn(async () => ISSUED),
      login: vi.fn(async () => ISSUED),
      requestPasswordReset: vi.fn(async () => ({ accepted: true })),
      resetPassword: vi.fn(async () => ({ changed: true })),
      requestEmailVerification: vi.fn(async () => ({ accepted: true })),
      verifyEmail: vi.fn(async () => ({ verified: true })),
      refresh: vi.fn(async () => ISSUED),
      logout: vi.fn(async () => ({ revoked: true })),
      logoutAll: vi.fn(async () => ({ revoked: true })),
      changePassword: vi.fn(async () => ({ changed: true })),
      challenge: vi.fn(async () => ({ nonce: "n", message: "m", expiresAt: "e" })),
      verifyWallet: vi.fn(async () => ISSUED),
      ...authOverrides,
    };
    const controller = new AuthController(
      auth as never,
      makeConfig({ JWT_REFRESH_TTL_DAYS: 30 }),
    );
    return { controller, auth };
  }

  it("writes and clears session cookies for account endpoints", async () => {
    const { controller: c, auth } = controller();
    const first = fakeResponse();
    const session = await c.register(
      { email: "a@example.com", password: "long-enough-password" },
      first.response,
    );
    expect(session.csrfToken).toHaveLength(43);
    expect(first.cookies.map((cookie) => cookie.name)).toEqual([REFRESH_COOKIE, CSRF_COOKIE]);
    expect(first.cookies[0]?.options).toMatchObject({ httpOnly: true, path: "/v1/auth" });

    const login = fakeResponse();
    await c.login({ email: "a@example.com", password: "long-enough-password" }, login.response);
    expect(auth.login).toHaveBeenCalled();

    await expect(c.requestPasswordReset({ email: "a@example.com" })).resolves.toEqual({
      accepted: true,
    });
    const reset = fakeResponse();
    await expect(
      c.resetPassword({ token: "t".repeat(43), newPassword: "long-enough-password" }, reset.response),
    ).resolves.toEqual({ changed: true });
    expect(reset.cleared).toEqual([REFRESH_COOKIE, CSRF_COOKIE]);

    await expect(c.requestEmailVerification({ email: "a@example.com" })).resolves.toEqual({
      accepted: true,
    });
    await expect(c.verifyEmail({ token: "t".repeat(43) })).resolves.toEqual({ verified: true });

    const logoutAll = fakeResponse();
    const user = { id: "u_1", role: "USER" } as never;
    await expect(c.logoutAll(user, logoutAll.response)).resolves.toEqual({ revoked: true });
    expect(auth.logoutAll).toHaveBeenCalledWith("u_1");
    expect(logoutAll.cleared).toEqual([REFRESH_COOKIE, CSRF_COOKIE]);

    const change = fakeResponse();
    await expect(
      c.changePassword(
        user,
        { currentPassword: "old-password", newPassword: "new-password" },
        change.response,
      ),
    ).resolves.toEqual({ changed: true });
    expect(auth.changePassword).toHaveBeenCalledWith("u_1", {
      currentPassword: "old-password",
      newPassword: "new-password",
    });
    expect(change.cleared).toEqual([REFRESH_COOKIE, CSRF_COOKIE]);

    expect(c.me(user)).toBe(user);
    await expect(c.challenge({ address: Keypair.random().publicKey() })).resolves.toMatchObject({
      nonce: "n",
    });
    const verify = fakeResponse();
    await expect(
      c.verify(
        { address: Keypair.random().publicKey(), nonce: "n", signature: "sig" },
        verify.response,
      ),
    ).resolves.toMatchObject({ csrfToken: expect.any(String) });
  });

  it("issues or reuses CSRF tokens and handles malformed cookies", () => {
    const { controller: c } = controller();
    const existing = fakeResponse();
    expect(
      c.csrf(fakeRequest(`${CSRF_COOKIE}=${CSRF_VALID}`), existing.response),
    ).toEqual({ csrfToken: CSRF_VALID });
    expect(existing.cookies[0]).toMatchObject({ name: CSRF_COOKIE, value: CSRF_VALID });

    const fresh = fakeResponse();
    const generated = c.csrf(fakeRequest(), fresh.response);
    expect(generated.csrfToken).toHaveLength(43);

    const malformed = fakeResponse();
    const decoded = c.csrf(fakeRequest(`${CSRF_COOKIE}=%E0%A4%A`), malformed.response);
    expect(decoded.csrfToken).toHaveLength(43);

    const invalidShape = fakeResponse();
    expect(
      c.csrf(fakeRequest(`${CSRF_COOKIE}=short`), invalidShape.response).csrfToken,
    ).toHaveLength(43);
  });

  it("validates refresh and logout CSRF requirements", async () => {
    const { controller: c, auth } = controller();
    const response = fakeResponse().response;
    await expect(c.refresh(fakeRequest(), CSRF_VALID, response)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    await expect(
      c.refresh(
        fakeRequest(`${REFRESH_COOKIE}=refresh; ${CSRF_COOKIE}=${CSRF_VALID}`),
        undefined,
        response,
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      c.refresh(
        fakeRequest(`${REFRESH_COOKIE}=refresh; ${CSRF_COOKIE}=${CSRF_VALID}`),
        "wrong",
        response,
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);

    const ok = fakeResponse();
    const session = await c.refresh(
      fakeRequest(`${REFRESH_COOKIE}=refresh; ${CSRF_COOKIE}=${CSRF_VALID}`),
      CSRF_VALID,
      ok.response,
    );
    expect(auth.refresh).toHaveBeenCalledWith("refresh");
    expect(session.csrfToken).toBe(CSRF_VALID);
    expect(ok.cookies.map((cookie) => cookie.name)).toEqual([REFRESH_COOKIE, CSRF_COOKIE]);

    const noRefresh = fakeResponse();
    await expect(c.logout(fakeRequest(), undefined, noRefresh.response)).resolves.toEqual({
      revoked: true,
    });
    expect(auth.logout).toHaveBeenCalledWith(undefined);

    await expect(
      c.logout(
        fakeRequest(`${REFRESH_COOKIE}=refresh; ${CSRF_COOKIE}=${CSRF_VALID}`),
        "wrong",
        response,
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
    const logoutOk = fakeResponse();
    await expect(
      c.logout(
        fakeRequest(`${REFRESH_COOKIE}=refresh; ${CSRF_COOKIE}=${CSRF_VALID}`),
        CSRF_VALID,
        logoutOk.response,
      ),
    ).resolves.toEqual({ revoked: true });
    expect(auth.logout).toHaveBeenLastCalledWith("refresh");
    expect(logoutOk.cleared).toEqual([REFRESH_COOKIE, CSRF_COOKIE]);
  });
});

import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { UnauthorizedException } from "@nestjs/common";
import {
  AuthService,
  REFRESH_ROTATION_GRACE_MS,
  classifyRotatedRefreshToken,
} from "./modules/auth";

function hash(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

describe("classifyRotatedRefreshToken (#119)", () => {
  const now = new Date("2026-12-18T00:00:10.000Z");

  it("classifies a recent rotation with an active latest successor as concurrent_duplicate", () => {
    const res = classifyRotatedRefreshToken(
      {
        revokedAt: new Date(now.getTime() - 500),
        rotatedAt: new Date(now.getTime() - 500),
        replacedByHash: "next-hash",
      },
      {
        revokedAt: null,
        replacedByHash: null,
        expiresAt: new Date(now.getTime() + 60_000),
      },
      now,
    );
    expect(res).toEqual({ action: "concurrent_duplicate" });
  });

  it("classifies replay outside the grace window as reuse_detected", () => {
    const res = classifyRotatedRefreshToken(
      {
        revokedAt: new Date(now.getTime() - REFRESH_ROTATION_GRACE_MS - 1),
        rotatedAt: new Date(now.getTime() - REFRESH_ROTATION_GRACE_MS - 1),
        replacedByHash: "next-hash",
      },
      {
        revokedAt: null,
        replacedByHash: null,
        expiresAt: new Date(now.getTime() + 60_000),
      },
      now,
    );
    expect(res).toEqual({ action: "reuse_detected" });
  });

  it("classifies revoked tokens without replacedByHash (logout) or with rotated successor as reuse_detected", () => {
    expect(
      classifyRotatedRefreshToken(
        { revokedAt: new Date(now.getTime() - 100), rotatedAt: null, replacedByHash: null },
        null,
        now,
      ),
    ).toEqual({ action: "reuse_detected" });

    expect(
      classifyRotatedRefreshToken(
        {
          revokedAt: new Date(now.getTime() - 100),
          rotatedAt: new Date(now.getTime() - 100),
          replacedByHash: "next-hash",
        },
        {
          revokedAt: new Date(now.getTime() - 50),
          replacedByHash: "third-hash",
          expiresAt: new Date(now.getTime() + 60_000),
        },
        now,
      ),
    ).toEqual({ action: "reuse_detected" });
  });
});

describe("AuthService.refresh concurrency & reuse detection (#119)", () => {
  function makeHarness() {
    const user = {
      id: "user_1",
      email: "alice@example.com",
      role: "MERCHANT",
      stellarAddress: null,
      displayName: "Alice",
      passwordHash: "hash",
      emailVerifiedAt: new Date(),
    };

    const initialToken = "initial-refresh-token";
    const rows = new Map<
      string,
      {
        id: string;
        userId: string;
        tokenHash: string;
        familyId: string;
        expiresAt: Date;
        revokedAt: Date | null;
        rotatedAt: Date | null;
        replacedByHash: string | null;
      }
    >();

    rows.set(hash(initialToken), {
      id: "rt_1",
      userId: user.id,
      tokenHash: hash(initialToken),
      familyId: "fam_1",
      expiresAt: new Date(Date.now() + 86_400_000),
      revokedAt: null,
      rotatedAt: null,
      replacedByHash: null,
    });

    let seq = 2;
    let lockChain = Promise.resolve();

    const txClient = {
      $executeRaw: async () => 1,
      refreshToken: {
        findUnique: async ({ where }: { where: { tokenHash: string } }) => {
          const r = rows.get(where.tokenHash);
          return r ? { ...r, user } : null;
        },
        updateMany: async ({
          where,
          data,
        }: {
          where: { id?: string; familyId?: string; revokedAt?: null };
          data: { revokedAt?: Date; rotatedAt?: Date; replacedByHash?: string };
        }) => {
          let count = 0;
          for (const row of rows.values()) {
            const matchId = !where.id || row.id === where.id;
            const matchFamily = !where.familyId || row.familyId === where.familyId;
            const matchRevoked = where.revokedAt === undefined || row.revokedAt === where.revokedAt;
            if (matchId && matchFamily && matchRevoked) {
              if (data.revokedAt !== undefined) row.revokedAt = data.revokedAt;
              if (data.rotatedAt !== undefined) row.rotatedAt = data.rotatedAt;
              if (data.replacedByHash !== undefined) row.replacedByHash = data.replacedByHash;
              count += 1;
            }
          }
          return { count };
        },
        create: async ({
          data,
        }: {
          data: { userId: string; tokenHash: string; familyId: string; expiresAt: Date };
        }) => {
          const created = {
            id: `rt_${seq++}`,
            userId: data.userId,
            tokenHash: data.tokenHash,
            familyId: data.familyId,
            expiresAt: data.expiresAt,
            revokedAt: null,
            rotatedAt: null,
            replacedByHash: null,
          };
          rows.set(created.tokenHash, created);
          return created;
        },
      },
    };

    const prisma = {
      user: { update: vi.fn(async () => ({})) },
      refreshToken: txClient.refreshToken,
      auditLog: { create: vi.fn(async () => ({})) },
      $transaction: async <T>(fn: (tx: typeof txClient) => Promise<T>): Promise<T> => {
        const run = lockChain.then(() => fn(txClient));
        lockChain = run.then(
          () => undefined,
          () => undefined,
        );
        return run;
      },
    };

    const jwt = { signAsync: vi.fn(async () => "access-jwt") };
    const config = {
      env: {
        JWT_EXPIRES_IN: "15m",
        JWT_REFRESH_TTL_DAYS: 7,
        EMAIL_VERIFICATION_REQUIRED: false,
      },
    };
    const audit = {
      record: vi.fn(async () => {}),
    };
    const email = {
      sendVerification: vi.fn(async () => {}),
      sendPasswordReset: vi.fn(async () => {}),
    };

    const service = new AuthService(
      prisma as never,
      jwt as never,
      config as never,
      audit as never,
      email as never,
    );

    return { service, initialToken, rows };
  }

  it("keeps the winning successor usable when two concurrent refresh requests present the same token", async () => {
    const { service, initialToken } = makeHarness();

    const [r1, r2] = await Promise.allSettled([
      service.refresh(initialToken),
      service.refresh(initialToken),
    ]);

    const fulfilled = [r1, r2].filter((r) => r.status === "fulfilled");
    const rejected = [r1, r2].filter((r) => r.status === "rejected");

    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect((rejected[0] as PromiseRejectedResult).reason).toBeInstanceOf(UnauthorizedException);

    const winnerToken = (fulfilled[0] as PromiseFulfilledResult<{ refreshToken: string }>).value
      .refreshToken;
    const followUp = await service.refresh(winnerToken);
    expect(followUp.refreshToken).toBeTruthy();
    expect(followUp.refreshToken).not.toBe(winnerToken);
  });

  it("rejects an expired token even while its database row remains", async () => {
    const { service, initialToken, rows } = makeHarness();
    rows.get(hash(initialToken))!.expiresAt = new Date(Date.now() - 1);

    await expect(service.refresh(initialToken)).rejects.toThrow(/refresh token expired/i);
    expect(rows.size).toBe(1);
  });

  it("revokes the entire family when an old token is replayed after the grace window", async () => {
    const { service, initialToken, rows } = makeHarness();

    const winner = await service.refresh(initialToken);
    const oldRow = rows.get(hash(initialToken))!;
    // Backdate rotation past the grace window.
    oldRow.rotatedAt = new Date(Date.now() - REFRESH_ROTATION_GRACE_MS - 1_000);
    oldRow.revokedAt = oldRow.rotatedAt;

    await expect(service.refresh(initialToken)).rejects.toThrow(/reuse detected/i);
    // The winning successor was also revoked by family revocation.
    await expect(service.refresh(winner.refreshToken)).rejects.toThrow(/reuse detected/i);
  });
});

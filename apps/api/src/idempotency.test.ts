import { describe, expect, it, vi } from "vitest";
import { BadRequestException, ConflictException } from "@nestjs/common";
import type { PrismaService } from "./prisma.service";
import {
  canonicalJson,
  hashRequest,
  runIdempotent,
  validateIdempotencyKey,
} from "./idempotency";

function prismaMock(existing?: Record<string, unknown> | null) {
  const prisma = {
    idempotencyKey: {
      findUnique: vi.fn().mockResolvedValue(existing ?? null),
      deleteMany: vi.fn().mockResolvedValue({ count: 1 }),
      create: vi.fn().mockResolvedValue({ id: "idem_1" }),
      update: vi.fn().mockResolvedValue({}),
      delete: vi.fn().mockResolvedValue({}),
    },
  };
  return prisma;
}

describe("idempotency key validation", () => {
  it("accepts bounded safe keys and leaves absent keys optional", () => {
    expect(validateIdempotencyKey(undefined)).toBeUndefined();
    expect(validateIdempotencyKey("pay_5f2c1b9e4a")).toBe("pay_5f2c1b9e4a");
    expect(validateIdempotencyKey("A".repeat(255))).toBe("A".repeat(255));
  });

  it("rejects empty, oversized and unsafe keys with 400 VALIDATION_FAILED", () => {
    for (const bad of ["", "has space", "line\nbreak", "A".repeat(256), "semi;colon"]) {
      expect(() => validateIdempotencyKey(bad)).toThrow(BadRequestException);
      try {
        validateIdempotencyKey(bad);
      } catch (error) {
        expect((error as BadRequestException).getResponse()).toMatchObject({
          statusCode: 400,
          code: "VALIDATION_FAILED",
        });
      }
    }
  });
});

describe("canonical request hashing", () => {
  it("is stable across object key order and nested object order", () => {
    const left = { b: 1, a: { y: 2, x: 3 }, list: [{ z: 1, a: 2 }] };
    const right = { list: [{ a: 2, z: 1 }], a: { x: 3, y: 2 }, b: 1 };
    expect(canonicalJson(left)).toBe(canonicalJson(right));
    expect(hashRequest(left)).toBe(hashRequest(right));
  });

  it("normalizes dates and bigint values and detects semantic changes", () => {
    const date = new Date("2026-12-20T00:00:00.000Z");
    expect(hashRequest({ dueAt: date, amount: 10n })).toBe(
      hashRequest({ amount: "10", dueAt: date.toISOString() }),
    );
    expect(hashRequest({ amount: "10" })).not.toBe(hashRequest({ amount: "11" }));
  });
});

describe("runIdempotent", () => {
  it("executes without touching the store when no key is supplied", async () => {
    const prisma = prismaMock();
    const execute = vi.fn().mockResolvedValue({ id: "new" });
    const result = await runIdempotent(prisma as unknown as PrismaService, {
      scope: "payment.create:u1",
      key: undefined,
      request: { a: 1 },
      execute,
    });
    expect(result).toEqual({ id: "new" });
    expect(prisma.idempotencyKey.findUnique).not.toHaveBeenCalled();
  });

  it("replaces an expired claim and stores the response", async () => {
    const prisma = prismaMock({
      id: "old",
      requestHash: "old",
      response: { stale: true },
      expiresAt: new Date(Date.now() - 1),
    });
    const execute = vi.fn().mockResolvedValue({ id: "new" });
    const result = await runIdempotent(prisma as unknown as PrismaService, {
      scope: "payment.create:u1",
      key: "key-1",
      request: { a: 1 },
      execute,
    });
    expect(result).toEqual({ id: "new" });
    expect(prisma.idempotencyKey.deleteMany).toHaveBeenCalledWith({
      where: { id: "old", expiresAt: { lte: expect.any(Date) } },
    });
    expect(execute).toHaveBeenCalledOnce();
    expect(prisma.idempotencyKey.update).toHaveBeenCalledWith({
      where: { id: "idem_1" },
      data: { response: { id: "new" }, statusCode: 201 },
    });
  });

  it("replays a stored response for an equivalent reordered body", async () => {
    const request = { a: 1, b: 2 };
    const prisma = prismaMock({
      id: "idem",
      requestHash: hashRequest({ b: 2, a: 1 }),
      response: { id: "stored" },
      expiresAt: new Date(Date.now() + 60_000),
    });
    const execute = vi.fn();
    const result = await runIdempotent(prisma as unknown as PrismaService, {
      scope: "invoice.create:u1",
      key: "key-1",
      request,
      execute,
    });
    expect(result).toEqual({ id: "stored" });
    expect(execute).not.toHaveBeenCalled();
  });

  it("rejects a different body and an in-flight claim with 409", async () => {
    const active = {
      id: "idem",
      requestHash: hashRequest({ a: 1 }),
      response: null,
      expiresAt: new Date(Date.now() + 60_000),
    };
    const different = prismaMock({ ...active, requestHash: hashRequest({ a: 2 }) });
    await expect(
      runIdempotent(different as unknown as PrismaService, {
        scope: "invoice.create:u1",
        key: "key-1",
        request: { a: 1 },
        execute: vi.fn(),
      }),
    ).rejects.toThrow(/different request body/);

    const inFlight = prismaMock(active);
    await expect(
      runIdempotent(inFlight as unknown as PrismaService, {
        scope: "invoice.create:u1",
        key: "key-1",
        request: { a: 1 },
        execute: vi.fn(),
      }),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it("replays the winner after a concurrent unique-violation race", async () => {
    const prisma = prismaMock();
    prisma.idempotencyKey.create.mockRejectedValueOnce({ code: "P2002" });
    prisma.idempotencyKey.findUnique
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({
        id: "winner",
        requestHash: hashRequest({ a: 1 }),
        response: { id: "winner-result" },
        expiresAt: new Date(Date.now() + 60_000),
      });
    const execute = vi.fn();
    const result = await runIdempotent(prisma as unknown as PrismaService, {
      scope: "invoice.create:u1",
      key: "key-1",
      request: { a: 1 },
      execute,
    });
    expect(result).toEqual({ id: "winner-result" });
    expect(execute).not.toHaveBeenCalled();
  });

  it("releases the claim when the operation fails", async () => {
    const prisma = prismaMock();
    const execute = vi.fn().mockRejectedValue(new Error("merchant unavailable"));
    await expect(
      runIdempotent(prisma as unknown as PrismaService, {
        scope: "invoice.create:u1",
        key: "key-1",
        request: { a: 1 },
        execute,
      }),
    ).rejects.toThrow("merchant unavailable");
    expect(prisma.idempotencyKey.delete).toHaveBeenCalledWith({ where: { id: "idem_1" } });
  });
});

import { BadRequestException, ConflictException } from "@nestjs/common";
import { createHash } from "node:crypto";
import { IdempotencyKeySchema } from "@wpay/types";
import type { PrismaService } from "./prisma.service";

export const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;

/** Validates the optional `Idempotency-Key` header. Empty values are invalid. */
export function validateIdempotencyKey(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const parsed = IdempotencyKeySchema.safeParse(value);
  if (!parsed.success) {
    throw new BadRequestException({
      statusCode: 400,
      code: "VALIDATION_FAILED",
      message: "invalid Idempotency-Key header",
      details: parsed.error.flatten(),
    });
  }
  return parsed.data;
}

/**
 * Stable representation of validated input: object keys sorted recursively,
 * Date values normalized to ISO strings, BigInt to decimal strings, and
 * undefined properties omitted like JSON.stringify.
 */
export function canonicalize(value: unknown): unknown {
  if (value === null) return null;
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "bigint") return value.toString();
  if (Array.isArray(value)) return value.map((entry) => canonicalize(entry));
  if (typeof value === "object") {
    const result: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      const entry = (value as Record<string, unknown>)[key];
      if (entry === undefined) continue;
      result[key] = canonicalize(entry);
    }
    return result;
  }
  return value;
}

export function canonicalJson(value: unknown): string {
  return JSON.stringify(canonicalize(value));
}

export function hashRequest(value: unknown): string {
  return createHash("sha256").update(canonicalJson(value)).digest("hex");
}

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { code?: unknown }).code === "P2002"
  );
}

export interface IdempotentOptions<T> {
  scope: string;
  key: string | undefined;
  request: unknown;
  execute: () => Promise<T>;
  ttlMs?: number;
}

/**
 * Runs a creating operation at most once per `(scope, key)` for 24 hours.
 *
 * Expired claims are deleted and replaced atomically enough for concurrent
 * callers: a unique-violation race re-reads the winning row, replays a stored
 * response, or reports an in-flight conflict. The claim is deleted if the
 * operation fails so the caller may retry with the same key.
 */
export async function runIdempotent<T>(
  prisma: PrismaService,
  options: IdempotentOptions<T>,
): Promise<T> {
  const key = validateIdempotencyKey(options.key);
  if (key === undefined) return options.execute();

  const requestHash = hashRequest(options.request);
  const ttlMs = options.ttlMs ?? IDEMPOTENCY_TTL_MS;
  let claimId: string | null = null;

  for (let attempt = 0; attempt < 3 && claimId === null; attempt += 1) {
    const now = new Date();
    const existing = await prisma.idempotencyKey.findUnique({
      where: { scope_key: { scope: options.scope, key } },
    });
    if (existing) {
      if (existing.expiresAt.getTime() > now.getTime()) {
        if (existing.requestHash !== requestHash) {
          throw new ConflictException(
            "idempotency key was already used for a different request body",
          );
        }
        if (existing.response !== null && existing.response !== undefined) {
          return existing.response as T;
        }
        throw new ConflictException("an identical request is still being processed");
      }
      await prisma.idempotencyKey.deleteMany({
        where: { id: existing.id, expiresAt: { lte: now } },
      });
    }

    try {
      const claimed = await prisma.idempotencyKey.create({
        data: {
          key,
          scope: options.scope,
          requestHash,
          expiresAt: new Date(now.getTime() + ttlMs),
        },
      });
      claimId = claimed.id;
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      const winner = await prisma.idempotencyKey.findUnique({
        where: { scope_key: { scope: options.scope, key } },
      });
      if (!winner) continue;
      if (winner.expiresAt.getTime() > now.getTime()) {
        if (winner.requestHash !== requestHash) {
          throw new ConflictException(
            "idempotency key was already used for a different request body",
          );
        }
        if (winner.response !== null && winner.response !== undefined) {
          return winner.response as T;
        }
        throw new ConflictException("an identical request is still being processed");
      }
      await prisma.idempotencyKey.deleteMany({
        where: { id: winner.id, expiresAt: { lte: now } },
      });
    }
  }

  if (claimId === null) {
    throw new ConflictException("an identical request is still being processed");
  }

  try {
    const result = await options.execute();
    await prisma.idempotencyKey.update({
      where: { id: claimId },
      data: {
        response: JSON.parse(JSON.stringify(result)) as object,
        statusCode: 201,
      },
    });
    return result;
  } catch (error) {
    await prisma.idempotencyKey
      .delete({ where: { id: claimId } })
      .catch(() => undefined);
    throw error;
  }
}

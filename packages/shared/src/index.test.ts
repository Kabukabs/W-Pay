import { describe, expect, it } from "vitest";
import {
  WPayError,
  assertNever,
  backoffDelayMs,
  buildWalletAuthMessage,
  decodeCursor,
  encodeCursor,
  err,
  isPositiveAmount,
  newIdempotencyKey,
  normalizeAmount,
  ok,
  randomToken,
  shortAddress,
  signWebhook,
  sleep,
  verifyWebhook,
} from "./index";

describe("results and errors", () => {
  it("constructs ok and err results", () => {
    expect(ok(7)).toEqual({ ok: true, value: 7 });
    expect(err("boom")).toEqual({ ok: false, error: "boom" });
  });

  it("builds typed errors with status codes and optional details", () => {
    expect(WPayError.unauthorized().statusCode).toBe(401);
    expect(WPayError.forbidden().statusCode).toBe(403);
    expect(WPayError.notFound().statusCode).toBe(404);
    expect(WPayError.conflict("taken").statusCode).toBe(409);
    expect(WPayError.notConfigured("missing").statusCode).toBe(503);
    expect(new WPayError("BAD_REQUEST", "bad").toJSON()).toEqual({
      code: "BAD_REQUEST",
      message: "bad",
    });
    expect(new WPayError("BAD_REQUEST", "bad", 400, { field: "x" }).toJSON()).toEqual({
      code: "BAD_REQUEST",
      message: "bad",
      details: { field: "x" },
    });
  });
});

describe("tokens and utilities", () => {
  it("creates random hex tokens and idempotency keys", () => {
    expect(randomToken(4)).toMatch(/^[0-9a-f]{8}$/);
    expect(newIdempotencyKey()).toMatch(/^idem_[0-9a-f]{32}$/);
  });

  it("sleeps and throws on impossible values", async () => {
    await expect(sleep(0)).resolves.toBeUndefined();
    expect(() => assertNever("nope" as never)).toThrow("unexpected value: nope");
  });
});

describe("amounts", () => {
  it("accepts positive integer strings only", () => {
    expect(isPositiveAmount("1")).toBe(true);
    expect(isPositiveAmount("0")).toBe(false);
    expect(isPositiveAmount("-1")).toBe(false);
    expect(isPositiveAmount("1.5")).toBe(false);
  });

  it("normalizes leading zeroes", () => {
    expect(normalizeAmount("000123")).toBe("123");
    expect(() => normalizeAmount("12a")).toThrow(WPayError);
  });
});

describe("cursors", () => {
  it("round-trips an identifier", () => {
    const id = "clx0abc123456789";
    expect(decodeCursor(encodeCursor(id))).toBe(id);
  });

  it("rejects malformed input", () => {
    expect(() => decodeCursor("!!!")).toThrow(WPayError);
  });
});

describe("addresses", () => {
  it("shortens long addresses", () => {
    const address = "G".padEnd(56, "A");
    expect(shortAddress(address)).toBe("GAAAA…AAAAA");
    expect(shortAddress("GABC")).toBe("GABC");
  });
});

describe("wallet auth message", () => {
  it("is deterministic and includes the nonce", () => {
    const message = buildWalletAuthMessage({
      domain: "app.wpay.dev",
      address: "GABC",
      nonce: "n-123",
      issuedAt: "2026-01-01T00:00:00.000Z",
    });
    expect(message).toContain("app.wpay.dev");
    expect(message).toContain("Nonce: n-123");
    expect(message.split("\n")).toHaveLength(5);
  });
});

describe("webhooks", () => {
  const secret = "whsec_test_secret_value";

  it("verifies a freshly signed payload", async () => {
    const body = JSON.stringify({ event: "payment.settled", id: "p_1" });
    const now = 1_700_000_000;
    const headers = await signWebhook(body, secret, now);
    await expect(
      verifyWebhook({
        body,
        secret,
        signature: headers["x-wpay-signature"],
        timestamp: headers["x-wpay-timestamp"],
        now,
      }),
    ).resolves.toBe(true);
  });

  it("rejects a tampered body", async () => {
    const now = 1_700_000_000;
    const headers = await signWebhook("{}", secret, now);
    await expect(
      verifyWebhook({
        body: '{"tampered":true}',
        secret,
        signature: headers["x-wpay-signature"],
        timestamp: headers["x-wpay-timestamp"],
        now,
      }),
    ).resolves.toBe(false);
  });

  it("rejects a stale timestamp", async () => {
    const now = 1_700_000_000;
    const headers = await signWebhook("{}", secret, now - 3_600);
    await expect(
      verifyWebhook({
        body: "{}",
        secret,
        signature: headers["x-wpay-signature"],
        timestamp: headers["x-wpay-timestamp"],
        now,
      }),
    ).resolves.toBe(false);
  });

  it("rejects an empty secret list", async () => {
    await expect(signWebhook("{}", [])).rejects.toThrow("at least one webhook signing secret is required");
  });

  it("rejects malformed timestamps and mismatched signature lengths", async () => {
    const body = "{}";
    await expect(
      verifyWebhook({
        body,
        secret,
        signature: "sha256=abc",
        timestamp: "not-a-number",
        now: 1_700_000_000,
      }),
    ).resolves.toBe(false);

    const headers = await signWebhook(body, secret, 1_700_000_000);
    await expect(
      verifyWebhook({
        body,
        secret,
        signature: "sha256=short",
        timestamp: headers["x-wpay-timestamp"],
        now: 1_700_000_000,
      }),
    ).resolves.toBe(false);
  });

  it("uses the current clock when no timestamp is supplied", async () => {
    const body = "{}";
    const headers = await signWebhook(body, secret);
    await expect(
      verifyWebhook({
        body,
        secret,
        signature: headers["x-wpay-signature"],
        timestamp: headers["x-wpay-timestamp"],
      }),
    ).resolves.toBe(true);
  });

  it("verifies either signature during a webhook secret overlap window", async () => {
    const body = JSON.stringify({ event: "payment.settled", id: "p_2" });
    const now = 1_700_000_000;
    const signatures = await signWebhook(body, ["whsec_new", "whsec_old"], now);

    for (const candidate of ["whsec_new", "whsec_old"]) {
      const signature = await signWebhook(body, candidate, now);
      await expect(
        verifyWebhook({
          body,
          secret: candidate,
          signature: signatures["x-wpay-signature"],
          timestamp: signatures["x-wpay-timestamp"],
          now,
        }),
      ).resolves.toBe(true);
      expect(signature["x-wpay-signature"]).not.toBe("");
    }

    await expect(
      verifyWebhook({
        body,
        secret: "whsec_wrong",
        signature: signatures["x-wpay-signature"],
        timestamp: signatures["x-wpay-timestamp"],
        now,
      }),
    ).resolves.toBe(false);
  });
});

describe("backoff", () => {
  it("grows and is bounded", () => {
    expect(backoffDelayMs(1, 100, 10_000)).toBeGreaterThanOrEqual(100);
    expect(backoffDelayMs(10, 100, 10_000)).toBeLessThanOrEqual(12_000);
  });
});

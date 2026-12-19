import { describe, expect, it } from "vitest";
import { LoginThrottle } from "./login-throttle";
import { MemoryRateLimitStore } from "./rate-limit.store";

function throttle(maxAttempts = 5, windowMs = 60_000): LoginThrottle {
  return new LoginThrottle({}, { maxAttempts, windowMs, store: new MemoryRateLimitStore() });
}

describe("LoginThrottle", () => {
  it("allows the configured number of attempts and locks the next one", async () => {
    const limiter = throttle(5);
    for (let attempt = 1; attempt <= 5; attempt += 1) {
      await expect(limiter.record("person@example.com")).resolves.toMatchObject({ locked: false });
    }
    const locked = await limiter.record("person@example.com");
    expect(locked.locked).toBe(true);
    expect(locked.retryAfterSeconds).toBeGreaterThan(0);
  });

  it("counts addresses case-insensitively and independently", async () => {
    const limiter = throttle(2);
    await limiter.record("Person@Example.com");
    await limiter.record("person@example.com");
    await expect(limiter.record("person@example.com")).resolves.toMatchObject({ locked: true });
    await expect(limiter.record("other@example.com")).resolves.toMatchObject({ locked: false });
  });

  it("clears the counter after a successful sign-in", async () => {
    const limiter = throttle(2);
    await limiter.record("person@example.com");
    await limiter.record("person@example.com");
    await limiter.record("person@example.com");
    await limiter.reset("person@example.com");
    await expect(limiter.record("person@example.com")).resolves.toMatchObject({ locked: false });
  });

  it("limits account actions independently without storing plaintext identifiers", async () => {
    const store = new MemoryRateLimitStore();
    const limiter = new LoginThrottle({}, { maxAttempts: 1, windowMs: 60_000, store });

    await expect(limiter.recordAction("password-reset", "Person@example.com")).resolves.toMatchObject({
      locked: false,
    });
    await expect(limiter.recordAction("password-reset", "person@example.com")).resolves.toMatchObject({
      locked: true,
    });
    await expect(limiter.recordAction("email-verification", "person@example.com")).resolves.toMatchObject({
      locked: false,
    });
    expect(store.size()).toBe(2);
  });

  it("releases the lock once the window expires", async () => {
    const limiter = throttle(1, 20);
    await limiter.record("person@example.com");
    await expect(limiter.record("person@example.com")).resolves.toMatchObject({ locked: true });
    await new Promise((resolve) => setTimeout(resolve, 30));
    await expect(limiter.record("person@example.com")).resolves.toMatchObject({ locked: false });
  });

  it("reads login limits from injected validated config", () => {
    const limiter = new LoginThrottle(
      { LOGIN_MAX_ATTEMPTS: 3, LOGIN_LOCKOUT_MINUTES: 2 },
      { store: new MemoryRateLimitStore() },
    );
    expect(limiter.maxAttempts).toBe(3);
    expect(limiter.windowMs).toBe(120_000);
  });

  it("keeps documented defaults and ignores ambient env variables", () => {
    const previousAttempts = process.env.LOGIN_MAX_ATTEMPTS;
    const previousWindow = process.env.LOGIN_LOCKOUT_MINUTES;
    process.env.LOGIN_MAX_ATTEMPTS = "99";
    process.env.LOGIN_LOCKOUT_MINUTES = "99";
    try {
      const limiter = new LoginThrottle({}, { store: new MemoryRateLimitStore() });
      expect(limiter.maxAttempts).toBe(5);
      expect(limiter.windowMs).toBe(15 * 60_000);
    } finally {
      if (previousAttempts === undefined) delete process.env.LOGIN_MAX_ATTEMPTS;
      else process.env.LOGIN_MAX_ATTEMPTS = previousAttempts;
      if (previousWindow === undefined) delete process.env.LOGIN_LOCKOUT_MINUTES;
      else process.env.LOGIN_LOCKOUT_MINUTES = previousWindow;
    }
  });
});

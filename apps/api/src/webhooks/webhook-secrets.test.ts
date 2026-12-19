import { describe, expect, it } from "vitest";
import { WebhookSecretsService } from "./webhook-secrets";

const oldKey = "a".repeat(64);
const newKey = "b".repeat(64);

describe("WebhookSecretsService", () => {
  it("encrypts secrets with authenticated, versioned AES-256-GCM data", () => {
    const service = new WebhookSecretsService({
      WEBHOOK_SECRET_ENCRYPTION_KEY: oldKey,
      WEBHOOK_SECRET_KEY_VERSION: "v1",
    });
    const first = service.encrypt("whsec_sensitive");
    const second = service.encrypt("whsec_sensitive");

    expect(first.secretCiphertext).not.toContain("whsec_sensitive");
    expect(first.secretKeyVersion).toBe("v1");
    expect(first.secretIv).not.toBe(second.secretIv);
    expect(service.decrypt(first)).toBe("whsec_sensitive");
  });

  it("decrypts the previous key version during a configured key rotation", () => {
    const oldService = new WebhookSecretsService({
      WEBHOOK_SECRET_ENCRYPTION_KEY: oldKey,
      WEBHOOK_SECRET_KEY_VERSION: "v1",
    });
    const stored = oldService.encrypt("whsec_old");
    const rotated = new WebhookSecretsService({
      WEBHOOK_SECRET_ENCRYPTION_KEY: newKey,
      WEBHOOK_SECRET_KEY_VERSION: "v2",
      WEBHOOK_SECRET_PREVIOUS_ENCRYPTION_KEY: oldKey,
      WEBHOOK_SECRET_PREVIOUS_KEY_VERSION: "v1",
    });

    expect(rotated.decrypt(stored)).toBe("whsec_old");
    expect(rotated.encrypt("whsec_new").secretKeyVersion).toBe("v2");
  });

  it("fails closed for missing keys, unknown versions and modified ciphertext", () => {
    const service = new WebhookSecretsService({
      WEBHOOK_SECRET_ENCRYPTION_KEY: oldKey,
      WEBHOOK_SECRET_KEY_VERSION: "v1",
    });
    const stored = service.encrypt("whsec_sensitive");

    expect(() => new WebhookSecretsService({}).encrypt("whsec_sensitive")).toThrow(
      /key is unavailable/i,
    );
    expect(() => service.decrypt({ ...stored, secretKeyVersion: "unknown" })).toThrow(
      /version is unavailable/i,
    );
    expect(() =>
      service.decrypt({
        ...stored,
        secretCiphertext: Buffer.from("modified").toString("base64url"),
      }),
    ).toThrow(/could not be decrypted/i);
  });
});

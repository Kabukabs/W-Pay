import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

export interface WebhookSecretConfig {
  WEBHOOK_SECRET_ENCRYPTION_KEY?: string;
  WEBHOOK_SECRET_KEY_VERSION?: string;
  WEBHOOK_SECRET_PREVIOUS_ENCRYPTION_KEY?: string;
  WEBHOOK_SECRET_PREVIOUS_KEY_VERSION?: string;
}

export interface EncryptedWebhookSecret {
  secretCiphertext: string;
  secretIv: string;
  secretTag: string;
  secretKeyVersion: string;
}

export interface StoredWebhookSecret {
  secretCiphertext: string | null;
  secretIv: string | null;
  secretTag: string | null;
  secretKeyVersion: string | null;
}

export class WebhookSecretsService {
  readonly activeVersion: string;
  readonly previousVersion?: string;

  constructor(private readonly config: WebhookSecretConfig) {
    this.activeVersion = config.WEBHOOK_SECRET_KEY_VERSION ?? "v1";
    this.previousVersion = config.WEBHOOK_SECRET_PREVIOUS_KEY_VERSION;
  }

  hasActiveKey(): boolean {
    return Boolean(this.config.WEBHOOK_SECRET_ENCRYPTION_KEY);
  }

  encrypt(plaintext: string): EncryptedWebhookSecret {
    const key = this.keyFor(this.activeVersion);
    if (!key) throw new Error("webhook secret encryption key is unavailable");
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key, iv);
    const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
    return {
      secretCiphertext: ciphertext.toString("base64url"),
      secretIv: iv.toString("base64url"),
      secretTag: cipher.getAuthTag().toString("base64url"),
      secretKeyVersion: this.activeVersion,
    };
  }

  decrypt(stored: StoredWebhookSecret): string {
    if (
      !stored.secretCiphertext ||
      !stored.secretIv ||
      !stored.secretTag ||
      !stored.secretKeyVersion
    ) {
      throw new Error("stored webhook secret is incomplete");
    }
    const key = this.keyFor(stored.secretKeyVersion);
    if (!key) throw new Error("webhook secret encryption key version is unavailable");
    try {
      const decipher = createDecipheriv(
        "aes-256-gcm",
        key,
        Buffer.from(stored.secretIv, "base64url"),
      );
      decipher.setAuthTag(Buffer.from(stored.secretTag, "base64url"));
      return Buffer.concat([
        decipher.update(Buffer.from(stored.secretCiphertext, "base64url")),
        decipher.final(),
      ]).toString("utf8");
    } catch {
      throw new Error("stored webhook secret could not be decrypted");
    }
  }

  private keyFor(version: string): Buffer | null {
    const encoded =
      version === this.activeVersion
        ? this.config.WEBHOOK_SECRET_ENCRYPTION_KEY
        : version === this.previousVersion
          ? this.config.WEBHOOK_SECRET_PREVIOUS_ENCRYPTION_KEY
          : undefined;
    if (!encoded || !/^[0-9a-fA-F]{64}$/.test(encoded)) return null;
    return Buffer.from(encoded, "hex");
  }
}

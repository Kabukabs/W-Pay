import { Inject, Injectable } from "@nestjs/common";
import { APP_CONFIG, type AppConfig } from "./config";

@Injectable()
export class AccountEmailService {
  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {}

  async sendVerification(email: string, token: string): Promise<void> {
    const url = this.actionUrl("verifyToken", token);
    await this.send(
      email,
      "Verify your W-Pay email",
      `Verify your email address: ${url}`,
      `<p>Verify your email address by opening <a href="${url}">this link</a>.</p>`,
    );
  }

  async sendPasswordReset(email: string, token: string): Promise<void> {
    const url = this.actionUrl("resetToken", token);
    await this.send(
      email,
      "Reset your W-Pay password",
      `Reset your password: ${url}`,
      `<p>Reset your password by opening <a href="${url}">this link</a>.</p>`,
    );
  }

  private actionUrl(key: string, token: string): string {
    const url = new URL("/", this.config.env.WEB_PUBLIC_URL);
    url.searchParams.set(key, token);
    return url.toString();
  }

  private async send(to: string, subject: string, text: string, html: string): Promise<void> {
    const apiKey = this.config.env.AUTH_EMAIL_API_KEY;
    const from = this.config.env.AUTH_EMAIL_FROM;
    if (!apiKey || !from) throw new Error("account email delivery is not configured");

    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        authorization: `Bearer ${apiKey}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ from, to, subject, text, html }),
    });
    if (!response.ok) {
      throw new Error(`account email provider returned ${response.status}`);
    }
  }
}

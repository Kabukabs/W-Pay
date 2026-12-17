import * as React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

(globalThis as { React?: unknown }).React = React;
import {
  DEFAULT_LOCAL_ADMIN_URL,
  DEFAULT_LOCAL_MERCHANT_URL,
  resolveDashboardUrls,
  validateDashboardUrl,
} from "./dashboard-urls";
import LandingPage from "../app/landing/page";

describe("dashboard URL resolver (#121)", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("normalizes trailing slashes on valid http/https URLs", () => {
    const res = resolveDashboardUrls({
      NODE_ENV: "production",
      NEXT_PUBLIC_MERCHANT_DASHBOARD_URL: "https://merchant.custom.example.com///",
      NEXT_PUBLIC_ADMIN_DASHBOARD_URL: "https://admin.custom.example.com/",
    });

    expect(res.errors).toEqual([]);
    expect(res.merchantUrl).toBe("https://merchant.custom.example.com");
    expect(res.adminUrl).toBe("https://admin.custom.example.com");
  });

  it("uses localhost defaults in non-production when unset", () => {
    const res = resolveDashboardUrls({ NODE_ENV: "development" });
    expect(res.errors).toEqual([]);
    expect(res.merchantUrl).toBe(DEFAULT_LOCAL_MERCHANT_URL);
    expect(res.adminUrl).toBe(DEFAULT_LOCAL_ADMIN_URL);
  });

  it("reports missing required config in production instead of falling back to Vercel origins", () => {
    const res = resolveDashboardUrls({ NODE_ENV: "production" });
    expect(res.merchantUrl).toBeNull();
    expect(res.adminUrl).toBeNull();
    expect(res.errors).toHaveLength(2);
  });

  it("rejects malformed URLs and non-HTTP(S) schemes", () => {
    expect(validateDashboardUrl("not-a-url", "NEXT_PUBLIC_MERCHANT_DASHBOARD_URL").error).toMatch(
      /valid HTTP\(S\) URL/,
    );
    expect(
      validateDashboardUrl("javascript:alert(1)", "NEXT_PUBLIC_ADMIN_DASHBOARD_URL").error,
    ).toMatch(/http: or https:/);
  });

  it("renders configured custom URLs across nav, hero CTA, and footer in LandingPage", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("NEXT_PUBLIC_MERCHANT_DASHBOARD_URL", "https://merchant.staging.wpay.test/");
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DASHBOARD_URL", "https://admin.staging.wpay.test/");

    const html = renderToStaticMarkup(LandingPage());
    expect(html).toContain('href="https://merchant.staging.wpay.test"');
    expect(html).toContain('href="https://admin.staging.wpay.test"');
    expect(html).not.toContain("wpay-merchant.vercel.app");
    expect(html).not.toContain("wpay-admin.vercel.app");
  });
});

/**
 * Shared resolver and validator for landing-page dashboard destinations (#121).
 *
 * Reads `NEXT_PUBLIC_MERCHANT_DASHBOARD_URL` and
 * `NEXT_PUBLIC_ADMIN_DASHBOARD_URL` rather than hardcoding Vercel origins.
 * - Any configured value must be a valid `http:` or `https:` URL (trailing
 *   slashes are normalized).
 * - In local development / test (`NODE_ENV !== "production"`), missing values
 *   fall back to the workspace dev ports (`http://localhost:3001` and
 *   `http://localhost:3002`).
 * - In production, missing values are reported as configuration errors rather
 *   than silently linking to another deployment.
 */

export const DEFAULT_LOCAL_MERCHANT_URL = "http://localhost:3001";
export const DEFAULT_LOCAL_ADMIN_URL = "http://localhost:3002";

export interface DashboardUrlsResult {
  merchantUrl: string | null;
  adminUrl: string | null;
  errors: string[];
}

export function validateDashboardUrl(
  rawValue: string | undefined,
  envName: string,
): { url: string | null; error: string | null } {
  if (rawValue === undefined || rawValue.trim() === "") {
    return { url: null, error: null };
  }

  const trimmed = rawValue.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return {
      url: null,
      error: `${envName} must be a valid HTTP(S) URL (received "${trimmed}")`,
    };
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return {
      url: null,
      error: `${envName} must use http: or https: (received "${parsed.protocol}")`,
    };
  }

  // Strip trailing slashes for consistent hrefs while preserving path/query if any.
  const normalized = parsed.toString().replace(/\/+$/, "");
  return { url: normalized, error: null };
}

export function resolveDashboardUrls(
  env: Record<string, string | undefined> = process.env,
): DashboardUrlsResult {
  const isProd = env.NODE_ENV === "production";
  const errors: string[] = [];

  const merchantCheck = validateDashboardUrl(
    env.NEXT_PUBLIC_MERCHANT_DASHBOARD_URL,
    "NEXT_PUBLIC_MERCHANT_DASHBOARD_URL",
  );
  if (merchantCheck.error) errors.push(merchantCheck.error);

  const adminCheck = validateDashboardUrl(
    env.NEXT_PUBLIC_ADMIN_DASHBOARD_URL,
    "NEXT_PUBLIC_ADMIN_DASHBOARD_URL",
  );
  if (adminCheck.error) errors.push(adminCheck.error);

  let merchantUrl = merchantCheck.url;
  let adminUrl = adminCheck.url;

  if (!merchantUrl && !merchantCheck.error) {
    if (isProd) {
      errors.push("NEXT_PUBLIC_MERCHANT_DASHBOARD_URL is required in production");
    } else {
      merchantUrl = DEFAULT_LOCAL_MERCHANT_URL;
    }
  }

  if (!adminUrl && !adminCheck.error) {
    if (isProd) {
      errors.push("NEXT_PUBLIC_ADMIN_DASHBOARD_URL is required in production");
    } else {
      adminUrl = DEFAULT_LOCAL_ADMIN_URL;
    }
  }

  return { merchantUrl, adminUrl, errors };
}

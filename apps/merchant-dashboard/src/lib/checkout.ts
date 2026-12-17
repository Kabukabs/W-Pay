export interface CheckoutBaseResolution {
  ok: boolean;
  baseUrl: string | null;
  error: string | null;
}

export interface CheckoutBaseOptions {
  configured?: string;
  hostname?: string;
  variableName?: string;
}

const LOCAL_FALLBACK = "http://localhost:3000";

/**
 * Resolves the public checkout origin without silently falling back to a
 * hosted deployment. Missing configuration is a deployment error on every
 * non-local origin; only loopback hosts get the local development default.
 */
export function resolveCheckoutBase(
  input: string | CheckoutBaseOptions = {},
): CheckoutBaseResolution {
  const options: CheckoutBaseOptions = typeof input === "string" ? { configured: input } : input;
  const variableName = options.variableName ?? "NEXT_PUBLIC_CHECKOUT_URL";
  const configured =
    options.configured !== undefined
      ? options.configured
      : process.env.NEXT_PUBLIC_CHECKOUT_URL;
  const trimmed = configured?.trim();

  if (trimmed) {
    let parsed: URL;
    try {
      parsed = new URL(trimmed);
    } catch {
      return {
        ok: false,
        baseUrl: null,
        error: `${variableName} is invalid ("${trimmed}"). Set it to an absolute http(s) URL such as https://checkout.example.com and rebuild.`,
      };
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return {
        ok: false,
        baseUrl: null,
        error: `${variableName} must use http or https (received "${parsed.protocol}"). Set it to the public checkout origin and rebuild.`,
      };
    }
    if (parsed.username || parsed.password) {
      return {
        ok: false,
        baseUrl: null,
        error: `${variableName} must not contain credentials. Set it to the public checkout origin and rebuild.`,
      };
    }
    if (parsed.search || parsed.hash) {
      return {
        ok: false,
        baseUrl: null,
        error: `${variableName} must be a base origin without a query string or fragment. Set it to the public checkout origin and rebuild.`,
      };
    }
    return {
      ok: true,
      baseUrl: trimmed.replace(/\/+$/, ""),
      error: null,
    };
  }

  const hostname =
    options.hostname ??
    (typeof window !== "undefined" ? window.location.hostname : "localhost");
  if (["localhost", "127.0.0.1", "::1", "[::1]"].includes(hostname)) {
    return { ok: true, baseUrl: LOCAL_FALLBACK, error: null };
  }
  return {
    ok: false,
    baseUrl: null,
    error: `${variableName} is not configured for this deployment, so checkout links cannot be generated. Set it to the public checkout origin (for example https://checkout.example.com) and rebuild. The localhost fallback is available only on localhost/127.0.0.1.`,
  };
}

/** @deprecated Use resolveCheckoutBase; returns the same fail-closed resolution. */
export function checkoutBase(input: string | CheckoutBaseOptions = {}): CheckoutBaseResolution {
  return resolveCheckoutBase(input);
}

export function checkoutLink(
  resolution: CheckoutBaseResolution,
  params: Record<string, string>,
): string | null {
  if (!resolution.ok || !resolution.baseUrl) return null;
  const search = new URLSearchParams(params).toString();
  return search ? `${resolution.baseUrl}/?${search}` : resolution.baseUrl;
}

export function invoiceCheckoutUrl(
  resolution: CheckoutBaseResolution,
  invoiceNumber: string,
): string | null {
  return checkoutLink(resolution, { invoice: invoiceNumber });
}

export function paymentLinkCheckoutUrl(
  resolution: CheckoutBaseResolution,
  slug: string,
): string | null {
  return checkoutLink(resolution, { link: slug });
}

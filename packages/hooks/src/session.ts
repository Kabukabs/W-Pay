"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { WPayApi } from "@wpay/sdk/api";
import type { AuthSession } from "@wpay/sdk/api";

// Legacy keys from builds that persisted credentials; removed on mount.
const LEGACY_TOKEN_KEY = "wpay.token";
const LEGACY_REFRESH_KEY = "wpay.refresh";
const SIGNED_OUT_KEY = "wpay.signed_out";
/**
 * Resolves the backend URL without silently pointing production builds at
 * localhost. A missing NEXT_PUBLIC_API_URL is a deployment error the UI must
 * show; only local origins fall back to the development API.
 */
export function resolveApiBaseUrl(
  explicit?: string,
  variableName = "NEXT_PUBLIC_API_URL",
): { url: string; error: string | null } {
  const configured =
    explicit ||
    (typeof process !== "undefined" ? process.env?.NEXT_PUBLIC_API_URL : undefined);
  if (configured) return { url: configured.replace(/\/$/, ""), error: null };

  const hostname =
    typeof window !== "undefined" ? window.location.hostname : "localhost";
  if (hostname === "localhost" || hostname === "127.0.0.1") {
    return { url: "http://localhost:4000", error: null };
  }
  return {
    url: "https://configuration-required.invalid",
    error: `${variableName} is not configured for this deployment. Set it to the public backend URL and rebuild.`,
  };
}

export interface SessionUser {
  id: string;
  email: string;
  role: string;
  stellarAddress: string | null;
  displayName: string | null;
  emailVerified: boolean;
}

export interface Session {
  api: WPayApi;
  token: string | null;
  user: SessionUser | null;
  configError: string | null;
  /** True while a stored refresh token is being exchanged for a session. */
  restoring: boolean;
  setToken: (token: string | null) => void;
  setUser: (user: SessionUser | null) => void;
  setSession: (session: AuthSession) => void;
  logout: () => void;
}

/**
 * API client plus session persistence. Access and CSRF tokens live in memory;
 * the rotating refresh token is an HttpOnly cookie, so a reload can restore
 * the session without JavaScript ever reading it.
 * The default URL comes from NEXT_PUBLIC_API_URL (or VITE_API_URL for mobile).
 */
export function useSession(defaultApiUrl?: string): Session {
  const resolution = useMemo(() => resolveApiBaseUrl(defaultApiUrl), [defaultApiUrl]);

  const [token, setTokenState] = useState<string | null>(null);
  const [user, setUser] = useState<SessionUser | null>(null);
  const [restoring, setRestoring] = useState(true);
  const refreshInFlight = useRef<Promise<string | null> | null>(null);
  const csrfRef = useRef<string | null>(null);

  const api = useMemo(() => new WPayApi({ baseUrl: resolution.url }), [resolution.url]);

  const setToken = useCallback(
    (next: string | null) => {
      api.setToken(next ?? undefined);
      setTokenState(next);
    },
    [api],
  );

  const setSession = useCallback(
    (session: AuthSession) => {
      if (typeof window !== "undefined") {
        window.localStorage.removeItem(SIGNED_OUT_KEY);
      }
      api.setToken(session.accessToken);
      setTokenState(session.accessToken);
      setUser(session.user);
      csrfRef.current = session.csrfToken;
      setRestoring(false);
    },
    [api],
  );

  const refreshSession = useCallback(async (): Promise<string | null> => {
    if (typeof window === "undefined") return null;
    // A failed logout could leave the refresh cookie in place; never let a
    // reload silently sign the user back in after they asked to log out.
    if (window.localStorage.getItem(SIGNED_OUT_KEY)) {
      setRestoring(false);
      return null;
    }
    if (refreshInFlight.current) return refreshInFlight.current;
    const run = (async () => {
      let csrfToken = csrfRef.current;
      try {
        if (!csrfToken) {
          csrfToken = (await api.auth.csrf()).csrfToken;
        }
        // The refresh token is an httpOnly cookie; this request only carries
        // the CSRF header, so an XSS cannot read or mint the refresh token.
        const session = await api.auth.refresh(csrfToken);
        api.setToken(session.accessToken);
        setTokenState(session.accessToken);
        setUser(session.user);
        csrfRef.current = session.csrfToken;
        return session.accessToken;
      } catch {
        api.setToken(undefined);
        setTokenState(null);
        setUser(null);
        csrfRef.current = null;
        return null;
      } finally {
        refreshInFlight.current = null;
      }
    })();
    refreshInFlight.current = run;
    return run;
  }, [api]);

  useEffect(() => {
    api.setUnauthorizedHandler(refreshSession);
    return () => api.setUnauthorizedHandler(undefined);
  }, [api, refreshSession]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    // Older builds persisted access and refresh tokens; remove them and use
    // the httpOnly cookie from now on.
    window.localStorage.removeItem(LEGACY_TOKEN_KEY);
    window.localStorage.removeItem(LEGACY_REFRESH_KEY);
    void refreshSession().finally(() => setRestoring(false));
  }, [refreshSession]);

  const logout = useCallback(() => {
    if (typeof window !== "undefined") {
      window.localStorage.setItem(SIGNED_OUT_KEY, "1");
    }
    void (async () => {
      let csrfToken = csrfRef.current;
      if (!csrfToken) {
        try {
          csrfToken = (await api.auth.csrf()).csrfToken;
        } catch {
          return;
        }
      }
      await api.auth.logout(csrfToken).catch(() => undefined);
    })();
    api.setToken(undefined);
    setTokenState(null);
    setUser(null);
    csrfRef.current = null;
    setRestoring(false);
  }, [api]);

  return {
    api,
    token,
    user,
    configError: resolution.error,
    restoring,
    setToken,
    setUser,
    setSession,
    logout,
  };
}

import type { INestApplication } from "@nestjs/common";
import { resolveTrustProxy, type ServerEnv } from "@wpay/config";

/**
 * Applies the resolved `trust proxy` hop count to Express. A resolved value of
 * 0 leaves Express' default disabled setting untouched, so an explicit
 * TRUST_PROXY=0 keeps forwarding headers untrusted.
 */
export function applyTrustProxy(
  app: INestApplication,
  env: Pick<ServerEnv, "NODE_ENV" | "TRUST_PROXY">,
): number {
  const trustProxy = resolveTrustProxy(env);
  if (trustProxy > 0) {
    (app.getHttpAdapter().getInstance() as { set: (key: string, value: unknown) => void }).set(
      "trust proxy",
      trustProxy,
    );
  }
  return trustProxy;
}

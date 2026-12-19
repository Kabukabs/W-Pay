import { AsyncLocalStorage } from "node:async_hooks";

export interface RequestContext {
  /** Client address as Express resolves it under the configured proxy trust. */
  ip: string | null;
  requestId: string;
  /** Error code set by the exception filter so the request log carries it. */
  errorCode?: string;
}

/** Set per request by `RequestLogger`; empty for background and system work. */
export const requestContext = new AsyncLocalStorage<RequestContext>();

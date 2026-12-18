import { EventEmitter } from "node:events";
import { Logger } from "@nestjs/common";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RequestLogger, resolveRequestId } from "./common";
import { formatHttpMetrics, resetHttpMetrics } from "./http-metrics";
import { requestContext } from "./request-context";

function exchange(headers: Record<string, string>, extra: Record<string, unknown> = {}) {
  const response = Object.assign(new EventEmitter(), {
    statusCode: 200,
    headers: {} as Record<string, string>,
    setHeader(name: string, value: string) {
      this.headers[name] = value;
    },
  });
  const request = {
    method: "GET",
    ip: "203.0.113.9",
    route: { path: "/v1/payments/:id" },
    url: "/v1/payments/secret-id-123?token=abc",
    header: (name: string) => headers[name.toLowerCase()],
    ...extra,
  };
  return { request, response };
}

describe("resolveRequestId", () => {
  it("keeps a safe id and replaces anything else", () => {
    expect(resolveRequestId("abc-123_DEF.456")).toBe("abc-123_DEF.456");
    for (const bad of [undefined, "", "short", "has space in it", "line\nbreak-1234", "x".repeat(129)]) {
      const id = resolveRequestId(bad);
      expect(id).toMatch(/^[0-9a-f]{16}$/);
    }
  });
});

describe("RequestLogger", () => {
  let lines: string[];

  beforeEach(() => {
    resetHttpMetrics();
    lines = [];
    vi.spyOn(Logger.prototype, "log").mockImplementation((message: unknown) => {
      lines.push(String(message));
    });
  });

  afterEach(() => vi.restoreAllMocks());

  it("logs one structured line per request with the response request id", () => {
    const { request, response } = exchange({ "x-request-id": "req-12345678" });
    let seen: string | undefined;
    new RequestLogger().use(request as never, response as never, () => {
      seen = requestContext.getStore()?.requestId;
    });
    response.statusCode = 404;
    response.emit("finish");

    expect(seen).toBe("req-12345678");
    expect(response.headers["x-request-id"]).toBe("req-12345678");
    const entry = JSON.parse(lines[0]!) as Record<string, unknown>;
    expect(entry).toMatchObject({
      event: "http_request",
      requestId: "req-12345678",
      method: "GET",
      route: "/v1/payments/:id",
      status: 404,
      principal: "anonymous",
    });
    expect(typeof entry.durationMs).toBe("number");
    expect(formatHttpMetrics()).toContain('route="/v1/payments/:id",status_class="4xx"');
  });

  it("names the kind of principal and never logs credentials or the raw url", () => {
    const user = { id: "u_1", email: "a@example.com", viaApiKey: true };
    const { request, response } = exchange(
      { authorization: "Bearer top-secret", "x-api-key": "wpay_secret" },
      { user },
    );
    new RequestLogger().use(request as never, response as never, () => undefined);
    response.emit("finish");

    expect(JSON.parse(lines[0]!)).toMatchObject({ principal: "api_key" });
    for (const secret of ["top-secret", "wpay_secret", "a@example.com", "u_1", "secret-id-123", "token=abc"]) {
      expect(lines[0]).not.toContain(secret);
    }
  });
});

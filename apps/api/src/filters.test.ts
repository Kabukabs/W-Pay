import { describe, expect, it, vi } from "vitest";
import {
  ArgumentsHost,
  BadRequestException,
  HttpException,
  Logger,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from "@nestjs/common";
import { WPayError } from "@wpay/shared";
import { AllExceptionsFilter, defaultCode } from "./filters";
import { requestContext } from "./request-context";

function hostWithResponse() {
  const response = {
    status: vi.fn().mockReturnThis(),
    setHeader: vi.fn().mockReturnThis(),
    json: vi.fn().mockReturnThis(),
    getHeader: vi.fn(),
  };
  const host = {
    switchToHttp: () => ({
      getResponse: () => response,
      getRequest: () => ({ method: "POST", route: { path: "/v1/payments" } }),
    }),
  } as unknown as ArgumentsHost;
  return { host, response };
}

/** Runs the filter inside the same correlation context a real request has. */
function catchWithId(
  filter: AllExceptionsFilter,
  exception: unknown,
  host: ArgumentsHost,
  requestId = "req-test-12345678",
) {
  return requestContext.run({ ip: null, requestId }, () => filter.catch(exception, host));
}

describe("AllExceptionsFilter", () => {
  const filter = new AllExceptionsFilter();

  it("passes WPayError status, code, details and requestId through", () => {
    const { host, response } = hostWithResponse();
    catchWithId(filter, new WPayError("CONFLICT", "already", 409, { id: 1 }), host);
    expect(response.status).toHaveBeenCalledWith(409);
    expect(response.json).toHaveBeenCalledWith({
      statusCode: 409,
      code: "CONFLICT",
      message: "already",
      details: { id: 1 },
      requestId: "req-test-12345678",
    });
  });

  it("normalizes HttpException payloads and includes the request id", () => {
    const { host, response } = hostWithResponse();
    catchWithId(filter, new BadRequestException("bad input"), host);
    expect(response.status).toHaveBeenCalledWith(400);
    expect(response.json).toHaveBeenCalledWith({
      statusCode: 400,
      code: "BAD_REQUEST",
      message: "bad input",
      requestId: "req-test-12345678",
    });
  });

  it("maps ServiceUnavailableException to 503 NOT_CONFIGURED", () => {
    const { host, response } = hostWithResponse();
    catchWithId(filter, new ServiceUnavailableException("Soroban contracts are not configured"), host);
    expect(response.status).toHaveBeenCalledWith(503);
    expect(response.json).toHaveBeenCalledWith({
      statusCode: 503,
      code: "NOT_CONFIGURED",
      message: "Soroban contracts are not configured",
      requestId: "req-test-12345678",
    });
  });

  it("maps 422 to UNPROCESSABLE_ENTITY with the same envelope", () => {
    const { host, response } = hostWithResponse();
    catchWithId(filter, new UnprocessableEntityException("business rule failed"), host);
    expect(response.status).toHaveBeenCalledWith(422);
    expect(response.json).toHaveBeenCalledWith({
      statusCode: 422,
      code: "UNPROCESSABLE_ENTITY",
      message: "business rule failed",
      requestId: "req-test-12345678",
    });
  });

  it("sets Retry-After when an HttpException carries retryAfter", () => {
    const { host, response } = hostWithResponse();
    const locked = new HttpException(
      {
        statusCode: 429,
        code: "ACCOUNT_LOCKED",
        message: "too many failed sign-in attempts; try again later",
        retryAfter: 900,
      },
      429,
    );
    catchWithId(filter, locked, host);
    expect(response.status).toHaveBeenCalledWith(429);
    expect(response.setHeader).toHaveBeenCalledWith("retry-after", "900");
    expect(response.json).toHaveBeenCalledWith({
      statusCode: 429,
      code: "ACCOUNT_LOCKED",
      message: "too many failed sign-in attempts; try again later",
      requestId: "req-test-12345678",
    });
  });

  it("maps body-parser 413 errors instead of reporting an internal error", () => {
    const { host, response } = hostWithResponse();
    const parserError = Object.assign(new Error("request entity too large"), {
      status: 413,
      type: "entity.too.large",
    });
    catchWithId(filter, parserError, host);
    expect(response.status).toHaveBeenCalledWith(413);
    expect(response.json).toHaveBeenCalledWith({
      statusCode: 413,
      code: "PAYLOAD_TOO_LARGE",
      message: "request body too large",
      requestId: "req-test-12345678",
    });
  });

  it("maps body-parser 400 parse errors as invalid requests", () => {
    const { host, response } = hostWithResponse();
    catchWithId(filter, Object.assign(new SyntaxError("bad json"), { status: 400 }), host);
    expect(response.status).toHaveBeenCalledWith(400);
    expect(response.json).toHaveBeenCalledWith({
      statusCode: 400,
      code: "BAD_REQUEST",
      message: "invalid request",
      requestId: "req-test-12345678",
    });
  });

  it("hides unexpected errors behind a 500 envelope with requestId and logs the correlation", () => {
    const { host, response } = hostWithResponse();
    const logged = vi.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
    const context = { ip: null, requestId: "req-test-12345678", errorCode: undefined } as {
      ip: null;
      requestId: string;
      errorCode?: string;
    };
    requestContext.run(context, () => filter.catch(new Error("boom"), host));
    expect(response.status).toHaveBeenCalledWith(500);
    expect(response.json).toHaveBeenCalledWith({
      statusCode: 500,
      code: "INTERNAL",
      message: "internal server error",
      requestId: "req-test-12345678",
    });
    expect(context.errorCode).toBe("INTERNAL");
    expect(logged).toHaveBeenCalledWith(expect.stringContaining('"requestId":"req-test-12345678"'));
    expect(logged).toHaveBeenCalledWith(expect.stringContaining('"code":"INTERNAL"'));
    logged.mockRestore();
  });

  it("falls back to the x-request-id response header when no context exists", () => {
    const { host, response } = hostWithResponse();
    response.getHeader.mockReturnValue("header-id-12345678");
    filter.catch(new BadRequestException("bad input"), host);
    expect(response.json).toHaveBeenCalledWith(expect.objectContaining({ requestId: "header-id-12345678" }));
  });

  it("documents every required status code in the default mapping", () => {
    expect(defaultCode(400)).toBe("BAD_REQUEST");
    expect(defaultCode(401)).toBe("UNAUTHORIZED");
    expect(defaultCode(403)).toBe("FORBIDDEN");
    expect(defaultCode(404)).toBe("NOT_FOUND");
    expect(defaultCode(409)).toBe("CONFLICT");
    expect(defaultCode(413)).toBe("PAYLOAD_TOO_LARGE");
    expect(defaultCode(422)).toBe("UNPROCESSABLE_ENTITY");
    expect(defaultCode(429)).toBe("RATE_LIMITED");
    expect(defaultCode(500)).toBe("INTERNAL");
    expect(defaultCode(502)).toBe("BAD_GATEWAY");
    expect(defaultCode(503)).toBe("NOT_CONFIGURED");
  });
});

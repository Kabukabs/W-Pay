import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from "@nestjs/common";
import type { Request, Response } from "express";
import type { ApiErrorBody } from "@wpay/types";
import { WPayError } from "@wpay/shared";
import { requestContext } from "./request-context";

/** Normalizes every failure into the documented flat ApiErrorBody shape. */
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger("exception");

  catch(exception: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const response = http.getResponse<Response>();
    const request = http.getRequest<Request | undefined>();
    const context = requestContext.getStore();
    const headerId = headerRequestId(response);
    const requestId = context?.requestId ?? headerId ?? "unavailable";

    const send = (status: number, body: Omit<ApiErrorBody, "requestId">): void => {
      const envelope: ApiErrorBody = { ...body, requestId };
      if (context) context.errorCode = envelope.code;
      response.status(status).json(envelope);
    };

    if (exception instanceof WPayError) {
      send(exception.statusCode, {
        statusCode: exception.statusCode,
        code: exception.code,
        message: exception.message,
        ...(exception.details !== undefined ? { details: exception.details } : {}),
      });
      return;
    }

    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      const payload = exception.getResponse();
      const body =
        typeof payload === "string"
          ? { statusCode: status, code: defaultCode(status), message: payload }
          : {
              statusCode: status,
              code: (payload as { code?: string }).code ?? defaultCode(status),
              message:
                (payload as { message?: string | string[] }).message?.toString() ??
                exception.message,
              ...((payload as { details?: unknown }).details !== undefined
                ? { details: (payload as { details?: unknown }).details }
                : {}),
            };
      const retryAfter =
        typeof payload === "object" && payload !== null
          ? (payload as { retryAfter?: unknown }).retryAfter
          : undefined;
      if (typeof retryAfter === "number" && Number.isFinite(retryAfter) && retryAfter > 0) {
        response.setHeader("retry-after", String(Math.ceil(retryAfter)));
      }
      send(status, body);
      return;
    }

    // body-parser errors (oversized or unparseable bodies) are plain errors
    // carrying a 4xx status; map them instead of reporting an internal error.
    const parserStatus =
      (exception as { statusCode?: unknown }).statusCode ??
      (exception as { status?: unknown }).status;
    if (typeof parserStatus === "number" && parserStatus >= 400 && parserStatus < 500) {
      send(parserStatus, {
        statusCode: parserStatus,
        code: defaultCode(parserStatus),
        message: parserStatus === 413 ? "request body too large" : "invalid request",
      });
      return;
    }

    // Same id as the `http_request` log line and the `x-request-id` header.
    this.logger.error(
      JSON.stringify({
        event: "http_error",
        requestId,
        method: request?.method ?? "unknown",
        route: request?.route?.path ?? "unmatched",
        status: HttpStatus.INTERNAL_SERVER_ERROR,
        code: "INTERNAL",
        error: exception instanceof Error ? exception.stack ?? exception.message : String(exception),
      }),
    );
    send(HttpStatus.INTERNAL_SERVER_ERROR, {
      statusCode: 500,
      code: "INTERNAL",
      message: "internal server error",
    });
  }
}

function headerRequestId(response: Response): string | undefined {
  const value =
    typeof response.getHeader === "function" ? response.getHeader("x-request-id") : undefined;
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

export function defaultCode(status: number): string {
  switch (status) {
    case 400:
      return "BAD_REQUEST";
    case 401:
      return "UNAUTHORIZED";
    case 403:
      return "FORBIDDEN";
    case 404:
      return "NOT_FOUND";
    case 409:
      return "CONFLICT";
    case 413:
      return "PAYLOAD_TOO_LARGE";
    case 422:
      return "UNPROCESSABLE_ENTITY";
    case 429:
      return "RATE_LIMITED";
    case 500:
      return "INTERNAL";
    case 502:
      return "BAD_GATEWAY";
    case 503:
      return "NOT_CONFIGURED";
    default:
      return "INTERNAL";
  }
}

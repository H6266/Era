/**
 * Standardized API response helpers for the ERA v1 API.
 *
 * Success envelope:
 *   { data: T, meta: { requestId: string } }
 *
 * Error envelope:
 *   { data: null, error: { code: string, message: string, issues?: Record<string, string[]> }, meta: { requestId: string } }
 */

import { type Request, type Response, type NextFunction } from "express";
import { ZodError } from "zod";

export type ErrorCode =
  | "validation_error"
  | "unauthorized"
  | "forbidden"
  | "not_found"
  | "conflict"
  | "rate_limit_exceeded"
  | "internal_error"
  | "provider_unavailable"
  | "payment_method_unavailable"
  | "idempotency_key_conflict"
  | "idempotency_key_failed"
  | "request_in_progress"
  | "refund_outcome_unknown"
  | "refund_amount_exceeds_remaining"
  | "rate_limit_unavailable"
  | "authentication_not_configured"
  | "invalid_auth_intent"
  | "csrf_validation_failed"
  | "delivery_not_replayable";

export interface ApiMeta {
  requestId: string;
}

export interface ApiSuccessResponse<T = unknown> {
  data: T;
  meta: ApiMeta;
  error: null;
}

export interface ApiErrorResponse {
  data: null;
  error: {
    code: ErrorCode;
    message: string;
    issues?: Record<string, string[]>;
  };
  meta: ApiMeta;
}

export type ApiResponse<T = unknown> = ApiSuccessResponse<T> | ApiErrorResponse;

function getRequestId(req: Request): string {
  return (typeof req.id === "string" && req.id.length > 0) ? req.id : "unknown";
}

/** Send a standardized success response. */
export function apiResponse<T>(
  res: Response,
  data: T,
  statusCode: number = 200,
  req?: Request | null
): void {
  const meta: ApiMeta = { requestId: req ? getRequestId(req) : "unknown" };
  res.status(statusCode).setHeader("Content-Type", "application/json");
  res.json({ data, meta, error: null } as ApiSuccessResponse<T>);
}

/** Send a standardized error response. */
export function apiError(
  res: Response,
  code: ErrorCode,
  message: string,
  statusCode: number,
  req?: Request | null,
  issues?: Record<string, string[]>
): void {
  const meta: ApiMeta = { requestId: req ? getRequestId(req) : "unknown" };
  res.status(statusCode).setHeader("Content-Type", "application/json");
  res.json({
    data: null,
    error: { code, message, ...(issues ? { issues } : {}) },
    meta,
  } as ApiErrorResponse);
}

/** Express middleware that converts thrown errors into standardized API error responses. */
export function apiErrorHandler(
  err: Error,
  _req: Request,
  res: Response,
  _next: NextFunction
): void {
  const reqId = typeof _req.id === "string" ? _req.id : "unknown";

  if (err instanceof ZodError) {
    apiError(
      res,
      "validation_error",
      "Request validation failed",
      400,
      _req,
      err.flatten().fieldErrors
    );
    return;
  }

  // Do not expose implementation details or credentials in production responses.
  const isProduction = process.env.NODE_ENV === "production";
  apiError(
    res,
    "internal_error",
    isProduction ? "An unexpected error occurred" : err.message,
    500,
    _req
  );
}

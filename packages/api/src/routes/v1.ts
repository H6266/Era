/**
 * ERA v1 API routes.
 *
 * All routes are mounted under /v1 by the main app. Standardized response
 * envelope: { data, meta: { requestId }, error }.
 */

import express, { type Request, type Response, Router } from "express";
import { z, ZodError } from "zod";
import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import {
  allowInsecureRequests,
  authorizationCodeGrant,
  buildAuthorizationUrl,
  calculatePKCECodeChallenge,
  discovery,
  randomNonce,
  randomPKCECodeVerifier,
  randomState,
  type Configuration as OidcConfiguration,
} from "openid-client";
import {
  PaymentOrchestrator,
  IdempotencyInProgressError,
  IdempotencyPayloadMismatchError,
  NoProviderAvailableError,
  ChargebackValidationError,
  RefundStateError,
  type Channel,
  type PaymentResult,
  type TransactionStatus,
  type SettlementBatch,
  type SettlementType,
  type TransferRequest,
  type TransferResult,
  type ChargebackRequest,
  type ChargebackResult,
  type WebhookEndpoint,
  type WebhookDelivery,
  type RefundPolicy,
  type ReconciliationRecord,
} from "@era/engine";
import { buildPlatform, type PlatformDeps } from "../lib/di.js";
import {
  CurrencySchema,
  SUPPORTED_CURRENCIES,
  PaymentRequestSchema,
  VerifySchema,
  PaymentStatusSchema,
  MerchantPageQuerySchema,
  SettlementListQuerySchema,
  PaymentListQuerySchema,
  CaptureSchema,
  RefundSchema,
  IdempotencyKeySchema,
  WebhookEndpointSchema,
  WebhookEndpointUpdateSchema,
  WebhookDeliveryLimitSchema,
  RefundPolicySchema,
  ReconciliationSchema,
  TransferCreateSchema,
  TransferVerifySchema,
  ChargebackCreateSchema,
  ApiKeyCreateSchema,
  PortalRoleSchema,
  type PortalRole,
  API_SCOPES,
  type ApiScope,
  PORTAL_ROLE_SCOPES,
} from "../lib/schemas.js";
import {
  authenticate,
  authenticatePortalSession,
  requireAuth,
  requireScope,
  getAuthContext,
  getPortalSettings,
  hashApiKey,
  createApiKeyMaterial,
  insertApiKeyAudit,
  type AuthContext as AuthContextType,
  PortalRoleSchema as _PortalRoleSchema,
} from "../lib/auth.js";
import { apiResponse, apiError, type ErrorCode, type ApiMeta } from "../middleware/api-response.js";

const router = Router();

/* ------------------------------------------------------------------ */
/* Platform DI                                                        */
/* ------------------------------------------------------------------ */

const deps: PlatformDeps = buildPlatform();
const {
  authPool,
  rateLimitRedis,
  orchestrator,
  routing,
  stripeAdapter,
  mtnMomoAdapter,
  close: closeEngine,
} = deps;

/* ------------------------------------------------------------------ */
/* Rate limiting                                                      */
/* ------------------------------------------------------------------ */

const RATE_LIMIT_WINDOW_MS = 60_000;
const RATE_LIMIT_MAX_REQUESTS = Number(process.env.API_RATE_LIMIT_PER_MINUTE ?? 120);
const RATE_LIMIT_IP_MAX_REQUESTS = Number(
  process.env.API_RATE_LIMIT_PER_IP_PER_MINUTE ?? Math.max(RATE_LIMIT_MAX_REQUESTS * 5, 600)
);
const AUTH_LOGIN_RATE_LIMIT = Number(process.env.ERA_AUTH_LOGIN_RATE_LIMIT_PER_MINUTE ?? 20);
const AUTH_ACCESS_REQUEST_RATE_LIMIT = Number(
  process.env.ERA_AUTH_ACCESS_REQUEST_RATE_LIMIT_PER_MINUTE ?? 5
);

function getRequestId(req: Request): string {
  return (typeof req.id === "string" && req.id.length > 0) ? req.id : "unknown";
}

async function rateLimitMiddleware(
  req: Request,
  res: Response,
  next: (err?: Error) => void
): Promise<void> {
  if (
    (process.env.NODE_ENV !== "production" && process.env.ERA_RATE_LIMIT_ENABLED !== "true") ||
    req.path === "/health" ||
    req.path === "/ready" ||
    req.path.startsWith("/webhooks/providers/")
  ) {
    next();
    return;
  }

  const apiKey = req.headers["x-api-key"];
  const buckets = [`era:rate:ip:${req.ip}`];
  const limits = [RATE_LIMIT_IP_MAX_REQUESTS];
  const isOidcStart =
    /^\/auth\/oidc(?:\/[^/]+)?\/start$/.test(req.path) ||
    /^\/admin\/auth\/oidc\/start$/.test(req.path);
  const isOidcCallback =
    /^\/auth\/oidc(?:\/[^/]+)?\/callback$/.test(req.path) ||
    /^\/admin\/auth\/oidc\/callback$/.test(req.path);
  if (isOidcStart || isOidcCallback) {
    buckets.push(`era:rate:auth:${isOidcStart && req.query.intent === "signup" ? "access-request" : "login"}:${req.ip}`);
    limits.push(
      isOidcStart && req.query.intent === "signup"
        ? AUTH_ACCESS_REQUEST_RATE_LIMIT
        : AUTH_LOGIN_RATE_LIMIT
    );
  }
  if (typeof apiKey === "string") {
    buckets.push(`era:rate:key:${hashApiKey(apiKey)}`);
    limits.push(RATE_LIMIT_MAX_REQUESTS);
  }

  try {
    if (rateLimitRedis.status === "wait") await rateLimitRedis.connect();
    const counts = await rateLimitRedis.eval(
      "local counts = {}; " +
      "for i = 1, #KEYS do " +
      "local count = redis.call('INCR', KEYS[i]); " +
      "if count == 1 then redis.call('PEXPIRE', KEYS[i], ARGV[1]); end; " +
      "counts[i] = count; end; return counts",
      buckets.length,
      ...buckets,
      RATE_LIMIT_WINDOW_MS
    ) as number[];
    const remaining = Math.min(...counts.map((count, index) => limits[index] - count));
    res.setHeader("RateLimit-Limit", Math.min(...limits));
    res.setHeader("RateLimit-Remaining", Math.max(0, remaining));
    if (counts.some((count, index) => count > limits[index])) {
      res.setHeader("Retry-After", Math.ceil(RATE_LIMIT_WINDOW_MS / 1000));
      apiError(res, "rate_limit_exceeded", "Rate limit exceeded", 429, req);
      return;
    }
    next();
  } catch (err) {
    next(err instanceof Error ? err : new Error(String(err)));
  }
}

router.use(rateLimitMiddleware);

/* ------------------------------------------------------------------ */
/* Body parsing with raw body capture for webhook verification        */
/* ------------------------------------------------------------------ */

router.use(express.json({
  verify: (_req: Request, _res: Response, buf: Buffer) => {
    (_req as Request & { rawBody?: Buffer }).rawBody = buf;
  },
}));

/* ------------------------------------------------------------------ */
/* Public webhook endpoints (formatting helpers)                      */
/* ------------------------------------------------------------------ */

function publicWebhookEndpoint(endpoint: WebhookEndpoint) {
  return {
    id: endpoint.id,
    merchantId: endpoint.merchantId,
    url: endpoint.url,
    events: endpoint.events,
    active: endpoint.active,
    createdAt: endpoint.createdAt,
    updatedAt: endpoint.updatedAt,
  };
}

function publicWebhookDelivery(delivery: WebhookDelivery) {
  return {
    id: delivery.id,
    endpointId: delivery.endpointId,
    eventType: delivery.eventType,
    payload: delivery.payload,
    status: delivery.status,
    attempts: delivery.attempts,
    replayOfId: delivery.replayOfId,
    lastError: delivery.lastError,
    responseCode: delivery.responseCode,
    responseBody: delivery.responseBody,
    scheduledAt: delivery.scheduledAt,
    deliveredAt: delivery.deliveredAt,
    createdAt: delivery.createdAt,
  };
}

function webhookDeliveryRow(row: Record<string, unknown>): WebhookDelivery {
  return {
    id: String(row.id),
    endpointId: String(row.endpoint_id),
    eventType: String(row.event_type),
    payload: row.payload,
    signature: String(row.signature),
    status: row.status as WebhookDelivery["status"],
    attempts: Number(row.attempts),
    sourceEventId: row.source_event_id == null ? undefined : String(row.source_event_id),
    replayOfId: row.replay_of_id == null ? undefined : String(row.replay_of_id),
    lastError: row.last_error == null ? undefined : String(row.last_error),
    responseCode: row.response_code == null ? undefined : Number(row.response_code),
    responseBody: row.response_body == null ? undefined : String(row.response_body),
    scheduledAt: row.scheduled_at instanceof Date ? row.scheduled_at.toISOString() : String(row.scheduled_at),
    deliveredAt: row.delivered_at == null ? undefined : (
      row.delivered_at instanceof Date ? row.delivered_at.toISOString() : String(row.delivered_at)
    ),
    createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
  };
}

function publicSettlementBatch(batch: SettlementBatch) {
  const row = batch as SettlementBatch & Partial<{
    merchant_id: string;
    total_amount: string | number;
    transaction_count: string | number;
    settlement_type: SettlementType;
    schedule_at: string | Date;
    created_at: string | Date;
    paid_at: string | Date | null;
  }>;
  const totalAmountMinor = String(row.total_amount ?? row.totalAmount);
  if (!/^\d+$/.test(totalAmountMinor)) {
    throw new Error("Settlement batch has an invalid total amount");
  }
  const totalAmount = Number(totalAmountMinor);
  const scheduleAt = row.schedule_at ?? row.scheduleAt;
  const createdAt = row.created_at ?? row.createdAt;
  const paidAt = row.paid_at ?? row.paidAt;
  const formatDate = (value: string | Date): string =>
    value instanceof Date ? value.toISOString() : value;

  return {
    id: row.id,
    merchantId: row.merchant_id ?? row.merchantId,
    currency: row.currency,
    ...(Number.isSafeInteger(totalAmount) ? { totalAmount } : {}),
    totalAmountMinor,
    transactionCount: Number(row.transaction_count ?? row.transactionCount),
    status: row.status,
    settlementType: row.settlement_type ?? row.settlementType,
    scheduleAt: formatDate(scheduleAt),
    createdAt: formatDate(createdAt),
    ...(paidAt == null ? {} : { paidAt: formatDate(paidAt) }),
  };
}

/* ------------------------------------------------------------------ */
/* Handler wrapper                                                    */
/* ------------------------------------------------------------------ */

function handler(
  fn: (req: Request, res: Response) => Promise<unknown>
) {
  return (req: Request, res: Response, next: (err?: Error) => void) => {
    Promise.resolve(fn(req, res)).catch(next);
  };
}

/* ------------------------------------------------------------------ */
/* Payments                                                           */
/* ------------------------------------------------------------------ */

router.get("/payments", requireAuth(authPool), requireScope("payments:read"), handler(async (req, res) => {
  const context = getAuthContext(req);
  const filters = PaymentListQuerySchema.parse(req.query);
  const values: Array<string | number> = [context.merchantId];
  const clauses = ["merchant_id = $1"];
  const addValue = (value: string | number): string => {
    values.push(value);
    return `$${values.length}`;
  };
  if (filters.status) clauses.push(`status = ${addValue(filters.status)}`);
  if (filters.currency) clauses.push(`currency = ${addValue(filters.currency)}`);
  if (filters.from) clauses.push(`created_at >= ${addValue(filters.from)}`);
  if (filters.to) clauses.push(`created_at <= ${addValue(filters.to)}`);
  if (filters.minAmount !== undefined) clauses.push(`amount >= ${addValue(filters.minAmount)}`);
  if (filters.maxAmount !== undefined) clauses.push(`amount <= ${addValue(filters.maxAmount)}`);
  if (filters.search) {
    const search = addValue(`%${filters.search}%`);
    clauses.push(`(id ILIKE ${search} OR COALESCE(provider_reference, '') ILIKE ${search}
      OR COALESCE(customer_id, '') ILIKE ${search} OR COALESCE(description, '') ILIKE ${search})`);
  }
  const whereClause = clauses.join(" AND ");
  const count = await authPool.query(
    `SELECT COUNT(*)::TEXT AS total FROM transactions WHERE ${whereClause}`,
    values
  );
  const pageValues = [...values];
  pageValues.push(filters.limit, (filters.page - 1) * filters.limit);
  const transactions = await authPool.query(
    `SELECT id, status, amount::TEXT AS amount_minor, currency, channel, provider,
            provider_reference, customer_id, description, created_at, updated_at,
            authorized_at, captured_at, settled_at, failure_reason
     FROM transactions
     WHERE ${whereClause}
     ORDER BY created_at DESC, id DESC
     LIMIT $${pageValues.length - 1} OFFSET $${pageValues.length}`,
    pageValues
  );
  const total = Number(count.rows[0].total);
  apiResponse(res, {
    transactions: transactions.rows.map((row) => ({
      id: row.id,
      status: row.status,
      amountMinor: row.amount_minor,
      currency: row.currency,
      paymentMethod: row.channel,
      provider: row.provider,
      providerReference: row.provider_reference,
      customerId: row.customer_id,
      description: row.description,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      authorizedAt: row.authorized_at,
      capturedAt: row.captured_at,
      settledAt: row.settled_at,
      failureReason: row.failure_reason,
    })),
    pagination: {
      page: filters.page,
      limit: filters.limit,
      total,
      totalPages: Math.ceil(total / filters.limit),
    },
  }, 200, req);
}));

router.post("/payments/initiate", requireAuth(authPool), requireScope("payments:write"), handler(async (req: Request, res: Response) => {
  const parsed = PaymentRequestSchema.parse(req.body);
  if (parsed.merchantId !== getAuthContext(req).merchantId) {
    apiError(res, "forbidden", "merchantId does not match API key", 403, req);
    return;
  }
  const { result, fromCache } = await orchestrator.initiate(parsed);
  apiResponse(res, { result, fromCache }, fromCache ? 200 : 201, req);
}));

router.post("/payments/verify", requireAuth(authPool), requireScope("payments:read"), handler(async (req: Request, res: Response) => {
  const body = VerifySchema.parse(req.body);
  const { transactionId } = req.body as { transactionId: string };
  const snapshot = await orchestrator.getTransaction(transactionId);
  if (!snapshot) {
    apiError(res, "not_found", "Transaction not found", 404, req);
    return;
  }
  if (snapshot.merchantId !== getAuthContext(req).merchantId) {
    apiError(res, "forbidden", "payment does not belong to merchant", 403, req);
    return;
  }
  const result = await orchestrator.verify(transactionId, body.providerReference);
  apiResponse(res, { result }, 200, req);
}));

router.post("/payments/:id/capture", requireAuth(authPool), requireScope("payments:write"), handler(async (req: Request, res: Response) => {
  const { id } = req.params;
  const snapshot = await orchestrator.getTransaction(id);
  if (!snapshot) {
    apiError(res, "not_found", "Transaction not found", 404, req);
    return;
  }
  if (snapshot.merchantId !== getAuthContext(req).merchantId) {
    apiError(res, "forbidden", "payment does not belong to merchant", 403, req);
    return;
  }
  const { amount } = CaptureSchema.parse(req.body);
  const result = await orchestrator.capture(id, amount);
  apiResponse(res, { result }, 200, req);
}));

router.post("/payments/:id/refund", requireAuth(authPool), requireScope("refunds:write"), handler(async (req: Request, res: Response) => {
  const { id } = req.params;
  const context = getAuthContext(req);
  const snapshot = await orchestrator.getTransaction(id);
  if (!snapshot) {
    apiError(res, "not_found", "Transaction not found", 404, req);
    return;
  }
  if (snapshot.merchantId !== context.merchantId) {
    apiError(res, "forbidden", "payment does not belong to merchant", 403, req);
    return;
  }
  const { amount } = RefundSchema.parse(req.body);
  const idempotencyKey = IdempotencyKeySchema.parse(
    req.get("Idempotency-Key") ?? randomUUID()
  );
  res.setHeader("Idempotency-Key", idempotencyKey);
  const lockNames = [
    `refund-key:${context.merchantId}:${hashApiKey(idempotencyKey)}`,
    `refund-transaction:${context.merchantId}:${id}`,
  ];
  const client = await authPool.connect();
  const acquiredLocks: string[] = [];
  let reservedRefundId: string | undefined;
  try {
    for (const lockName of lockNames) {
      await client.query("SELECT pg_advisory_lock(hashtextextended($1, 0))", [lockName]);
      acquiredLocks.push(lockName);
    }

    const existing = await client.query(
      `SELECT id, transaction_id, amount::TEXT AS amount_minor, status, result
       FROM refunds
       WHERE merchant_id = $1 AND idempotency_key_hash = $2`,
      [context.merchantId, hashApiKey(idempotencyKey)]
    );
    const existingRefund = existing.rows[0];
    if (existingRefund) {
      if (existingRefund.transaction_id !== id || existingRefund.amount_minor !== String(amount)) {
        apiError(res, "idempotency_key_conflict", "This idempotency key was already used for a different refund request", 409, req);
        return;
      }
      if (existingRefund.status === "completed" && existingRefund.result) {
        apiResponse(res, {
          result: existingRefund.result,
          refund: { id: existingRefund.id, status: existingRefund.status },
          fromCache: true,
        }, 200, req);
        return;
      }
      apiError(res, existingRefund.status === "failed" ? "idempotency_key_failed" : "refund_outcome_unknown",
        existingRefund.status === "failed"
          ? "This refund request failed; use a new key after reviewing the failure"
          : "This refund request is still being processed or needs verification. Do not retry with a new key yet.",
        409, req);
      return;
    }

    const transaction = await client.query(
      `SELECT amount::TEXT AS amount_minor, currency, status
       FROM transactions
       WHERE id = $1 AND merchant_id = $2`,
      [id, context.merchantId]
    );
    const transactionRow = transaction.rows[0];
    if (!transactionRow) {
      apiError(res, "not_found", "Transaction not found", 404, req);
      return;
    }
    const [ledgerRefunds, unresolvedRefunds] = await Promise.all([
      client.query(
        `SELECT COALESCE(SUM(credit), 0)::TEXT AS amount_minor
         FROM ledger_entries
         WHERE transaction_id = $1
           AND account = 'merchant:' || $2
           AND credit > 0
           AND reference LIKE 'refund:%'`,
        [id, context.merchantId]
      ),
      client.query(
        `SELECT COALESCE(SUM(amount), 0)::TEXT AS amount_minor
         FROM refunds
         WHERE merchant_id = $1 AND transaction_id = $2
           AND status IN ('processing', 'unknown')`,
        [context.merchantId, id]
      ),
    ]);
    const alreadyRefunded = BigInt(ledgerRefunds.rows[0].amount_minor);
    const reservedAmount = BigInt(unresolvedRefunds.rows[0].amount_minor);
    if (reservedAmount > 0n) {
      apiError(res, "refund_outcome_unknown",
        "An earlier refund has an unresolved provider outcome. Verify it before submitting another refund.",
        409, req);
      return;
    }
    if (!["captured", "settled", "partially_refunded"].includes(transactionRow.status)) {
      apiError(res, "conflict", `Refund is invalid from transaction status ${transactionRow.status}`, 409, req);
      return;
    }
    const remaining = BigInt(transactionRow.amount_minor) - alreadyRefunded - reservedAmount;
    if (BigInt(amount) > remaining) {
      apiError(res, "refund_amount_exceeds_remaining",
        "The requested refund exceeds the amount remaining after completed and unresolved refunds",
        409, req);
      return;
    }

    reservedRefundId = randomUUID();
    await client.query(
      `INSERT INTO refunds
         (id, merchant_id, transaction_id, idempotency_key_hash, amount, currency, status)
       VALUES ($1, $2, $3, $4, $5, $6, 'processing')`,
      [
        reservedRefundId,
        context.merchantId,
        id,
        hashApiKey(idempotencyKey),
        amount,
        transactionRow.currency,
      ]
    );
    let result: PaymentResult;
    try {
      result = await orchestrator.refund(id, amount, {
        id: reservedRefundId,
        idempotencyKeyHash: hashApiKey(idempotencyKey),
      });
    } catch (error) {
      if (error instanceof RefundStateError) {
        await client.query(
          `UPDATE refunds SET status = 'failed', last_error = 'Refund rejected for transaction state', updated_at = NOW()
           WHERE id = $1`,
          [reservedRefundId]
        );
        apiError(res, "conflict", error.message, 409, req);
        return;
      }
      const validationErrors = [
        "Partial refunds not allowed",
        "exceeds maximum percentage",
        "exceeds maximum amount",
        "Refund window",
        "exceeds 50%",
      ];
      if (error instanceof Error && validationErrors.some((message) => error.message.includes(message))) {
        await client.query(
          `UPDATE refunds SET status = 'failed', last_error = 'Refund policy rejected the request', updated_at = NOW()
           WHERE id = $1`,
          [reservedRefundId]
        );
        throw error;
      }
      await client.query(
        `UPDATE refunds SET status = 'unknown', last_error = 'Provider outcome requires verification', updated_at = NOW()
         WHERE id = $1`,
        [reservedRefundId]
      );
      (req as any).log.error(
        { refundId: reservedRefundId, transactionId: id },
        "Refund provider outcome requires verification"
      );
      apiError(res, "refund_outcome_unknown",
        "ERA could not confirm the provider outcome. Verify the payment before submitting another refund.",
        503, req, reservedRefundId ? { refundId: [reservedRefundId] } : undefined);
      return;
    }

    await client.query(
      `UPDATE refunds
       SET status = 'completed', provider_reference = $2, result = $3, updated_at = NOW()
       WHERE id = $1`,
      [reservedRefundId, result.providerReference ?? null, JSON.stringify(result)]
    );
    apiResponse(res, {
      result,
      refund: { id: reservedRefundId, status: "completed" },
      fromCache: false,
    }, 200, req);
  } finally {
    try {
      for (const lockName of acquiredLocks.reverse()) {
        await client.query("SELECT pg_advisory_unlock(hashtextextended($1, 0))", [lockName]);
      }
    } catch (error) {
      client.release(true);
      throw error;
    }
    client.release();
  }
}));

router.get("/payments/:id", requireAuth(authPool), requireScope("payments:read"), handler(async (req: Request, res: Response) => {
  const { id } = req.params;
  const { merchantId } = getAuthContext(req);
  const snapshot = await orchestrator.getTransaction(id);
  if (!snapshot) {
    apiError(res, "not_found", "Transaction not found", 404, req);
    return;
  }
  if (snapshot.merchantId !== merchantId) {
    apiError(res, "forbidden", "payment does not belong to merchant", 403, req);
    return;
  }
  const result = await authPool.query(
    `SELECT t.id, t.merchant_id, t.status, t.amount::TEXT AS amount_minor, t.currency,
            t.channel, t.provider, t.provider_reference, t.customer_id, t.description,
            t.created_at, t.updated_at, t.authorized_at, t.captured_at, t.settled_at,
            t.failure_reason,
            COALESCE(refund_ledger.amount_minor, '0') AS refunded_amount_minor,
            COALESCE(unresolved_refunds.amount_minor, '0') AS reserved_refund_amount_minor
     FROM transactions t
     LEFT JOIN (
       SELECT transaction_id, SUM(credit)::TEXT AS amount_minor
       FROM ledger_entries
       WHERE account = 'merchant:' || $2 AND credit > 0 AND reference LIKE 'refund:%'
       GROUP BY transaction_id
     ) refund_ledger ON refund_ledger.transaction_id = t.id
     LEFT JOIN (
       SELECT transaction_id, SUM(amount)::TEXT AS amount_minor
       FROM refunds
       WHERE merchant_id = $2 AND status IN ('processing', 'unknown')
       GROUP BY transaction_id
     ) unresolved_refunds ON unresolved_refunds.transaction_id = t.id
     WHERE t.id = $1 AND t.merchant_id = $2`,
    [id, merchantId]
  );
  const row = result.rows[0];
  if (!row) {
    apiError(res, "not_found", "Transaction not found", 404, req);
    return;
  }
  const refundedAmount = BigInt(row.refunded_amount_minor);
  const reservedRefundAmount = BigInt(row.reserved_refund_amount_minor);
  const refundableAmount = BigInt(row.amount_minor) - refundedAmount - reservedRefundAmount;
  apiResponse(res, {
    ...snapshot,
    id: row.id,
    merchantId: row.merchant_id,
    status: row.status,
    amountMinor: row.amount_minor,
    currency: row.currency,
    paymentMethod: row.channel,
    provider: row.provider,
    providerReference: row.provider_reference,
    customerId: row.customer_id,
    description: row.description,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    authorizedAt: row.authorized_at,
    capturedAt: row.captured_at,
    settledAt: row.settled_at,
    failureReason: row.failure_reason,
    refundedAmountMinor: refundedAmount.toString(),
    reservedRefundAmountMinor: reservedRefundAmount.toString(),
    refundableAmountMinor: (refundableAmount > 0n ? refundableAmount : 0n).toString(),
  }, 200, req);
}));

/* ------------------------------------------------------------------ */
/* Refunds                                                            */
/* ------------------------------------------------------------------ */

router.get("/refunds", requireAuth(authPool), requireScope("refunds:read"), handler(async (req, res) => {
  const { merchantId } = getAuthContext(req);
  const pagination = MerchantPageQuerySchema.parse(req.query);
  const parameters = [merchantId, pagination.limit, (pagination.page - 1) * pagination.limit];
  const refundFeed = `
    WITH refund_feed AS (
      SELECT r.id::TEXT AS id, r.transaction_id, r.amount::TEXT AS amount_minor,
             r.currency, r.status, r.provider_reference, r.last_error, r.created_at,
             'refund_record'::TEXT AS source
      FROM refunds r
      WHERE r.merchant_id = $1
      UNION ALL
      SELECT ('legacy:' || t.id)::TEXT AS id, t.id AS transaction_id,
             SUM(le.credit)::TEXT AS amount_minor, t.currency, 'completed'::TEXT AS status,
             t.provider_reference, NULL::TEXT AS last_error, MAX(le.created_at) AS created_at,
             'ledger_aggregate'::TEXT AS source
      FROM ledger_entries le
      JOIN transactions t ON t.id = le.transaction_id
      WHERE t.merchant_id = $1
        AND le.account = 'merchant:' || $1
        AND le.credit > 0
        AND le.reference LIKE 'refund:%'
        AND NOT EXISTS (
          SELECT 1 FROM refunds r WHERE r.transaction_id = t.id
        )
      GROUP BY t.id, t.currency, t.provider_reference
    )
  `;
  const count = await authPool.query(`${refundFeed} SELECT COUNT(*)::TEXT AS total FROM refund_feed`, [merchantId]);
  const refunds = await authPool.query(
    `${refundFeed}
     SELECT id, transaction_id, amount_minor, currency, status, provider_reference,
            last_error, created_at, source
     FROM refund_feed
     ORDER BY created_at DESC, id DESC
     LIMIT $2 OFFSET $3`,
    parameters
  );
  const total = Number(count.rows[0].total);
  apiResponse(res, {
    refunds: refunds.rows.map((row) => ({
      id: row.id,
      transactionId: row.transaction_id,
      status: row.status,
      currency: row.currency,
      providerReference: row.provider_reference,
      amountMinor: row.amount_minor,
      lastError: row.last_error,
      createdAt: row.created_at,
      source: row.source,
    })),
    pagination: {
      page: pagination.page,
      limit: pagination.limit,
      total,
      totalPages: Math.ceil(total / pagination.limit),
    },
  }, 200, req);
}));

/* ------------------------------------------------------------------ */
/* API Keys                                                           */
/* ------------------------------------------------------------------ */

router.get("/api-keys", requireAuth(authPool), requireScope("api_keys:read"), handler(async (req, res) => {
  const context = getAuthContext(req);
  const result = await authPool.query(
    `SELECT id, key_prefix, name, scopes,
            CASE
              WHEN status = 'active' AND expires_at IS NOT NULL AND expires_at <= NOW()
                THEN 'expired'
              ELSE status
            END AS status,
            expires_at, last_used_at, created_at
     FROM api_keys
     WHERE merchant_id = $1
     ORDER BY created_at DESC`,
    [context.merchantId]
  );
  apiResponse(res, { apiKeys: result.rows }, 200, req);
}));

router.get("/api-keys/audit", requireAuth(authPool), requireScope("api_keys:read"), handler(async (req, res) => {
  const context = getAuthContext(req);
  const result = await authPool.query(
    `SELECT id, api_key_id, actor_api_key_id, actor_user_id, action, correlation_id, created_at
     FROM api_key_audit_events
     WHERE merchant_id = $1
     ORDER BY created_at DESC
     LIMIT 100`,
    [context.merchantId]
  );
  apiResponse(res, { events: result.rows }, 200, req);
}));

router.post("/api-keys", requireAuth(authPool), requireScope("api_keys:write"), handler(async (req, res) => {
  const context = getAuthContext(req);
  const parsed = ApiKeyCreateSchema.parse(req.body);
  if (parsed.scopes.some((scope) => !context.scopes.includes(scope))) {
    apiError(res, "forbidden", "API keys cannot grant scopes the caller does not have", 403, req);
    return;
  }

  const key = createApiKeyMaterial();
  const id = randomUUID();
  const client = await authPool.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      `INSERT INTO api_keys (id, merchant_id, key_hash, key_prefix, name, scopes, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [id, context.merchantId, key.hash, key.prefix, parsed.name, parsed.scopes, parsed.expiresAt ?? null]
    );
    await insertApiKeyAudit(
      client,
      context.merchantId,
      id,
      context,
      "created",
      getRequestId(req)
    );
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
  apiResponse(res, {
    apiKey: {
      id,
      key: key.value,
      prefix: key.prefix,
      name: parsed.name,
      scopes: parsed.scopes,
      expiresAt: parsed.expiresAt ?? null,
    },
  }, 201, req);
}));

router.post("/api-keys/:id/rotate", requireAuth(authPool), requireScope("api_keys:write"), handler(async (req, res) => {
  const context = getAuthContext(req);
  const client = await authPool.connect();
  try {
    await client.query("BEGIN");
    const result = await client.query(
      `SELECT id, name, scopes, expires_at
       FROM api_keys
       WHERE id = $1 AND merchant_id = $2 AND status = 'active'
         AND (expires_at IS NULL OR expires_at > NOW())
       FOR UPDATE`,
      [req.params.id, context.merchantId]
    );
    const existing = result.rows[0];
    if (!existing) {
      await client.query("ROLLBACK");
      apiError(res, "not_found", "API key not found", 404, req);
      return;
    }
    if (existing.id === context.apiKeyId) {
      await client.query("ROLLBACK");
      apiError(res, "conflict", "Use another active key to rotate this key", 409, req);
      return;
    }

    const scopes = z.array(z.enum(API_SCOPES)).parse(existing.scopes);
    if (scopes.some((scope) => !context.scopes.includes(scope))) {
      await client.query("ROLLBACK");
      apiError(res, "forbidden", "Caller cannot rotate a key with broader scopes", 403, req);
      return;
    }

    const key = createApiKeyMaterial();
    const id = randomUUID();
    await client.query(
      `INSERT INTO api_keys (id, merchant_id, key_hash, key_prefix, name, scopes, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [id, context.merchantId, key.hash, key.prefix, existing.name, scopes, existing.expires_at]
    );
    await client.query(`UPDATE api_keys SET status = 'revoked' WHERE id = $1`, [existing.id]);
    const correlationId = getRequestId(req);
    await insertApiKeyAudit(client, context.merchantId, existing.id, context, "rotated", correlationId);
    await insertApiKeyAudit(client, context.merchantId, id, context, "created", correlationId);
    await client.query("COMMIT");
    apiResponse(res, {
      apiKey: {
        id,
        key: key.value,
        prefix: key.prefix,
        name: existing.name,
        scopes,
        expiresAt: existing.expires_at,
      },
    }, 201, req);
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}));

router.delete("/api-keys/:id", requireAuth(authPool), requireScope("api_keys:write"), handler(async (req, res) => {
  const context = getAuthContext(req);
  if (req.params.id === context.apiKeyId) {
    apiError(res, "conflict", "Use another active key to revoke this key", 409, req);
    return;
  }
  const client = await authPool.connect();
  try {
    await client.query("BEGIN");
    const result = await client.query(
      `UPDATE api_keys SET status = 'revoked'
       WHERE id = $1 AND merchant_id = $2 AND status = 'active'
       RETURNING id`,
      [req.params.id, context.merchantId]
    );
    if (!result.rows[0]) {
      await client.query("ROLLBACK");
      apiError(res, "not_found", "API key not found", 404, req);
      return;
    }
    await insertApiKeyAudit(
      client,
      context.merchantId,
      req.params.id,
      context,
      "revoked",
      getRequestId(req)
    );
    await client.query("COMMIT");
    res.status(204).send();
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}));

/* ------------------------------------------------------------------ */
/* Webhook endpoints                                                  */
/* ------------------------------------------------------------------ */

router.post("/webhooks", requireAuth(authPool), requireScope("webhooks:write"), handler(async (req: Request, res: Response) => {
  const parsed = WebhookEndpointSchema.parse(req.body);
  const endpoint = await orchestrator.createWebhookEndpoint(
    getAuthContext(req).merchantId,
    parsed.url,
    parsed.secret,
    parsed.events
  );
  apiResponse(res, { endpoint }, 201, req);
}));

router.get("/webhooks", requireAuth(authPool), requireScope("webhooks:read"), handler(async (req, res) => {
  const endpoints = await orchestrator.getWebhookEndpoints(getAuthContext(req).merchantId);
  apiResponse(res, { endpoints: endpoints.map(publicWebhookEndpoint) }, 200, req);
}));

router.get(
  "/webhooks/:id/deliveries",
  requireAuth(authPool),
  requireScope("webhooks:read"),
  handler(async (req: Request, res: Response) => {
    const endpoints = await orchestrator.getWebhookEndpoints(getAuthContext(req).merchantId);
    if (!endpoints.some((endpoint) => endpoint.id === req.params.id)) {
      apiError(res, "not_found", "Webhook endpoint not found", 404, req);
      return;
    }
    const limit = WebhookDeliveryLimitSchema.parse(req.query.limit);
    const deliveries = await orchestrator.getWebhookDeliveries(req.params.id, limit);
    apiResponse(res, { deliveries: deliveries.map(publicWebhookDelivery) }, 200, req);
  })
);

router.post(
  "/webhooks/deliveries/:id/replay",
  requireAuth(authPool),
  requireScope("webhooks:write"),
  handler(async (req: Request, res: Response) => {
    const delivery = await orchestrator.getWebhookDelivery(req.params.id);
    if (!delivery) {
      apiError(res, "not_found", "Webhook delivery not found", 404, req);
      return;
    }
    const endpoints = await orchestrator.getWebhookEndpoints(getAuthContext(req).merchantId);
    const endpoint = endpoints.find((candidate) => candidate.id === delivery.endpointId);
    if (!endpoint) {
      apiError(res, "not_found", "Webhook endpoint not found", 404, req);
      return;
    }
    if (!endpoint.active) {
      apiError(res, "delivery_not_replayable",
        "Only deliveries for active endpoints can be replayed",
        409, req);
      return;
    }
    const existing = await authPool.query(
      `SELECT * FROM webhook_deliveries WHERE replay_of_id = $1`,
      [delivery.id]
    );
    if (existing.rows[0]) {
      apiResponse(res, { delivery: publicWebhookDelivery(webhookDeliveryRow(existing.rows[0])) }, 202, req);
      return;
    }

    const original = await authPool.query(
      `SELECT wd.*
       FROM webhook_deliveries wd
       JOIN webhook_endpoints endpoint ON endpoint.id = wd.endpoint_id
       WHERE wd.id = $1
         AND endpoint.active = TRUE`,
      [delivery.id]
    );
    if (!original.rows[0]) {
      apiError(res, "delivery_not_replayable", "Delivery could not be replayed", 409, req);
      return;
    }
    const row = original.rows[0];
    const now = new Date().toISOString();
    const replayId = randomUUID();
    const inserted = await authPool.query(
      `INSERT INTO webhook_deliveries
         (id, endpoint_id, event_type, payload, signature, status, attempts,
          source_event_id, replay_of_id, scheduled_at, created_at)
       VALUES ($1, $2, $3, $4, $5, 'pending', 0, NULL, $6, $7, $7)
       ON CONFLICT (replay_of_id) WHERE replay_of_id IS NOT NULL DO NOTHING
       RETURNING *`,
      [replayId, row.endpoint_id, row.event_type, row.payload, row.signature, delivery.id, now]
    );
    const replayRow = inserted.rows[0] ?? existing.rows[0];
    if (!replayRow) {
      const afterInsert = await authPool.query(
        `SELECT * FROM webhook_deliveries WHERE replay_of_id = $1`,
        [delivery.id]
      );
      if (!afterInsert.rows[0]) {
        apiError(res, "delivery_not_replayable", "Delivery could not be replayed", 409, req);
        return;
      }
      apiResponse(res, { delivery: publicWebhookDelivery(webhookDeliveryRow(afterInsert.rows[0])) }, 202, req);
      return;
    }
    apiResponse(res, { delivery: publicWebhookDelivery(webhookDeliveryRow(replayRow)) }, 202, req);
  })
);

router.patch("/webhooks/:id", requireAuth(authPool), requireScope("webhooks:write"), handler(async (req: Request, res: Response) => {
  const { id } = req.params;
  const endpoints = await orchestrator.getWebhookEndpoints(getAuthContext(req).merchantId);
  if (!endpoints.some((endpoint) => endpoint.id === id)) {
    apiError(res, "not_found", "Webhook endpoint not found", 404, req);
    return;
  }
  const updates = WebhookEndpointUpdateSchema.parse(req.body);
  const endpoint = await orchestrator.updateWebhookEndpoint(id, updates);
  if (!endpoint) {
    apiError(res, "not_found", "Webhook endpoint not found", 404, req);
    return;
  }
  apiResponse(res, { endpoint: publicWebhookEndpoint(endpoint) }, 200, req);
}));

router.delete("/webhooks/:id", requireAuth(authPool), requireScope("webhooks:write"), handler(async (req: Request, res: Response) => {
  const { id } = req.params;
  const endpoints = await orchestrator.getWebhookEndpoints(getAuthContext(req).merchantId);
  if (!endpoints.some((endpoint) => endpoint.id === id)) {
    apiError(res, "not_found", "Webhook endpoint not found", 404, req);
    return;
  }
  await orchestrator.deleteWebhookEndpoint(id);
  res.status(204).send();
}));

/* ------------------------------------------------------------------ */
/* Refund policies                                                    */
/* ------------------------------------------------------------------ */

router.post("/refund-policies", requireAuth(authPool), requireScope("policies:write"), handler(async (req: Request, res: Response) => {
  const parsed = RefundPolicySchema.parse(req.body);
  const policy = await orchestrator.createRefundPolicy(getAuthContext(req).merchantId, parsed);
  apiResponse(res, { policy }, 201, req);
}));

router.get("/refund-policies", requireAuth(authPool), requireScope("policies:read"), handler(async (req, res) => {
  const policy = await orchestrator.getRefundPolicy(getAuthContext(req).merchantId);
  if (!policy) {
    apiError(res, "not_found", "Refund policy not found", 404, req);
    return;
  }
  apiResponse(res, { policy }, 200, req);
}));

router.patch("/refund-policies", requireAuth(authPool), requireScope("policies:write"), handler(async (req: Request, res: Response) => {
  const parsed = RefundPolicySchema.parse(req.body);
  const policy = await orchestrator.updateRefundPolicy(getAuthContext(req).merchantId, parsed);
  if (!policy) {
    apiError(res, "not_found", "Refund policy not found", 404, req);
    return;
  }
  apiResponse(res, { policy }, 200, req);
}));

/* ------------------------------------------------------------------ */
/* Reconciliation                                                     */
/* ------------------------------------------------------------------ */

router.post("/reconciliation/:transactionId", requireAuth(authPool), requireScope("reconciliation:write"), handler(async (req: Request, res: Response) => {
  const { transactionId } = req.params;
  const snapshot = await orchestrator.getTransaction(transactionId);
  if (!snapshot) {
    apiError(res, "not_found", "Transaction not found", 404, req);
    return;
  }
  if (snapshot.merchantId !== getAuthContext(req).merchantId) {
    apiError(res, "forbidden", "payment does not belong to merchant", 403, req);
    return;
  }
  const parsed = ReconciliationSchema.parse(req.body);
  const record = await orchestrator.reconcileTransaction(
    transactionId,
    parsed.expectedStatus,
    parsed.expectedAmount,
    parsed.expectedProviderRef
  );
  apiResponse(res, { record }, 200, req);
}));

router.post("/reconciliation/:transactionId/verify-provider", requireAuth(authPool), requireScope("reconciliation:write"), handler(async (req: Request, res: Response) => {
  const { transactionId } = req.params;
  const snapshot = await orchestrator.getTransaction(transactionId);
  if (!snapshot) {
    apiError(res, "not_found", "Transaction not found", 404, req);
    return;
  }
  if (snapshot.merchantId !== getAuthContext(req).merchantId) {
    apiError(res, "forbidden", "payment does not belong to merchant", 403, req);
    return;
  }
  const record = await orchestrator.reconcileWithProvider(transactionId);
  apiResponse(res, { record }, 200, req);
}));

router.get("/reconciliation/mismatches", requireAuth(authPool), requireScope("operations:read"), handler(async (req, res) => {
  const limit = req.query.limit ? parseInt(req.query.limit as string) : 100;
  const mismatches = await orchestrator.getReconciliationMismatches(limit);
  apiResponse(res, { mismatches }, 200, req);
}));

router.post("/reconciliation/:id/resolve", requireAuth(authPool), requireScope("operations:write"), handler(async (req: Request, res: Response) => {
  const { id } = req.params;
  await orchestrator.resolveReconciliation(id, getAuthContext(req).merchantId);
  res.status(204).send();
}));

/* ------------------------------------------------------------------ */
/* Settlement                                                         */
/* ------------------------------------------------------------------ */

router.get("/settlements/:id", requireAuth(authPool), requireScope("settlements:read"), handler(async (req: Request, res: Response) => {
  const { id } = req.params;
  const settlement = await orchestrator.getSettlement(id);
  if (!settlement) {
    apiError(res, "not_found", "Settlement not found", 404, req);
    return;
  }
  const publicSettlement = publicSettlementBatch(settlement);
  if (publicSettlement.merchantId !== getAuthContext(req).merchantId) {
    apiError(res, "forbidden", "settlement does not belong to merchant", 403, req);
    return;
  }
  apiResponse(res, { settlement: publicSettlement }, 200, req);
}));

router.get("/settlements", requireAuth(authPool), requireScope("settlements:read"), handler(async (req, res) => {
  const merchantId = getAuthContext(req).merchantId;
  const { limit } = SettlementListQuerySchema.parse(req.query);
  const settlements = await orchestrator.listSettlements(merchantId, limit);
  apiResponse(res, { settlements: settlements.map(publicSettlementBatch) }, 200, req);
}));

/* ------------------------------------------------------------------ */
/* Outbox DLQ monitoring                                              */
/* ------------------------------------------------------------------ */

router.get("/outbox/dlq", requireAuth(authPool), requireScope("operations:read"), handler(async (req, res) => {
  const limit = req.query.limit ? parseInt(req.query.limit as string) : 100;
  const dlq = await orchestrator.listOutboxDLQ(limit);
  apiResponse(res, { dlq }, 200, req);
}));

/* ------------------------------------------------------------------ */
/* Transfers & Chargebacks                                            */
/* ------------------------------------------------------------------ */

router.post("/transfers/create", requireAuth(authPool), requireScope("transfers:write"), handler(async (req: Request, res: Response) => {
  const parsed = TransferCreateSchema.parse(req.body);
  if (parsed.merchantId !== getAuthContext(req).merchantId) {
    apiError(res, "forbidden", "merchantId does not match API key", 403, req);
    return;
  }
  const { fromCache, result } = await orchestrator.createTransfer(parsed);
  const status = fromCache ? 200 : 201;
  apiResponse(res, { result, fromCache }, status, req);
}));

router.get("/transfers", requireAuth(authPool), requireScope("transfers:read"), handler(async (req, res) => {
  const { limit } = SettlementListQuerySchema.parse(req.query);
  const result = await authPool.query(
    `SELECT id, merchant_id, source_account, destination_account, amount::TEXT AS amount_minor,
            currency, status, provider, provider_reference, description, metadata,
            idempotency_key, failure_reason, created_at, updated_at
     FROM transfers
     WHERE merchant_id = $1
     ORDER BY created_at DESC
     LIMIT $2`,
    [getAuthContext(req).merchantId, limit]
  );
  apiResponse(res, {
    transfers: result.rows.map((row) => ({
      id: row.id,
      merchantId: row.merchant_id,
      sourceAccount: row.source_account,
      destinationAccount: row.destination_account,
      amountMinor: row.amount_minor,
      currency: row.currency,
      status: row.status,
      provider: row.provider,
      providerReference: row.provider_reference,
      description: row.description,
      metadata: row.metadata,
      idempotencyKey: row.idempotency_key,
      failureReason: row.failure_reason,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    })),
  }, 200, req);
}));

router.get("/transfers/:id", requireAuth(authPool), requireScope("transfers:read"), handler(async (req: Request, res: Response) => {
  const result = await authPool.query(
    `SELECT id, merchant_id, source_account, destination_account, amount::TEXT AS amount_minor,
            currency, status, provider, provider_reference, description, metadata,
            idempotency_key, failure_reason, created_at, updated_at
     FROM transfers
     WHERE id = $1 AND merchant_id = $2`,
    [req.params.id, getAuthContext(req).merchantId]
  );
  const row = result.rows[0];
  if (!row) {
    apiError(res, "not_found", "Transfer not found", 404, req);
    return;
  }
  apiResponse(res, {
    transfer: {
      id: row.id,
      merchantId: row.merchant_id,
      sourceAccount: row.source_account,
      destinationAccount: row.destination_account,
      amountMinor: row.amount_minor,
      currency: row.currency,
      status: row.status,
      provider: row.provider,
      providerReference: row.provider_reference,
      description: row.description,
      metadata: row.metadata,
      idempotencyKey: row.idempotency_key,
      failureReason: row.failure_reason,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    },
  }, 200, req);
}));

router.post("/transfers/:id/verify", requireAuth(authPool), requireScope("transfers:read"), handler(async (req: Request, res: Response) => {
  const { id } = req.params;
  const transfer = await orchestrator.getTransfer(id);
  if (!transfer) {
    apiError(res, "not_found", "Transfer not found", 404, req);
    return;
  }
  if (transfer.merchantId !== getAuthContext(req).merchantId) {
    apiError(res, "forbidden", "transfer does not belong to merchant", 403, req);
    return;
  }
  const result = await orchestrator.verifyTransfer(id);
  apiResponse(res, { result }, 200, req);
}));

router.post("/chargebacks/create", requireAuth(authPool), requireScope("chargebacks:write"), handler(async (req: Request, res: Response) => {
  const parsed = ChargebackCreateSchema.parse(req.body);
  if (parsed.merchantId !== getAuthContext(req).merchantId) {
    apiError(res, "forbidden", "merchantId does not match API key", 403, req);
    return;
  }
  const result = await orchestrator.createChargeback(parsed);
  apiResponse(res, { result }, 201, req);
}));

router.get("/chargebacks", requireAuth(authPool), requireScope("chargebacks:write"), handler(async (req, res) => {
  const { limit } = SettlementListQuerySchema.parse(req.query);
  const result = await authPool.query(
    `SELECT id, transaction_id, merchant_id, amount::TEXT AS amount_minor, currency,
            reason, status, provider, provider_reference, evidence,
            evidence_submitted_at, resolved_at, created_at, updated_at
     FROM chargebacks
     WHERE merchant_id = $1
     ORDER BY created_at DESC
     LIMIT $2`,
    [getAuthContext(req).merchantId, limit]
  );
  apiResponse(res, {
    chargebacks: result.rows.map((row) => ({
      id: row.id,
      transactionId: row.transaction_id,
      merchantId: row.merchant_id,
      amountMinor: row.amount_minor,
      currency: row.currency,
      reason: row.reason,
      status: row.status,
      provider: row.provider,
      providerReference: row.provider_reference,
      evidence: row.evidence,
      evidenceSubmittedAt: row.evidence_submitted_at,
      resolvedAt: row.resolved_at,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    })),
  }, 200, req);
}));

router.get("/chargebacks/:id", requireAuth(authPool), requireScope("chargebacks:write"), handler(async (req: Request, res: Response) => {
  const result = await authPool.query(
    `SELECT id, transaction_id, merchant_id, amount::TEXT AS amount_minor, currency,
            reason, status, provider, provider_reference, evidence,
            evidence_submitted_at, resolved_at, created_at, updated_at
     FROM chargebacks
     WHERE id = $1 AND merchant_id = $2`,
    [req.params.id, getAuthContext(req).merchantId]
  );
  const row = result.rows[0];
  if (!row) {
    apiError(res, "not_found", "Chargeback not found", 404, req);
    return;
  }
  apiResponse(res, {
    chargeback: {
      id: row.id,
      transactionId: row.transaction_id,
      merchantId: row.merchant_id,
      amountMinor: row.amount_minor,
      currency: row.currency,
      reason: row.reason,
      status: row.status,
      provider: row.provider,
      providerReference: row.provider_reference,
      evidence: row.evidence,
      evidenceSubmittedAt: row.evidence_submitted_at,
      resolvedAt: row.resolved_at,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    },
  }, 200, req);
}));

router.post("/chargebacks/:id/contest", requireAuth(authPool), requireScope("chargebacks:write"), handler(async (req: Request, res: Response) => {
  const { id } = req.params;
  const existing = await orchestrator.getChargeback(id);
  if (!existing) {
    apiError(res, "not_found", "Chargeback not found", 404, req);
    return;
  }
  if (existing.merchantId !== getAuthContext(req).merchantId) {
    apiError(res, "forbidden", "chargeback does not belong to merchant", 403, req);
    return;
  }
  const { evidence } = req.body as { evidence: Record<string, unknown> };
  const result = await orchestrator.contestChargeback(id, evidence);
  apiResponse(res, { result }, 200, req);
}));

router.post("/chargebacks/:id/accept", requireAuth(authPool), requireScope("chargebacks:write"), handler(async (req: Request, res: Response) => {
  const { id } = req.params;
  const existing = await orchestrator.getChargeback(id);
  if (!existing) {
    apiError(res, "not_found", "Chargeback not found", 404, req);
    return;
  }
  if (existing.merchantId !== getAuthContext(req).merchantId) {
    apiError(res, "forbidden", "chargeback does not belong to merchant", 403, req);
    return;
  }
  const result = await orchestrator.acceptChargeback(id);
  apiResponse(res, { result }, 200, req);
}));

router.post("/chargebacks/:id/resolve", requireAuth(authPool), requireScope("chargebacks:write"), handler(async (req: Request, res: Response) => {
  const { id } = req.params;
  const existing = await orchestrator.getChargeback(id);
  if (!existing) {
    apiError(res, "not_found", "Chargeback not found", 404, req);
    return;
  }
  if (existing.merchantId !== getAuthContext(req).merchantId) {
    apiError(res, "forbidden", "chargeback does not belong to merchant", 403, req);
    return;
  }
  const { won } = req.body as { won: boolean };
  const result = await orchestrator.resolveChargeback(id, won);
  apiResponse(res, { result }, 200, req);
}));

/* ------------------------------------------------------------------ */
/* Merchant summary                                                   */
/* ------------------------------------------------------------------ */

router.get("/merchant/summary", requireAuth(authPool), requireScope("payments:read"), handler(async (req, res) => {
  const { merchantId } = getAuthContext(req);
  const [transactions, ledger] = await Promise.all([
    authPool.query(
      `SELECT currency,
              COUNT(*)::TEXT AS transaction_count,
              COUNT(*) FILTER (WHERE status IN ('pending', 'authorized'))::TEXT AS pending_count,
              COALESCE(SUM(amount) FILTER (WHERE status IN ('pending', 'authorized')), 0)::TEXT AS pending_amount_minor,
              COUNT(*) FILTER (WHERE status = 'failed')::TEXT AS failed_count,
              COUNT(*) FILTER (WHERE status = 'settled')::TEXT AS settled_count
       FROM transactions
       WHERE merchant_id = $1
       GROUP BY currency
       ORDER BY currency`,
      [merchantId]
    ),
    authPool.query(
      `SELECT t.currency,
              COUNT(DISTINCT le.transaction_id) FILTER (
                WHERE le.account = 'settlement:' || t.currency
                  AND le.reference LIKE 'capture:%'
              )::TEXT AS captured_count,
              COUNT(DISTINCT le.transaction_id) FILTER (
                WHERE le.account = 'merchant:' || t.merchant_id
                  AND le.reference LIKE 'refund:%'
              )::TEXT AS refunded_count,
              COALESCE(SUM(le.credit) FILTER (
                WHERE le.account = 'settlement:' || t.currency
                  AND le.reference LIKE 'capture:%'
              ), 0)::TEXT AS captured_gross_minor,
              COALESCE(SUM(le.debit) FILTER (
                WHERE le.account = 'settlement:' || t.currency
                  AND le.reference LIKE 'refund:%'
              ), 0)::TEXT AS refunded_minor
       FROM ledger_entries le
       JOIN transactions t ON t.id = le.transaction_id
       WHERE t.merchant_id = $1
       GROUP BY t.currency
       ORDER BY t.currency`,
      [merchantId]
    ),
  ]);
  const ledgerByCurrency = new Map(ledger.rows.map((row) => [row.currency, row]));
  const currencies = transactions.rows.map((row) => {
    const ledgerRow = ledgerByCurrency.get(row.currency);
    const capturedGrossMinor = BigInt(ledgerRow?.captured_gross_minor ?? "0");
    const refundedMinor = BigInt(ledgerRow?.refunded_minor ?? "0");
    return {
      currency: row.currency,
      transactionCount: Number(row.transaction_count),
      pendingCount: Number(row.pending_count),
      pendingAmountMinor: row.pending_amount_minor,
      failedCount: Number(row.failed_count),
      settledCount: Number(row.settled_count),
      capturedCount: Number(ledgerRow?.captured_count ?? "0"),
      capturedGrossMinor: capturedGrossMinor.toString(),
      refundedMinor: refundedMinor.toString(),
      netCapturedMinor: (capturedGrossMinor - refundedMinor).toString(),
    };
  });
  apiResponse(res, { currencies }, 200, req);
}));

/* ------------------------------------------------------------------ */
/* Inbound provider webhooks                                          */
/* ------------------------------------------------------------------ */

router.post(
  "/webhooks/providers/stripe",
  handler(async (req: Request, res: Response) => {
    if (!stripeAdapter) {
      apiError(res, "provider_unavailable", "Stripe adapter not configured", 503, req);
      return;
    }
    const signature = req.headers["stripe-signature"];
    if (typeof signature !== "string") {
      apiError(res, "unauthorized", "Missing Stripe signature header", 401, req);
      return;
    }
    const rawBody = (req as Request & { rawBody?: Buffer }).rawBody;
    if (!rawBody) {
      apiError(res, "internal_error", "Raw body not available", 500, req);
      return;
    }
    const payload = rawBody.toString("utf8");
    const stripeSecret = process.env.STRIPE_WEBHOOK_SECRET;
    if (!stripeSecret) {
      apiError(res, "internal_error", "Stripe webhook secret not configured", 500, req);
      return;
    }
    const valid = stripeAdapter.verifyWebhookSignature(signature, payload, stripeSecret);
    if (!valid) {
      apiError(res, "unauthorized", "Invalid Stripe webhook signature", 401, req);
      return;
    }
    try {
      const event = JSON.parse(payload);
      const result = await stripeAdapter.handleWebhook(event);
      res.status(200).json({ received: true });
    } catch {
      res.status(200).json({ received: true });
    }
  })
);

router.post(
  "/webhooks/providers/mtn_momo",
  handler(async (req: Request, res: Response) => {
    if (!mtnMomoAdapter) {
      apiError(res, "provider_unavailable", "MTN MoMo adapter not configured", 503, req);
      return;
    }
    const signature = req.headers["x-callback-signature"] ?? req.headers["x-signature"];
    if (typeof signature !== "string") {
      apiError(res, "unauthorized", "Missing MTN MoMo signature header", 401, req);
      return;
    }
    const rawBody = (req as Request & { rawBody?: Buffer }).rawBody;
    if (!rawBody) {
      apiError(res, "internal_error", "Raw body not available", 500, req);
      return;
    }
    const payload = rawBody.toString("utf8");
    const momoSecret = process.env.MTN_MOMO_CALLBACK_SECRET;
    if (!momoSecret) {
      apiError(res, "internal_error", "MTN MoMo callback secret not configured", 500, req);
      return;
    }
    const valid = mtnMomoAdapter.verifyWebhookSignature(signature, payload, momoSecret);
    if (!valid) {
      apiError(res, "unauthorized", "Invalid MTN MoMo webhook signature", 401, req);
      return;
    }
    try {
      const event = JSON.parse(payload);
      const result = await mtnMomoAdapter.handleWebhook(event);
      res.status(200).json({ received: true });
    } catch {
      res.status(200).json({ received: true });
    }
  })
);

export { router, closeEngine };

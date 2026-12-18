/**
 * ERA API Server
 *
 * Exposes the recommended API surface from the architecture doc:
 *   POST /payments/initiate
 *   POST /payments/verify
 *   POST /payments/:id/capture
 *   POST /payments/:id/refund
 *   GET /payments/:id
 *   POST /transfers/create
 *   POST /transfers/verify
 *   POST /chargebacks/create
 *   GET /health
 *
 * Phase 3: Adds webhook management, refund policies, reconciliation,
 * settlement scheduling, and outbox DLQ monitoring.
 */

import express, { Request, Response, NextFunction } from "express";
import helmet from "helmet";
import cors from "cors";
import pinoHttp, { stdSerializers } from "pino-http";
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
  PostgresTransactionRepository,
  PostgresLedgerRepository,
  PostgresSettlementRepository,
  PostgresSettlementBatchItemRepository,
  PostgresOutboxRepository,
  PostgresOutboxDLQRepository,
  PostgresWebhookEndpointRepository,
  PostgresWebhookDeliveryRepository,
  PostgresRefundPolicyRepository,
  PostgresReconciliationRepository,
  PostgresTransferRepository,
  PostgresChargebackRepository,
  PostgresIdempotencyStore,
  IdempotencyManager,
  IdempotencyInProgressError,
  IdempotencyPayloadMismatchError,
  SandboxCardAdapter,
  StripeAdapter,
  NoProviderAvailableError,
  ProviderRouter,
  ChargebackValidationError,
  type Channel,
  type ChannelAdapter,
  type Currency,
  type PaymentMethod,
  type PaymentRequest,
  type PaymentResult,
  type TransactionStatus,
  type OutboxEntry,
  type WebhookEndpoint,
  type WebhookDelivery,
  type RefundPolicy,
  type ReconciliationRecord,
  type SettlementBatch,
  type SettlementType,
  type TransferRequest,
  type TransferResult,
  type ChargebackRequest,
  type ChargebackResult,
} from "@era/engine";
import Redis from "ioredis";
import { Pool, type PoolClient } from "pg";
import { Kafka, logLevel, Producer } from "kafkajs";
import { createPlatformAdminRouter } from "./platform-admin.js";

/* ------------------------------------------------------------------ */
/* Validation schemas                                                 */
/* ------------------------------------------------------------------ */

const CurrencySchema = z.enum(["USD", "NGN", "GHS", "KES", "UGX", "ZAR"]);
const SUPPORTED_CURRENCIES: readonly Currency[] = ["USD", "NGN", "GHS", "KES", "UGX", "ZAR"];

const PaymentRequestSchema = z.object({
  idempotencyKey: z.string().min(1),
  merchantId: z.string().min(1),
  amount: z.number().positive(),
  currency: CurrencySchema,
  paymentMethod: z.enum(["card", "bank_transfer", "mobile_money", "ussd", "qr", "tap"]),
  description: z.string().optional(),
  customerId: z.string().optional(),
  metadata: z.record(z.string(), z.string()).optional(),
  returnUrl: z.string().url().optional(),
  callbackUrl: z.string().url().optional(),
});

const VerifySchema = z.object({
  providerReference: z.string().optional(),
});

const PaymentStatusSchema = z.enum([
  "pending", "authorized", "captured", "settled", "failed",
  "refunded", "partially_refunded", "chargebacked", "cancelled",
]);
const MerchantPageQuerySchema = z.object({
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(25),
}).strict();
const SettlementListQuerySchema = z.object({
  limit: z.coerce.number().int().safe().min(1).default(50),
}).strict();
const PaymentListQuerySchema = MerchantPageQuerySchema.extend({
  status: PaymentStatusSchema.optional(),
  currency: CurrencySchema.optional(),
  search: z.string().trim().min(1).max(100).optional(),
  from: z.string().datetime().optional(),
  to: z.string().datetime().optional(),
  minAmount: z.coerce.number().int().nonnegative().safe().optional(),
  maxAmount: z.coerce.number().int().nonnegative().safe().optional(),
}).strict().refine(
  (value) => !value.from || !value.to || value.from <= value.to,
  { message: "from must be earlier than or equal to to", path: ["from"] }
).refine(
  (value) => value.minAmount === undefined || value.maxAmount === undefined ||
    value.minAmount <= value.maxAmount,
  { message: "minAmount must be less than or equal to maxAmount", path: ["minAmount"] }
);

const CaptureSchema = z.object({
  amount: z.number().positive(),
});

const RefundSchema = z.object({
  amount: z.number().int().positive().safe(),
}).strict();
const IdempotencyKeySchema = z.string().trim().min(1).max(255);

const WebhookEndpointSchema = z.object({
  url: z.string().url(),
  secret: z.string().min(16),
  events: z.array(z.string()).min(1),
});
const WebhookEndpointUpdateSchema = z.object({
  url: z.string().url().optional(),
  secret: z.string().min(16).optional(),
  events: z.array(z.string()).min(1).optional(),
  active: z.boolean().optional(),
}).strict().refine(
  (value) => Object.keys(value).length > 0,
  { message: "At least one webhook endpoint field must be provided" }
);
const WebhookDeliveryLimitSchema = z.coerce.number().int().min(1).max(100).default(50);

const RefundPolicySchema = z.object({
  maxRefundPercentage: z.number().int().min(1).max(100).optional(),
  maxRefundAmount: z.number().int().positive().optional(),
  allowPartialRefunds: z.boolean().optional(),
  refundWindowDays: z.number().int().positive().optional(),
});

const ReconciliationSchema = z.object({
  expectedStatus: z.enum([
    "pending", "authorized", "captured", "settled", "failed",
    "refunded", "partially_refunded", "chargebacked", "cancelled"
  ]),
  expectedAmount: z.number().int().safe().positive(),
  expectedProviderRef: z.string().optional(),
});

const TransferCreateSchema = z.object({
  idempotencyKey: z.string().min(1),
  merchantId: z.string().min(1),
  sourceAccount: z.string().min(1),
  destinationAccount: z.string().min(1),
  amount: z.number().positive(),
  currency: CurrencySchema,
  description: z.string().optional(),
  metadata: z.record(z.string(), z.string()).optional(),
});

const TransferVerifySchema = z.object({
  // No body needed for verify, just transferId in params
});

const ChargebackCreateSchema = z.object({
  transactionId: z.string().uuid(),
  merchantId: z.string().min(1),
  amount: z.number().positive(),
  currency: CurrencySchema,
  reason: z.enum(["fraud", "not_received", "duplicate", "product_not_as_described", "credit_not_processed", "general"]),
  evidence: z.record(z.string(), z.unknown()).optional(),
});

/* ------------------------------------------------------------------ */
/* Authentication — API key based                                     */
/* ------------------------------------------------------------------ */

interface AuthContext {
  merchantId: string;
  apiKeyId?: string;
  userId?: string;
  sessionId?: string;
  sessionToken?: string;
  authProvider?: OidcProvider;
  portalUser?: {
    email: string;
    displayName: string;
  };
  authType: "api_key" | "portal_session";
  scopes: ApiScope[];
}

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

const API_SCOPES = [
  "payments:write",
  "payments:read",
  "refunds:read",
  "refunds:write",
  "webhooks:write",
  "webhooks:read",
  "policies:write",
  "policies:read",
  "transfers:write",
  "transfers:read",
  "chargebacks:write",
  "reconciliation:write",
  "reconciliation:read",
  "settlements:read",
  "operations:read",
  "operations:write",
  "api_keys:read",
  "api_keys:write",
] as const;
type ApiScope = (typeof API_SCOPES)[number];
const API_KEY_SCOPES = [...API_SCOPES];
const PortalRoleSchema = z.enum(["owner", "admin", "developer", "finance", "viewer"]);
type PortalRole = z.infer<typeof PortalRoleSchema>;

const PORTAL_ROLE_SCOPES: Record<PortalRole, ApiScope[]> = {
  owner: [
    "payments:read", "payments:write", "refunds:read", "refunds:write", "webhooks:read", "webhooks:write",
    "policies:read", "policies:write", "transfers:read", "transfers:write",
    "chargebacks:write", "reconciliation:read", "reconciliation:write",
    "settlements:read", "api_keys:read", "api_keys:write",
  ],
  admin: [
    "payments:read", "payments:write", "refunds:read", "refunds:write", "webhooks:read", "webhooks:write",
    "policies:read", "policies:write", "transfers:read", "transfers:write",
    "chargebacks:write", "reconciliation:read", "reconciliation:write",
    "settlements:read", "api_keys:read", "api_keys:write",
  ],
  developer: [
    "payments:read", "payments:write", "webhooks:read", "webhooks:write",
    "api_keys:read", "api_keys:write",
  ],
  finance: [
    "payments:read", "refunds:read", "refunds:write", "transfers:read", "chargebacks:write",
    "reconciliation:read", "reconciliation:write", "settlements:read",
  ],
  viewer: [
    "payments:read", "refunds:read", "webhooks:read", "reconciliation:read", "settlements:read",
  ],
};

interface PortalSettings {
  portalOrigin: string;
  sessionSecret: string;
}

type OidcProvider = "google" | "apple" | "custom";
type OidcIntent = "login" | "signup";

const OIDC_PROVIDER_ENVIRONMENT_VARIABLES: Record<OidcProvider, readonly string[]> = {
  google: ["ERA_GOOGLE_CLIENT_ID", "ERA_GOOGLE_CLIENT_SECRET", "ERA_GOOGLE_REDIRECT_URI"],
  apple: ["ERA_APPLE_CLIENT_ID", "ERA_APPLE_CLIENT_SECRET", "ERA_APPLE_REDIRECT_URI"],
  custom: [
    "ERA_OIDC_ISSUER",
    "ERA_OIDC_CLIENT_ID",
    "ERA_OIDC_CLIENT_SECRET",
    "ERA_OIDC_REDIRECT_URI",
  ],
};

interface OidcProviderSettings extends PortalSettings {
  provider: OidcProvider;
  issuer: URL;
  clientId: string;
  clientSecret: string;
  redirectUri: URL;
}

const PORTAL_SESSION_COOKIE = "era_portal_session";
const PORTAL_SESSION_DURATION_SECONDS = 8 * 60 * 60;
const oidcConfigurationPromises = new Map<string, Promise<OidcConfiguration>>();

const ApiKeyCreateSchema = z.object({
  name: z.string().trim().min(1).max(100),
  scopes: z.array(z.enum(API_SCOPES)).min(1).max(API_SCOPES.length),
  expiresAt: z.string().datetime().optional(),
}).strict().refine(
  (value) => !value.expiresAt || new Date(value.expiresAt).getTime() > Date.now(),
  { message: "expiresAt must be in the future", path: ["expiresAt"] }
);
type ApiKeyAuditAction = "created" | "rotated" | "revoked";

const authPool = new Pool({
  connectionString: process.env.DATABASE_URL ?? "postgres://era:era@localhost:5432/era",
  max: 5,
});
const rateLimitRedis = new Redis(
  process.env.REDIS_URL ?? "redis://localhost:6379",
  { lazyConnect: true, maxRetriesPerRequest: 1, retryStrategy: () => null }
);
const RATE_LIMIT_WINDOW_MS = 60_000;
const RATE_LIMIT_MAX_REQUESTS = Number(process.env.API_RATE_LIMIT_PER_MINUTE ?? 120);
const RATE_LIMIT_IP_MAX_REQUESTS = Number(
  process.env.API_RATE_LIMIT_PER_IP_PER_MINUTE ??
  Math.max(RATE_LIMIT_MAX_REQUESTS * 5, 600)
);
const AUTH_LOGIN_RATE_LIMIT = Number(process.env.ERA_AUTH_LOGIN_RATE_LIMIT_PER_MINUTE ?? 20);
const AUTH_ACCESS_REQUEST_RATE_LIMIT = Number(
  process.env.ERA_AUTH_ACCESS_REQUEST_RATE_LIMIT_PER_MINUTE ?? 5
);
if (
  !Number.isSafeInteger(RATE_LIMIT_MAX_REQUESTS) || RATE_LIMIT_MAX_REQUESTS < 1 ||
  !Number.isSafeInteger(RATE_LIMIT_IP_MAX_REQUESTS) || RATE_LIMIT_IP_MAX_REQUESTS < 1 ||
  !Number.isSafeInteger(AUTH_LOGIN_RATE_LIMIT) || AUTH_LOGIN_RATE_LIMIT < 1 ||
  !Number.isSafeInteger(AUTH_ACCESS_REQUEST_RATE_LIMIT) || AUTH_ACCESS_REQUEST_RATE_LIMIT < 1
) {
  throw new Error("API rate limit settings must be positive integers");
}

class RateLimitStoreError extends Error {
  constructor(options?: ErrorOptions) {
    super("Rate limiting is temporarily unavailable", options);
    this.name = "RateLimitStoreError";
  }
}

function hashApiKey(apiKey: string): string {
  return createHash("sha256").update(apiKey).digest("hex");
}

function getPortalSettings(): PortalSettings | null {
  const sessionSecret = process.env.ERA_SESSION_SECRET;
  const portalOrigin = process.env.ERA_PORTAL_ORIGIN;
  if (!sessionSecret && !portalOrigin) return null;
  if (!sessionSecret || !portalOrigin) {
    throw new Error("ERA_SESSION_SECRET and ERA_PORTAL_ORIGIN must be configured together");
  }

  const portalOriginUrl = new URL(portalOrigin);
  const allowLocalHttp = process.env.NODE_ENV !== "production" &&
    ["localhost", "127.0.0.1", "::1"].includes(portalOriginUrl.hostname);
  if (
    (portalOriginUrl.protocol !== "https:" && !allowLocalHttp) ||
    portalOriginUrl.username ||
    portalOriginUrl.password ||
    portalOriginUrl.pathname !== "/" ||
    portalOriginUrl.search ||
    portalOriginUrl.hash ||
    Buffer.byteLength(sessionSecret) < 32
  ) {
    throw new Error("Invalid secure portal authentication configuration");
  }
  return {
    portalOrigin: portalOriginUrl.origin,
    sessionSecret,
  };
}

function getOidcProviderSettings(
  provider: OidcProvider,
  portalSettings = getPortalSettings()
): OidcProviderSettings | null {
  if (!portalSettings) return null;

  const variables = provider === "google"
    ? {
        issuer: "https://accounts.google.com",
        clientId: process.env.ERA_GOOGLE_CLIENT_ID,
        clientSecret: process.env.ERA_GOOGLE_CLIENT_SECRET,
        redirectUri: process.env.ERA_GOOGLE_REDIRECT_URI,
      }
    : provider === "apple"
      ? {
          issuer: "https://appleid.apple.com",
          clientId: process.env.ERA_APPLE_CLIENT_ID,
          clientSecret: process.env.ERA_APPLE_CLIENT_SECRET,
          redirectUri: process.env.ERA_APPLE_REDIRECT_URI,
        }
      : {
          issuer: process.env.ERA_OIDC_ISSUER,
          clientId: process.env.ERA_OIDC_CLIENT_ID,
          clientSecret: process.env.ERA_OIDC_CLIENT_SECRET,
          redirectUri: process.env.ERA_OIDC_REDIRECT_URI,
        };
  const credentials = [variables.clientId, variables.clientSecret, variables.redirectUri];
  if (credentials.every((value) => !value?.trim())) return null;
  if (credentials.some((value) => !value?.trim()) || !variables.issuer) {
    throw new Error(`All ${provider} OIDC settings must be configured together`);
  }
  if (!variables.issuer || !variables.clientId || !variables.clientSecret || !variables.redirectUri) {
    return null;
  }

  const issuer = new URL(variables.issuer);
  const redirectUri = new URL(variables.redirectUri);
  const expectedPath = provider === "custom"
    ? "/auth/oidc/callback"
    : `/auth/oidc/${provider}/callback`;
  const localRedirect = process.env.NODE_ENV !== "production" &&
    ["localhost", "127.0.0.1", "::1"].includes(redirectUri.hostname) &&
    ["localhost", "127.0.0.1", "::1"].includes(new URL(portalSettings.portalOrigin).hostname);
  const localHttpIssuer = localRedirect &&
    ["localhost", "127.0.0.1", "::1"].includes(issuer.hostname);
  if (
    (issuer.protocol !== "https:" && !localHttpIssuer) ||
    (redirectUri.protocol !== "https:" && !localRedirect) ||
    issuer.username ||
    issuer.password ||
    issuer.search ||
    issuer.hash ||
    redirectUri.username ||
    redirectUri.password ||
    redirectUri.search ||
    redirectUri.hash ||
    redirectUri.origin !== portalSettings.portalOrigin ||
    redirectUri.pathname !== expectedPath
  ) {
    throw new Error(`Invalid secure ${provider} OIDC configuration`);
  }
  return {
    ...portalSettings,
    provider,
    issuer,
    clientId: variables.clientId,
    clientSecret: variables.clientSecret,
    redirectUri,
  };
}

function getOidcProviderStatus() {
  const missingSessionConfiguration = ["ERA_SESSION_SECRET", "ERA_PORTAL_ORIGIN"]
    .filter((name) => !process.env[name]?.trim());
  const missingProviderConfiguration = Object.fromEntries(
    Object.entries(OIDC_PROVIDER_ENVIRONMENT_VARIABLES).map(([provider, names]) => [
      provider,
      names.filter((name) => !process.env[name]?.trim()),
    ])
  ) as Record<OidcProvider, string[]>;
  const invalidConfiguration: string[] = [];
  let portalSettings: PortalSettings | null = null;
  if (missingSessionConfiguration.length === 0) {
    try {
      portalSettings = getPortalSettings();
    } catch {
      invalidConfiguration.push("session");
    }
  }

  const providers: Record<OidcProvider, boolean> = {
    google: false,
    apple: false,
    custom: false,
  };
  if (portalSettings) {
    for (const provider of Object.keys(providers) as OidcProvider[]) {
      if (missingProviderConfiguration[provider].length > 0) continue;
      try {
        providers[provider] = getOidcProviderSettings(provider, portalSettings) !== null;
      } catch {
        invalidConfiguration.push(provider);
      }
    }
  }

  return {
    configured: portalSettings !== null && Object.values(providers).some(Boolean),
    sessionConfigured: portalSettings !== null,
    providers,
    missingConfiguration: {
      session: missingSessionConfiguration,
      providers: missingProviderConfiguration,
    },
    invalidConfiguration,
  };
}

function getOidcStateCookie(provider: OidcProvider): string {
  return `era_oidc_state_${provider}`;
}

function portalAuthEmailHash(email: string | undefined, sessionSecret: string): string | null {
  if (!email) return null;
  return createHmac("sha256", sessionSecret).update(email.trim().toLowerCase()).digest("hex");
}

async function insertPortalAuthEvent(
  client: PoolClient,
  settings: PortalSettings,
  event: {
    userId?: string | null;
    email?: string;
    provider: OidcProvider;
    event: "login_started" | "login_succeeded" | "login_denied" | "signup_requested" | "logout";
    outcome: "started" | "success" | "denied" | "pending";
    reasonCode?: string | null;
    requestId: string;
  }
): Promise<void> {
  await client.query(
    `INSERT INTO portal_auth_events
       (id, user_id, email_hash, provider, event, outcome, reason_code, request_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [
      randomUUID(),
      event.userId ?? null,
      portalAuthEmailHash(event.email, settings.sessionSecret),
      event.provider,
      event.event,
      event.outcome,
      event.reasonCode ?? null,
      event.requestId,
    ]
  );
}

async function recordPortalAuthEvent(
  settings: PortalSettings,
  event: Parameters<typeof insertPortalAuthEvent>[2]
): Promise<void> {
  const client = await authPool.connect();
  try {
    await client.query("BEGIN");
    await insertPortalAuthEvent(client, settings, event);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

async function getOidcConfiguration(settings: OidcProviderSettings): Promise<OidcConfiguration> {
  const key = `${settings.issuer.href}\u0000${settings.clientId}`;
  let configurationPromise = oidcConfigurationPromises.get(key);
  if (!configurationPromise) {
    configurationPromise = discovery(
      settings.issuer,
      settings.clientId,
      { client_secret: settings.clientSecret },
      undefined,
      settings.issuer.protocol === "https:"
        ? undefined
        : { execute: [allowInsecureRequests] }
    ).catch((error: unknown) => {
      oidcConfigurationPromises.delete(key);
      throw error;
    });
    oidcConfigurationPromises.set(key, configurationPromise);
  }
  return configurationPromise;
}

function parseOidcProvider(value: string): OidcProvider | null {
  return value === "google" || value === "apple" || value === "custom" ? value : null;
}

function getOidcCallbackQuery(req: Request): URLSearchParams {
  const savedQuery = (req as Request & { oidcCallbackQuery?: URLSearchParams }).oidcCallbackQuery;
  return savedQuery ?? new URL(req.originalUrl, "http://localhost").searchParams;
}

function getCookieValue(req: Request, name: string): string | undefined {
  const cookieHeader = req.headers.cookie;
  if (!cookieHeader) return undefined;
  for (const part of cookieHeader.split(";")) {
    const separator = part.indexOf("=");
    if (separator < 0 || part.slice(0, separator).trim() !== name) continue;
    return part.slice(separator + 1).trim();
  }
  return undefined;
}

function portalCsrfToken(sessionToken: string, sessionSecret: string): string {
  return createHmac("sha256", sessionSecret).update(sessionToken).digest("base64url");
}

function validPortalCsrf(req: Request, sessionToken: string, settings: PortalSettings): boolean {
  const supplied = req.headers["x-csrf-token"];
  const origin = req.headers.origin;
  if (typeof supplied !== "string" || origin !== settings.portalOrigin) return false;
  const expected = Buffer.from(portalCsrfToken(sessionToken, settings.sessionSecret));
  const actual = Buffer.from(supplied);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

function setAuthCookie(
  res: Response,
  name: string,
  value: string,
  maxAgeSeconds: number,
  sameSite: "lax" | "none" = "lax"
): void {
  res.cookie(name, value, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production" || sameSite === "none",
    sameSite,
    path: "/",
    maxAge: maxAgeSeconds * 1000,
  });
}

function clearAuthCookie(res: Response, name: string, sameSite: "lax" | "none" = "lax"): void {
  res.clearCookie(name, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production" || sameSite === "none",
    sameSite,
    path: "/",
  });
}

async function ensureBootstrapApiKey(): Promise<void> {
  const apiKey = process.env.ERA_BOOTSTRAP_API_KEY;
  const merchantId = process.env.ERA_BOOTSTRAP_MERCHANT_ID ?? "merchant_sandbox_1";
  if (!apiKey) return;

  const keyHash = hashApiKey(apiKey);
  await authPool.query(
    `INSERT INTO merchants (id, name, status)
     VALUES ($1, $2, 'active')
     ON CONFLICT (id) DO UPDATE SET status = 'active', updated_at = NOW()`,
    [merchantId, `Merchant ${merchantId}`]
  );
  await authPool.query(
    `INSERT INTO api_keys (id, merchant_id, key_hash, key_prefix, name, status, scopes)
     VALUES ($1, $2, $3, $4, 'Bootstrap API key', 'active', $5)
     ON CONFLICT (key_hash) DO UPDATE SET
       merchant_id = EXCLUDED.merchant_id,
       status = 'active',
       scopes = EXCLUDED.scopes,
       expires_at = NULL,
       last_used_at = api_keys.last_used_at`,
    [randomUUID(), merchantId, keyHash, apiKey.slice(0, 12), API_KEY_SCOPES]
  );
}

async function authenticate(req: Request): Promise<AuthContext | null> {
  const apiKey = req.headers["x-api-key"] as string | undefined;
  if (!apiKey) return null;

  try {
    const keyHash = hashApiKey(apiKey);
    const result = await authPool.query(
      `SELECT ak.id, ak.merchant_id, ak.scopes
       FROM api_keys ak
       JOIN merchants m ON m.id = ak.merchant_id
       WHERE ak.key_hash = $1
         AND ak.status = 'active'
         AND m.status = 'active'
         AND (ak.expires_at IS NULL OR ak.expires_at > NOW())`,
      [keyHash]
    );
    if (result.rows.length === 0) return null;
    const row = result.rows[0];
    await authPool.query(
      `UPDATE api_keys SET last_used_at = NOW() WHERE id = $1`,
      [row.id]
    );
    return {
      merchantId: row.merchant_id,
      apiKeyId: row.id,
      authType: "api_key",
      scopes: z.array(z.enum(API_SCOPES)).parse(row.scopes),
    };
  } catch (err) {
    if (process.env.NODE_ENV === "production") {
      throw err;
    }
  }

  // Development/test fallback only. Production authentication is database-backed and fail-closed.
  if (
    process.env.NODE_ENV !== "production" &&
    process.env.ERA_ALLOW_SANDBOX_AUTH === "true"
  ) {
    if (apiKey === "sk_test_era_sandbox_key" || apiKey === process.env.ERA_BOOTSTRAP_API_KEY) {
      return {
        merchantId:
          (req.headers["x-merchant-id"] as string | undefined) ??
          process.env.ERA_BOOTSTRAP_MERCHANT_ID ??
          "merchant_sandbox_1",
        apiKeyId: "sandbox",
        authType: "api_key",
        scopes: API_KEY_SCOPES,
      };
    }
  }
  return null;
}

async function authenticatePortalSession(req: Request): Promise<AuthContext | null> {
  const settings = getPortalSettings();
  const token = getCookieValue(req, PORTAL_SESSION_COOKIE);
  if (!settings || !token || !/^[A-Za-z0-9_-]{40,}$/.test(token)) return null;

  const result = await authPool.query(
    `SELECT s.id AS session_id, s.user_id, s.selected_merchant_id, s.auth_provider,
            u.email, u.display_name, mp.role
     FROM merchant_portal_sessions s
     JOIN portal_users u ON u.id = s.user_id AND u.status = 'active'
     JOIN merchant_portal_memberships mp
       ON mp.user_id = u.id
      AND mp.merchant_id = s.selected_merchant_id
      AND mp.status = 'active'
     JOIN merchants m ON m.id = mp.merchant_id AND m.status = 'active'
     WHERE s.token_hash = $1 AND s.expires_at > NOW()`,
    [hashApiKey(token)]
  );
  const row = result.rows[0];
  if (!row) return null;
  const role = PortalRoleSchema.parse(row.role);
  const authProvider = parseOidcProvider(row.auth_provider);
  if (!authProvider) throw new Error("Portal session contains an unsupported authentication provider");
  return {
    merchantId: row.selected_merchant_id,
    userId: row.user_id,
    sessionId: row.session_id,
    sessionToken: token,
    authProvider,
    authType: "portal_session",
    scopes: PORTAL_ROLE_SCOPES[role],
    portalUser: {
      email: row.email,
      displayName: row.display_name,
    },
  };
}

function getAuthContext(req: Request): AuthContext {
  const context = (req as Request & { auth?: AuthContext }).auth;
  if (!context) throw new Error("Authenticated request context missing");
  return context;
}

function getRequestId(req: Request): string {
  if (typeof req.id !== "string") throw new Error("Request correlation ID missing");
  return req.id;
}

function createApiKeyMaterial(): { value: string; hash: string; prefix: string } {
  const mode = process.env.NODE_ENV === "production" ? "live" : "test";
  const value = `era_${mode}_${randomBytes(32).toString("base64url")}`;
  return {
    value,
    hash: hashApiKey(value),
    prefix: value.slice(0, 12),
  };
}

async function insertApiKeyAudit(
  client: PoolClient,
  merchantId: string,
  apiKeyId: string,
  actor: AuthContext,
  action: ApiKeyAuditAction,
  correlationId: string
): Promise<void> {
  await client.query(
    `INSERT INTO api_key_audit_events
       (id, merchant_id, api_key_id, actor_api_key_id, actor_user_id, action, correlation_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [
      randomUUID(),
      merchantId,
      apiKeyId,
      actor.apiKeyId ?? null,
      actor.userId ?? null,
      action,
      correlationId,
    ]
  );
}

async function requireAuth(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const apiKey = req.headers["x-api-key"];
    const ctx = typeof apiKey === "string"
      ? await authenticate(req)
      : await authenticatePortalSession(req);
    if (!ctx) {
      res.status(401).json({ error: "unauthorized", message: "Missing or invalid authentication" });
      return;
    }
    if (ctx.authType === "portal_session") {
      const settings = getPortalSettings();
      if (
        !settings ||
        !ctx.sessionToken ||
        (!["GET", "HEAD", "OPTIONS"].includes(req.method) &&
          !validPortalCsrf(req, ctx.sessionToken, settings))
      ) {
        res.status(403).json({ error: "csrf_validation_failed" });
        return;
      }
    }
    (req as Request & { auth?: AuthContext }).auth = ctx;
    next();
  } catch (err) {
    next(err);
  }
}

function requireScope(scope: ApiScope) {
  return (req: Request, res: Response, next: NextFunction) => {
    const ctx = (req as Request & { auth?: AuthContext }).auth;
    if (!ctx?.scopes.includes(scope)) {
      res.status(403).json({ error: "forbidden", message: `Requires scope: ${scope}` });
      return;
    }
    next();
  };
}

/* ------------------------------------------------------------------ */
/* Channel adapters (sandbox card adapter wired here)                 */
/* ------------------------------------------------------------------ */

class StubChannelAdapter implements ChannelAdapter {
  constructor(
    readonly channel: Channel,
    readonly provider: string,
    readonly shouldFail = false
  ) {}

  async initiate(_request: PaymentRequest): Promise<PaymentResult> {
    if (this.shouldFail) throw new Error(`Provider ${this.provider} unavailable`);
    return {
      transactionId: crypto.randomUUID(),
      status: "authorized",
      amount: _request.amount,
      currency: _request.currency,
      channel: this.channel,
      provider: this.provider,
      providerReference: `stub-${this.provider}-${crypto.randomUUID()}`,
      requiresRedirect: false,
    };
  }

  async verify(_transactionId: string, _providerReference?: string): Promise<PaymentResult> {
    return {
      transactionId: _transactionId,
      status: "authorized",
      amount: 0,
      currency: "USD",
      channel: this.channel,
      provider: this.provider,
      requiresRedirect: false,
    };
  }

  async capture(_transactionId: string, _amount: number, _providerReference?: string): Promise<PaymentResult> {
    return {
      transactionId: _transactionId,
      status: "captured",
      amount: _amount,
      currency: "USD",
      channel: this.channel,
      provider: this.provider,
      requiresRedirect: false,
    };
  }

  async refund(_transactionId: string, _amount: number, _providerReference?: string): Promise<PaymentResult> {
    return {
      transactionId: _transactionId,
      status: "refunded",
      amount: _amount,
      currency: "USD",
      channel: this.channel,
      provider: this.provider,
      requiresRedirect: false,
    };
  }

  async handleWebhook(_payload: unknown): Promise<PaymentResult> {
    return {
      transactionId: "webhook",
      status: "pending",
      amount: 0,
      currency: "USD",
      channel: this.channel,
      provider: this.provider,
      requiresRedirect: false,
    };
  }
}

/* ------------------------------------------------------------------ */
/* Transactional outbox event publisher                               */
/* ------------------------------------------------------------------ */

class OutboxEventPublisher {
  private readonly outboxRepo: PostgresOutboxRepository;
  private readonly kafkaProducer: Producer | null;
  private connected = false;
  private attempted = false;

  constructor(outboxRepo: PostgresOutboxRepository, kafkaBrokers: string[]) {
    this.outboxRepo = outboxRepo;
    let producer: Producer | null = null;
    try {
      const kafka = new Kafka({
        brokers: kafkaBrokers,
        logLevel: logLevel.WARN,
        clientId: "era-api-outbox",
        connectionTimeout: 3000,
        requestTimeout: 3000,
      });
      producer = kafka.producer();
      this.kafkaProducer = producer;
    } catch {
      this.kafkaProducer = null;
    }
    void producer; // connect lazily on first publish
  }

  async ensureConnected(): Promise<boolean> {
    if (this.connected) return true;
    if (this.attempted) return false;
    this.attempted = true;
    try {
      await this.kafkaProducer?.connect();
      this.connected = true;
    } catch {
      this.connected = false;
    }
    return this.connected;
  }

  /** Durably persist an event to the outbox (called within a transaction). */
  async persist(topic: string, payload: unknown): Promise<OutboxEntry> {
    return this.outboxRepo.create(topic, payload);
  }

  /** Publish all pending outbox entries to Kafka. */
  async publishPending(): Promise<void> {
    const connected = await this.ensureConnected();
    if (!connected || !this.kafkaProducer) return;

    const pending = await this.outboxRepo.listPending(100);
    for (const entry of pending) {
      try {
        await this.kafkaProducer.send({
          topic: entry.topic,
          messages: [{ value: JSON.stringify(entry.payload) }],
        });
        await this.outboxRepo.markPublished(entry.id);
      } catch (err) {
        await this.outboxRepo.markFailed(
          entry.id,
          err instanceof Error ? err.message : String(err)
        );
      }
    }
  }

  async disconnect(): Promise<void> {
    await this.kafkaProducer?.disconnect().catch(() => {});
  }
}

/* ------------------------------------------------------------------ */
/* DI container                                                       */
/* ------------------------------------------------------------------ */

function buildOrchestrator(): {
  orchestrator: PaymentOrchestrator;
  outbox: OutboxEventPublisher;
  stripeAdapter: StripeAdapter | null;
  routing: ProviderRouter;
  close: () => Promise<void>;
} {
  const databaseUrl = process.env.DATABASE_URL ?? "postgres://era:era@localhost:5432/era";
  const kafkaBrokers = (process.env.KAFKA_BROKERS ?? "localhost:9092").split(",");

  const txRepo = new PostgresTransactionRepository(databaseUrl);
  const ledgerRepo = new PostgresLedgerRepository(databaseUrl);
  const settlementRepo = new PostgresSettlementRepository(databaseUrl);
  const settlementBatchItemRepo = new PostgresSettlementBatchItemRepository(databaseUrl);
  const outboxRepo = new PostgresOutboxRepository(databaseUrl);
  const outboxDLQRepo = new PostgresOutboxDLQRepository(databaseUrl);
  const webhookEndpointRepo = new PostgresWebhookEndpointRepository(databaseUrl);
  const webhookDeliveryRepo = new PostgresWebhookDeliveryRepository(databaseUrl);
  const refundPolicyRepo = new PostgresRefundPolicyRepository(databaseUrl);
  const reconciliationRepo = new PostgresReconciliationRepository(databaseUrl);
  const transferRepo = new PostgresTransferRepository(databaseUrl);
  const chargebackRepo = new PostgresChargebackRepository(databaseUrl);

  const idempotencyStore = new PostgresIdempotencyStore(databaseUrl);
  const idempotency = new IdempotencyManager(idempotencyStore);

  const outbox = new OutboxEventPublisher(outboxRepo, kafkaBrokers);

  // Event publisher: durable outbox first, then Kafka publisher
  const eventPublisher = {
    publish: async (topic: string, message: unknown) => {
      const event = await outbox.persist(topic, message);
      const endpoints = await webhookEndpointRepo.findActiveByEvent(topic);
      const serializedPayload = JSON.stringify(message);
      if (serializedPayload === undefined) {
        throw new Error(`Webhook event payload is not JSON serializable: ${topic}`);
      }
      const scheduledAt = new Date().toISOString();
      await Promise.all(endpoints.map((endpoint) =>
        webhookDeliveryRepo.create({
          endpointId: endpoint.id,
          eventType: topic,
          payload: message,
          signature: `sha256=${createHmac("sha256", endpoint.secret).update(serializedPayload).digest("hex")}`,
          status: "pending",
          attempts: 0,
          sourceEventId: event.id,
          scheduledAt,
        })
      ));
      await outbox.publishPending();
    },
  };

  const productionMode = process.env.NODE_ENV === "production";
  const allowSandboxProviders = !productionMode;
  const stripeApiKey = process.env.STRIPE_API_KEY;
  const stripeAdapter = stripeApiKey
    ? new StripeAdapter(eventPublisher, {
        apiKey: stripeApiKey,
        baseUrl: process.env.STRIPE_BASE_URL,
        timeoutMs: Number(process.env.STRIPE_TIMEOUT_MS ?? 10_000),
      })
    : null;
  const cardAdapter: ChannelAdapter = stripeAdapter ?? (() => {
    if (!allowSandboxProviders) {
      throw new Error("STRIPE_API_KEY is required in production");
    }
    const sandbox = new SandboxCardAdapter(eventPublisher);
    sandbox.setFailureRate(0);
    return sandbox;
  })();

  const adapters = new Map<Channel, ChannelAdapter>([["cards", cardAdapter]]);
  if (allowSandboxProviders) {
    adapters.set("bank_transfer", new StubChannelAdapter("bank_transfer", "default_bank"));
    adapters.set("mobile_money", new StubChannelAdapter("mobile_money", "default_mmo"));
    adapters.set("ussd", new StubChannelAdapter("ussd", "default_ussd"));
    adapters.set("qr", new StubChannelAdapter("qr", "default_psp"));
    adapters.set("tap", new StubChannelAdapter("tap", "default_pos"));
  }

  const methodByChannel: Record<Channel, PaymentMethod> = {
    cards: "card",
    bank_transfer: "bank_transfer",
    mobile_money: "mobile_money",
    ussd: "ussd",
    qr: "qr",
    tap: "tap",
  };
  const stripeCurrencies = (process.env.STRIPE_SUPPORTED_CURRENCIES ?? "USD")
    .split(",")
    .map((currency) => CurrencySchema.parse(currency.trim()));
  const routes = [...adapters.values()].map((adapter) => ({
    adapter,
    paymentMethods: [methodByChannel[adapter.channel]],
    currencies: adapter.provider === "stripe" ? [...new Set(stripeCurrencies)] : SUPPORTED_CURRENCIES,
    priority: adapter.provider === "stripe" ? 10 : 100,
  }));
  const routing = new ProviderRouter(routes);

  const fraud = {
    score: async (_request: PaymentRequest) => ({
      action: "approve" as const,
      score: 12,
      reasons: [],
    }),
  };

  const orchestrator = new PaymentOrchestrator(
    txRepo,
    ledgerRepo,
    settlementRepo,
    settlementBatchItemRepo,
    webhookEndpointRepo,
    webhookDeliveryRepo,
    refundPolicyRepo,
    reconciliationRepo,
    outboxRepo,
    outboxDLQRepo,
    transferRepo,
    chargebackRepo,
    routing,
    fraud as any,
    [...adapters.values()],
    eventPublisher,
    idempotency
  );

  const close = async () => {
    await txRepo.end().catch(() => {});
    await ledgerRepo.end().catch(() => {});
    await settlementRepo.end().catch(() => {});
    await settlementBatchItemRepo.end().catch(() => {});
    await outboxRepo.end().catch(() => {});
    await outboxDLQRepo.end().catch(() => {});
    await webhookEndpointRepo.end().catch(() => {});
    await webhookDeliveryRepo.end().catch(() => {});
    await refundPolicyRepo.end().catch(() => {});
    await reconciliationRepo.end().catch(() => {});
    await transferRepo.end().catch(() => {});
    await chargebackRepo.end().catch(() => {});
    await outbox.disconnect().catch(() => {});
    await idempotencyStore.end().catch(() => {});
    await authPool.end().catch(() => {});
    rateLimitRedis.disconnect();
  };

  return { orchestrator, outbox, stripeAdapter, routing, close };
}

/* ------------------------------------------------------------------ */
/* App                                                                */
/* ------------------------------------------------------------------ */

const app = express();
app.use(helmet());
app.use(cors({ exposedHeaders: ["x-request-id"] }));
app.use(pinoHttp({
  serializers: {
    req: (req: Request) => {
      const serialized = stdSerializers.req(req);
      const requestPath = new URL(req.url ?? "/", "http://localhost").pathname;
      if (
        (requestPath.startsWith("/auth/oidc/") || requestPath.startsWith("/admin/auth/oidc/")) &&
        requestPath.endsWith("/callback")
      ) {
        return { ...serialized, url: requestPath, query: {} };
      }
      return serialized;
    },
  },
  genReqId: (_req, res) => {
    const requestId = randomUUID();
    res.setHeader("x-request-id", requestId);
    return requestId;
  },
  redact: {
    paths: [
      "req.headers.x-api-key",
      "req.headers.idempotency-key",
      "req.headers.stripe-signature",
      "req.headers.cookie",
      "req.headers.x-csrf-token",
      "req.headers.authorization",
      "res.headers.set-cookie",
      "res.headers.location",
    ],
    censor: "[REDACTED]",
  },
}));
app.use((req, _res, next) => {
  const callbackPath =
    (req.path.startsWith("/auth/oidc/") || req.path.startsWith("/admin/auth/oidc/")) &&
    req.path.endsWith("/callback");
  if (callbackPath) {
    // OIDC GET callbacks carry authorization codes and state in the query string.
    (req as Request & { oidcCallbackQuery?: URLSearchParams }).oidcCallbackQuery =
      new URL(req.originalUrl, "http://localhost").searchParams;
  }
  next();
});
app.use(rateLimitMiddleware);
app.use(express.json({
  limit: "1mb",
  verify: (req, _res, body) => {
    (req as any).rawBody = Buffer.from(body);
  },
}));
app.use(express.urlencoded({ extended: false, limit: "8kb" }));

const {
  orchestrator,
  outbox,
  stripeAdapter,
  routing,
  close: closeEngine,
} = buildOrchestrator();
const platformAdmin = createPlatformAdminRouter({ getProviderHealth: () => routing.getProviderHealth() });
app.use("/admin", platformAdmin.router);
const close = async () => {
  await Promise.all([closeEngine(), platformAdmin.close()]);
};

// Background outbox publisher — publishes pending events every 2 seconds
setInterval(() => {
  void outbox.publishPending().catch(() => {});
}, 2000).unref();

/** Wrap async route handlers so rejections reach Express error middleware. */
function handler(fn: (req: Request, res: Response) => Promise<unknown>) {
  return (req: Request, res: Response, next: NextFunction) => {
    Promise.resolve(fn(req, res)).catch(next);
  };
}

async function rateLimitMiddleware(
  req: Request,
  res: Response,
  next: NextFunction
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
      res.status(429).json({ error: "rate_limit_exceeded" });
      return;
    }
    next();
  } catch (err) {
    next(new RateLimitStoreError({ cause: err }));
  }
}

/* Routes */

app.get("/auth/oidc/status", handler(async (_req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.json(getOidcProviderStatus());
}));

async function startOidcLogin(provider: OidcProvider, req: Request, res: Response): Promise<void> {
  const portalSettings = getPortalSettings();
  const settings = getOidcProviderSettings(provider, portalSettings);
  res.setHeader("Cache-Control", "no-store");
  if (!portalSettings || !settings) {
    res.status(503).json({
      error: "authentication_not_configured",
      message: `${provider} sign-in is not configured`,
    });
    return;
  }

  const intentValue = typeof req.query.intent === "string" ? req.query.intent : undefined;
  if (
    (req.query.intent !== undefined && intentValue === undefined) ||
    (intentValue !== undefined && intentValue !== "login" && intentValue !== "signup")
  ) {
    res.status(400).json({ error: "invalid_auth_intent" });
    return;
  }
  const intent: OidcIntent = intentValue === "signup" ? "signup" : "login";

  let configuration: OidcConfiguration;
  try {
    configuration = await getOidcConfiguration(settings);
  } catch (error) {
    req.log.error({ err: error, provider }, "OIDC provider discovery failed");
    await recordPortalAuthEvent(portalSettings, {
      provider,
      event: "login_denied",
      outcome: "denied",
      reasonCode: "provider_unavailable",
      requestId: getRequestId(req),
    });
    res.redirect(303, "/login?error=provider_unavailable");
    return;
  }

  const state = randomState();
  const nonce = randomNonce();
  const verifier = randomPKCECodeVerifier();
  const challenge = await calculatePKCECodeChallenge(verifier);
  const client = await authPool.connect();
  try {
    await client.query("BEGIN");
    await client.query(`DELETE FROM portal_oidc_requests WHERE expires_at <= NOW()`);
    await client.query(
      `INSERT INTO portal_oidc_requests
         (state_hash, nonce, pkce_verifier, provider, intent, expires_at)
       VALUES ($1, $2, $3, $4, $5, NOW() + INTERVAL '5 minutes')`,
      [hashApiKey(state), nonce, verifier, provider, intent]
    );
    await insertPortalAuthEvent(client, portalSettings, {
      provider,
      event: "login_started",
      outcome: "started",
      requestId: getRequestId(req),
    });
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }

  setAuthCookie(
    res,
    getOidcStateCookie(provider),
    state,
    5 * 60,
    provider === "apple" ? "none" : "lax"
  );
  const authorizationUrl = buildAuthorizationUrl(configuration, {
    redirect_uri: settings.redirectUri.href,
    response_type: "code",
    scope: provider === "apple" ? "openid email name" : "openid email profile",
    ...(provider === "apple" ? { response_mode: "form_post" } : {}),
    state,
    nonce,
    code_challenge: challenge,
    code_challenge_method: "S256",
    ...(provider === "google" ? { prompt: "select_account" } : {}),
  });
  res.redirect(302, authorizationUrl.href);
}

async function completeOidcLogin(provider: OidcProvider, req: Request, res: Response): Promise<void> {
  const portalSettings = getPortalSettings();
  const settings = getOidcProviderSettings(provider, portalSettings);
  res.setHeader("Cache-Control", "no-store");
  const stateCookieName = getOidcStateCookie(provider);
  const stateCookieSameSite = provider === "apple" ? "none" : "lax";
  clearAuthCookie(res, stateCookieName, stateCookieSameSite);
  if (!portalSettings || !settings) {
    res.status(503).json({ error: "authentication_not_configured" });
    return;
  }

  const callbackQuery = getOidcCallbackQuery(req);
  const callbackValue = (name: string): string | undefined => {
    const bodyValue = (req.body as Record<string, unknown> | undefined)?.[name];
    if (typeof bodyValue === "string") return bodyValue;
    return callbackQuery.get(name) ?? undefined;
  };
  const state = callbackValue("state") ?? "";
  const stateCookie = getCookieValue(req, stateCookieName);
  const code = callbackValue("code") ?? "";
  if (
    !state ||
    !stateCookie ||
    !code ||
    Buffer.byteLength(state) !== Buffer.byteLength(stateCookie) ||
    !timingSafeEqual(Buffer.from(state), Buffer.from(stateCookie))
  ) {
    await recordPortalAuthEvent(portalSettings, {
      provider,
      event: "login_denied",
      outcome: "denied",
      reasonCode: "invalid_state",
      requestId: getRequestId(req),
    });
    res.redirect(303, "/login?error=sign_in_failed");
    return;
  }

  const stateResult = await authPool.query(
    `DELETE FROM portal_oidc_requests
     WHERE state_hash = $1 AND provider = $2 AND expires_at > NOW()
     RETURNING nonce, pkce_verifier, intent`,
    [hashApiKey(state), provider]
  );
  const oidcRequest = stateResult.rows[0];
  if (!oidcRequest) {
    await recordPortalAuthEvent(portalSettings, {
      provider,
      event: "login_denied",
      outcome: "denied",
      reasonCode: "expired_or_mismatched_state",
      requestId: getRequestId(req),
    });
    res.redirect(303, "/login?error=sign_in_expired");
    return;
  }

  if (callbackValue("error") !== undefined || !code) {
    await recordPortalAuthEvent(portalSettings, {
      provider,
      event: "login_denied",
      outcome: "denied",
      reasonCode: "provider_declined",
      requestId: getRequestId(req),
    });
    res.redirect(303, "/login?error=sign_in_failed");
    return;
  }

  const callbackUrl = new URL(settings.redirectUri.href);
  for (const [name, value] of callbackQuery.entries()) {
    callbackUrl.searchParams.set(name, value);
  }
  for (const [name, value] of Object.entries(req.body ?? {})) {
    if (typeof value === "string") callbackUrl.searchParams.set(name, value);
  }
  if (
    callbackUrl.pathname !== settings.redirectUri.pathname ||
    callbackUrl.origin !== settings.redirectUri.origin
  ) {
    await recordPortalAuthEvent(portalSettings, {
      provider,
      event: "login_denied",
      outcome: "denied",
      reasonCode: "invalid_callback",
      requestId: getRequestId(req),
    });
    res.redirect(303, "/login?error=sign_in_failed");
    return;
  }
  let claims: ReturnType<Awaited<ReturnType<typeof authorizationCodeGrant>>["claims"]>;
  try {
    const configuration = await getOidcConfiguration(settings);
    const tokens = await authorizationCodeGrant(configuration, callbackUrl, {
      expectedState: state,
      expectedNonce: oidcRequest.nonce,
      pkceCodeVerifier: oidcRequest.pkce_verifier,
    });
    claims = tokens.claims();
  } catch {
    await recordPortalAuthEvent(portalSettings, {
      provider,
      event: "login_denied",
      outcome: "denied",
      reasonCode: "provider_response_invalid",
      requestId: getRequestId(req),
    });
    res.redirect(303, "/login?error=sign_in_failed");
    return;
  }

  const claimEmail = claims && typeof claims.email === "string" ? claims.email : undefined;
  if (!claims || typeof claims.sub !== "string" || claims.email_verified !== true) {
    await recordPortalAuthEvent(portalSettings, {
      email: claimEmail,
      provider,
      event: "login_denied",
      outcome: "denied",
      reasonCode: "verified_email_required",
      requestId: getRequestId(req),
    });
    res.redirect(303, "/login?error=verified_email_required");
    return;
  }

  const emailResult = z.string().trim().email().max(320).safeParse(claimEmail);
  if (!emailResult.success) {
    await recordPortalAuthEvent(portalSettings, {
      email: claimEmail,
      provider,
      event: "login_denied",
      outcome: "denied",
      reasonCode: "invalid_email",
      requestId: getRequestId(req),
    });
    res.redirect(303, "/login?error=verified_email_required");
    return;
  }
  const email = emailResult.data.toLowerCase();
  const displayName = claims && typeof claims.name === "string" && claims.name.trim()
    ? claims.name.trim().slice(0, 200)
    : email.split("@")[0];

  const client = await authPool.connect();
  let sessionToken: string | undefined;
  try {
    await client.query("BEGIN");
    const invitation = await client.query(
      `SELECT mp.user_id, u.status AS user_status
       FROM merchant_portal_memberships mp
       JOIN merchants m ON m.id = mp.merchant_id AND m.status = 'active'
       LEFT JOIN portal_users u ON u.id = mp.user_id
       WHERE LOWER(mp.invited_email) = $1 AND mp.status = 'active'
       ORDER BY (mp.user_id IS NULL), mp.created_at, mp.id
       LIMIT 1`,
      [email]
    );
    if (!invitation.rows[0]) {
      if (oidcRequest.intent === "signup") {
        await client.query(
          `INSERT INTO portal_signup_requests
             (id, email, display_name, provider, request_id)
           VALUES ($1, $2, $3, $4, $5)
           ON CONFLICT (LOWER(email)) WHERE status = 'pending'
           DO UPDATE SET
             display_name = EXCLUDED.display_name,
             provider = EXCLUDED.provider,
             request_id = EXCLUDED.request_id,
             updated_at = NOW()`,
          [randomUUID(), email, displayName, provider, getRequestId(req)]
        );
        await insertPortalAuthEvent(client, portalSettings, {
          email,
          provider,
          event: "signup_requested",
          outcome: "pending",
          reasonCode: "membership_approval_required",
          requestId: getRequestId(req),
        });
        await client.query("COMMIT");
        res.redirect(303, "/login?status=access_request_submitted");
      } else {
        await insertPortalAuthEvent(client, portalSettings, {
          email,
          provider,
          event: "login_denied",
          outcome: "denied",
          reasonCode: "membership_required",
          requestId: getRequestId(req),
        });
        await client.query("COMMIT");
        res.redirect(303, "/login?error=access_not_provisioned");
      }
      return;
    }

    const identityResult = await client.query(
      `SELECT u.id, u.status
       FROM portal_user_identities i
       JOIN portal_users u ON u.id = i.user_id
       WHERE i.issuer = $1 AND i.subject = $2
       FOR UPDATE OF u`,
      [settings.issuer.href, claims.sub]
    );
    let user = identityResult.rows[0] as { id: string; status: string } | undefined;
    if (user && invitation.rows[0].user_id && invitation.rows[0].user_id !== user.id) {
      await insertPortalAuthEvent(client, portalSettings, {
        email,
        provider,
        event: "login_denied",
        outcome: "denied",
        reasonCode: "membership_identity_conflict",
        requestId: getRequestId(req),
      });
      await client.query("COMMIT");
      res.redirect(303, "/login?error=access_not_provisioned");
      return;
    }

    if (!user && invitation.rows[0].user_id) {
      user = {
        id: invitation.rows[0].user_id,
        status: invitation.rows[0].user_status,
      };
    }

    if (!user) {
      const userResult = await client.query(
        `INSERT INTO portal_users (id, issuer, subject, email, display_name)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (issuer, subject) DO UPDATE SET
           email = EXCLUDED.email,
           display_name = EXCLUDED.display_name,
           updated_at = NOW()
         RETURNING id, status`,
        [randomUUID(), settings.issuer.href, claims.sub, email, displayName]
      );
      user = userResult.rows[0];
    }
    if (!user) throw new Error("Portal user was not resolved");

    if (user.status !== "active") {
      await insertPortalAuthEvent(client, portalSettings, {
        userId: user.id,
        email,
        provider,
        event: "login_denied",
        outcome: "denied",
        reasonCode: "account_suspended",
        requestId: getRequestId(req),
      });
      await client.query("COMMIT");
      res.redirect(303, "/login?error=access_not_provisioned");
      return;
    }

    await client.query(
      `UPDATE portal_users
       SET email = $2, display_name = $3, updated_at = NOW()
       WHERE id = $1`,
      [user.id, email, displayName]
    );
    await client.query(
      `INSERT INTO portal_user_identities (id, user_id, issuer, subject)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (issuer, subject) DO NOTHING`,
      [randomUUID(), user.id, settings.issuer.href, claims.sub]
    );
    const identityOwner = await client.query(
      `SELECT user_id FROM portal_user_identities WHERE issuer = $1 AND subject = $2`,
      [settings.issuer.href, claims.sub]
    );
    if (identityOwner.rows[0]?.user_id !== user.id) {
      await insertPortalAuthEvent(client, portalSettings, {
        email,
        provider,
        event: "login_denied",
        outcome: "denied",
        reasonCode: "identity_conflict",
        requestId: getRequestId(req),
      });
      await client.query("COMMIT");
      res.redirect(303, "/login?error=access_not_provisioned");
      return;
    }

    await client.query(
      `UPDATE merchant_portal_memberships mp
       SET user_id = $1
       FROM merchants m
       WHERE m.id = mp.merchant_id
         AND m.status = 'active'
         AND mp.user_id IS NULL
         AND LOWER(mp.invited_email) = $2
           AND mp.status = 'active'`,
      [user.id, email]
    );
    const membershipResult = await client.query(
      `SELECT mp.merchant_id, m.name AS merchant_name
       FROM merchant_portal_memberships mp
       JOIN merchants m ON m.id = mp.merchant_id AND m.status = 'active'
       WHERE mp.user_id = $1 AND mp.status = 'active'
       ORDER BY m.name, mp.merchant_id`,
      [user.id]
    );
    const membership = membershipResult.rows[0];
    if (!membership) {
      await client.query("ROLLBACK");
      res.redirect(303, "/login?error=access_not_provisioned");
      return;
    }

    sessionToken = randomBytes(32).toString("base64url");
    await client.query(
      `INSERT INTO merchant_portal_sessions
         (id, token_hash, user_id, selected_merchant_id, auth_provider, expires_at)
       VALUES ($1, $2, $3, $4, $5, NOW() + INTERVAL '8 hours')`,
      [
        randomUUID(),
        hashApiKey(sessionToken),
        user.id,
        membership.merchant_id,
        provider,
      ]
    );
    await client.query(
      `INSERT INTO merchant_portal_audit_events (id, user_id, merchant_id, action, request_id)
       VALUES ($1, $2, $3, 'login', $4)`,
      [randomUUID(), user.id, membership.merchant_id, getRequestId(req)]
    );
    await insertPortalAuthEvent(client, portalSettings, {
      userId: user.id,
      email,
      provider,
      event: "login_succeeded",
      outcome: "success",
      requestId: getRequestId(req),
    });
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }

  if (!sessionToken) throw new Error("Portal session was not created");
  setAuthCookie(res, PORTAL_SESSION_COOKIE, sessionToken, PORTAL_SESSION_DURATION_SECONDS);
  res.redirect(303, "/");
}

app.get("/auth/oidc/start", handler(async (req, res) => {
  await startOidcLogin("custom", req, res);
}));

app.get("/auth/oidc/:provider/start", handler(async (req, res) => {
  const provider = parseOidcProvider(req.params.provider);
  if (!provider) {
    res.status(404).json({ error: "provider_not_found" });
    return;
  }
  await startOidcLogin(provider, req, res);
}));

app.get("/auth/oidc/callback", handler(async (req, res) => {
  await completeOidcLogin("custom", req, res);
}));

app.get("/auth/oidc/:provider/callback", handler(async (req, res) => {
  const provider = parseOidcProvider(req.params.provider);
  if (!provider) {
    res.status(404).json({ error: "provider_not_found" });
    return;
  }
  await completeOidcLogin(provider, req, res);
}));

app.post("/auth/oidc/apple/callback", handler(async (req, res) => {
  await completeOidcLogin("apple", req, res);
}));

app.get("/auth/activity", requireAuth, handler(async (req, res) => {
  const context = getAuthContext(req);
  const settings = getPortalSettings();
  if (
    context.authType !== "portal_session" ||
    !context.userId ||
    !context.portalUser ||
    !settings
  ) {
    res.status(403).json({ error: "forbidden" });
    return;
  }
  const emailHash = portalAuthEmailHash(context.portalUser.email, settings.sessionSecret);
  const result = await authPool.query(
    `SELECT provider, event, outcome, reason_code, request_id, created_at
     FROM portal_auth_events
     WHERE user_id = $1 OR email_hash = $2
     ORDER BY created_at DESC
     LIMIT 50`,
    [context.userId, emailHash]
  );
  res.setHeader("Cache-Control", "no-store");
  res.json({ events: result.rows });
}));

app.get("/auth/session", handler(async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const context = await authenticatePortalSession(req);
  const settings = getPortalSettings();
  if (
    !settings ||
    !context ||
    !context.userId ||
    !context.sessionId ||
    !context.sessionToken ||
    !context.portalUser
  ) {
    clearAuthCookie(res, PORTAL_SESSION_COOKIE);
    res.status(401).json({ error: "unauthorized" });
    return;
  }

  const result = await authPool.query(
    `SELECT mp.merchant_id, m.name AS merchant_name, mp.role
     FROM merchant_portal_memberships mp
     JOIN merchants m ON m.id = mp.merchant_id AND m.status = 'active'
     WHERE mp.user_id = $1 AND mp.status = 'active'
     ORDER BY m.name, mp.merchant_id`,
    [context.userId]
  );
  res.json({
    user: context.portalUser,
    memberships: result.rows.map((row) => ({
      merchantId: row.merchant_id,
      merchantName: row.merchant_name,
      role: PortalRoleSchema.parse(row.role),
    })),
    selectedMerchantId: context.merchantId,
    scopes: context.scopes,
    csrfToken: portalCsrfToken(context.sessionToken, settings.sessionSecret),
    environment: process.env.ERA_ENVIRONMENT === "sandbox" || process.env.ERA_ENVIRONMENT === "live"
      ? process.env.ERA_ENVIRONMENT
      : "unknown",
  });
}));

app.post("/auth/merchant", handler(async (req, res) => {
  const context = await authenticatePortalSession(req);
  const settings = getPortalSettings();
  if (!context || !context.userId || !context.sessionId || !context.sessionToken || !settings) {
    res.status(401).json({ error: "unauthorized" });
    return;
  }
  if (!validPortalCsrf(req, context.sessionToken, settings)) {
    res.status(403).json({ error: "csrf_validation_failed" });
    return;
  }
  const { merchantId } = z.object({ merchantId: z.string().min(1) }).strict().parse(req.body);
  const membership = await authPool.query(
    `SELECT m.id
     FROM merchant_portal_memberships mp
     JOIN merchants m ON m.id = mp.merchant_id AND m.status = 'active'
     WHERE mp.user_id = $1 AND mp.merchant_id = $2 AND mp.status = 'active'`,
    [context.userId, merchantId]
  );
  if (!membership.rows[0]) {
    res.status(404).json({ error: "not_found" });
    return;
  }

  const client = await authPool.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      `UPDATE merchant_portal_sessions
       SET selected_merchant_id = $1, last_seen_at = NOW()
       WHERE id = $2 AND user_id = $3 AND expires_at > NOW()`,
      [merchantId, context.sessionId, context.userId]
    );
    await client.query(
      `INSERT INTO merchant_portal_audit_events (id, user_id, merchant_id, action, request_id)
       VALUES ($1, $2, $3, 'merchant_selected', $4)`,
      [randomUUID(), context.userId, merchantId, getRequestId(req)]
    );
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
  res.json({ selectedMerchantId: merchantId });
}));

app.post("/auth/logout", handler(async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const context = await authenticatePortalSession(req);
  if (!context) {
    clearAuthCookie(res, PORTAL_SESSION_COOKIE);
    res.status(204).send();
    return;
  }
  const settings = getPortalSettings();
  if (!context.sessionToken || !settings || !validPortalCsrf(req, context.sessionToken, settings)) {
    res.status(403).json({ error: "csrf_validation_failed" });
    return;
  }

  const client = await authPool.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      `DELETE FROM merchant_portal_sessions WHERE id = $1 AND user_id = $2`,
      [context.sessionId, context.userId]
    );
    await client.query(
      `INSERT INTO merchant_portal_audit_events (id, user_id, merchant_id, action, request_id)
       VALUES ($1, $2, $3, 'logout', $4)`,
      [randomUUID(), context.userId, context.merchantId, getRequestId(req)]
    );
    if (context.authProvider && context.portalUser) {
      await insertPortalAuthEvent(client, settings, {
        userId: context.userId,
        email: context.portalUser.email,
        provider: context.authProvider,
        event: "logout",
        outcome: "success",
        requestId: getRequestId(req),
      });
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
  clearAuthCookie(res, PORTAL_SESSION_COOKIE);
  res.status(204).send();
}));

app.get("/merchant/summary", requireAuth, requireScope("payments:read"), handler(async (req, res) => {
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
      capturedCount: Number(ledgerRow?.captured_count ?? "0"),
      settledCount: Number(row.settled_count),
      refundedCount: Number(ledgerRow?.refunded_count ?? "0"),
      capturedGrossMinor: capturedGrossMinor.toString(),
      refundedMinor: refundedMinor.toString(),
      netCapturedMinor: (capturedGrossMinor - refundedMinor).toString(),
    };
  });
  res.json({ currencies });
}));

app.get("/payments", requireAuth, requireScope("payments:read"), handler(async (req, res) => {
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
  res.json({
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
  });
}));

app.get("/refunds", requireAuth, requireScope("refunds:read"), handler(async (req, res) => {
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
  res.json({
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
  });
}));

app.get("/api-keys", requireAuth, requireScope("api_keys:read"), handler(async (req, res) => {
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
  res.json({ apiKeys: result.rows });
}));

app.get("/api-keys/audit", requireAuth, requireScope("api_keys:read"), handler(async (req, res) => {
  const context = getAuthContext(req);
  const result = await authPool.query(
    `SELECT id, api_key_id, actor_api_key_id, actor_user_id, action, correlation_id, created_at
     FROM api_key_audit_events
     WHERE merchant_id = $1
     ORDER BY created_at DESC
     LIMIT 100`,
    [context.merchantId]
  );
  res.json({ events: result.rows });
}));

app.post("/api-keys", requireAuth, requireScope("api_keys:write"), handler(async (req, res) => {
  const context = getAuthContext(req);
  const parsed = ApiKeyCreateSchema.parse(req.body);
  if (parsed.scopes.some((scope) => !context.scopes.includes(scope))) {
    res.status(403).json({ error: "forbidden", message: "API keys cannot grant scopes the caller does not have" });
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
  res.status(201).json({
    apiKey: {
      id,
      key: key.value,
      prefix: key.prefix,
      name: parsed.name,
      scopes: parsed.scopes,
      expiresAt: parsed.expiresAt ?? null,
    },
  });
}));

app.post("/api-keys/:id/rotate", requireAuth, requireScope("api_keys:write"), handler(async (req, res) => {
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
      res.status(404).json({ error: "not_found" });
      return;
    }
    if (existing.id === context.apiKeyId) {
      await client.query("ROLLBACK");
      res.status(409).json({ error: "conflict", message: "Use another active key to rotate this key" });
      return;
    }

    const scopes = z.array(z.enum(API_SCOPES)).parse(existing.scopes);
    if (scopes.some((scope) => !context.scopes.includes(scope))) {
      await client.query("ROLLBACK");
      res.status(403).json({ error: "forbidden", message: "Caller cannot rotate a key with broader scopes" });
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
    await insertApiKeyAudit(
      client,
      context.merchantId,
      existing.id,
      context,
      "rotated",
      correlationId
    );
    await insertApiKeyAudit(
      client,
      context.merchantId,
      id,
      context,
      "created",
      correlationId
    );
    await client.query("COMMIT");
    res.status(201).json({
      apiKey: {
        id,
        key: key.value,
        prefix: key.prefix,
        name: existing.name,
        scopes,
        expiresAt: existing.expires_at,
      },
    });
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}));

app.delete("/api-keys/:id", requireAuth, requireScope("api_keys:write"), handler(async (req, res) => {
  const context = getAuthContext(req);
  if (req.params.id === context.apiKeyId) {
    res.status(409).json({ error: "conflict", message: "Use another active key to revoke this key" });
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
      res.status(404).json({ error: "not_found" });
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

app.post("/webhooks/providers/stripe", handler(async (req: Request, res: Response) => {
  if (!stripeAdapter) {
    res.status(503).json({ error: "provider_not_configured", message: "Stripe is not configured" });
    return;
  }
  const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET;
  if (!webhookSecret) {
    res.status(503).json({ error: "provider_not_configured", message: "Stripe webhook secret is not configured" });
    return;
  }
  const rawBody = (req as any).rawBody as Buffer | undefined;
  if (!rawBody) {
    res.status(400).json({ error: "invalid_payload" });
    return;
  }
  const signature = req.headers["stripe-signature"];
  if (typeof signature !== "string" ||
      !stripeAdapter.verifyWebhookSignature(signature, rawBody.toString("utf8"), webhookSecret)) {
    res.status(401).json({ error: "invalid_signature" });
    return;
  }

  const event = JSON.parse(rawBody.toString("utf8"));
  const result = await stripeAdapter.handleWebhook(event);
  res.json({ received: true, result });
}));

app.post("/payments/initiate", requireAuth, requireScope("payments:write"), handler(async (req: Request, res: Response) => {
  const parsed = PaymentRequestSchema.parse(req.body);
  // Enforce merchant scoping: the merchantId in the body must match the auth context
  if (parsed.merchantId !== (req as any).auth.merchantId) {
    res.status(403).json({ error: "forbidden", message: "merchantId does not match API key" });
    return;
  }
  const { result, fromCache } = await orchestrator.initiate(parsed);
  res.status(fromCache ? 200 : 201).json({ result, fromCache });
}));

app.post("/payments/verify", requireAuth, requireScope("payments:read"), handler(async (req: Request, res: Response) => {
  const body = VerifySchema.parse(req.body);
  const { transactionId } = req.body as { transactionId: string };
  const snapshot = await orchestrator.getTransaction(transactionId);
  if (!snapshot) {
    res.status(404).json({ error: "not_found" });
    return;
  }
  if (snapshot.merchantId !== (req as any).auth.merchantId) {
    res.status(403).json({ error: "forbidden", message: "payment does not belong to merchant" });
    return;
  }
  const result = await orchestrator.verify(transactionId, body.providerReference);
  res.json({ result });
}));

app.post("/payments/:id/capture", requireAuth, requireScope("payments:write"), handler(async (req: Request, res: Response) => {
  const { id } = req.params;
  const snapshot = await orchestrator.getTransaction(id);
  if (!snapshot) {
    res.status(404).json({ error: "not_found" });
    return;
  }
  if (snapshot.merchantId !== (req as any).auth.merchantId) {
    res.status(403).json({ error: "forbidden", message: "payment does not belong to merchant" });
    return;
  }
  const { amount } = CaptureSchema.parse(req.body);
  const result = await orchestrator.capture(id, amount);
  res.json({ result });
}));

app.post("/payments/:id/refund", requireAuth, requireScope("refunds:write"), handler(async (req: Request, res: Response) => {
  const { id } = req.params;
  const context = getAuthContext(req);
  const snapshot = await orchestrator.getTransaction(id);
  if (!snapshot) {
    res.status(404).json({ error: "not_found" });
    return;
  }
  if (snapshot.merchantId !== context.merchantId) {
    res.status(403).json({ error: "forbidden", message: "payment does not belong to merchant" });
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
        res.status(409).json({
          error: "idempotency_key_conflict",
          message: "This idempotency key was already used for a different refund request",
        });
        return;
      }
      if (existingRefund.status === "completed" && existingRefund.result) {
        res.status(200).json({
          result: existingRefund.result,
          refund: { id: existingRefund.id, status: existingRefund.status },
          fromCache: true,
        });
        return;
      }
      res.status(409).json({
        error: existingRefund.status === "failed" ? "idempotency_key_failed" : "refund_outcome_unknown",
        message: existingRefund.status === "failed"
          ? "This refund request failed; use a new key after reviewing the failure"
          : "This refund request is still being processed or needs verification. Do not retry with a new key yet.",
      });
      return;
    }

    const transaction = await client.query(
      `SELECT amount::TEXT AS amount_minor, currency
       FROM transactions
       WHERE id = $1 AND merchant_id = $2`,
      [id, context.merchantId]
    );
    const transactionRow = transaction.rows[0];
    if (!transactionRow) {
      res.status(404).json({ error: "not_found" });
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
      res.status(409).json({
        error: "refund_outcome_unknown",
        message: "An earlier refund has an unresolved provider outcome. Verify it before submitting another refund.",
      });
      return;
    }
    const remaining = BigInt(transactionRow.amount_minor) - alreadyRefunded - reservedAmount;
    if (BigInt(amount) > remaining) {
      res.status(409).json({
        error: "refund_amount_exceeds_remaining",
        message: "The requested refund exceeds the amount remaining after completed and unresolved refunds",
      });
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
      result = await orchestrator.refund(id, amount);
    } catch (error) {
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
      req.log.error(
        { refundId: reservedRefundId, transactionId: id },
        "Refund provider outcome requires verification"
      );
      res.status(503).json({
        error: "refund_outcome_unknown",
        message: "ERA could not confirm the provider outcome. Verify the payment before submitting another refund.",
        refundId: reservedRefundId,
      });
      return;
    }

    await client.query(
      `UPDATE refunds
       SET status = 'completed', provider_reference = $2, result = $3, updated_at = NOW()
       WHERE id = $1`,
      [reservedRefundId, result.providerReference ?? null, JSON.stringify(result)]
    );
    res.status(200).json({
      result,
      refund: { id: reservedRefundId, status: "completed" },
      fromCache: false,
    });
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

app.get("/payments/:id", requireAuth, requireScope("payments:read"), handler(async (req: Request, res: Response) => {
  const { id } = req.params;
  const { merchantId } = getAuthContext(req);
  const snapshot = await orchestrator.getTransaction(id);
  if (!snapshot) {
    res.status(404).json({ error: "not_found" });
    return;
  }
  if (snapshot.merchantId !== merchantId) {
    res.status(403).json({ error: "forbidden", message: "payment does not belong to merchant" });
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
    res.status(404).json({ error: "not_found" });
    return;
  }
  const refundedAmount = BigInt(row.refunded_amount_minor);
  const reservedRefundAmount = BigInt(row.reserved_refund_amount_minor);
  const refundableAmount = BigInt(row.amount_minor) - refundedAmount - reservedRefundAmount;
  res.json({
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
  });
}));

/* ------------------------------------------------------------------ */
/* Webhook endpoints                                                  */
/* ------------------------------------------------------------------ */

app.post("/webhooks", requireAuth, requireScope("webhooks:write"), handler(async (req: Request, res: Response) => {
  const parsed = WebhookEndpointSchema.parse(req.body);
  const endpoint = await orchestrator.createWebhookEndpoint(
    (req as any).auth.merchantId,
    parsed.url,
    parsed.secret,
    parsed.events
  );
  res.status(201).json({ endpoint });
}));

app.get("/webhooks", requireAuth, requireScope("webhooks:read"), handler(async (req: Request, res: Response) => {
  const endpoints = await orchestrator.getWebhookEndpoints((req as any).auth.merchantId);
  res.json({ endpoints: endpoints.map(publicWebhookEndpoint) });
}));

app.get(
  "/webhooks/:id/deliveries",
  requireAuth,
  requireScope("webhooks:read"),
  handler(async (req: Request, res: Response) => {
    const endpoints = await orchestrator.getWebhookEndpoints(getAuthContext(req).merchantId);
    if (!endpoints.some((endpoint) => endpoint.id === req.params.id)) {
      res.status(404).json({ error: "not_found" });
      return;
    }
    const limit = WebhookDeliveryLimitSchema.parse(req.query.limit);
    const deliveries = await orchestrator.getWebhookDeliveries(req.params.id, limit);
    res.json({ deliveries: deliveries.map(publicWebhookDelivery) });
  })
);

app.post(
  "/webhooks/deliveries/:id/replay",
  requireAuth,
  requireScope("webhooks:write"),
  handler(async (req: Request, res: Response) => {
    const delivery = await orchestrator.getWebhookDelivery(req.params.id);
    if (!delivery) {
      res.status(404).json({ error: "not_found" });
      return;
    }
    const endpoints = await orchestrator.getWebhookEndpoints(getAuthContext(req).merchantId);
    const endpoint = endpoints.find((candidate) => candidate.id === delivery.endpointId);
    if (!endpoint) {
      res.status(404).json({ error: "not_found" });
      return;
    }
    if (!endpoint.active || !["failed", "dead"].includes(delivery.status)) {
      res.status(409).json({
        error: "delivery_not_replayable",
        message: "Only failed deliveries for active endpoints can be replayed",
      });
      return;
    }
    const replay = await orchestrator.replayWebhookDelivery(delivery.id);
    if (!replay) {
      res.status(409).json({
        error: "delivery_not_replayable",
        message: "Delivery could not be replayed",
      });
      return;
    }
    res.status(202).json({ delivery: publicWebhookDelivery(replay) });
  })
);

app.patch("/webhooks/:id", requireAuth, requireScope("webhooks:write"), handler(async (req: Request, res: Response) => {
  const { id } = req.params;
  const endpoints = await orchestrator.getWebhookEndpoints(getAuthContext(req).merchantId);
  if (!endpoints.some((endpoint) => endpoint.id === id)) {
    res.status(404).json({ error: "not_found" });
    return;
  }
  const updates = WebhookEndpointUpdateSchema.parse(req.body);
  const endpoint = await orchestrator.updateWebhookEndpoint(id, updates);
  if (!endpoint) {
    res.status(404).json({ error: "not_found" });
    return;
  }
  res.json({ endpoint: publicWebhookEndpoint(endpoint) });
}));

app.delete("/webhooks/:id", requireAuth, requireScope("webhooks:write"), handler(async (req: Request, res: Response) => {
  const { id } = req.params;
  const endpoints = await orchestrator.getWebhookEndpoints(getAuthContext(req).merchantId);
  if (!endpoints.some((endpoint) => endpoint.id === id)) {
    res.status(404).json({ error: "not_found" });
    return;
  }
  await orchestrator.deleteWebhookEndpoint(id);
  res.status(204).send();
}));

/* ------------------------------------------------------------------ */
/* Refund policies                                                    */
/* ------------------------------------------------------------------ */

app.post("/refund-policies", requireAuth, requireScope("policies:write"), handler(async (req: Request, res: Response) => {
  const parsed = RefundPolicySchema.parse(req.body);
  const policy = await orchestrator.createRefundPolicy((req as any).auth.merchantId, parsed);
  res.status(201).json({ policy });
}));

app.get("/refund-policies", requireAuth, requireScope("policies:read"), handler(async (req: Request, res: Response) => {
  const policy = await orchestrator.getRefundPolicy((req as any).auth.merchantId);
  if (!policy) {
    res.status(404).json({ error: "not_found" });
    return;
  }
  res.json({ policy });
}));

app.patch("/refund-policies", requireAuth, requireScope("policies:write"), handler(async (req: Request, res: Response) => {
  const parsed = RefundPolicySchema.parse(req.body);
  const policy = await orchestrator.updateRefundPolicy((req as any).auth.merchantId, parsed);
  if (!policy) {
    res.status(404).json({ error: "not_found" });
    return;
  }
  res.json({ policy });
}));

/* ------------------------------------------------------------------ */
/* Reconciliation                                                     */
/* ------------------------------------------------------------------ */

app.post("/reconciliation/:transactionId", requireAuth, requireScope("reconciliation:write"), handler(async (req: Request, res: Response) => {
  const { transactionId } = req.params;
  const snapshot = await orchestrator.getTransaction(transactionId);
  if (!snapshot) {
    res.status(404).json({ error: "not_found" });
    return;
  }
  if (snapshot.merchantId !== (req as any).auth.merchantId) {
    res.status(403).json({ error: "forbidden", message: "payment does not belong to merchant" });
    return;
  }
  const parsed = ReconciliationSchema.parse(req.body);
  const record = await orchestrator.reconcileTransaction(
    transactionId,
    parsed.expectedStatus,
    parsed.expectedAmount,
    parsed.expectedProviderRef
  );
  res.json({ record });
}));

app.get("/reconciliation/mismatches", requireAuth, requireScope("operations:read"), handler(async (req: Request, res: Response) => {
  const limit = req.query.limit ? parseInt(req.query.limit as string) : 100;
  const mismatches = await orchestrator.getReconciliationMismatches(limit);
  res.json({ mismatches });
}));

app.post("/reconciliation/:id/resolve", requireAuth, requireScope("operations:write"), handler(async (req: Request, res: Response) => {
  const { id } = req.params;
  await orchestrator.resolveReconciliation(id, (req as any).auth.merchantId);
  res.status(204).send();
}));

/* ------------------------------------------------------------------ */
/* Settlement                                                         */
/* ------------------------------------------------------------------ */

app.get("/settlements/:id", requireAuth, requireScope("settlements:read"), handler(async (req: Request, res: Response) => {
  const { id } = req.params;
  const settlement = await orchestrator.getSettlement(id);
  if (!settlement) {
    res.status(404).json({ error: "not_found" });
    return;
  }
  const publicSettlement = publicSettlementBatch(settlement);
  if (publicSettlement.merchantId !== getAuthContext(req).merchantId) {
    res.status(403).json({ error: "forbidden", message: "settlement does not belong to merchant" });
    return;
  }
  res.json({ settlement: publicSettlement });
}));

app.get("/settlements", requireAuth, requireScope("settlements:read"), handler(async (req: Request, res: Response) => {
  const merchantId = getAuthContext(req).merchantId;
  const { limit } = SettlementListQuerySchema.parse(req.query);
  const settlements = await orchestrator.listSettlements(merchantId, limit);
  res.json({ settlements: settlements.map(publicSettlementBatch) });
}));

/* ------------------------------------------------------------------ */
/* Outbox DLQ monitoring                                              */
/* ------------------------------------------------------------------ */

app.get("/outbox/dlq", requireAuth, requireScope("operations:read"), handler(async (req: Request, res: Response) => {
  const limit = req.query.limit ? parseInt(req.query.limit as string) : 100;
  const dlq = await orchestrator.listOutboxDLQ(limit);
  res.json({ dlq });
}));

/* ------------------------------------------------------------------ */
/* Transfers & Chargebacks                                            */
/* ------------------------------------------------------------------ */

app.post("/transfers/create", requireAuth, requireScope("transfers:write"), handler(async (req: Request, res: Response) => {
  const parsed = TransferCreateSchema.parse(req.body);
  // Enforce merchant scoping
  if (parsed.merchantId !== (req as any).auth.merchantId) {
    res.status(403).json({ error: "forbidden", message: "merchantId does not match API key" });
    return;
  }
  const { fromCache, result } = await orchestrator.createTransfer(parsed);
  const status = fromCache ? 200 : 201;
  res.status(status).json({ result, fromCache });
}));

app.get("/transfers", requireAuth, requireScope("transfers:read"), handler(async (req: Request, res: Response) => {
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
  res.json({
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
  });
}));

app.get("/transfers/:id", requireAuth, requireScope("transfers:read"), handler(async (req: Request, res: Response) => {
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
    res.status(404).json({ error: "not_found" });
    return;
  }
  res.json({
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
  });
}));

app.post("/transfers/:id/verify", requireAuth, requireScope("transfers:read"), handler(async (req: Request, res: Response) => {
  const { id } = req.params;
  const transfer = await orchestrator.getTransfer(id);
  if (!transfer) {
    res.status(404).json({ error: "not_found" });
    return;
  }
  if (transfer.merchantId !== (req as any).auth.merchantId) {
    res.status(403).json({ error: "forbidden", message: "transfer does not belong to merchant" });
    return;
  }
  const result = await orchestrator.verifyTransfer(id);
  res.json({ result });
}));

app.post("/chargebacks/create", requireAuth, requireScope("chargebacks:write"), handler(async (req: Request, res: Response) => {
  const parsed = ChargebackCreateSchema.parse(req.body);
  // Enforce merchant scoping
  if (parsed.merchantId !== (req as any).auth.merchantId) {
    res.status(403).json({ error: "forbidden", message: "merchantId does not match API key" });
    return;
  }
  const result = await orchestrator.createChargeback(parsed);
  res.status(201).json({ result });
}));

app.get("/chargebacks", requireAuth, requireScope("chargebacks:write"), handler(async (req: Request, res: Response) => {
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
  res.json({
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
  });
}));

app.get("/chargebacks/:id", requireAuth, requireScope("chargebacks:write"), handler(async (req: Request, res: Response) => {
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
    res.status(404).json({ error: "not_found" });
    return;
  }
  res.json({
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
  });
}));

app.post("/chargebacks/:id/contest", requireAuth, requireScope("chargebacks:write"), handler(async (req: Request, res: Response) => {
  const { id } = req.params;
  const existing = await orchestrator.getChargeback(id);
  if (!existing) {
    res.status(404).json({ error: "not_found" });
    return;
  }
  if (existing.merchantId !== (req as any).auth.merchantId) {
    res.status(403).json({ error: "forbidden", message: "chargeback does not belong to merchant" });
    return;
  }
  const { evidence } = req.body as { evidence: Record<string, unknown> };
  const result = await orchestrator.contestChargeback(id, evidence);
  res.json({ result });
}));

app.post("/chargebacks/:id/accept", requireAuth, requireScope("chargebacks:write"), handler(async (req: Request, res: Response) => {
  const { id } = req.params;
  const existing = await orchestrator.getChargeback(id);
  if (!existing) {
    res.status(404).json({ error: "not_found" });
    return;
  }
  if (existing.merchantId !== (req as any).auth.merchantId) {
    res.status(403).json({ error: "forbidden", message: "chargeback does not belong to merchant" });
    return;
  }
  const result = await orchestrator.acceptChargeback(id);
  res.json({ result });
}));

app.post("/chargebacks/:id/resolve", requireAuth, requireScope("chargebacks:write"), handler(async (req: Request, res: Response) => {
  const { id } = req.params;
  const existing = await orchestrator.getChargeback(id);
  if (!existing) {
    res.status(404).json({ error: "not_found" });
    return;
  }
  if (existing.merchantId !== (req as any).auth.merchantId) {
    res.status(403).json({ error: "forbidden", message: "chargeback does not belong to merchant" });
    return;
  }
  const { won } = req.body as { won: boolean };
  const result = await orchestrator.resolveChargeback(id, won);
  res.json({ result });
}));

/* Health */
app.get("/health", handler(async (_req: Request, res: Response) => {
  res.json({ status: "ok", service: "era-api", time: new Date().toISOString() });
}));

app.get("/ready", handler(async (_req: Request, res: Response) => {
  try {
    await authPool.query("SELECT 1");
    if (rateLimitRedis.status === "wait") await rateLimitRedis.connect();
    await rateLimitRedis.ping();
    res.json({ status: "ready", service: "era-api", time: new Date().toISOString() });
  } catch (err) {
    res.status(503).json({
      status: "not_ready",
      service: "era-api",
      error: err instanceof Error ? err.message : "database unavailable",
    });
  }
}));

app.get(
  "/providers/health",
  requireAuth,
  requireScope("operations:read"),
  handler(async (_req: Request, res: Response) => {
    res.json({ providers: routing.getProviderHealth() });
  })
);

/* Error handler (must be after all routes) */
app.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
  if (err instanceof IdempotencyPayloadMismatchError) {
    res.status(409).json({
      error: "idempotency_key_conflict",
      message: "This idempotency key was already used with a different request",
    });
    return;
  }
  if (err instanceof IdempotencyInProgressError) {
    res.status(409).json({
      error: "request_in_progress",
      message: "A request with this idempotency key is still being processed",
    });
    return;
  }
  if (err instanceof NoProviderAvailableError) {
    res.status(503).json({
      error: err.reason === "unsupported" ? "payment_method_unavailable" : "provider_unavailable",
      message: err.message,
    });
    return;
  }
  if (err instanceof RateLimitStoreError) {
    res.status(503).json({ error: "rate_limit_unavailable", message: err.message });
    return;
  }
  if (err instanceof ZodError) {
    res.status(400).json({ error: "validation_error", issues: err.flatten().fieldErrors });
    return;
  }
  if (err instanceof ChargebackValidationError) {
    res.status(400).json({ error: "validation_error", message: err.message });
    return;
  }
  // Handle business logic validation errors (refund policy, etc.)
  const validationErrors = [
    "Partial refunds not allowed",
    "exceeds maximum percentage",
    "exceeds maximum amount",
    "Refund window",
    "exceeds 50%",
  ];
  if (validationErrors.some((msg) => err.message.includes(msg))) {
    res.status(400).json({ error: "validation_error", message: err.message });
    return;
  }
  // Do not expose implementation details or credentials in production responses.
  res.status(500).json({
    error: "internal_error",
    message: process.env.NODE_ENV === "production"
      ? "An unexpected error occurred"
      : err.message,
  });
});

const PORT = Number(process.env.PORT ?? 8080);

/* Only start the server when run directly, not when imported for tests */
if (require.main === module) {
  void ensureBootstrapApiKey()
    .then(() => {
      const server = app.listen(PORT, () => {
        // eslint-disable-next-line no-console
        console.log(`ERA API listening on :${PORT}`);
      });

      process.on("SIGTERM", async () => {
        await close();
        server.close(() => process.exit(0));
      });
      process.on("SIGINT", async () => {
        await close();
        server.close(() => process.exit(0));
      });
    })
    .catch((err) => {
      // eslint-disable-next-line no-console
      console.error("ERA API failed to initialize authentication:", err);
      process.exit(1);
    });
}

export { app, close };
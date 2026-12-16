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
import pinoHttp from "pino-http";
import { z, ZodError } from "zod";
import { createHash, randomUUID } from "node:crypto";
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
  RedisIdempotencyStore,
  IdempotencyManager,
  SandboxCardAdapter,
  StripeAdapter,
  type Channel,
  type ChannelAdapter,
  type PaymentRequest,
  type PaymentResult,
  type TransactionStatus,
  type ProviderHealth,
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
import { Pool } from "pg";
import { Kafka, logLevel, Producer } from "kafkajs";

/* ------------------------------------------------------------------ */
/* Validation schemas                                                 */
/* ------------------------------------------------------------------ */

const PaymentRequestSchema = z.object({
  idempotencyKey: z.string().min(1),
  merchantId: z.string().min(1),
  amount: z.number().positive(),
  currency: z.enum(["USD", "NGN", "GHS", "KES", "UGX", "ZAR"]),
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

const CaptureSchema = z.object({
  amount: z.number().positive(),
});

const RefundSchema = z.object({
  amount: z.number().positive(),
});

const WebhookEndpointSchema = z.object({
  url: z.string().url(),
  secret: z.string().min(16),
  events: z.array(z.string()).min(1),
});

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
  expectedAmount: z.number().positive(),
  expectedProviderRef: z.string().optional(),
});

const TransferCreateSchema = z.object({
  idempotencyKey: z.string().min(1),
  merchantId: z.string().min(1),
  sourceAccount: z.string().min(1),
  destinationAccount: z.string().min(1),
  amount: z.number().positive(),
  currency: z.enum(["USD", "NGN", "GHS", "KES", "UGX", "ZAR"]),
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
  currency: z.enum(["USD", "NGN", "GHS", "KES", "UGX", "ZAR"]),
  reason: z.enum(["fraud", "not_received", "duplicate", "product_not_as_described", "credit_not_processed", "general"]),
  evidence: z.record(z.string(), z.unknown()).optional(),
});

/* ------------------------------------------------------------------ */
/* Authentication — API key based                                     */
/* ------------------------------------------------------------------ */

interface AuthContext {
  merchantId: string;
  apiKeyId: string;
  scopes: string[];
}

const authPool = new Pool({
  connectionString: process.env.DATABASE_URL ?? "postgres://era:era@localhost:5432/era",
  max: 5,
});

function hashApiKey(apiKey: string): string {
  return createHash("sha256").update(apiKey).digest("hex");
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
    `INSERT INTO api_keys (id, merchant_id, key_hash, key_prefix, name, status)
     VALUES ($1, $2, $3, $4, 'Bootstrap API key', 'active')
     ON CONFLICT (key_hash) DO UPDATE SET
       merchant_id = EXCLUDED.merchant_id,
       status = 'active',
       expires_at = NULL,
       last_used_at = api_keys.last_used_at`,
    [randomUUID(), merchantId, keyHash, apiKey.slice(0, 12)]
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
      scopes: row.scopes,
    };
  } catch (err) {
    if (process.env.NODE_ENV === "production") {
      throw err;
    }
  }

  // Development/test fallback only. Production authentication is database-backed and fail-closed.
  if (process.env.ERA_ALLOW_SANDBOX_AUTH === "true" || process.env.NODE_ENV !== "production") {
    if (apiKey === "sk_test_era_sandbox_key" || apiKey === process.env.ERA_BOOTSTRAP_API_KEY) {
      return {
        merchantId:
          (req.headers["x-merchant-id"] as string | undefined) ??
          process.env.ERA_BOOTSTRAP_MERCHANT_ID ??
          "merchant_sandbox_1",
        apiKeyId: "sandbox",
        scopes: [
          "payments:write", "payments:read", "refunds:write",
          "webhooks:write", "webhooks:read", "policies:write", "policies:read",
        ],
      };
    }
  }
  return null;
}

async function requireAuth(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const ctx = await authenticate(req);
    if (!ctx) {
      res.status(401).json({ error: "unauthorized", message: "Missing or invalid x-api-key header" });
      return;
    }
    (req as any).auth = ctx;
    next();
  } catch (err) {
    next(err);
  }
}

function requireScope(scope: string) {
  return (req: Request, res: Response, next: NextFunction) => {
    const ctx = (req as any).auth as AuthContext;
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
  close: () => Promise<void>;
} {
  const databaseUrl = process.env.DATABASE_URL ?? "postgres://era:era@localhost:5432/era";
  const redisUrl = process.env.REDIS_URL ?? "redis://localhost:6379";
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

  const idempotencyStore = new RedisIdempotencyStore(redisUrl, { prefix: "era:idem:" });
  const idempotency = new IdempotencyManager(idempotencyStore as any);

  const outbox = new OutboxEventPublisher(outboxRepo, kafkaBrokers);

  // Event publisher: durable outbox first, then Kafka publisher
  const eventPublisher = {
    publish: async (topic: string, message: unknown) => {
      await outbox.persist(topic, message);
      await outbox.publishPending();
    },
  };

  // Card providers are real when configured; sandbox cards are explicit, not implicit.
  const stripeApiKey = process.env.STRIPE_API_KEY;
  const stripeAdapter = stripeApiKey
    ? new StripeAdapter(eventPublisher, {
        apiKey: stripeApiKey,
        baseUrl: process.env.STRIPE_BASE_URL,
      })
    : null;
  const cardAdapter: ChannelAdapter = stripeAdapter ?? (() => {
        if (process.env.NODE_ENV === "production" && process.env.ERA_ALLOW_SANDBOX_PROVIDERS !== "true") {
          throw new Error("STRIPE_API_KEY is required when sandbox providers are not explicitly enabled");
        }
        const sandbox = new SandboxCardAdapter(eventPublisher);
        sandbox.setFailureRate(0);
        return sandbox;
      })();

  const allowSandboxProviders =
    process.env.ERA_ALLOW_SANDBOX_PROVIDERS === "true" ||
    process.env.NODE_ENV !== "production";

  const adapters = new Map<Channel, ChannelAdapter>([["cards", cardAdapter]]);
  if (allowSandboxProviders) {
    adapters.set("bank_transfer", new StubChannelAdapter("bank_transfer", "default_bank"));
    adapters.set("mobile_money", new StubChannelAdapter("mobile_money", "default_mmo"));
    adapters.set("ussd", new StubChannelAdapter("ussd", "default_ussd"));
    adapters.set("qr", new StubChannelAdapter("qr", "default_psp"));
    adapters.set("tap", new StubChannelAdapter("tap", "default_pos"));
  }

  const routing = {
    selectChannel: async (request: PaymentRequest) => {
      const channelMap: Record<string, Channel> = {
        card: "cards",
        bank_transfer: "bank_transfer",
        mobile_money: "mobile_money",
        ussd: "ussd",
        qr: "qr",
        tap: "tap",
      };
      const channel = channelMap[request.paymentMethod];
      const adapter = adapters.get(channel);
      if (!adapter) {
        throw new Error(`No adapter for payment method ${request.paymentMethod}`);
      }
      return {
        channel,
        provider: adapter.provider,
        health: {
          provider: adapter.provider,
          channel,
          healthy: true,
          successRate: 0.97,
          avgLatencyMs: 320,
          lastCheckedAt: new Date().toISOString(),
          consecutiveFailures: 0,
        },
      };
    },
  };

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
    routing as any,
    fraud as any,
    adapters as any,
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
    await idempotencyStore.disconnect().catch(() => {});
    await authPool.end().catch(() => {});
  };

  return { orchestrator, outbox, stripeAdapter, close };
}

/* ------------------------------------------------------------------ */
/* App                                                                */
/* ------------------------------------------------------------------ */

const app = express();
app.use(helmet());
app.use(cors());
app.use(pinoHttp());
app.use(express.json({
  limit: "1mb",
  verify: (req, _res, body) => {
    (req as any).rawBody = Buffer.from(body);
  },
}));

const { orchestrator, outbox, stripeAdapter, close } = buildOrchestrator();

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

/* Routes */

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

app.post("/payments/verify", requireAuth, requireScope("payments:write"), handler(async (req: Request, res: Response) => {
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
  const snapshot = await orchestrator.getTransaction(id);
  if (!snapshot) {
    res.status(404).json({ error: "not_found" });
    return;
  }
  if (snapshot.merchantId !== (req as any).auth.merchantId) {
    res.status(403).json({ error: "forbidden", message: "payment does not belong to merchant" });
    return;
  }
  const { amount } = RefundSchema.parse(req.body);
  const result = await orchestrator.refund(id, amount);
  res.json({ result });
}));

app.get("/payments/:id", requireAuth, requireScope("payments:read"), handler(async (req: Request, res: Response) => {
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
  res.json(snapshot);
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
  res.json({ endpoints });
}));

app.patch("/webhooks/:id", requireAuth, requireScope("webhooks:write"), handler(async (req: Request, res: Response) => {
  const { id } = req.params;
  const updates = req.body as Partial<Pick<WebhookEndpoint, "url" | "secret" | "events" | "active">>;
  const endpoint = await orchestrator.updateWebhookEndpoint(id, updates);
  if (!endpoint) {
    res.status(404).json({ error: "not_found" });
    return;
  }
  res.json({ endpoint });
}));

app.delete("/webhooks/:id", requireAuth, requireScope("webhooks:write"), handler(async (req: Request, res: Response) => {
  const { id } = req.params;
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

app.post("/reconciliation/:transactionId", requireAuth, handler(async (req: Request, res: Response) => {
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

app.get("/reconciliation/mismatches", requireAuth, handler(async (req: Request, res: Response) => {
  const limit = req.query.limit ? parseInt(req.query.limit as string) : 100;
  const mismatches = await orchestrator.getReconciliationMismatches(limit);
  res.json({ mismatches });
}));

app.post("/reconciliation/:id/resolve", requireAuth, handler(async (req: Request, res: Response) => {
  const { id } = req.params;
  await orchestrator.resolveReconciliation(id, (req as any).auth.merchantId);
  res.status(204).send();
}));

/* ------------------------------------------------------------------ */
/* Settlement                                                         */
/* ------------------------------------------------------------------ */

app.get("/settlements/:id", requireAuth, handler(async (req: Request, res: Response) => {
  const { id } = req.params;
  const settlement = await orchestrator.getSettlement(id);
  if (!settlement) {
    res.status(404).json({ error: "not_found" });
    return;
  }
  if (settlement.merchantId !== (req as any).auth.merchantId) {
    res.status(403).json({ error: "forbidden", message: "settlement does not belong to merchant" });
    return;
  }
  res.json({ settlement });
}));

app.get("/settlements", requireAuth, handler(async (req: Request, res: Response) => {
  const merchantId = (req as any).auth.merchantId;
  const limit = req.query.limit ? parseInt(req.query.limit as string) : 50;
  const settlements = await orchestrator.listSettlements(merchantId, limit);
  res.json({ settlements });
}));

/* ------------------------------------------------------------------ */
/* Outbox DLQ monitoring                                              */
/* ------------------------------------------------------------------ */

app.get("/outbox/dlq", requireAuth, handler(async (req: Request, res: Response) => {
  const limit = req.query.limit ? parseInt(req.query.limit as string) : 100;
  const dlq = await orchestrator.listOutboxDLQ(limit);
  res.json({ dlq });
}));

/* ------------------------------------------------------------------ */
/* Transfers & Chargebacks                                            */
/* ------------------------------------------------------------------ */

app.post("/transfers/create", requireAuth, handler(async (req: Request, res: Response) => {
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

app.post("/transfers/:id/verify", requireAuth, handler(async (req: Request, res: Response) => {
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

app.post("/chargebacks/create", requireAuth, handler(async (req: Request, res: Response) => {
  const parsed = ChargebackCreateSchema.parse(req.body);
  // Enforce merchant scoping
  if (parsed.merchantId !== (req as any).auth.merchantId) {
    res.status(403).json({ error: "forbidden", message: "merchantId does not match API key" });
    return;
  }
  const result = await orchestrator.createChargeback(parsed);
  res.status(201).json({ result });
}));

app.post("/chargebacks/:id/contest", requireAuth, handler(async (req: Request, res: Response) => {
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

app.post("/chargebacks/:id/accept", requireAuth, handler(async (req: Request, res: Response) => {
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

app.post("/chargebacks/:id/resolve", requireAuth, handler(async (req: Request, res: Response) => {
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
    res.json({ status: "ready", service: "era-api", time: new Date().toISOString() });
  } catch (err) {
    res.status(503).json({
      status: "not_ready",
      service: "era-api",
      error: err instanceof Error ? err.message : "database unavailable",
    });
  }
}));

/* Error handler (must be after all routes) */
app.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
  if (err instanceof ZodError) {
    res.status(400).json({ error: "validation_error", issues: err.flatten().fieldErrors });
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
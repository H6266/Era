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
 * Phase 2: Adds API key authentication, merchant scoping, sandbox card
 * provider adapter, and transactional outbox for durable event publication.
 */

import express, { Request, Response, NextFunction } from "express";
import helmet from "helmet";
import cors from "cors";
import pinoHttp from "pino-http";
import { z, ZodError } from "zod";
import {
  PaymentOrchestrator,
  PostgresTransactionRepository,
  PostgresLedgerRepository,
  PostgresSettlementRepository,
  PostgresOutboxRepository,
  RedisIdempotencyStore,
  IdempotencyManager,
  SandboxCardAdapter,
  type Channel,
  type ChannelAdapter,
  type PaymentRequest,
  type PaymentResult,
  type TransactionStatus,
  type ProviderHealth,
  type OutboxEntry,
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
  metadata: z.record(z.string()).optional(),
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

/* ------------------------------------------------------------------ */
/* Authentication — API key based                                     */
/* ------------------------------------------------------------------ */

interface AuthContext {
  merchantId: string;
  apiKeyId: string;
  scopes: string[];
}

// In production, validate against a merchant database. In sandbox, any
// non-empty x-api-key header is accepted and the merchant is derived from
// the X-Merchant-Id header (or defaults to the key id).
function authenticate(req: Request): AuthContext | null {
  const apiKey = req.headers["x-api-key"] as string | undefined;
  if (!apiKey) return null;

  const merchantId =
    (req.headers["x-merchant-id"] as string | undefined) ||
    `merchant:${apiKey.slice(-8)}`;

  return {
    merchantId,
    apiKeyId: apiKey,
    scopes: ["payments:write", "payments:read", "refunds:write"],
  };
}

function requireAuth(req: Request, res: Response, next: NextFunction): void {
  const ctx = authenticate(req);
  if (!ctx) {
    res.status(401).json({ error: "unauthorized", message: "Missing x-api-key header" });
    return;
  }
  (req as any).auth = ctx;
  next();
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
  close: () => Promise<void>;
} {
  const databaseUrl = process.env.DATABASE_URL ?? "postgres://era:era@localhost:5432/era";
  const redisUrl = process.env.REDIS_URL ?? "redis://localhost:6379";
  const kafkaBrokers = (process.env.KAFKA_BROKERS ?? "localhost:9092").split(",");

  const txRepo = new PostgresTransactionRepository(databaseUrl);
  const ledgerRepo = new PostgresLedgerRepository(databaseUrl);
  const settlementRepo = new PostgresSettlementRepository(databaseUrl);
  const outboxRepo = new PostgresOutboxRepository(databaseUrl);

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

  // Adapter registry — sandbox card adapter plus stubs for other channels
  const sandboxCard = new SandboxCardAdapter(eventPublisher);
  const adapters = new Map<Channel, ChannelAdapter>([
    ["cards", sandboxCard],
    ["bank_transfer", new StubChannelAdapter("bank_transfer", "default_bank")],
    ["mobile_money", new StubChannelAdapter("mobile_money", "default_mmo")],
    ["ussd", new StubChannelAdapter("ussd", "default_ussd")],
    ["qr", new StubChannelAdapter("qr", "default_psp")],
    ["tap", new StubChannelAdapter("tap", "default_pos")],
  ]);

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
    await outboxRepo.end().catch(() => {});
    await outbox.disconnect().catch(() => {});
    await idempotencyStore.disconnect().catch(() => {});
  };

  return { orchestrator, outbox, close };
}

/* ------------------------------------------------------------------ */
/* App                                                                */
/* ------------------------------------------------------------------ */

const app = express();
app.use(helmet());
app.use(cors());
app.use(pinoHttp());
app.use(express.json({ limit: "1mb" }));

const { orchestrator, outbox, close } = buildOrchestrator();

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

app.post("/payments/initiate", requireAuth, handler(async (req: Request, res: Response) => {
  const parsed = PaymentRequestSchema.parse(req.body);
  // Enforce merchant scoping: the merchantId in the body must match the auth context
  if (parsed.merchantId !== (req as any).auth.merchantId) {
    res.status(403).json({ error: "forbidden", message: "merchantId does not match API key" });
    return;
  }
  const { result, fromCache } = await orchestrator.initiate(parsed);
  res.status(fromCache ? 200 : 201).json({ result, fromCache });
}));

app.post("/payments/verify", requireAuth, handler(async (req: Request, res: Response) => {
  const body = VerifySchema.parse(req.body);
  const { transactionId } = req.body as { transactionId: string };
  const result = await orchestrator.verify(transactionId, body.providerReference);
  res.json({ result });
}));

app.post("/payments/:id/capture", requireAuth, handler(async (req: Request, res: Response) => {
  const { id } = req.params;
  const { amount } = CaptureSchema.parse(req.body);
  const result = await orchestrator.capture(id, amount);
  res.json({ result });
}));

app.post("/payments/:id/refund", requireAuth, handler(async (req: Request, res: Response) => {
  const { id } = req.params;
  const { amount } = RefundSchema.parse(req.body);
  const result = await orchestrator.refund(id, amount);
  res.json({ result });
}));

app.get("/payments/:id", requireAuth, handler(async (req: Request, res: Response) => {
  const { id } = req.params;
  const snapshot = await orchestrator.getTransaction(id);
  if (!snapshot) {
    res.status(404).json({ error: "not_found" });
    return;
  }
  res.json(snapshot);
}));

app.post("/transfers/create", requireAuth, handler(async (_req: Request, res: Response) => {
  res.status(501).json({ error: "not_implemented" });
}));

app.post("/transfers/verify", requireAuth, handler(async (_req: Request, res: Response) => {
  res.status(501).json({ error: "not_implemented" });
}));

app.post("/chargebacks/create", requireAuth, handler(async (_req: Request, res: Response) => {
  res.status(501).json({ error: "not_implemented" });
}));

/* Health */
app.get("/health", handler(async (_req: Request, res: Response) => {
  res.json({ status: "ok", service: "era-api", time: new Date().toISOString() });
}));

/* Error handler (must be after all routes) */
app.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
  if (err instanceof ZodError) {
    res.status(400).json({ error: "validation_error", issues: err.flatten().fieldErrors });
    return;
  }
  res.status(500).json({ error: "internal_error", message: err.message });
});

const PORT = Number(process.env.PORT ?? 8080);

/* Only start the server when run directly, not when imported for tests */
if (require.main === module) {
  const server = app.listen(PORT, () => {
    // eslint-disable-next-line no-console
    console.log(`ERA API listening on :${PORT}`);
  });

  process.on("SIGTERM", async () => {
    await close();
    server.close(() => process.exit(0));
  });
}

export { app, close };

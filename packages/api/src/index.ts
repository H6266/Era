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
 * Wires the Express layer to the ERA PaymentOrchestrator.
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
  RedisIdempotencyStore,
  IdempotencyManager,
  type Channel,
  type ChannelAdapter,
  type PaymentRequest,
  type PaymentResult,
  type TransactionStatus,
  type ProviderHealth,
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
/* Channel adapters (stubs — replaced by real provider adapters)      */
/* ------------------------------------------------------------------ */

class StubChannelAdapter implements ChannelAdapter {
  constructor(
    readonly channel: Channel,
    readonly provider: string,
    readonly shouldFail = false
  ) {}

  async initiate(_request: PaymentRequest): Promise<PaymentResult> {
    if (this.shouldFail) {
      throw new Error(`Provider ${this.provider} unavailable`);
    }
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

  async capture(_transactionId: string, _amount: number): Promise<PaymentResult> {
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

  async refund(_transactionId: string, _amount: number): Promise<PaymentResult> {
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
/* DI container                                                       */
/* ------------------------------------------------------------------ */

function buildOrchestrator(): PaymentOrchestrator {
  const databaseUrl = process.env.DATABASE_URL ?? "postgres://era:era@localhost:5432/era";
  const redisUrl = process.env.REDIS_URL ?? "redis://localhost:6379";

  const txRepo = new PostgresTransactionRepository(databaseUrl);
  const ledgerRepo = new PostgresLedgerRepository(databaseUrl);
  const settlementRepo = new PostgresSettlementRepository(databaseUrl);

  const idempotencyStore = new RedisIdempotencyStore(redisUrl, { prefix: "era:idem:" });
  const idempotency = new IdempotencyManager(idempotencyStore);

  // Kafka producer — degrades to a no-op if Kafka unavailable
  let kafkaProducer: Producer | null = null;
  let kafkaConnected = false;
  let kafkaAttempted = false;

  async function ensureProducer() {
    if (kafkaProducer && kafkaConnected) return kafkaProducer;
    if (kafkaAttempted && !kafkaConnected) return null;
    kafkaAttempted = true;
    try {
      const kafka = new Kafka({
        brokers: (process.env.KAFKA_BROKERS ?? "localhost:9092").split(","),
        logLevel: logLevel.WARN,
        clientId: "era-api",
        connectionTimeout: 3000,
        requestTimeout: 3000,
      });
      kafkaProducer = kafka.producer();
      await kafkaProducer.connect();
      kafkaConnected = true;
    } catch {
      kafkaProducer = null;
      kafkaConnected = false;
    }
    return kafkaProducer;
  }

  const eventPublisher = {
    publish: async (topic: string, message: unknown) => {
      const producer = await ensureProducer();
      if (!producer) return;
      try {
        await producer.send({
          topic,
          messages: [{ value: JSON.stringify(message) }],
        });
      } catch {
        // Swallow — event delivery is best-effort at the API layer; workers replay
      }
    },
  };

  // Adapter registry — wired to stub adapters; replace with real providers
  const adapters = new Map<Channel, ChannelAdapter>([
    ["cards", new StubChannelAdapter("cards", "default_psp")],
    ["bank_transfer", new StubChannelAdapter("bank_transfer", "default_bank")],
    ["mobile_money", new StubChannelAdapter("mobile_money", "default_mmo")],
    ["ussd", new StubChannelAdapter("ussd", "default_ussd")],
    ["qr", new StubChannelAdapter("qr", "default_psp")],
    ["tap", new StubChannelAdapter("tap", "default_pos")],
  ]);

  const routing = {
    selectChannel: async (request: PaymentRequest) => {
      // Map payment method to channel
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

  return new PaymentOrchestrator(
    txRepo,
    ledgerRepo,
    settlementRepo,
    routing as any,
    fraud as any,
    adapters as any,
    eventPublisher,
    idempotency
  );
}

/* ------------------------------------------------------------------ */
/* App                                                                */
/* ------------------------------------------------------------------ */

const app = express();
app.use(helmet());
app.use(cors());
app.use(pinoHttp());
app.use(express.json({ limit: "1mb" }));

const orchestrator = buildOrchestrator();

/** Wrap async route handlers so rejections reach Express error middleware. */
function handler(fn: (req: Request, res: Response) => Promise<unknown>) {
  return (req: Request, res: Response, next: NextFunction) => {
    Promise.resolve(fn(req, res)).catch(next);
  };
}

/* Routes */

app.post("/payments/initiate", handler(async (req: Request, res: Response) => {
  const parsed = PaymentRequestSchema.parse(req.body);
  const { result, fromCache } = await orchestrator.initiate(parsed);
  res.status(fromCache ? 200 : 201).json({ result, fromCache });
}));

app.post("/payments/verify", handler(async (req: Request, res: Response) => {
  const body = VerifySchema.parse(req.body);
  const { transactionId } = req.body as { transactionId: string };
  const result = await orchestrator.verify(transactionId, body.providerReference);
  res.json({ result });
}));

app.post("/payments/:id/capture", handler(async (req: Request, res: Response) => {
  const { id } = req.params;
  const { amount } = CaptureSchema.parse(req.body);
  const result = await orchestrator.capture(id, amount);
  res.json({ result });
}));

app.post("/payments/:id/refund", handler(async (req: Request, res: Response) => {
  const { id } = req.params;
  const { amount } = RefundSchema.parse(req.body);
  const result = await orchestrator.refund(id, amount);
  res.json({ result });
}));

app.get("/payments/:id", handler(async (req: Request, res: Response) => {
  const { id } = req.params;
  const snapshot = await orchestrator.getTransaction(id);
  if (!snapshot) {
    res.status(404).json({ error: "not_found" });
    return;
  }
  res.json(snapshot);
}));

app.post("/transfers/create", handler(async (_req: Request, res: Response) => {
  res.status(501).json({ error: "not_implemented" });
}));

app.post("/transfers/verify", handler(async (_req: Request, res: Response) => {
  res.status(501).json({ error: "not_implemented" });
}));

app.post("/chargebacks/create", handler(async (_req: Request, res: Response) => {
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
    server.close(() => process.exit(0));
  });
}

export { app };

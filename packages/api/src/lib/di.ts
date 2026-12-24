import Redis from "ioredis";
import { Kafka, logLevel, type Producer } from "kafkajs";
import { randomBytes, createHmac, createHash } from "node:crypto";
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
  SandboxCardAdapter,
  StripeAdapter,
  MtnMomoAdapter,
  NoProviderAvailableError,
  ProviderRouter,
  createDatabasePool,
  FinancialUnitOfWork,
  PostgresWalletRepository,
  type Channel,
  type ChannelAdapter,
  type Currency,
  type PaymentMethod,
  type PaymentRequest,
  type FraudEngine,
  type EventPublisher,
} from "@era/engine";
import { CurrencySchema, SUPPORTED_CURRENCIES } from "./schemas.js";
import {
  DeveloperRepository,
  DeveloperProjectRepository,
  ProjectEnvironmentRepository,
  DeveloperApiKeyRepository,
  DeveloperApiKeyAuditRepository,
  DeveloperTierRepository,
  authenticateDeveloperApiKey,
  resolveDeveloperIdForProject,
  type DeveloperAuthContext,
  type DeveloperApiKey,
} from "./developer-platform.js";
import {
  CustomerRepository,
  CustomerPaymentMethodRepository,
  CheckoutSessionRepository,
  PaymentLinkRepository,
  PayoutRepository,
  MerchantBalanceRepository,
  InvoiceRepository,
  InvoiceItemRepository,
  ReportRepository,
  ReportingRepository,
} from "./missing-modules.js";
import {
  hashApiKey,
  authenticate,
  authenticatePortalSession,
  requireAuth,
  requireScope,
  getAuthContext,
  ensureBootstrapApiKey,
  insertApiKeyAudit,
  createApiKeyMaterial,
  type AuthContext,
  type PortalSettings,
  getPortalSettings,
  type OidcProvider,
} from "./auth.js";

export interface PlatformDeps {
  authPool: ReturnType<typeof createDatabasePool>;
  rateLimitRedis: Redis;
  orchestrator: PaymentOrchestrator;
  routing: ProviderRouter;
  developerRepo: DeveloperRepository;
  developerProjectRepo: DeveloperProjectRepository;
  projectEnvironmentRepo: ProjectEnvironmentRepository;
  developerApiKeyRepo: DeveloperApiKeyRepository;
  developerApiKeyAuditRepo: DeveloperApiKeyAuditRepository;
  developerTierRepo: DeveloperTierRepository;
  customerRepo: CustomerRepository;
  customerPaymentMethodRepo: CustomerPaymentMethodRepository;
  checkoutSessionRepo: CheckoutSessionRepository;
  paymentLinkRepo: PaymentLinkRepository;
  payoutRepo: PayoutRepository;
  merchantBalanceRepo: MerchantBalanceRepository;
  walletRepo: PostgresWalletRepository;
  invoiceRepo: InvoiceRepository;
  invoiceItemRepo: InvoiceItemRepository;
  reportRepo: ReportRepository;
  reportingRepo: ReportingRepository;
  stripeAdapter: StripeAdapter | null;
  mtnMomoAdapter: MtnMomoAdapter | null;
  close: () => Promise<void>;
}

let cachedDeps: PlatformDeps | null = null;

function buildPlatform(): PlatformDeps {
  if (cachedDeps) return cachedDeps;
  const databaseUrl = process.env.DATABASE_URL;
  const kafkaBrokers = (process.env.KAFKA_BROKERS ?? "localhost:9092").split(",");

  const authPool = createDatabasePool(databaseUrl);
  const rateLimitRedis = new Redis(process.env.REDIS_URL ?? "redis://localhost:6379", {
    lazyConnect: true,
    maxRetriesPerRequest: 1,
    retryStrategy: () => null,
  });

  const txRepo = new PostgresTransactionRepository(authPool);
  const ledgerRepo = new PostgresLedgerRepository(authPool);
  const settlementRepo = new PostgresSettlementRepository(authPool);
  const settlementBatchItemRepo = new PostgresSettlementBatchItemRepository(authPool);
  const outboxRepo = new PostgresOutboxRepository(authPool);
  const outboxDLQRepo = new PostgresOutboxDLQRepository(authPool);
  const webhookEndpointRepo = new PostgresWebhookEndpointRepository(authPool);
  const webhookDeliveryRepo = new PostgresWebhookDeliveryRepository(authPool);
  const refundPolicyRepo = new PostgresRefundPolicyRepository(authPool);
  const reconciliationRepo = new PostgresReconciliationRepository(authPool);
  const transferRepo = new PostgresTransferRepository(authPool);
  const chargebackRepo = new PostgresChargebackRepository(authPool);

  const developerRepo = new DeveloperRepository(authPool);
  const developerProjectRepo = new DeveloperProjectRepository(authPool);
  const projectEnvironmentRepo = new ProjectEnvironmentRepository(authPool);
  const developerApiKeyRepo = new DeveloperApiKeyRepository(authPool);
  const developerApiKeyAuditRepo = new DeveloperApiKeyAuditRepository(authPool);
  const developerTierRepo = new DeveloperTierRepository(authPool);

  const customerRepo = new CustomerRepository(authPool);
  const customerPaymentMethodRepo = new CustomerPaymentMethodRepository(authPool);
  const checkoutSessionRepo = new CheckoutSessionRepository(authPool);
  const paymentLinkRepo = new PaymentLinkRepository(authPool);
  const payoutRepo = new PayoutRepository(authPool);
  const merchantBalanceRepo = new MerchantBalanceRepository(authPool);
  const walletRepo = new PostgresWalletRepository(authPool);
  const invoiceRepo = new InvoiceRepository(authPool);
  const invoiceItemRepo = new InvoiceItemRepository(authPool);
  const reportRepo = new ReportRepository(authPool);
  const reportingRepo = new ReportingRepository(authPool);

  const idempotencyStore = new PostgresIdempotencyStore(authPool);
  const idempotency = new IdempotencyManager(idempotencyStore);
  const financialUow = new FinancialUnitOfWork(authPool);

  const productionMode = process.env.NODE_ENV === "production";
  const allowSandboxProviders = !productionMode;
  const stripeApiKey = process.env.STRIPE_API_KEY;

  let kafkaProducer: Producer | null = null;
  try {
    const kafka = new Kafka({
      brokers: kafkaBrokers,
      logLevel: logLevel.WARN,
      clientId: "era-api-outbox",
      connectionTimeout: 3000,
      requestTimeout: 3000,
    });
    kafkaProducer = kafka.producer();
  } catch {
    kafkaProducer = null;
  }

  const eventPublisher: EventPublisher = {
    publish: async (topic: string, message: unknown) => {
      const serializedPayload = JSON.stringify(message);
      if (serializedPayload === undefined) {
        throw new Error(`Webhook event payload is not JSON serializable: ${topic}`);
      }
      const endpoints = await webhookEndpointRepo.findActiveByEvent(topic);
      const scheduledAt = new Date().toISOString();
      await Promise.all(endpoints.map((endpoint) =>
        webhookDeliveryRepo.create({
          endpointId: endpoint.id,
          eventType: topic,
          payload: message,
          signature: `sha256=${createHmac("sha256", endpoint.secret).update(serializedPayload).digest("hex")}`,
          status: "pending",
          attempts: 0,
          scheduledAt,
        })
      ));
      if (kafkaProducer) {
        try {
          await kafkaProducer.connect();
          await kafkaProducer.send({
            topic,
            messages: [{ value: serializedPayload }],
          });
        } catch {
          // Kafka unavailable; outbox entry persists for retry
        }
      }
    },
  };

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

  const momoUserId = process.env.MTN_MOMO_COLLECTION_USER_ID;
  const momoApiKey = process.env.MTN_MOMO_COLLECTION_API_KEY;
  const momoSubscriptionKey = process.env.MTN_MOMO_SUBSCRIPTION_KEY;
  const momoAdapter = momoUserId && momoApiKey && momoSubscriptionKey
    ? new MtnMomoAdapter(eventPublisher, {
        collectionUserId: momoUserId,
        collectionApiKey: momoApiKey,
        subscriptionKey: momoSubscriptionKey,
        targetEnvironment: (process.env.MTN_MOMO_ENVIRONMENT as "sandbox" | "production") ?? "sandbox",
        baseUrl: process.env.MTN_MOMO_BASE_URL,
        timeoutMs: Number(process.env.MTN_MOMO_TIMEOUT_MS ?? 10_000),
      })
    : null;

  const adapters = new Map<Channel, ChannelAdapter>([["cards", cardAdapter]]);
  if (allowSandboxProviders) {
    const stubAdapter = (channel: Channel, provider: string): ChannelAdapter => ({
      channel,
      provider,
      initiate: async (_request: PaymentRequest) => ({
        transactionId: crypto.randomUUID(),
        status: "authorized",
        amount: _request.amount,
        currency: _request.currency,
        channel,
        provider,
        providerReference: `stub-${provider}-${crypto.randomUUID()}`,
        requiresRedirect: false,
      }),
      verify: async (_transactionId: string) => ({
        transactionId: _transactionId,
        status: "authorized",
        amount: 0,
        currency: "USD",
        channel,
        provider,
        requiresRedirect: false,
      }),
      capture: async (_transactionId: string, _amount: number) => ({
        transactionId: _transactionId,
        status: "captured",
        amount: _amount,
        currency: "USD",
        channel,
        provider,
        requiresRedirect: false,
      }),
      refund: async (_transactionId: string, _amount: number) => ({
        transactionId: _transactionId,
        status: "refunded",
        amount: _amount,
        currency: "USD",
        channel,
        provider,
        requiresRedirect: false,
      }),
      handleWebhook: async () => ({
        transactionId: "webhook",
        status: "pending",
        amount: 0,
        currency: "USD",
        channel,
        provider,
        requiresRedirect: false,
      }),
    });
    adapters.set("bank_transfer", stubAdapter("bank_transfer", "default_bank"));
    if (!momoAdapter) {
      adapters.set("mobile_money", stubAdapter("mobile_money", "default_mmo"));
    }
    adapters.set("ussd", stubAdapter("ussd", "default_ussd"));
    adapters.set("qr", stubAdapter("qr", "default_psp"));
    adapters.set("tap", stubAdapter("tap", "default_pos"));
  } else if (momoAdapter) {
    adapters.set("mobile_money", momoAdapter);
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

  const momoCurrencies = ["GHS", "NGN", "KES", "UGX", "ZAR"] as const;

  const routes = [...adapters.values()].map((adapter) => ({
    adapter,
    paymentMethods: [methodByChannel[adapter.channel]],
    currencies: adapter.provider === "stripe"
      ? [...new Set(stripeCurrencies)]
      : adapter.provider === "mtn_momo"
        ? [...momoCurrencies]
        : SUPPORTED_CURRENCIES,
    priority: adapter.provider === "stripe" ? 10 : adapter.provider === "mtn_momo" ? 5 : 100,
  }));
  const routing = new ProviderRouter(routes);

  const fraud: FraudEngine = {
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
    fraud,
    [...adapters.values()],
    eventPublisher,
    idempotency,
    financialUow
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
    await idempotencyStore.end().catch(() => {});
    await authPool.end().catch(() => {});
    rateLimitRedis.disconnect();
  };

  const deps: PlatformDeps = {
    authPool,
    rateLimitRedis,
    orchestrator,
    routing,
    developerRepo,
    developerProjectRepo,
    projectEnvironmentRepo,
    developerApiKeyRepo,
    developerApiKeyAuditRepo,
    developerTierRepo,
    customerRepo,
    customerPaymentMethodRepo,
    checkoutSessionRepo,
    paymentLinkRepo,
    payoutRepo,
    merchantBalanceRepo,
    walletRepo,
    invoiceRepo,
    invoiceItemRepo,
    reportRepo,
    reportingRepo,
    stripeAdapter,
    mtnMomoAdapter: momoAdapter,
    close,
  };
  cachedDeps = deps;
  return deps;
}

export { buildPlatform };

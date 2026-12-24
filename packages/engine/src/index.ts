/**
 * ERA Payment Engine — Public API
 *
 * Re-exports the domain model, state machine, idempotency layer, repositories,
 * sandbox adapter, transactional outbox, and orchestrator. Everything a service
 * needs to run the payment engine.
 */

export type {
  Currency,
  PaymentMethod,
  ProviderName,
  Channel,
  TransactionStatus,
  TransactionType,
  Money,
  PaymentRequest,
  PaymentResult,
  ProviderHealth,
  LedgerEntry,
  FraudDecision,
  IdempotencyRecord,
  OutboxEntry,
  WebhookEndpoint,
  WebhookDelivery,
  RefundPolicy,
  ReconciliationRecord,
  SettlementBatch,
  SettlementBatchItem,
  SettlementType,
  TransferRequest,
  TransferResult,
  Chargeback,
  ChargebackRequest,
  ChargebackResult,
} from "./types.js";
export { CURRENCY_METADATA, SUPPORTED_CURRENCIES } from "./types.js";
export {
  ChargebackValidationError,
  validateChargebackRequest,
} from "./chargeback-risk.js";
export { RefundStateError } from "./orchestrator.js";

export {
  StateMachineError,
  canTransition,
  transition,
  isTerminal,
  applyProviderResult,
  validNextStates,
  type TransactionSnapshot,
} from "./state-machine.js";

export { IdempotencyManager, RedisIdempotencyStore, PostgresIdempotencyStore, IdempotencyInProgressError, IdempotencyPayloadMismatchError, DEFAULT_TTL_SECONDS } from "./idempotency.js";

export type {
  TransactionRepository,
  TransactionRow,
  LedgerRepository,
  LedgerPosting,
  SettlementRepository,
  OutboxRepository,
  SettlementBatchItemRepository,
  WebhookEndpointRepository,
  WebhookDeliveryRepository,
  RefundPolicyRepository,
  ReconciliationRepository,
  OutboxDLQRepository,
} from "./repository.js";
export {
  validateLedgerBatch,
  PostgresTransactionRepository,
  PostgresLedgerRepository,
  PostgresSettlementRepository,
  PostgresOutboxRepository,
  PostgresSettlementBatchItemRepository,
  PostgresWebhookEndpointRepository,
  PostgresWebhookDeliveryRepository,
  PostgresRefundPolicyRepository,
  PostgresReconciliationRepository,
  PostgresOutboxDLQRepository,
  PostgresTransferRepository,
  PostgresChargebackRepository,
} from "./repository.js";

export { SandboxCardAdapter } from "./sandbox-adapter.js";
export { StripeAdapter, StripeRequestError } from "./stripe-adapter.js";
export { MtnMomoAdapter, MomoRequestError } from "./mtn-momo-adapter.js";
export { createDatabasePool } from "./database/pool.js";
export { withPgTransaction } from "./database/transaction.js";
export { FinancialUnitOfWork } from "./financial-unit-of-work.js";
export {
  PostgresWalletRepository,
  WalletAccountNotFoundError,
  WalletAccountInactiveError,
  WalletCurrencyMismatchError,
  WalletSelfTransferError,
  WalletInsufficientFundsError,
  WalletIdempotencyConflictError,
  type WalletOwnerType,
  type WalletAccount,
  type WalletTransfer,
} from "./wallets.js";

export {
  PaymentOrchestrator,
  type RoutingEngine,
  type FraudEngine,
  type ChannelAdapter,
  type EventPublisher,
} from "./orchestrator.js";
export {
  NoProviderAvailableError,
  ProviderRouter,
  type ProviderRoute,
  type ProviderRouterOptions,
} from "./routing.js";

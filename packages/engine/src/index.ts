/**
 * ERA Payment Engine — Public API
 *
 * Re-exports the domain model, state machine, idempotency layer, repositories,
 * and orchestrator. Everything a service needs to run the payment engine.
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
} from "./types.js";

export {
  StateMachineError,
  canTransition,
  transition,
  isTerminal,
  applyProviderResult,
  validNextStates,
  type TransactionSnapshot,
} from "./state-machine.js";

export { IdempotencyManager, RedisIdempotencyStore, DEFAULT_TTL_SECONDS_CONST as DEFAULT_TTL_SECONDS } from "./idempotency.js";

export type {
  TransactionRepository,
  TransactionRow,
  LedgerRepository,
  SettlementRepository,
} from "./repository.js";
export {
  PostgresTransactionRepository,
  PostgresLedgerRepository,
  PostgresSettlementRepository,
} from "./repository.js";

export {
  PaymentOrchestrator,
  type RoutingEngine,
  type FraudEngine,
  type ChannelAdapter,
  type EventPublisher,
} from "./orchestrator.js";

/**
 * ERA Payment Engine — Core Domain Types
 * Single source of truth for transaction lifecycle, payment methods, providers,
 * and settlement primitives. All runtime values are validated at the edges.
 */

export type Currency = "USD" | "NGN" | "GHS" | "KES" | "UGX" | "ZAR";

export type PaymentMethod = "card" | "bank_transfer" | "mobile_money" | "ussd" | "qr" | "tap";

export type ProviderName = "default_psp" | "default_bank" | "default_mmo";

export type Channel = "cards" | "bank_transfer" | "mobile_money" | "ussd" | "qr" | "tap";

export type TransactionStatus =
  | "pending"
  | "authorized"
  | "captured"
  | "settled"
  | "failed"
  | "refunded"
  | "partially_refunded"
  | "chargebacked"
  | "cancelled";

export type TransactionType = "payment" | "refund" | "transfer" | "chargeback";

export type SettlementType = "t1" | "instant" | "split";

export interface Money {
  amount: number; // minor units (cents/kobo)
  currency: Currency;
}

export interface PaymentRequest {
  idempotencyKey: string;
  merchantId: string;
  amount: number;
  currency: Currency;
  paymentMethod: PaymentMethod;
  description?: string;
  customerId?: string;
  metadata?: Record<string, string>;
  returnUrl?: string;
  callbackUrl?: string;
}

export interface PaymentResult {
  transactionId: string;
  status: TransactionStatus;
  amount: number;
  currency: Currency;
  channel: Channel;
  provider: string;
  providerReference?: string;
  requiresRedirect: boolean;
  redirectUrl?: string;
  authorizedAt?: string;
  capturedAt?: string;
  settledAt?: string;
  failureReason?: string;
}

export interface ProviderHealth {
  provider: string;
  channel: Channel;
  healthy: boolean;
  circuitState?: "closed" | "open" | "half_open";
  successRate: number; // 0..1
  avgLatencyMs: number;
  lastCheckedAt: string;
  consecutiveFailures: number;
}

export interface LedgerEntry {
  id: string;
  transactionId: string;
  account: string;
  credit: number;
  debit: number;
  currency: Currency;
  reference: string;
  createdAt: string;
}

export interface FraudDecision {
  action: "approve" | "challenge" | "reject";
  score: number; // 0..100
  reasons: string[];
}

export interface IdempotencyRecord {
  key: string;
  status: TransactionStatus;
  result: PaymentResult | null;
  createdAt: string;
  expiresAt: string;
}

export interface OutboxEntry {
  id: string;
  topic: string;
  payload: unknown;
  status: "pending" | "published" | "failed";
  attempts: number;
  createdAt: string;
  publishedAt?: string;
  error?: string;
}

export interface WebhookEndpoint {
  id: string;
  merchantId: string;
  url: string;
  secret: string;
  events: string[];
  active: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface WebhookDelivery {
  id: string;
  endpointId: string;
  eventType: string;
  payload: unknown;
  signature: string;
  status: "pending" | "delivered" | "failed" | "dead";
  attempts: number;
  sourceEventId?: string;
  replayOfId?: string;
  lastError?: string;
  responseCode?: number;
  responseBody?: string;
  scheduledAt: string;
  deliveredAt?: string;
  createdAt: string;
}

export interface RefundPolicy {
  id: string;
  merchantId: string;
  maxRefundPercentage: number;
  maxRefundAmount?: number;
  allowPartialRefunds: boolean;
  refundWindowDays: number;
  createdAt: string;
  updatedAt: string;
}

export interface ReconciliationRecord {
  id: string;
  transactionId: string;
  expectedStatus: TransactionStatus;
  actualStatus: TransactionStatus;
  expectedAmount: number;
  actualAmount: number;
  expectedProviderRef?: string | null;
  actualProviderRef?: string | null;
  status: "matched" | "mismatched" | "resolved" | "ignored";
  resolvedBy?: string | null;
  resolvedAt?: string | null;
  createdAt: string;
}

export interface SettlementBatch {
  id: string;
  merchantId: string;
  currency: Currency;
  totalAmount: number;
  transactionCount: number;
  status: "open" | "settled" | "paid";
  settlementType: SettlementType;
  scheduleAt: string;
  createdAt: string;
  paidAt?: string;
}

export interface SettlementBatchItem {
  id: string;
  batchId: string;
  transactionId: string;
  merchantId: string;
  amount: number;
  currency: Currency;
  netAmount: number;
  feeAmount: number;
  createdAt: string;
}

export interface Transfer {
  id: string;
  merchantId: string;
  sourceAccount: string;
  destinationAccount: string;
  amount: number;
  currency: Currency;
  status: "pending" | "authorized" | "completed" | "failed" | "cancelled";
  provider?: string;
  providerReference?: string;
  description?: string;
  metadata?: Record<string, string>;
  idempotencyKey: string;
  failureReason?: string;
  createdAt: string;
  updatedAt: string;
}

export interface TransferRequest {
  idempotencyKey: string;
  merchantId: string;
  sourceAccount: string;
  destinationAccount: string;
  amount: number;
  currency: Currency;
  description?: string;
  metadata?: Record<string, string>;
}

export interface TransferResult {
  transferId: string;
  status: Transfer["status"];
  amount: number;
  currency: Currency;
  provider?: string;
  providerReference?: string;
  failureReason?: string;
}

export interface Chargeback {
  id: string;
  transactionId: string;
  merchantId: string;
  amount: number;
  currency: Currency;
  reason: string;
  status: "pending" | "accepted" | "contested" | "won" | "lost" | "cancelled";
  provider?: string;
  providerReference?: string;
  evidence?: unknown;
  evidenceSubmittedAt?: string;
  resolvedAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface ChargebackRequest {
  transactionId: string;
  merchantId: string;
  amount: number;
  currency: Currency;
  reason: string;
  evidence?: Record<string, unknown>;
}

export interface ChargebackResult {
  chargebackId: string;
  status: Chargeback["status"];
  amount: number;
  currency: Currency;
  provider?: string;
  providerReference?: string;
}

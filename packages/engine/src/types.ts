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

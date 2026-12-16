import assert from "node:assert";
import {
  ChargebackValidationError,
  validateChargebackRequest,
  type Chargeback,
  type ChargebackRequest,
  type LedgerEntry,
  type TransactionRow,
} from "../index.js";

const request: ChargebackRequest = {
  transactionId: "txn-risk",
  merchantId: "merchant-risk",
  amount: 7_500,
  currency: "USD",
  reason: "fraud",
};

const transaction: TransactionRow = {
  id: request.transactionId,
  merchant_id: request.merchantId,
  status: "partially_refunded",
  amount: 10_000,
  currency: "USD",
  channel: "cards",
  provider: "test",
  requires_redirect: false,
  created_at: new Date(0).toISOString(),
  updated_at: new Date(0).toISOString(),
};

const ledgerEntries: LedgerEntry[] = [
  {
    id: "capture",
    transactionId: request.transactionId,
    account: "merchant:merchant-risk",
    credit: 0,
    debit: 10_000,
    currency: "USD",
    reference: "capture:txn-risk",
    createdAt: new Date(0).toISOString(),
  },
  {
    id: "refund",
    transactionId: request.transactionId,
    account: "merchant:merchant-risk",
    credit: 2_500,
    debit: 0,
    currency: "USD",
    reference: "refund:txn-risk",
    createdAt: new Date(0).toISOString(),
  },
];

assert.doesNotThrow(() =>
  validateChargebackRequest(request, transaction, ledgerEntries, null)
);
assert.throws(
  () => validateChargebackRequest(
    { ...request, amount: 7_501 },
    transaction,
    ledgerEntries,
    null
  ),
  (error: unknown) =>
    error instanceof ChargebackValidationError && error.message.includes("remaining")
);
assert.throws(
  () => validateChargebackRequest(
    { ...request, currency: "GHS" },
    transaction,
    ledgerEntries,
    null
  ),
  /currency must match/
);
assert.throws(
  () => validateChargebackRequest(
    request,
    transaction,
    ledgerEntries,
    {
      id: "cb-active",
      transactionId: request.transactionId,
      merchantId: request.merchantId,
      amount: 1_000,
      currency: "USD",
      reason: "fraud",
      status: "pending",
      createdAt: new Date(0).toISOString(),
      updatedAt: new Date(0).toISOString(),
    } satisfies Chargeback
  ),
  /active chargeback already exists/
);
assert.throws(
  () => validateChargebackRequest(
    { ...request, amount: 1.5 },
    transaction,
    ledgerEntries,
    null
  ),
  /positive whole minor-unit/
);

console.log("PASS: chargeback risk validation tests");

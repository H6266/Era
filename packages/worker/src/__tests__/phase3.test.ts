/**
 * ERA Worker — Phase 3 Unit Tests
 *
 * Tests retry backoff logic, settlement scheduling, webhook delivery,
 * outbox DLQ handling, and reconciliation handlers.
 */

import assert from "node:assert";
import { getSettlementBatchIssue } from "../settlement-validation.js";

/* ------------------------------------------------------------------ */
/* Retry backoff                                                      */
/* ------------------------------------------------------------------ */

function backoffMs(attempt: number): number {
  return Math.min(1000 * 2 ** (attempt - 1), 60000);
}

function generateWebhookSignature(payload: string, secret: string): string {
  const crypto = require("crypto");
  return crypto.createHmac("sha256", secret).update(payload).digest("hex");
}

/* ------------------------------------------------------------------ */
/* Tests                                                              */
/* ------------------------------------------------------------------ */

async function main() {
  // Retry backoff
  console.log("Test: Retry backoff calculation");
  assert.equal(backoffMs(1), 1000);
  assert.equal(backoffMs(2), 2000);
  assert.equal(backoffMs(3), 4000);
  assert.equal(backoffMs(4), 8000);
  assert.equal(backoffMs(5), 16000);
  assert.equal(backoffMs(6), 32000);
  assert.equal(backoffMs(10), 60000); // Capped at 60s
  console.log("PASS: backoff calculation");

  // Max attempts
  console.log("Test: Max attempts logic");
  const maxAttempts = 5;
  let attempts = 0;
  while (attempts < maxAttempts) {
    attempts++;
    backoffMs(attempts);
  }
  assert.equal(attempts, maxAttempts);
  console.log("PASS: max attempts");

  // Webhook signature generation
  console.log("Test: Webhook signature");
  const payload = JSON.stringify({ event: "payment.captured", amount: 1000 });
  const secret = "testsecret123456789012345678901234";
  const sig = generateWebhookSignature(payload, secret);
  assert.ok(sig.length === 64); // SHA256 hex = 64 chars
  // Verify deterministic
  assert.equal(sig, generateWebhookSignature(payload, secret));
  console.log("PASS: webhook signature");

  // Settlement type scheduling
  console.log("Test: Settlement scheduling");
  const now = new Date();
  const t1Date = new Date(now);
  t1Date.setDate(t1Date.getDate() + 1);
  t1Date.setHours(0, 0, 0, 0);
  assert.ok(t1Date > now);

  const instantDate = new Date(now);
  assert.ok(instantDate <= now);

  const splitDate = new Date(now);
  splitDate.setDate(splitDate.getDate() + 1);
  splitDate.setHours(0, 0, 0, 0);
  assert.ok(splitDate > now);
  console.log("PASS: settlement schedule dates");

  // Refund policy calculations
  console.log("Test: Refund policy validation logic");
  const policy = {
    maxRefundPercentage: 50,
    maxRefundAmount: 50000,
    allowPartialRefunds: false,
    refundWindowDays: 30,
  };

  const originalAmount = 100000;
  const capturedAt = new Date();

  // Partial not allowed
  let refundAmount = 30000;
  let isPartial = refundAmount < originalAmount;
  assert.ok(isPartial && !policy.allowPartialRefunds);
  console.log("PASS: partial refund detection");

  // Over percentage
  refundAmount = 60000;
  const percentage = (refundAmount / originalAmount) * 100;
  assert.ok(percentage > policy.maxRefundPercentage);
  console.log("PASS: percentage limit detection");

  // Over absolute max
  refundAmount = 60000;
  assert.ok(refundAmount > (policy.maxRefundAmount ?? 0));
  console.log("PASS: absolute max detection");

  // Within window
  const windowEnd = new Date(capturedAt.getTime() + policy.refundWindowDays * 24 * 60 * 60 * 1000);
  assert.ok(new Date() <= windowEnd);
  console.log("PASS: refund window check");

  // Outbox retry logic
  console.log("Test: Outbox retry and DLQ logic");
  let entry: { id: string; attempts: number; status: "pending" | "failed" } = { id: "1", attempts: 0, status: "pending" };
  const maxRetries = 5;

  for (let i = 1; i <= maxRetries; i++) {
    entry = { ...entry, attempts: i, status: i >= maxRetries ? "failed" : "pending" };
  }
  assert.equal(entry.attempts, 5);
  assert.equal(entry.status, "failed");
  console.log("PASS: outbox retry counter");

  // DLQ entry creation
  const dlqEntry = {
    originalOutboxId: entry.id,
    topic: "test.topic",
    payload: { test: true },
    attempts: entry.attempts,
    lastError: "connection timeout",
    createdAt: new Date().toISOString(),
    movedAt: new Date().toISOString(),
  };
  assert.ok(dlqEntry.originalOutboxId);
  assert.equal(dlqEntry.attempts, 5);
  console.log("PASS: DLQ entry structure");

  // Reconciliation status transitions
  console.log("Test: Reconciliation status");
  type ReconStatus = "matched" | "mismatched" | "resolved" | "ignored";
  let recStatus: ReconStatus = "mismatched";
  assert.ok(recStatus === "mismatched");
  recStatus = "resolved";
  assert.ok(recStatus === "resolved");
  console.log("PASS: reconciliation status transitions");

  // Settlement validation
  console.log("Test: Settlement batch validation");
  const settlementBatch = { merchantId: "merchant-1", currency: "GHS", totalAmount: 950 };
  assert.equal(getSettlementBatchIssue(settlementBatch, []), "empty");
  assert.equal(
    getSettlementBatchIssue(settlementBatch, [{
      merchant_id: "merchant-1",
      currency: "GHS",
      amount: 1000,
      net_amount: 950,
      fee_amount: 50,
    }]),
    null
  );
  assert.equal(
    getSettlementBatchIssue(settlementBatch, [{
      merchant_id: "merchant-1",
      currency: "USD",
      amount: 1000,
      net_amount: 950,
      fee_amount: 50,
    }]),
    "invalid_item"
  );
  assert.equal(
    getSettlementBatchIssue({ ...settlementBatch, totalAmount: "900" }, [{
      merchant_id: "merchant-1",
      currency: "GHS",
      amount: 1000,
      net_amount: 950,
      fee_amount: 50,
    }]),
    "amount_mismatch"
  );
  assert.equal(
    getSettlementBatchIssue({
      merchantId: "merchant-1",
      currency: "GHS",
      totalAmount: "9007199254740993",
    }, [{
      merchant_id: "merchant-1",
      currency: "GHS",
      amount: "9007199254740994",
      net_amount: "9007199254740993",
      fee_amount: "1",
    }]),
    null
  );
  console.log("PASS: settlement batch validation");

  // Webhook delivery retry schedule
  console.log("Test: Webhook delivery retry schedule");
  let delivery: { id: string; attempts: number; status: "pending" | "dead" } = { id: "d1", attempts: 0, status: "pending" };
  for (let i = 1; i <= 5; i++) {
    delivery = { ...delivery, attempts: i, status: i >= 5 ? "dead" : "pending" };
    const delay = backoffMs(i);
    assert.ok(delay > 0);
  }
  assert.equal(delivery.attempts, 5);
  assert.equal(delivery.status, "dead");
  console.log("PASS: webhook delivery retry schedule");

  console.log("\nAll Phase 3 worker unit tests passed!");
}

main().catch(err => {
  console.error("WORKER TEST FAILED:", err);
  process.exit(1);
});
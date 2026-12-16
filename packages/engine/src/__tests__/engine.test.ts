/**
 * ERA Payment Engine — Core smoke tests
 * Verifies the transaction state machine and idempotency layer behave correctly.
 * Run with: npx tsx __tests__/engine.test.ts   (or node --test after build)
 */

import assert from "node:assert";
import { createHmac } from "node:crypto";
import {
  canTransition,
  transition,
  isTerminal,
  applyProviderResult,
  validNextStates,
  StateMachineError,
} from "../state-machine.js";
import { StripeAdapter } from "../stripe-adapter.js";

/* ------------------------------------------------------------------ */
/* State machine                                                      */
/* ------------------------------------------------------------------ */

// Valid transitions from pending
assert.ok(canTransition("pending", "authorized"));
assert.ok(canTransition("pending", "captured"));
assert.ok(canTransition("pending", "failed"));
assert.ok(canTransition("pending", "cancelled"));
assert.ok(!canTransition("pending", "settled")); // cannot skip authorized/captured
assert.ok(!canTransition("pending", "refunded"));

// Terminal states block further transitions
assert.ok(isTerminal("failed"));
assert.ok(isTerminal("cancelled"));
assert.ok(!canTransition("failed", "authorized"));
assert.ok(!canTransition("cancelled", "authorized"));

// Valid lifecycle: pending -> authorized -> captured -> settled
assert.deepEqual(validNextStates("pending"), ["authorized", "captured", "failed", "cancelled"]);
assert.deepEqual(validNextStates("authorized"), ["captured", "failed", "cancelled", "refunded"]);
assert.deepEqual(validNextStates("captured"), ["settled", "failed", "refunded", "partially_refunded", "chargebacked"]);
assert.deepEqual(validNextStates("settled"), ["refunded", "partially_refunded", "chargebacked"]);
assert.deepEqual(validNextStates("failed"), []);
assert.deepEqual(validNextStates("cancelled"), []);

// transition() returns new status on success
assert.equal(transition("txn-1", "pending", "authorized"), "authorized");
assert.equal(transition("txn-1", "authorized", "captured"), "captured");
assert.equal(transition("txn-1", "captured", "settled"), "settled");

// transition() throws on invalid
assert.throws(() => transition("txn-1", "settled", "authorized"), StateMachineError);
assert.throws(() => transition("txn-1", "failed", "authorized"), StateMachineError);

// applyProviderResult
const r1 = applyProviderResult("txn-2", "pending", "authorized");
assert.equal(r1.next, "authorized");
assert.equal(r1.terminal, false);

const r2 = applyProviderResult("txn-3", "pending", "failed");
assert.equal(r2.next, "failed");
assert.equal(r2.terminal, true);

console.log("PASS: state machine tests");

/* ------------------------------------------------------------------ */
/* Idempotency (in-memory stub store)                                 */
/* ------------------------------------------------------------------ */

import { IdempotencyManager } from "../idempotency.js";
import { PostgresTransactionRepository } from "../repository.js";

class StubStore {
  private map = new Map<string, string>();
  async get(key: string) {
    const raw = this.map.get(key);
    return raw ? (JSON.parse(raw) as any) : null;
  }
  async set(key: string, record: any) {
    this.map.set(key, JSON.stringify(record));
  }
  async delete(key: string) {
    this.map.delete(key);
  }
}

const store = new StubStore();
const idem = new IdempotencyManager(store as any);

async function main() {
  let callCount = 0;
  const result = await idem.execute("idem-key-1", async () => {
    callCount++;
    return {
      transactionId: "txn-10",
      status: "authorized",
      amount: 1000,
      currency: "NGN",
      channel: "cards",
      provider: "default_psp",
      providerReference: "psp-123",
      requiresRedirect: false,
    } as any;
  }, "pending");

  assert.equal(callCount, 1);
  assert.equal(result.result.transactionId, "txn-10");
  assert.equal(result.fromCache, false);

  // Second call should return cached result
  const result2 = await idem.execute("idem-key-1", async () => {
    callCount++;
    return { transactionId: "txn-99" } as any;
  }, "authorized");

  assert.equal(callCount, 1); // not incremented -> from cache
  assert.equal(result2.result.transactionId, "txn-10");
  assert.equal(result2.fromCache, true);

  console.log("PASS: idempotency tests");

  const stripe = new StripeAdapter(
    { publish: async () => {} },
    { apiKey: "sk_test_unused" }
  );
  const timestamp = Math.floor(Date.now() / 1000).toString();
  const payload = '{"type":"payment_intent.succeeded"}';
  const secret = "whsec_test_secret";
  const signature = createHmac("sha256", secret)
    .update(`${timestamp}.${payload}`)
    .digest("hex");
  assert.ok(stripe.verifyWebhookSignature(
    `t=${timestamp},v1=${signature}`,
    payload,
    secret
  ));
  assert.ok(!stripe.verifyWebhookSignature(
    `t=${timestamp},v1=${"0".repeat(64)}`,
    payload,
    secret
  ));
  console.log("PASS: Stripe webhook signature tests");

  const originalNodeEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = "production";
  const repository = new PostgresTransactionRepository(
    "postgres://era:era@127.0.0.1:1/era"
  );
  try {
    await assert.rejects(
      repository.findById("missing"),
      /refusing volatile in-memory repository fallback/
    );
  } finally {
    await repository.end();
    if (originalNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = originalNodeEnv;
  }
  console.log("PASS: production repository fallback fails closed");
}

main().then(() => {
  console.log("\nAll core engine tests passed.");
}).catch((err) => {
  console.error("TEST FAILED:", err);
  process.exit(1);
});

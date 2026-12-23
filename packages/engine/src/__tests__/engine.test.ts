/**
 * ERA Payment Engine — Core smoke tests
 * Verifies the transaction state machine and idempotency layer behave correctly.
 * Run with: npx tsx __tests__/engine.test.ts   (or node --test after build)
 */

import assert from "node:assert";
import { createHmac } from "node:crypto";
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import {
  canTransition,
  transition,
  isTerminal,
  applyProviderResult,
  validNextStates,
  StateMachineError,
} from "../state-machine.js";
import { StripeAdapter, StripeRequestError } from "../stripe-adapter.js";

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

async function testStripeAdapterContract() {
  let observedIdempotencyKey: string | undefined;
  const server = createServer((req, res) => {
    let rawBody = "";
    req.setEncoding("utf8");
    req.on("data", (chunk: string) => {
      rawBody += chunk;
    });
    req.on("end", () => {
      if (req.url === "/v1/payment_intents") {
        const requestBody = JSON.parse(rawBody) as { description?: string };
        if (requestBody.description === "timeout") return;
        if (requestBody.description === "decline") {
          res.statusCode = 402;
          res.setHeader("Content-Type", "application/json");
          res.end(JSON.stringify({
            error: { code: "card_declined", message: "private provider detail" },
          }));
          return;
        }
        observedIdempotencyKey = req.headers["idempotency-key"] as string;
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify({
          id: "pi_contract",
          status: "requires_capture",
          amount: 1000,
          currency: "ghs",
        }));
        return;
      }

      if (req.url === "/v1/payment_intents/pi_contract/capture") {
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify({
          id: "pi_contract",
          status: "succeeded",
          amount: 1000,
          currency: "ghs",
        }));
        return;
      }

      if (req.url === "/v1/refunds") {
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify({
          id: "re_contract",
          status: "succeeded",
          amount: 1000,
          currency: "ghs",
          payment_intent: "pi_contract",
        }));
        return;
      }

      res.statusCode = 404;
      res.end();
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });

  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const adapter = new StripeAdapter(
    { publish: async () => {} },
    {
      apiKey: "sk_test_unused",
      baseUrl: `http://127.0.0.1:${address.port}/v1`,
      timeoutMs: 2_000,
    }
  );
  const paymentRequest = {
    idempotencyKey: "provider-initiate-contract",
    merchantId: "merchant-contract",
    amount: 1000,
    currency: "GHS" as const,
    paymentMethod: "card" as const,
  };

  try {
    const initiated = await adapter.initiate(paymentRequest);
    assert.equal(initiated.status, "authorized");
    assert.equal(observedIdempotencyKey, paymentRequest.idempotencyKey);

    const captured = await adapter.capture("transaction-contract", 1000, "pi_contract");
    assert.equal(captured.status, "captured");

    const refunded = await adapter.refund("transaction-contract", 1000, "pi_contract");
    assert.equal(refunded.status, "refunded");

    await assert.rejects(
      () => adapter.initiate({ ...paymentRequest, description: "decline" }),
      (error: unknown) =>
        error instanceof StripeRequestError &&
        error.code === "card_declined" &&
        !error.retryable &&
        !error.message.includes("private provider detail")
    );

    const timeoutAdapter = new StripeAdapter(
      { publish: async () => {} },
      {
        apiKey: "sk_test_unused",
        baseUrl: `http://127.0.0.1:${address.port}/v1`,
        timeoutMs: 25,
      }
    );
    await assert.rejects(
      () => timeoutAdapter.initiate({ ...paymentRequest, description: "timeout" }),
      (error: unknown) =>
        error instanceof StripeRequestError &&
        error.code === "timeout" &&
        error.retryable
    );
    console.log("PASS: Stripe adapter status mapping, idempotency, errors, and timeout");
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

async function main() {
  const reportingMigration = readFileSync(
    "migrations/0004_reporting_read_models.sql",
    "utf8"
  );
  assert.match(reportingMigration, /CREATE TABLE IF NOT EXISTS reporting_daily/);
  assert.match(reportingMigration, /CREATE TABLE IF NOT EXISTS report_download_tokens/);
  assert.match(reportingMigration, /refresh_reporting_daily/);
  console.log("PASS: reporting migration structure");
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
  await testStripeAdapterContract();

  const originalNodeEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = "production";
  const repository = new PostgresTransactionRepository(
    "postgres://era:era@127.0.0.1:1/era"
  );
  try {
    await assert.rejects(
      repository.findById("missing"),
      /ECONNREFUSED/
    );
    process.env.NODE_ENV = "development";
    await assert.rejects(
      repository.findById("missing"),
      /ECONNREFUSED/
    );
  } finally {
    await repository.end();
    if (originalNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = originalNodeEnv;
  }
  console.log("PASS: database errors propagate without switching repository stores");
}

main().then(() => {
  console.log("\nAll core engine tests passed.");
}).catch((err) => {
  console.error("TEST FAILED:", err);
  process.exit(1);
});

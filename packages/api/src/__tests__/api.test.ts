/**
 * ERA API — Integration Tests
 *
 * Starts the Express server on an ephemeral port and exercises the
 * payment lifecycle: initiate, verify, capture, refund, lookup.
 */

import { createServer } from "node:http";
import assert from "node:assert";
import { app } from "../index.js";

async function main() {
  const server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const addr = server.address() as { port: number };
  const base = `http://localhost:${addr.port}`;

  /* helpers */
  async function post(path: string, body: unknown) {
    const res = await fetch(`${base}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    return { status: res.status, json: await res.json() };
  }

  async function get(path: string) {
    const res = await fetch(`${base}${path}`);
    return { status: res.status, json: await res.json() };
  }

  /* health */
  const health = await get("/health");
  assert.equal(health.status, 200);
  assert.equal(health.json.status, "ok");
  console.log("PASS: health");

  /* initiate a payment */
  const initiate = await post("/payments/initiate", {
    idempotencyKey: "idem-test-1",
    merchantId: "merchant-1",
    amount: 1000,
    currency: "NGN",
    paymentMethod: "card",
    description: "Test payment",
  });
  assert.equal(initiate.status, 201);
  assert.equal(initiate.json.result.status, "authorized");
  assert.equal(initiate.json.fromCache, false);
  const txnId = initiate.json.result.transactionId;
  assert.ok(txnId, "transactionId returned");
  console.log("PASS: initiate");

  /* idempotency — second call should return cache */
  const initiate2 = await post("/payments/initiate", {
    idempotencyKey: "idem-test-1",
    merchantId: "merchant-1",
    amount: 1000,
    currency: "NGN",
    paymentMethod: "card",
    description: "Test payment",
  });
  assert.equal(initiate2.status, 200);
  assert.equal(initiate2.json.fromCache, true);
  assert.equal(initiate2.json.result.transactionId, txnId);
  console.log("PASS: idempotency");

  /* verify */
  const verify = await post("/payments/verify", {
    transactionId: txnId,
  });
  assert.equal(verify.status, 200);
  assert.ok(verify.json.result.transactionId === txnId);
  console.log("PASS: verify");

  /* capture */
  const capture = await post(`/payments/${txnId}/capture`, { amount: 1000 });
  assert.equal(capture.status, 200);
  assert.equal(capture.json.result.status, "captured");
  console.log("PASS: capture");

  /* refund */
  const refund = await post(`/payments/${txnId}/refund`, { amount: 500 });
  assert.equal(refund.status, 200);
  assert.equal(refund.json.result.status, "refunded");
  console.log("PASS: refund");

  /* lookup */
  const lookup = await get(`/payments/${txnId}`);
  assert.equal(lookup.status, 200);
  assert.equal(lookup.json.id, txnId);
  console.log("PASS: lookup");

  /* not found */
  const notFound = await get(`/payments/does-not-exist`);
  assert.equal(notFound.status, 404);
  console.log("PASS: not_found");

  /* validation error */
  const bad = await post("/payments/initiate", {
    idempotencyKey: "",
    merchantId: "",
    amount: -1,
    currency: "XXX",
    paymentMethod: "card",
  });
  assert.equal(bad.status, 400);
  console.log("PASS: validation_error");

  await new Promise<void>((resolve) => server.close(() => resolve()));
  console.log("\nAll API integration tests passed.");
}

main().catch((err) => {
  console.error("API TEST FAILED:", err);
  process.exit(1);
});

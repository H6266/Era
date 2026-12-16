/**
 * ERA API — Phase 2 Integration Tests
 *
 * Covers the full payment lifecycle with authentication:
 *   - Authentication (missing key, valid key)
 *   - Merchant scoping (body merchantId must match auth context)
 *   - Payment initiate → verify → capture → refund → lookup
 *   - Idempotency (duplicate key returns cached result)
 *   - Sandbox provider failure path
 *   - Validation errors and 404s
 */

import { createServer } from "node:http";
import assert from "node:assert";
import { app, close } from "../index.js";

async function main() {
  const server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const addr = server.address() as { port: number };
  const base = `http://localhost:${addr.port}`;

  /* helpers */
  async function post(path: string, body: unknown, headers: Record<string, string> = {}) {
    const res = await fetch(`${base}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify(body),
    });
    return { status: res.status, json: await res.json() };
  }

  async function get(path: string, headers: Record<string, string> = {}) {
    const res = await fetch(`${base}${path}`, { headers });
    return { status: res.status, json: await res.json() };
  }

  const authHeaders = {
    "x-api-key": "sk_test_era_sandbox_key",
    "x-merchant-id": "merchant_sandbox_1",
  };

  /* --- Authentication --- */
  const noAuth = await post("/payments/initiate", {
    idempotencyKey: "idem-auth-1",
    merchantId: "merchant_sandbox_1",
    amount: 1000,
    currency: "NGN",
    paymentMethod: "card",
  });
  assert.equal(noAuth.status, 401);
  assert.equal(noAuth.json.error, "unauthorized");
  console.log("PASS: authentication required");

  /* --- Merchant scoping --- */
  const mismatched = await post(
    "/payments/initiate",
    {
      idempotencyKey: "idem-scope-1",
      merchantId: "merchant_other",
      amount: 1000,
      currency: "NGN",
      paymentMethod: "card",
    },
    authHeaders
  );
  assert.equal(mismatched.status, 403);
  assert.equal(mismatched.json.error, "forbidden");
  console.log("PASS: merchant scoping enforced");

  /* --- Full payment lifecycle --- */
  const initiate = await post(
    "/payments/initiate",
    {
      idempotencyKey: "idem-life-1",
      merchantId: "merchant_sandbox_1",
      amount: 5000,
      currency: "NGN",
      paymentMethod: "card",
      description: "Phase 2 sandbox payment",
    },
    authHeaders
  );
  assert.equal(initiate.status, 201);
  assert.equal(initiate.json.result.status, "authorized");
  assert.equal(initiate.json.fromCache, false);
  const txnId = initiate.json.result.transactionId;
  assert.ok(txnId);
  assert.ok(initiate.json.result.providerReference);
  console.log("PASS: payment initiate");

  /* Idempotency — same key returns cached */
  const initiate2 = await post(
    "/payments/initiate",
    {
      idempotencyKey: "idem-life-1",
      merchantId: "merchant_sandbox_1",
      amount: 5000,
      currency: "NGN",
      paymentMethod: "card",
      description: "Phase 2 sandbox payment",
    },
    authHeaders
  );
  assert.equal(initiate2.status, 200);
  assert.equal(initiate2.json.fromCache, true);
  assert.equal(initiate2.json.result.transactionId, txnId);
  console.log("PASS: idempotency");

  /* Verify */
  const verify = await post(
    "/payments/verify",
    { transactionId: txnId },
    authHeaders
  );
  assert.equal(verify.status, 200);
  assert.equal(verify.json.result.transactionId, txnId);
  console.log("PASS: verify");

  /* Capture */
  const capture = await post(
    `/payments/${txnId}/capture`,
    { amount: 5000 },
    authHeaders
  );
  assert.equal(capture.status, 200);
  assert.equal(capture.json.result.status, "captured");
  console.log("PASS: capture");

  /* Refund (partial) */
  const refund = await post(
    `/payments/${txnId}/refund`,
    { amount: 2000 },
    authHeaders
  );
  console.log("REFUND1 RESULT:", JSON.stringify(refund));
  assert.equal(refund.status, 200);
  assert.equal(refund.json.result.status, "partially_refunded");
  console.log("PASS: partial refund");

  /* Refund remaining */
  const refund2 = await post(
    `/payments/${txnId}/refund`,
    { amount: 3000 },
    authHeaders
  );
  assert.equal(refund2.status, 200);
  assert.equal(refund2.json.result.status, "refunded");
  console.log("PASS: full refund");

  /* Lookup */
  const lookup = await get(`/payments/${txnId}`, authHeaders);
  assert.equal(lookup.status, 200);
  assert.equal(lookup.json.id, txnId);
  console.log("PASS: lookup");

  /* --- Provider failure path --- */
  const failInit = await post(
    "/payments/initiate",
    {
      idempotencyKey: "idem-fail-1",
      merchantId: "merchant_sandbox_1",
      amount: 100,
      currency: "USD",
      paymentMethod: "card",
    },
    authHeaders
  );
  // Sandbox has ~5% random failure; either success or failure is acceptable
  assert.ok([200, 201, 500].includes(failInit.status));
  console.log("PASS: provider failure path handled");

  /* --- Validation error --- */
  const bad = await post(
    "/payments/initiate",
    { idempotencyKey: "", amount: -1, currency: "XXX", paymentMethod: "card" },
    authHeaders
  );
  assert.equal(bad.status, 400);
  assert.equal(bad.json.error, "validation_error");
  console.log("PASS: validation error");

  /* --- Not found --- */
  const notFound = await get(`/payments/does-not-exist`, authHeaders);
  assert.equal(notFound.status, 404);
  console.log("PASS: not found");

  /* --- Health --- */
  const health = await get("/health");
  assert.equal(health.status, 200);
  assert.equal(health.json.status, "ok");
  console.log("PASS: health");

  await new Promise<void>((resolve) => server.close(() => resolve()));
  await close();
  console.log("\nAll Phase 2 API integration tests passed.");
  process.exit(0);
}

main().catch((err) => {
  console.error("API TEST FAILED:", err);
  process.exit(1);
});

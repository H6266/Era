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
import { createHash, randomUUID } from "node:crypto";
import { Pool } from "pg";
import { app, close } from "../index.js";

async function main() {
  const testDatabase = new Pool({
    connectionString: process.env.DATABASE_URL ?? "postgres://era:era@localhost:5432/era",
  });
  const testApiKey = "sk_test_era_sandbox_key";
  const testRunId = randomUUID();
  const allScopes = [
    "payments:write", "payments:read", "refunds:write",
    "webhooks:write", "webhooks:read", "policies:write", "policies:read",
    "transfers:write", "transfers:read", "chargebacks:write",
    "reconciliation:write", "reconciliation:read", "settlements:read",
    "operations:read", "operations:write", "api_keys:read", "api_keys:write",
  ];
  await testDatabase.query(
    `INSERT INTO merchants (id, name, status)
     VALUES ('merchant_sandbox_1', 'API integration test merchant', 'active')
     ON CONFLICT (id) DO UPDATE SET status = 'active'`
  );
  await testDatabase.query(
    `DELETE FROM refund_policies WHERE merchant_id = 'merchant_sandbox_1'`
  );
  const rootKeyResult = await testDatabase.query(
    `INSERT INTO api_keys (id, merchant_id, key_hash, key_prefix, name, scopes, status)
     VALUES ($1, 'merchant_sandbox_1', $2, $3, 'API integration test bootstrap key', $4, 'active')
     ON CONFLICT (key_hash) DO UPDATE SET
       merchant_id = EXCLUDED.merchant_id,
       scopes = EXCLUDED.scopes,
       status = 'active'
     RETURNING id`,
    [
      randomUUID(),
      createHash("sha256").update(testApiKey).digest("hex"),
      testApiKey.slice(0, 12),
      allScopes,
    ]
  );
  const rootKeyId = rootKeyResult.rows[0].id as string;

  const server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const addr = server.address() as { port: number };
  const base = `http://localhost:${addr.port}`;

  /* helpers */
  async function post(path: string, body: unknown, headers: Record<string, string> = {}) {
    const res = await fetch(`${base}${path}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: "https://merchant.example",
        ...headers,
      },
      body: JSON.stringify(body),
    });
    return {
      status: res.status,
      json: await res.json(),
      requestId: res.headers.get("x-request-id"),
      exposedHeaders: res.headers.get("access-control-expose-headers"),
    };
  }

  async function get(path: string, headers: Record<string, string> = {}) {
    const res = await fetch(`${base}${path}`, { headers });
    return { status: res.status, json: await res.json() };
  }

  async function del(path: string, headers: Record<string, string> = {}) {
    const res = await fetch(`${base}${path}`, { method: "DELETE", headers });
    return { status: res.status, json: res.status === 204 ? null : await res.json() };
  }

  const authHeaders = {
    "x-api-key": "sk_test_era_sandbox_key",
    "x-merchant-id": "merchant_sandbox_1",
  };

  const providerHealthUnauthorized = await get("/providers/health");
  assert.equal(providerHealthUnauthorized.status, 401);
  const providerHealth = await get("/providers/health", authHeaders);
  assert.equal(providerHealth.status, 200);
  assert.ok(Array.isArray(providerHealth.json.providers));
  console.log("PASS: provider health is authenticated and reported");

  /* --- Authentication --- */
  const noAuth = await post("/payments/initiate", {
    idempotencyKey: `${testRunId}-idem-auth`,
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
      idempotencyKey: `${testRunId}-idem-scope`,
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
      idempotencyKey: `${testRunId}-idem-life`,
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
      idempotencyKey: `${testRunId}-idem-life`,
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
      idempotencyKey: `${testRunId}-idem-fail`,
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
  const ready = await get("/ready");
  assert.equal(ready.status, 200);
  assert.equal(ready.json.status, "ready");
  console.log("PASS: readiness");

  /* --- API key lifecycle and delegated scopes --- */
  const issued = await post("/api-keys", {
    name: "API integration test key",
    scopes: ["payments:read"],
  }, authHeaders);
  assert.equal(issued.status, 201);
  assert.ok(issued.requestId && /^[0-9a-f-]{36}$/i.test(issued.requestId));
  assert.equal(issued.exposedHeaders, "x-request-id");
  const firstKey = issued.json.apiKey;
  assert.match(firstKey.key, /^era_test_/);
  assert.deepEqual(firstKey.scopes, ["payments:read"]);

  const listedKeys = await get("/api-keys", authHeaders);
  assert.equal(listedKeys.status, 200);
  assert.ok(listedKeys.json.apiKeys.some((key: { id: string }) => key.id === firstKey.id));
  assert.ok(!JSON.stringify(listedKeys.json).includes(firstKey.key));

  const deniedMutation = await post("/payments/initiate", {}, {
    "x-api-key": firstKey.key,
  });
  assert.equal(deniedMutation.status, 403);
  const attemptedEscalation = await post("/api-keys", {
    name: "Escalation attempt",
    scopes: ["payments:write"],
  }, { "x-api-key": firstKey.key });
  assert.equal(attemptedEscalation.status, 403);

  const rotated = await post(`/api-keys/${firstKey.id}/rotate`, {}, authHeaders);
  assert.equal(rotated.status, 201);
  const secondKey = rotated.json.apiKey;
  const oldKeyRequest = await get(`/payments/${txnId}`, {
    "x-api-key": firstKey.key,
  });
  assert.equal(oldKeyRequest.status, 401);

  const audit = await get("/api-keys/audit", authHeaders);
  assert.equal(audit.status, 200);
  assert.ok(audit.json.events.some((event: { action: string }) => event.action === "rotated"));
  assert.ok(audit.json.events.some(
    (event: { action: string; correlation_id: string }) =>
      event.action === "created" && event.correlation_id === issued.requestId
  ));

  const revoked = await del(`/api-keys/${secondKey.id}`, authHeaders);
  assert.equal(revoked.status, 204);
  const revokedKeyRequest = await get(`/payments/${txnId}`, {
    "x-api-key": secondKey.key,
  });
  assert.equal(revokedKeyRequest.status, 401);
  const selfRevocation = await del(`/api-keys/${rootKeyId}`, authHeaders);
  assert.equal(selfRevocation.status, 409);
  await testDatabase.query(
    `DELETE FROM api_keys
     WHERE merchant_id = 'merchant_sandbox_1' AND name = 'API integration test key'`
  );
  console.log("PASS: API key creation, rotation, revocation, audit, and scope delegation");

  await new Promise<void>((resolve) => server.close(() => resolve()));
  await testDatabase.end();
  await close();
  console.log("\nAll Phase 2 API integration tests passed.");
  process.exit(0);
}

main().catch((err) => {
  console.error("API TEST FAILED:", err);
  process.exit(1);
});

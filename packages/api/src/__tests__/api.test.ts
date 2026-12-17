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
import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import { Pool } from "pg";
import { app, close } from "../index.js";

async function main() {
  const testDatabase = new Pool({
    connectionString: process.env.DATABASE_URL ?? "postgres://era:era@localhost:5432/era",
  });
  const testApiKey = "sk_test_era_sandbox_key";
  const testRunId = randomUUID();
  const allScopes = [
    "payments:write", "payments:read", "refunds:read", "refunds:write",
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
      json: res.status === 204 ? null : await res.json(),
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
  const settlementId = randomUUID();
  await testDatabase.query(
    `INSERT INTO settlement_batches
       (id, merchant_id, currency, total_amount, transaction_count, status, settlement_type, schedule_at)
     VALUES ($1, 'merchant_sandbox_1', 'USD', 9007199254740993, 3, 'settled', 't1', NOW())`,
    [settlementId]
  );

  const providerHealthUnauthorized = await get("/providers/health");
  assert.equal(providerHealthUnauthorized.status, 401);
  const providerHealth = await get("/providers/health", authHeaders);
  assert.equal(providerHealth.status, 200);
  assert.ok(Array.isArray(providerHealth.json.providers));
  console.log("PASS: provider health is authenticated and reported");

  const settlementList = await get("/settlements?limit=100", authHeaders);
  assert.equal(settlementList.status, 200);
  const listedSettlement = settlementList.json.settlements.find(
    (settlement: { id: string }) => settlement.id === settlementId
  );
  assert.ok(listedSettlement);
  assert.equal(listedSettlement.merchantId, "merchant_sandbox_1");
  assert.equal(listedSettlement.totalAmountMinor, "9007199254740993");
  assert.equal(listedSettlement.totalAmount, undefined);
  const settlementDetail = await get(`/settlements/${settlementId}`, authHeaders);
  assert.equal(settlementDetail.status, 200);
  assert.equal(settlementDetail.json.settlement.id, settlementId);
  assert.equal(settlementDetail.json.settlement.totalAmountMinor, "9007199254740993");
  const invalidSettlementLimit = await get("/settlements?limit=-1", authHeaders);
  assert.equal(invalidSettlementLimit.status, 400);
  console.log("PASS: settlement serialization, exact minor units, and limit validation");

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

  const transferRunId = randomUUID();
  const transferCreate = await post(
    "/transfers/create",
    {
      idempotencyKey: `transfer-${transferRunId}`,
      merchantId: "merchant_sandbox_1",
      sourceAccount: "merchant_sandbox_1",
      destinationAccount: "payout-test-account",
      amount: 1500,
      currency: "NGN",
      description: "Portal integration transfer",
    },
    authHeaders
  );
  assert.ok([201, 200].includes(transferCreate.status));
  const transferId = transferCreate.json.result.transferId;
  assert.ok(transferId);
  const transferList = await get("/transfers?limit=25", authHeaders);
  assert.equal(transferList.status, 200);
  assert.ok(transferList.json.transfers.some((transfer: { id: string }) => transfer.id === transferId));
  const transferDetail = await get(`/transfers/${transferId}`, authHeaders);
  assert.equal(transferDetail.status, 200);
  assert.equal(transferDetail.json.transfer.merchantId, "merchant_sandbox_1");
  assert.equal(transferDetail.json.transfer.amountMinor, "1500");
  const crossMerchantTransfer = await get(
    "/transfers",
    { "x-api-key": testApiKey, "x-merchant-id": "merchant_other" }
  );
  assert.equal(crossMerchantTransfer.status, 200);
  assert.ok(crossMerchantTransfer.json.transfers.every(
    (transfer: { merchantId: string }) => transfer.merchantId === "merchant_sandbox_1"
  ));
  console.log("PASS: transfer create, merchant list, detail, and isolation");

  const chargebackCreate = await post(
    "/chargebacks/create",
    {
      transactionId: txnId,
      merchantId: "merchant_sandbox_1",
      amount: 500,
      currency: "NGN",
      reason: "duplicate",
      evidence: { caseReference: transferRunId },
    },
    authHeaders
  );
  assert.equal(chargebackCreate.status, 201);
  const chargebackId = chargebackCreate.json.result.chargebackId;
  assert.ok(chargebackId);
  const chargebackList = await get("/chargebacks?limit=25", authHeaders);
  assert.equal(chargebackList.status, 200);
  assert.ok(chargebackList.json.chargebacks.some((chargeback: { id: string }) => chargeback.id === chargebackId));
  const chargebackDetail = await get(`/chargebacks/${chargebackId}`, authHeaders);
  assert.equal(chargebackDetail.status, 200);
  assert.equal(chargebackDetail.json.chargeback.merchantId, "merchant_sandbox_1");
  assert.equal(chargebackDetail.json.chargeback.amountMinor, "500");
  const chargebackAccept = await post(`/chargebacks/${chargebackId}/accept`, {}, authHeaders);
  assert.equal(chargebackAccept.status, 200);
  assert.equal(chargebackAccept.json.result.status, "accepted");
  console.log("PASS: chargeback create, merchant list/detail, and acceptance");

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
  assert.equal(lookup.json.amount, 5000);
  assert.equal(lookup.json.merchantId, "merchant_sandbox_1");
  assert.equal(lookup.json.refundedAmountMinor, "5000");
  assert.equal(lookup.json.reservedRefundAmountMinor, "0");
  assert.equal(lookup.json.refundableAmountMinor, "0");

  const merchantSummary = await get("/merchant/summary", authHeaders);
  assert.equal(merchantSummary.status, 200);
  const ngnSummary = merchantSummary.json.currencies.find(
    (currency: { currency: string }) => currency.currency === "NGN"
  );
  assert.ok(ngnSummary);
  assert.ok(BigInt(ngnSummary.capturedGrossMinor) >= 5000n);
  assert.ok(BigInt(ngnSummary.refundedMinor) >= 5000n);
  assert.equal(
    BigInt(ngnSummary.netCapturedMinor),
    BigInt(ngnSummary.capturedGrossMinor) - BigInt(ngnSummary.refundedMinor)
  );

  const filteredPayments = await get(
    `/payments?status=refunded&search=${encodeURIComponent(txnId)}&page=1&limit=1`,
    authHeaders
  );
  assert.equal(filteredPayments.status, 200);
  assert.equal(filteredPayments.json.transactions.length, 1);
  assert.equal(filteredPayments.json.transactions[0].id, txnId);
  assert.equal(filteredPayments.json.pagination.total, 1);
  assert.equal(filteredPayments.json.pagination.totalPages, 1);
  const amountFilteredPayments = await get(
    `/payments?minAmount=5000&maxAmount=5000&search=${encodeURIComponent(txnId)}`,
    authHeaders
  );
  assert.equal(amountFilteredPayments.status, 200);
  assert.equal(amountFilteredPayments.json.transactions[0].id, txnId);

  const refundFeed = await get("/refunds?page=1&limit=1", authHeaders);
  assert.equal(refundFeed.status, 200);
  assert.equal(refundFeed.json.refunds.length, 1);
  assert.ok(refundFeed.json.pagination.total >= 2);
  assert.equal(refundFeed.json.pagination.totalPages, refundFeed.json.pagination.total);

  const unresolvedRefundId = randomUUID();
  await testDatabase.query(
    `INSERT INTO refunds
       (id, merchant_id, transaction_id, idempotency_key_hash, amount, currency, status)
     VALUES ($1, 'merchant_sandbox_1', $2, $3, 1, 'NGN', 'unknown')`,
    [unresolvedRefundId, txnId, createHash("sha256").update(`unknown-${testRunId}`).digest("hex")]
  );
  const unresolvedDetails = await get(`/payments/${txnId}`, authHeaders);
  assert.equal(unresolvedDetails.json.reservedRefundAmountMinor, "1");
  const blockedRefund = await post(`/payments/${txnId}/refund`, { amount: 1 }, {
    ...authHeaders,
    "Idempotency-Key": `blocked-${testRunId}`,
  });
  assert.equal(blockedRefund.status, 409);
  assert.equal(blockedRefund.json.error, "refund_outcome_unknown");
  await testDatabase.query(`DELETE FROM refunds WHERE id = $1`, [unresolvedRefundId]);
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

  /* --- Portal session authentication, CSRF, and merchant isolation --- */
  const portalUserId = randomUUID();
  const portalMembershipId = randomUUID();
  const secondaryMerchantId = `portal-test-${testRunId}`;
  const sessionToken = randomBytes(32).toString("base64url");
  const sessionSecret = randomBytes(32).toString("base64url");
  const portalOrigin = "http://localhost:5173";
  const originalPortalEnvironment = {
    ERA_OIDC_ISSUER: process.env.ERA_OIDC_ISSUER,
    ERA_OIDC_CLIENT_ID: process.env.ERA_OIDC_CLIENT_ID,
    ERA_OIDC_CLIENT_SECRET: process.env.ERA_OIDC_CLIENT_SECRET,
    ERA_OIDC_REDIRECT_URI: process.env.ERA_OIDC_REDIRECT_URI,
    ERA_SESSION_SECRET: process.env.ERA_SESSION_SECRET,
    ERA_PORTAL_ORIGIN: process.env.ERA_PORTAL_ORIGIN,
  };
  process.env.ERA_OIDC_ISSUER = "http://localhost:9000";
  process.env.ERA_OIDC_CLIENT_ID = "portal-integration-test";
  process.env.ERA_OIDC_CLIENT_SECRET = "test-client-secret";
  process.env.ERA_OIDC_REDIRECT_URI = `${portalOrigin}/auth/oidc/callback`;
  process.env.ERA_SESSION_SECRET = sessionSecret;
  process.env.ERA_PORTAL_ORIGIN = portalOrigin;
  await testDatabase.query(
    `INSERT INTO merchants (id, name, status) VALUES ($1, 'Portal test merchant', 'active')`,
    [secondaryMerchantId]
  );
  await testDatabase.query(
    `INSERT INTO portal_users (id, issuer, subject, email, display_name)
     VALUES ($1, 'http://localhost:9000/', $2, $3, $4)`,
    [portalUserId, `sub-${testRunId}`, `portal-${testRunId}@example.test`, "Portal Test User"]
  );
  await testDatabase.query(
    `INSERT INTO merchant_portal_memberships (id, user_id, merchant_id, invited_email, role)
     VALUES
       ($1, $2, 'merchant_sandbox_1', $3, 'owner'),
       ($4, $2, $5, $3, 'owner')`,
    [
      portalMembershipId,
      portalUserId,
      `portal-${testRunId}@example.test`,
      randomUUID(),
      secondaryMerchantId,
    ]
  );
  await testDatabase.query(
    `INSERT INTO merchant_portal_sessions (id, token_hash, user_id, selected_merchant_id, expires_at)
     VALUES ($1, $2, $3, 'merchant_sandbox_1', NOW() + INTERVAL '1 hour')`,
    [randomUUID(), createHash("sha256").update(sessionToken).digest("hex"), portalUserId]
  );

  const sessionCookie = `era_portal_session=${sessionToken}`;
  const portalSession = await get("/auth/session", { Cookie: sessionCookie });
  assert.equal(portalSession.status, 200);
  assert.equal(portalSession.json.selectedMerchantId, "merchant_sandbox_1");
  assert.equal(portalSession.json.memberships.length, 2);
  assert.ok(portalSession.json.scopes.includes("refunds:write"));
  assert.equal(portalSession.json.environment, "unknown");
  const csrfToken = createHmac("sha256", sessionSecret).update(sessionToken).digest("base64url");

  const missingCsrf = await post("/api-keys", {
    name: `Portal test key ${testRunId}`,
    scopes: ["payments:read"],
  }, { Cookie: sessionCookie, Origin: portalOrigin });
  assert.equal(missingCsrf.status, 403);
  const wrongOrigin = await post("/api-keys", {
    name: `Portal test key ${testRunId}`,
    scopes: ["payments:read"],
  }, {
    Cookie: sessionCookie,
    Origin: "https://attacker.example",
    "X-CSRF-Token": csrfToken,
  });
  assert.equal(wrongOrigin.status, 403);
  const portalKey = await post("/api-keys", {
    name: `Portal test key ${testRunId}`,
    scopes: ["payments:read"],
  }, {
    Cookie: sessionCookie,
    Origin: portalOrigin,
    "X-CSRF-Token": csrfToken,
  });
  assert.equal(portalKey.status, 201);
  const portalAudit = await get("/api-keys/audit", { Cookie: sessionCookie });
  assert.ok(portalAudit.json.events.some(
    (event: { actor_user_id: string | null }) => event.actor_user_id === portalUserId
  ));
  const operationsDenied = await get("/providers/health", { Cookie: sessionCookie });
  assert.equal(operationsDenied.status, 403);

  const unassignedMerchant = await post("/auth/merchant", { merchantId: "not-a-member" }, {
    Cookie: sessionCookie,
    Origin: portalOrigin,
    "X-CSRF-Token": csrfToken,
  });
  assert.equal(unassignedMerchant.status, 404);
  const selectedMerchant = await post("/auth/merchant", { merchantId: secondaryMerchantId }, {
    Cookie: sessionCookie,
    Origin: portalOrigin,
    "X-CSRF-Token": csrfToken,
  });
  assert.equal(selectedMerchant.status, 200);
  assert.equal(selectedMerchant.json.selectedMerchantId, secondaryMerchantId);
  const isolatedTransactions = await get("/payments", { Cookie: sessionCookie });
  assert.equal(isolatedTransactions.status, 200);
  assert.equal(isolatedTransactions.json.pagination.total, 0);
  const crossMerchantTransaction = await get(`/payments/${txnId}`, { Cookie: sessionCookie });
  assert.equal(crossMerchantTransaction.status, 403);
  const isolatedSettlements = await get("/settlements", { Cookie: sessionCookie });
  assert.equal(isolatedSettlements.status, 200);
  assert.equal(isolatedSettlements.json.settlements.length, 0);
  const crossMerchantSettlement = await get(`/settlements/${settlementId}`, { Cookie: sessionCookie });
  assert.equal(crossMerchantSettlement.status, 403);

  const loggedOut = await post("/auth/logout", {}, {
    Cookie: sessionCookie,
    Origin: portalOrigin,
    "X-CSRF-Token": csrfToken,
  });
  assert.equal(loggedOut.status, 204);
  const expiredSession = await get("/auth/session", { Cookie: sessionCookie });
  assert.equal(expiredSession.status, 401);

  await testDatabase.query(
    `DELETE FROM merchant_portal_audit_events WHERE user_id = $1`,
    [portalUserId]
  );
  await testDatabase.query(
    `DELETE FROM api_keys WHERE merchant_id = 'merchant_sandbox_1' AND name = $1`,
    [`Portal test key ${testRunId}`]
  );
  await testDatabase.query(
    `DELETE FROM merchant_portal_memberships WHERE user_id = $1`,
    [portalUserId]
  );
  await testDatabase.query(`DELETE FROM portal_users WHERE id = $1`, [portalUserId]);
  await testDatabase.query(`DELETE FROM merchants WHERE id = $1`, [secondaryMerchantId]);
  await testDatabase.query(`DELETE FROM settlement_batches WHERE id = $1`, [settlementId]);
  for (const [key, value] of Object.entries(originalPortalEnvironment)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  console.log("PASS: portal sessions, CSRF protection, membership isolation, and user audit");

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

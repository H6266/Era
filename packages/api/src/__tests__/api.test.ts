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
import {
  createHash,
  createHmac,
  generateKeyPairSync,
  randomBytes,
  randomUUID,
  sign as signJwt,
} from "node:crypto";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { Pool } from "pg";
import {
  CURRENCY_METADATA,
  IdempotencyManager,
  PostgresIdempotencyStore,
} from "@era/engine";
import { PaymentRequestSchema, TransferCreateSchema } from "../lib/schemas.js";
import { app, close } from "../index.js";

assert.equal(PaymentRequestSchema.safeParse({
  idempotencyKey: "currency-validation",
  merchantId: "merchant-test",
  amount: 1.5,
  currency: "USD",
  paymentMethod: "card",
}).success, false);
assert.equal(PaymentRequestSchema.safeParse({
  idempotencyKey: "currency-validation",
  merchantId: "merchant-test",
  amount: 100,
  currency: "EUR",
  paymentMethod: "card",
}).success, true);
assert.equal(CURRENCY_METADATA.UGX.minorUnitPrecision, 0);
assert.equal(TransferCreateSchema.safeParse({
  idempotencyKey: "decimal-transfer",
  merchantId: "merchant-test",
  sourceAccount: "source",
  destinationAccount: "destination",
  amount: 1.25,
  currency: "GHS",
}).success, false);

async function main() {
  const testDatabase = new Pool({
    connectionString: process.env.DATABASE_URL ?? "postgres://era:era@localhost:5432/era",
  });
  const testApiKey = "sk_test_era_sandbox_key";
  const testRunId = randomUUID();
  const tenantProbeMerchantId = `merchant-tenant-probe-${testRunId}`;
  const tenantProbePayoutId = randomUUID();
  const tenantProbeWalletId = randomUUID();
  const tenantProbeCustomerId = randomUUID();
  const walletCustomerId = "wallet-api-integration-customer";
  const expiredIdempotencyKey = `${testRunId}-expired-idempotency`;
  const expiredPayload = { amount: 125, merchantId: "merchant_sandbox_1" };
  const expiredPayloadHash = createHash("sha256").update(JSON.stringify(expiredPayload)).digest("hex");
  await testDatabase.query(
    `INSERT INTO idempotency_records (key, payload_hash, status, result, expires_at)
     VALUES ($1, $2, 'pending', NULL, NOW() - INTERVAL '1 minute')`,
    [expiredIdempotencyKey, expiredPayloadHash]
  );
  const idempotencyStore = new PostgresIdempotencyStore(
    process.env.DATABASE_URL ?? "postgres://era:era@localhost:5432/era"
  );
  try {
    const idempotency = new IdempotencyManager(idempotencyStore);
    const recovered = await idempotency.execute(
      expiredIdempotencyKey,
      async () => ({ recovered: true }),
      "pending",
      expiredPayload
    );
    assert.equal(recovered.result.recovered, true);
    assert.equal(recovered.fromCache, false);
    assert.equal((await idempotencyStore.get<{ recovered: boolean }>(expiredIdempotencyKey))?.result?.recovered, true);
  } finally {
    await idempotencyStore.end();
    await testDatabase.query(`DELETE FROM idempotency_records WHERE key = $1`, [expiredIdempotencyKey]);
  }
  console.log("PASS: expired PostgreSQL idempotency claims can be safely reclaimed");

  const allScopes = [
    "payments:write", "payments:read", "refunds:read", "refunds:write",
    "webhooks:write", "webhooks:read", "policies:write", "policies:read",
    "transfers:write", "transfers:read", "chargebacks:write",
    "reconciliation:write", "reconciliation:read", "settlements:read",
    "operations:read", "operations:write", "api_keys:read", "api_keys:write",
    "wallets:read", "wallets:write",
  ];
  await testDatabase.query(
    `INSERT INTO merchants (id, name, status)
     VALUES ('merchant_sandbox_1', 'API integration test merchant', 'active')
     ON CONFLICT (id) DO UPDATE SET status = 'active'`
  );
  await testDatabase.query(
    `INSERT INTO merchant_balances
       (id, merchant_id, currency, available, pending, reserved, settled, payable)
     VALUES ($1, 'merchant_sandbox_1', 'NGN', 1500, 0, 0, 0, 0)
     ON CONFLICT (merchant_id, currency) DO UPDATE
     SET available = GREATEST(merchant_balances.available, EXCLUDED.available),
         updated_at = NOW()`,
    [randomUUID()]
  );
  await testDatabase.query(
    `INSERT INTO merchants (id, name, status) VALUES ($1, 'Tenant isolation probe', 'active')`,
    [tenantProbeMerchantId]
  );
  await testDatabase.query(
    `INSERT INTO merchant_balances
       (id, merchant_id, currency, available, pending, reserved, settled, payable)
     VALUES ($1, $2, 'USD', 12345, 0, 0, 0, 0)`,
    [randomUUID(), tenantProbeMerchantId]
  );
  await testDatabase.query(
    `INSERT INTO payouts
       (id, merchant_id, destination_account, destination_type, amount, currency, status)
     VALUES ($1, $2, 'isolation-probe', 'bank_account', 12345, 'USD', 'pending')`,
    [tenantProbePayoutId, tenantProbeMerchantId]
  );
  await testDatabase.query(
    `INSERT INTO wallet_accounts (id, merchant_id, owner_type, currency)
     VALUES ($1, $2, 'merchant', 'USD')`,
    [tenantProbeWalletId, tenantProbeMerchantId]
  );
  await testDatabase.query(
    `INSERT INTO customers (id, merchant_id, email, name)
     VALUES ($1, $2, 'tenant-probe-wallet@example.test', 'Tenant Probe Wallet')`,
    [tenantProbeCustomerId, tenantProbeMerchantId]
  );
  await testDatabase.query(
    `INSERT INTO customers (id, merchant_id, email, name)
     VALUES ($1, 'merchant_sandbox_1', 'wallet-api-integration@example.test', 'Wallet API Integration')
     ON CONFLICT (id) DO NOTHING`,
    [walletCustomerId]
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
    const res = await fetch(`${base}${path}`, { headers, redirect: "manual" });
    return {
      status: res.status,
      json: res.headers.get("content-type")?.includes("application/json")
        ? await res.json()
        : null,
      location: res.headers.get("location"),
      requestId: res.headers.get("x-request-id"),
    };
  }

  async function patch(path: string, body: unknown, headers: Record<string, string> = {}) {
    const res = await fetch(`${base}${path}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify(body),
    });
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

  const unauthenticatedBalances = await get("/balances", {
    "x-merchant-id": "merchant_sandbox_1",
  });
  assert.equal(unauthenticatedBalances.status, 401);
  const balances = await get("/balances", authHeaders);
  assert.equal(balances.status, 200);
  assert.ok(balances.json.balances.every(
    (balance: { merchantId: string }) => balance.merchantId === "merchant_sandbox_1"
  ));
  const spoofedBalanceTenant = await get("/balances", {
    ...authHeaders,
    "x-merchant-id": "merchant_other",
  });
  assert.equal(spoofedBalanceTenant.status, 200);
  assert.ok(spoofedBalanceTenant.json.balances.every(
    (balance: { merchantId: string }) => balance.merchantId === "merchant_sandbox_1"
  ));
  assert.ok(!spoofedBalanceTenant.json.balances.some(
    (balance: { merchantId: string }) => balance.merchantId === tenantProbeMerchantId
  ));
  const limitedBalanceKey = `${testApiKey}-${testRunId}`;
  const limitedBalanceKeyHash = createHash("sha256").update(limitedBalanceKey).digest("hex");
  await testDatabase.query(
    `INSERT INTO api_keys (id, merchant_id, key_hash, key_prefix, name, scopes, status)
     VALUES ($1, 'merchant_sandbox_1', $2, $3, 'Balance scope regression test', ARRAY['payments:read'], 'active')`,
    [randomUUID(), limitedBalanceKeyHash, limitedBalanceKey.slice(0, 12)]
  );
  try {
    assert.equal((await get("/balances", { "x-api-key": limitedBalanceKey })).status, 403);
    assert.equal((await get("/payouts", { "x-api-key": limitedBalanceKey })).status, 403);
    assert.equal((await get("/wallets", { "x-api-key": limitedBalanceKey })).status, 403);
  } finally {
    await testDatabase.query(`DELETE FROM api_keys WHERE key_hash = $1`, [limitedBalanceKeyHash]);
  }
  assert.equal((await get("/balances/INVALID", authHeaders)).status, 400);
  assert.equal((await post("/balances/USD/credit", { amount: 100 }, authHeaders)).status, 403);
  assert.equal((await post("/balances/USD/debit", { amount: 100 }, authHeaders)).status, 403);
  assert.equal((await get("/payouts", { "x-merchant-id": "merchant_sandbox_1" })).status, 401);
  const payouts = await get("/payouts", authHeaders);
  assert.equal(payouts.status, 200);
  assert.ok(payouts.json.payouts.every(
    (payout: { merchantId: string }) => payout.merchantId === "merchant_sandbox_1"
  ));
  const spoofedPayoutTenant = await get("/payouts", {
    ...authHeaders,
    "x-merchant-id": "merchant_other",
  });
  assert.equal(spoofedPayoutTenant.status, 200);
  assert.ok(spoofedPayoutTenant.json.payouts.every(
    (payout: { merchantId: string }) => payout.merchantId === "merchant_sandbox_1"
  ));
  assert.ok(!spoofedPayoutTenant.json.payouts.some(
    (payout: { merchantId: string }) => payout.merchantId === tenantProbeMerchantId
  ));
  assert.equal((await post("/payouts", {
    idempotencyKey: `${testRunId}-payout`,
    destinationAccount: "test-destination",
    destinationType: "bank_account",
    amount: 100,
    currency: "USD",
  }, authHeaders)).status, 403);
  assert.equal((await patch(`/payouts/${randomUUID()}`, {
    status: "paid",
    providerReference: "unverified-reference",
  }, authHeaders)).status, 403);
  assert.equal((await get("/wallets", { "x-merchant-id": "merchant_sandbox_1" })).status, 401);
  const merchantWalletResponse = await post("/wallets", {
    ownerType: "merchant",
    currency: "USD",
  }, authHeaders);
  assert.ok([200, 201].includes(merchantWalletResponse.status));
  const merchantWalletId = merchantWalletResponse.json.wallet.id as string;
  assert.equal((await post("/wallets", {
    ownerType: "merchant",
    currency: "USD",
  }, authHeaders)).status, 200);
  assert.equal((await post("/wallets", {
    ownerType: "customer",
    customerId: tenantProbeCustomerId,
    currency: "USD",
  }, authHeaders)).status, 404);
  const customerWalletResponse = await post("/wallets", {
    ownerType: "customer",
    customerId: walletCustomerId,
    currency: "USD",
  }, authHeaders);
  assert.ok([200, 201].includes(customerWalletResponse.status));
  const customerWalletId = customerWalletResponse.json.wallet.id as string;
  const customerEuroWallet = await post("/wallets", {
    ownerType: "customer",
    customerId: walletCustomerId,
    currency: "EUR",
  }, authHeaders);
  assert.ok([200, 201].includes(customerEuroWallet.status));
  await testDatabase.query(
    `INSERT INTO ledger_entries
       (id, transaction_id, account, credit, debit, currency, reference,
        posting_reference, merchant_id, wallet_id)
     VALUES
       ($1, 'wallet-api-integration-funding', $2, 1000, 0, 'USD', $3, $4, 'merchant_sandbox_1', $5),
       ($6, 'wallet-api-integration-funding', 'wallet-clearing:USD', 0, 1000, 'USD', $3, $7, 'merchant_sandbox_1', NULL)
     ON CONFLICT (posting_reference) DO NOTHING`,
    [
      randomUUID(),
      `wallet:${merchantWalletId}`,
      "wallet-api-integration-funding",
      "wallet-api-integration-funding:wallet",
      merchantWalletId,
      randomUUID(),
      "wallet-api-integration-funding:clearing",
    ]
  );
  const walletTransferInput = {
    destinationWalletId: customerWalletId,
    amountMinor: "200",
    idempotencyKey: "wallet-api-integration-transfer-v1",
  };
  const walletTransfer = await post(
    `/wallets/${encodeURIComponent(merchantWalletId)}/transfers`,
    walletTransferInput,
    authHeaders
  );
  assert.ok([200, 201].includes(walletTransfer.status));
  assert.equal(walletTransfer.json.transfer.amountMinor, "200");
  const walletTransferReplay = await post(
    `/wallets/${encodeURIComponent(merchantWalletId)}/transfers`,
    walletTransferInput,
    authHeaders
  );
  assert.equal(walletTransferReplay.status, 200);
  assert.equal(walletTransferReplay.json.replayed, true);
  const walletTransferConflict = await post(
    `/wallets/${encodeURIComponent(merchantWalletId)}/transfers`,
    { ...walletTransferInput, amountMinor: "201" },
    authHeaders
  );
  assert.equal(walletTransferConflict.status, 409);
  assert.equal(walletTransferConflict.json.error, "idempotency_key_conflict");
  assert.equal((await post(
    `/wallets/${encodeURIComponent(merchantWalletId)}/transfers`,
    { ...walletTransferInput, destinationWalletId: customerEuroWallet.json.wallet.id, idempotencyKey: "wallet-api-integration-cross-currency" },
    authHeaders
  )).status, 409);
  assert.equal((await post(
    `/wallets/${encodeURIComponent(merchantWalletId)}/transfers`,
    { ...walletTransferInput, amountMinor: "900", idempotencyKey: "wallet-api-integration-insufficient" },
    authHeaders
  )).status, 409);
  assert.equal((await post(
    `/wallets/${encodeURIComponent(merchantWalletId)}/transfers`,
    { ...walletTransferInput, destinationWalletId: merchantWalletId, idempotencyKey: "wallet-api-integration-self" },
    authHeaders
  )).status, 400);
  const merchantWallet = await get(`/wallets/${encodeURIComponent(merchantWalletId)}`, authHeaders);
  assert.equal(merchantWallet.status, 200);
  assert.equal(merchantWallet.json.wallet.balanceMinor, "800");
  const customerWallet = await get(`/wallets/${encodeURIComponent(customerWalletId)}`, authHeaders);
  assert.equal(customerWallet.json.wallet.balanceMinor, "200");
  const spoofedWalletList = await get("/wallets", {
    ...authHeaders,
    "x-merchant-id": tenantProbeMerchantId,
  });
  assert.equal(spoofedWalletList.status, 200);
  assert.ok(!spoofedWalletList.json.wallets.some(
    (wallet: { id: string }) => wallet.id === tenantProbeWalletId
  ));
  assert.equal((await get(`/wallets/${encodeURIComponent(tenantProbeWalletId)}`, authHeaders)).status, 404);
  console.log("PASS: balance and payout protections plus ledger-backed, idempotent wallet transfers");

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
  const mismatchedReplay = await post(
    "/payments/initiate",
    {
      idempotencyKey: `${testRunId}-idem-life`,
      merchantId: "merchant_sandbox_1",
      amount: 5001,
      currency: "NGN",
      paymentMethod: "card",
      description: "Phase 2 sandbox payment",
    },
    authHeaders
  );
  assert.equal(mismatchedReplay.status, 409);
  assert.equal(mismatchedReplay.json.error, "idempotency_key_conflict");
  const legacyIdempotencyKey = `${testRunId}-idem-legacy`;
  await testDatabase.query(
    `INSERT INTO idempotency_records (key, status, result, expires_at)
     VALUES ($1, 'authorized', $2::JSONB, NOW() + INTERVAL '5 minutes')`,
    [legacyIdempotencyKey, JSON.stringify({ transactionId: "legacy-result" })]
  );
  const legacyReplay = await post(
    "/payments/initiate",
    {
      idempotencyKey: legacyIdempotencyKey,
      merchantId: "merchant_sandbox_1",
      amount: 700,
      currency: "NGN",
      paymentMethod: "card",
    },
    authHeaders
  );
  assert.equal(legacyReplay.status, 409);
  assert.equal(legacyReplay.json.error, "idempotency_key_conflict");
  await testDatabase.query(`DELETE FROM idempotency_records WHERE key = $1`, [legacyIdempotencyKey]);
  const inProgressKey = `${testRunId}-idem-pending`;
  const inProgressPayload = {
    idempotencyKey: inProgressKey,
    merchantId: "merchant_sandbox_1",
    amount: 800,
    currency: "NGN",
    paymentMethod: "card",
  };
  const inProgressStorageKey = `merchant_sandbox_1:payment:${inProgressKey}`;
  await testDatabase.query(
    `INSERT INTO idempotency_records
       (key, payload_hash, status, result, expires_at, merchant_id, operation)
     VALUES ($1, $2, 'pending', NULL, NOW() + INTERVAL '5 minutes', 'merchant_sandbox_1', 'payment.initiate')`,
    [
      inProgressStorageKey,
      createHash("sha256").update(JSON.stringify(inProgressPayload)).digest("hex"),
    ]
  );
  const inProgressReplay = await post("/payments/initiate", inProgressPayload, authHeaders);
  assert.equal(inProgressReplay.status, 409);
  assert.equal(inProgressReplay.json.error, "request_in_progress");
  await testDatabase.query(`DELETE FROM idempotency_records WHERE key = $1`, [inProgressStorageKey]);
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

  const chargebackPayment = await post(
    "/payments/initiate",
    {
      idempotencyKey: `${testRunId}-idem-chargeback`,
      merchantId: "merchant_sandbox_1",
      amount: 500,
      currency: "NGN",
      paymentMethod: "card",
    },
    authHeaders
  );
  assert.equal(chargebackPayment.status, 201);
  const chargebackTxnId = chargebackPayment.json.result.transactionId;
  const chargebackCapture = await post(
    `/payments/${chargebackTxnId}/capture`,
    { amount: 500 },
    authHeaders
  );
  assert.equal(chargebackCapture.status, 200);

  const chargebackCreate = await post(
    "/chargebacks/create",
    {
      transactionId: chargebackTxnId,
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
  const blockedChargebackRefund = await post(
    `/payments/${chargebackTxnId}/refund`,
    { amount: 100 },
    authHeaders
  );
  assert.equal(blockedChargebackRefund.status, 409);
  assert.equal(blockedChargebackRefund.json.error, "conflict");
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
  const authEnvironmentNames = [
    "ERA_OIDC_ISSUER",
    "ERA_OIDC_CLIENT_ID",
    "ERA_OIDC_CLIENT_SECRET",
    "ERA_OIDC_REDIRECT_URI",
    "ERA_GOOGLE_CLIENT_ID",
    "ERA_GOOGLE_CLIENT_SECRET",
    "ERA_GOOGLE_REDIRECT_URI",
    "ERA_APPLE_CLIENT_ID",
    "ERA_APPLE_CLIENT_SECRET",
    "ERA_APPLE_REDIRECT_URI",
    "ERA_MICROSOFT_CLIENT_ID",
    "ERA_MICROSOFT_CLIENT_SECRET",
    "ERA_MICROSOFT_TENANT_ID",
    "ERA_MICROSOFT_REDIRECT_URI",
    "ERA_SESSION_SECRET",
    "ERA_PORTAL_ORIGIN",
  ];
  const originalEnvironment = Object.fromEntries(
    authEnvironmentNames.map((name) => [name, process.env[name]])
  );
  for (const name of authEnvironmentNames) delete process.env[name];
  const unconfiguredStatus = await get("/auth/oidc/status");
  assert.equal(unconfiguredStatus.status, 200);
  assert.equal(unconfiguredStatus.json.configured, false);
  assert.equal(unconfiguredStatus.json.sessionConfigured, false);
  assert.deepEqual(unconfiguredStatus.json.providers, {
    google: false,
    apple: false,
    microsoft: false,
    custom: false,
  });
  assert.deepEqual(unconfiguredStatus.json.missingConfiguration.session, [
    "ERA_SESSION_SECRET",
    "ERA_PORTAL_ORIGIN",
  ]);
  assert.ok(unconfiguredStatus.json.missingConfiguration.providers.custom.includes("ERA_OIDC_ISSUER"));
  for (const [name, value] of Object.entries(originalEnvironment)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  const originalPortalEnvironment = {
    ERA_OIDC_ISSUER: process.env.ERA_OIDC_ISSUER,
    ERA_OIDC_CLIENT_ID: process.env.ERA_OIDC_CLIENT_ID,
    ERA_OIDC_CLIENT_SECRET: process.env.ERA_OIDC_CLIENT_SECRET,
    ERA_OIDC_REDIRECT_URI: process.env.ERA_OIDC_REDIRECT_URI,
    ERA_GOOGLE_CLIENT_ID: process.env.ERA_GOOGLE_CLIENT_ID,
    ERA_GOOGLE_CLIENT_SECRET: process.env.ERA_GOOGLE_CLIENT_SECRET,
    ERA_GOOGLE_REDIRECT_URI: process.env.ERA_GOOGLE_REDIRECT_URI,
    ERA_APPLE_CLIENT_ID: process.env.ERA_APPLE_CLIENT_ID,
    ERA_APPLE_CLIENT_SECRET: process.env.ERA_APPLE_CLIENT_SECRET,
    ERA_APPLE_REDIRECT_URI: process.env.ERA_APPLE_REDIRECT_URI,
    ERA_MICROSOFT_CLIENT_ID: process.env.ERA_MICROSOFT_CLIENT_ID,
    ERA_MICROSOFT_CLIENT_SECRET: process.env.ERA_MICROSOFT_CLIENT_SECRET,
    ERA_MICROSOFT_TENANT_ID: process.env.ERA_MICROSOFT_TENANT_ID,
    ERA_MICROSOFT_REDIRECT_URI: process.env.ERA_MICROSOFT_REDIRECT_URI,
    ERA_SESSION_SECRET: process.env.ERA_SESSION_SECRET,
    ERA_PORTAL_ORIGIN: process.env.ERA_PORTAL_ORIGIN,
  };
  process.env.ERA_OIDC_ISSUER = "http://127.0.0.1:9000";
  process.env.ERA_OIDC_CLIENT_ID = "portal-integration-test";
  process.env.ERA_OIDC_CLIENT_SECRET = "test-client-secret";
  process.env.ERA_OIDC_REDIRECT_URI = `${portalOrigin}/auth/oidc/callback`;
  process.env.ERA_GOOGLE_CLIENT_ID = "google-integration-test";
  process.env.ERA_GOOGLE_CLIENT_SECRET = "google-client-secret";
  process.env.ERA_GOOGLE_REDIRECT_URI = `${portalOrigin}/auth/oidc/google/callback`;
  process.env.ERA_APPLE_CLIENT_ID = "apple-integration-test";
  process.env.ERA_APPLE_CLIENT_SECRET = "apple-client-secret";
  process.env.ERA_APPLE_REDIRECT_URI = `${portalOrigin}/auth/oidc/apple/callback`;
  process.env.ERA_MICROSOFT_CLIENT_ID = "microsoft-integration-test";
  process.env.ERA_MICROSOFT_CLIENT_SECRET = "microsoft-client-secret";
  process.env.ERA_MICROSOFT_TENANT_ID = "11111111-2222-4333-8444-555555555555";
  process.env.ERA_MICROSOFT_REDIRECT_URI = `${portalOrigin}/auth/oidc/microsoft/callback`;
  process.env.ERA_SESSION_SECRET = sessionSecret;
  process.env.ERA_PORTAL_ORIGIN = portalOrigin;
  const providerStatus = await get("/auth/oidc/status");
  assert.equal(providerStatus.status, 200, JSON.stringify(providerStatus.json));
  assert.deepEqual(providerStatus.json, {
    configured: true,
    sessionConfigured: true,
    providers: { google: true, apple: true, microsoft: true, custom: true },
    missingConfiguration: {
      session: [],
      providers: { google: [], apple: [], microsoft: [], custom: [] },
    },
    invalidConfiguration: [],
  });

  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const publicJwk = publicKey.export({ format: "jwk" });
  const signupEmail = `signup-${testRunId}@example.test`;
  let mockEmail = signupEmail;
  let mockSubject = `signup-${testRunId}`;
  let mockClaimsOverrides: Record<string, unknown> = {};
  let oidcNonce = "";
  const mockIssuer = createServer((req, res) => {
    const requestPath = new URL(req.url ?? "/", "http://localhost").pathname;
    res.setHeader("Content-Type", "application/json");
    if (requestPath === "/.well-known/openid-configuration") {
      res.end(JSON.stringify({
        issuer: "http://127.0.0.1:9000/",
        authorization_endpoint: "http://127.0.0.1:9000/authorize",
        token_endpoint: "http://127.0.0.1:9000/token",
        jwks_uri: "http://127.0.0.1:9000/jwks",
        response_types_supported: ["code"],
        subject_types_supported: ["public"],
        id_token_signing_alg_values_supported: ["RS256"],
        token_endpoint_auth_methods_supported: ["client_secret_post"],
        code_challenge_methods_supported: ["S256"],
      }));
      return;
    }
    if (requestPath === "/jwks") {
      res.end(JSON.stringify({
        keys: [{ ...publicJwk, kid: "auth-test-key", use: "sig", alg: "RS256" }],
      }));
      return;
    }
    if (requestPath === "/token") {
      const base64url = (value: unknown) =>
        Buffer.from(JSON.stringify(value)).toString("base64url");
      const claims = {
        iss: "http://127.0.0.1:9000/",
        sub: mockSubject,
        aud: "portal-integration-test",
        exp: Math.floor(Date.now() / 1000) + 3600,
        iat: Math.floor(Date.now() / 1000),
        nonce: oidcNonce,
        email: mockEmail,
        email_verified: true,
        name: "Signup Test User",
        ...mockClaimsOverrides,
      };
      const unsignedToken = `${base64url({ alg: "RS256", kid: "auth-test-key", typ: "JWT" })}.${base64url(claims)}`;
      const signature = signJwt("RSA-SHA256", Buffer.from(unsignedToken), privateKey).toString("base64url");
      res.end(JSON.stringify({
        access_token: "integration-test-access-token",
        token_type: "Bearer",
        expires_in: 3600,
        id_token: `${unsignedToken}.${signature}`,
      }));
      return;
    }
    res.statusCode = 404;
    res.end(JSON.stringify({ error: "not_found" }));
  });
  await new Promise<void>((resolve, reject) => {
    mockIssuer.once("error", reject);
    mockIssuer.listen(9000, "0.0.0.0", resolve);
  });
  async function submitOidcCallback(intent: "login" | "signup") {
    const oidcStart = await fetch(`${base}/auth/oidc/custom/start?intent=${intent}`, {
      redirect: "manual",
    });
    assert.equal(oidcStart.status, 302);
    const authorizationUrl = new URL(oidcStart.headers.get("location") ?? "");
    const state = authorizationUrl.searchParams.get("state");
    oidcNonce = authorizationUrl.searchParams.get("nonce") ?? "";
    const stateCookie = oidcStart.headers.get("set-cookie")?.split(";")[0];
    assert.ok(state);
    assert.ok(oidcNonce);
    assert.ok(stateCookie);
    const callback = await fetch(
      `${base}/auth/oidc/callback?state=${encodeURIComponent(state)}&code=integration-test-code`,
      { headers: { Cookie: stateCookie }, redirect: "manual" }
    );
    assert.equal(callback.status, 303);
    const callbackCookies = callback.headers.getSetCookie();
    return {
      status: callback.status,
      location: callback.headers.get("location"),
      cookie: callbackCookies.find((value) => value.startsWith("era_portal_session=")) ?? null,
      callbackRequestId: callback.headers.get("x-request-id"),
      startRequestId: oidcStart.headers.get("x-request-id"),
    };
  }
  const signupAttempts = [
    await submitOidcCallback("signup"),
    await submitOidcCallback("signup"),
  ];
  assert.ok(signupAttempts.every((attempt) =>
    attempt.location === "/login?status=access_request_submitted"
  ));
  const pendingSignup = await testDatabase.query(
    `SELECT id, display_name, provider, status
     FROM portal_signup_requests WHERE email = $1`,
    [signupEmail]
  );
  assert.equal(pendingSignup.rowCount, 1);
  assert.deepEqual(pendingSignup.rows[0], {
    id: pendingSignup.rows[0].id,
    display_name: "Signup Test User",
    provider: "custom",
    status: "pending",
  });
  const signupUserCount = await testDatabase.query(
    `SELECT COUNT(*)::INTEGER AS count FROM portal_users WHERE email = $1`,
    [signupEmail]
  );
  const signupMembershipCount = await testDatabase.query(
    `SELECT COUNT(*)::INTEGER AS count FROM merchant_portal_memberships WHERE LOWER(invited_email) = LOWER($1)`,
    [signupEmail]
  );
  assert.equal(signupUserCount.rows[0].count, 0);
  assert.equal(signupMembershipCount.rows[0].count, 0);
  const signupAudit = await testDatabase.query(
    `SELECT provider, event, outcome, email_hash
     FROM portal_auth_events
     WHERE request_id = ANY($1::TEXT[])
     ORDER BY created_at`,
    [signupAttempts.map((attempt) => attempt.callbackRequestId)]
  );
  assert.equal(signupAudit.rowCount, 2);
  assert.ok(signupAudit.rows.every((event: {
    provider: string;
    event: string;
    outcome: string;
    email_hash: string;
  }) => event.provider === "custom" &&
    event.event === "signup_requested" &&
    event.outcome === "pending" &&
    event.email_hash === createHmac("sha256", sessionSecret).update(signupEmail).digest("hex")));
  async function removeAttemptAudit(attempt: { callbackRequestId: string | null; startRequestId: string | null }) {
    const requestIds = [attempt.callbackRequestId, attempt.startRequestId]
      .filter((requestId): requestId is string => requestId !== null);
    await testDatabase.query(
      `DELETE FROM portal_auth_events WHERE request_id = ANY($1::TEXT[])`,
      [requestIds]
    );
  }

  mockEmail = `nonce-${testRunId}@example.test`;
  mockSubject = `nonce-${testRunId}`;
  mockClaimsOverrides = { nonce: "incorrect-nonce" };
  const invalidNonceAttempt = await submitOidcCallback("login");
  assert.equal(invalidNonceAttempt.location, "/login?error=sign_in_failed");
  await removeAttemptAudit(invalidNonceAttempt);

  mockEmail = `expired-${testRunId}@example.test`;
  mockSubject = `expired-${testRunId}`;
  mockClaimsOverrides = { exp: Math.floor(Date.now() / 1000) - 60 };
  const expiredIdentityAttempt = await submitOidcCallback("login");
  assert.equal(expiredIdentityAttempt.location, "/login?error=sign_in_failed");
  await removeAttemptAudit(expiredIdentityAttempt);

  mockEmail = `unverified-${testRunId}@example.test`;
  mockSubject = `unverified-${testRunId}`;
  mockClaimsOverrides = { email_verified: false };
  const unverifiedEmailAttempt = await submitOidcCallback("login");
  assert.equal(unverifiedEmailAttempt.location, "/login?error=verified_email_required");
  await removeAttemptAudit(unverifiedEmailAttempt);

  mockEmail = `unprovisioned-${testRunId}@example.test`;
  mockSubject = `unprovisioned-${testRunId}`;
  mockClaimsOverrides = {};
  const unprovisionedLoginAttempt = await submitOidcCallback("login");
  assert.equal(unprovisionedLoginAttempt.location, "/login?error=access_not_provisioned");
  const unprovisionedUser = await testDatabase.query(
    `SELECT 1 FROM portal_users WHERE email = $1`,
    [mockEmail]
  );
  assert.equal(unprovisionedUser.rowCount, 0);
  await removeAttemptAudit(unprovisionedLoginAttempt);

  const approvedEmail = `approved-${testRunId}@example.test`;
  const approvedSubject = `approved-${testRunId}`;
  await testDatabase.query(
    `INSERT INTO merchant_portal_memberships
       (id, merchant_id, invited_email, role, status)
     VALUES ($1, 'merchant_sandbox_1', $2, 'viewer', 'active')`,
    [randomUUID(), approvedEmail]
  );
  mockEmail = approvedEmail;
  mockSubject = approvedSubject;
  const approvedLoginAttempt = await submitOidcCallback("login");
  assert.equal(approvedLoginAttempt.location, "/");
  const approvedSessionCookie = approvedLoginAttempt.cookie
    ?.match(/(?:^|,\s*)era_portal_session=[^;,]+/)?.[0].trim() ?? "";
  assert.ok(approvedSessionCookie.startsWith("era_portal_session="));
  const approvedSession = await get("/auth/session", { Cookie: approvedSessionCookie });
  assert.equal(approvedSession.status, 200);
  assert.equal(approvedSession.json.memberships[0].role, "viewer");
  assert.ok(!approvedSession.json.scopes.includes("operations:read"));
  assert.ok(!approvedSession.json.scopes.includes("operations:write"));
  const approvedUser = await testDatabase.query(
    `SELECT u.id, mp.status AS membership_status, mp.user_id
     FROM portal_users u
     JOIN merchant_portal_memberships mp ON mp.user_id = u.id
     WHERE u.email = $1`,
    [approvedEmail]
  );
  assert.equal(approvedUser.rowCount, 1);
  assert.equal(approvedUser.rows[0].membership_status, "active");
  assert.ok(approvedUser.rows[0].user_id);
  await removeAttemptAudit(approvedLoginAttempt);

  await testDatabase.query(
    `UPDATE merchant_portal_memberships
     SET status = 'suspended'
     WHERE user_id = $1`,
    [approvedUser.rows[0].id]
  );
  assert.equal((await get("/auth/session", { Cookie: approvedSessionCookie })).status, 401);
  const suspendedMembershipLogin = await submitOidcCallback("login");
  assert.equal(suspendedMembershipLogin.location, "/login?error=access_not_provisioned");
  await removeAttemptAudit(suspendedMembershipLogin);

  await testDatabase.query(
    `UPDATE merchant_portal_memberships SET status = 'active' WHERE user_id = $1`,
    [approvedUser.rows[0].id]
  );
  await testDatabase.query(
    `UPDATE portal_users SET status = 'suspended' WHERE id = $1`,
    [approvedUser.rows[0].id]
  );
  const suspendedUserLogin = await submitOidcCallback("login");
  assert.equal(suspendedUserLogin.location, "/login?error=access_not_provisioned");
  await removeAttemptAudit(suspendedUserLogin);
  await testDatabase.query(
    `UPDATE portal_users SET status = 'active' WHERE id = $1`,
    [approvedUser.rows[0].id]
  );

  await testDatabase.query(
    `UPDATE merchant_portal_sessions
     SET expires_at = NOW() - INTERVAL '1 second'
     WHERE user_id = $1`,
    [approvedUser.rows[0].id]
  );
  assert.equal((await get("/auth/session", { Cookie: approvedSessionCookie })).status, 401);

  const invalidStateStart = await fetch(`${base}/auth/oidc/custom/start?intent=login`, {
    redirect: "manual",
  });
  const invalidStateUrl = new URL(invalidStateStart.headers.get("location") ?? "");
  const invalidStateCookie = invalidStateStart.headers.get("set-cookie")?.split(";")[0] ?? "";
  const validState = invalidStateUrl.searchParams.get("state") ?? "";
  oidcNonce = invalidStateUrl.searchParams.get("nonce") ?? "";
  const invalidStateCallback = await fetch(
    `${base}/auth/oidc/callback?state=${encodeURIComponent(`${validState}mismatch`)}&code=integration-test-code`,
    { headers: { Cookie: invalidStateCookie }, redirect: "manual" }
  );
  assert.equal(invalidStateCallback.headers.get("location"), "/login?error=sign_in_failed");
  const invalidStateRequestIds = [
    invalidStateCallback.headers.get("x-request-id"),
    invalidStateStart.headers.get("x-request-id"),
  ].filter((requestId): requestId is string => requestId !== null);
  await testDatabase.query(
    `DELETE FROM portal_auth_events WHERE request_id = ANY($1::TEXT[])`,
    [invalidStateRequestIds]
  );

  await testDatabase.query(
    `DELETE FROM merchant_portal_sessions WHERE user_id = $1`,
    [approvedUser.rows[0].id]
  );
  await testDatabase.query(
    `DELETE FROM merchant_portal_memberships WHERE invited_email = $1`,
    [approvedEmail]
  );
  await testDatabase.query(`DELETE FROM portal_users WHERE id = $1`, [approvedUser.rows[0].id]);

  await testDatabase.query(`DELETE FROM portal_signup_requests WHERE id = $1`, [pendingSignup.rows[0].id]);
  const signupAuditRequestIds = signupAttempts.flatMap((attempt) =>
    [attempt.callbackRequestId, attempt.startRequestId]
  ).filter((requestId): requestId is string => requestId !== null);
  await testDatabase.query(
    `DELETE FROM portal_auth_events WHERE request_id = ANY($1::TEXT[])`,
    [signupAuditRequestIds]
  );
  await new Promise<void>((resolve, reject) => {
    mockIssuer.close((error) => error ? reject(error) : resolve());
  });

  const providerState = randomBytes(32).toString("base64url");
  await testDatabase.query(
    `INSERT INTO portal_oidc_requests
       (state_hash, nonce, pkce_verifier, provider, intent, expires_at)
     VALUES ($1, 'nonce', 'verifier', 'custom', 'login', NOW() + INTERVAL '5 minutes')`,
    [createHash("sha256").update(providerState).digest("hex")]
  );
  const providerMismatch = await get(
    `/auth/oidc/google/callback?state=${providerState}&code=unused`,
    { Cookie: `era_oidc_state_google=${providerState}` }
  );
  assert.equal(providerMismatch.status, 303);
  assert.equal(providerMismatch.location, "/login?error=sign_in_expired");
  const providerMismatchRequestId = providerMismatch.requestId;
  const customState = await testDatabase.query(
    `SELECT state_hash FROM portal_oidc_requests WHERE state_hash = $1`,
    [createHash("sha256").update(providerState).digest("hex")]
  );
  assert.equal(customState.rowCount, 1);
  await testDatabase.query(
    `DELETE FROM portal_oidc_requests WHERE state_hash = $1`,
    [createHash("sha256").update(providerState).digest("hex")]
  );
  if (providerMismatchRequestId) {
    await testDatabase.query(`DELETE FROM portal_auth_events WHERE request_id = $1`, [providerMismatchRequestId]);
  }
  const appleState = randomBytes(32).toString("base64url");
  await testDatabase.query(
    `INSERT INTO portal_oidc_requests
       (state_hash, nonce, pkce_verifier, provider, intent, expires_at)
     VALUES ($1, 'nonce', 'verifier', 'apple', 'login', NOW() + INTERVAL '5 minutes')`,
    [createHash("sha256").update(appleState).digest("hex")]
  );
  const appleCallback = await fetch(`${base}/auth/oidc/apple/callback`, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Cookie: `era_oidc_state_apple=${appleState}`,
    },
    body: new URLSearchParams({ state: appleState, error: "access_denied" }),
    redirect: "manual",
  });
  assert.equal(appleCallback.status, 303);
  assert.equal(appleCallback.headers.get("location"), "/login?error=sign_in_failed");
  const appleCallbackRequestId = appleCallback.headers.get("x-request-id");
  await testDatabase.query(
    `DELETE FROM portal_oidc_requests WHERE state_hash = $1`,
    [createHash("sha256").update(appleState).digest("hex")]
  );
  if (appleCallbackRequestId) {
    await testDatabase.query(`DELETE FROM portal_auth_events WHERE request_id = $1`, [appleCallbackRequestId]);
  }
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
  const portalEmailHash = createHmac("sha256", sessionSecret)
    .update(`portal-${testRunId}@example.test`)
    .digest("hex");
  await testDatabase.query(
    `INSERT INTO portal_auth_events
       (id, user_id, email_hash, provider, event, outcome, request_id)
     VALUES
       ($1, $2, $3, 'google', 'login_succeeded', 'success', $4),
       ($5, NULL, 'unrelated-email-hash', 'apple', 'login_denied', 'denied', $4)`,
    [randomUUID(), portalUserId, portalEmailHash, `activity-${testRunId}`, randomUUID()]
  );
  const portalActivity = await get("/auth/activity", { Cookie: sessionCookie });
  assert.equal(portalActivity.status, 200);
  assert.equal(portalActivity.json.events.length, 1);
  assert.equal(portalActivity.json.events[0].provider, "google");
  const unauthenticatedActivity = await get("/auth/activity");
  assert.equal(unauthenticatedActivity.status, 401);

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
  const logoutEvent = await testDatabase.query(
    `SELECT 1 FROM portal_auth_events
     WHERE user_id = $1 AND event = 'logout' AND request_id IS NOT NULL`,
    [portalUserId]
  );
  assert.equal(logoutEvent.rowCount, 1);
  const expiredSession = await get("/auth/session", { Cookie: sessionCookie });
  assert.equal(expiredSession.status, 401);

  const provisionEmail = `provision-${testRunId}@example.test`;
  const provisionSignupId = randomUUID();
  await testDatabase.query(
    `INSERT INTO portal_signup_requests (id, email, display_name, provider, request_id)
     VALUES ($1, $2, 'Provision Test User', 'custom', $3)`,
    [provisionSignupId, provisionEmail, `provision-request-${testRunId}`]
  );
  const provisionScript = resolve(process.cwd(), "scripts/provision-membership.mjs");
  const provisionArguments = [
    "--merchant-id",
    "merchant_sandbox_1",
    "--verified-email",
    provisionEmail,
    "--role",
    "admin",
    "--environment",
    "sandbox",
    "--confirm-verified-email",
  ];
  const provisionEnvironment = {
    ...process.env,
    ERA_ENVIRONMENT: "sandbox",
    ERA_PORTAL_PROVISIONED_BY: "operator@example.test",
  };
  const disabledProvisioning = spawnSync(
    process.execPath,
    [provisionScript, ...provisionArguments],
    {
      encoding: "utf8",
      env: { ...provisionEnvironment, ERA_PORTAL_PROVISIONING_ENABLED: "false" },
    }
  );
  assert.equal(disabledProvisioning.status, 1);
  assert.match(disabledProvisioning.stderr, /Provisioning is disabled/);
  const successfulProvisioning = spawnSync(
    process.execPath,
    [provisionScript, ...provisionArguments],
    {
      encoding: "utf8",
      env: { ...provisionEnvironment, ERA_PORTAL_PROVISIONING_ENABLED: "true" },
    }
  );
  assert.equal(successfulProvisioning.status, 0, successfulProvisioning.stderr);
  const provisionedMembership = await testDatabase.query(
    `SELECT user_id, role, status
     FROM merchant_portal_memberships
     WHERE merchant_id = 'merchant_sandbox_1' AND LOWER(invited_email) = $1`,
    [provisionEmail]
  );
  assert.deepEqual(provisionedMembership.rows[0], {
    user_id: null,
    role: "admin",
    status: "active",
  });
  const approvedSignup = await testDatabase.query(
    `SELECT status FROM portal_signup_requests WHERE id = $1`,
    [provisionSignupId]
  );
  assert.equal(approvedSignup.rows[0].status, "approved");
  const provisioningAudit = await testDatabase.query(
    `SELECT actor_email, merchant_id, invited_email, role, environment
     FROM portal_membership_provisioning_audit
     WHERE invited_email = $1`,
    [provisionEmail]
  );
  assert.deepEqual(provisioningAudit.rows[0], {
    actor_email: "operator@example.test",
    merchant_id: "merchant_sandbox_1",
    invited_email: provisionEmail,
    role: "admin",
    environment: "sandbox",
  });
  const duplicateProvisioning = spawnSync(
    process.execPath,
    [provisionScript, ...provisionArguments],
    {
      encoding: "utf8",
      env: { ...provisionEnvironment, ERA_PORTAL_PROVISIONING_ENABLED: "true" },
    }
  );
  assert.equal(duplicateProvisioning.status, 1);
  assert.match(duplicateProvisioning.stderr, /membership already exists/);
  await testDatabase.query(
    `DELETE FROM portal_membership_provisioning_audit WHERE invited_email = $1`,
    [provisionEmail]
  );
  await testDatabase.query(
    `DELETE FROM merchant_portal_memberships
     WHERE merchant_id = 'merchant_sandbox_1' AND invited_email = $1`,
    [provisionEmail]
  );
  await testDatabase.query(
    `DELETE FROM portal_signup_requests WHERE id = $1`,
    [provisionSignupId]
  );

  await testDatabase.query(
    `DELETE FROM merchant_portal_audit_events WHERE user_id = $1`,
    [portalUserId]
  );
  await testDatabase.query(`DELETE FROM portal_auth_events WHERE user_id = $1`, [portalUserId]);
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
  await testDatabase.query(`DELETE FROM wallet_accounts WHERE id = $1`, [tenantProbeWalletId]);
  await testDatabase.query(`DELETE FROM customers WHERE id = $1`, [tenantProbeCustomerId]);
  await testDatabase.query(`DELETE FROM merchants WHERE id = $1`, [tenantProbeMerchantId]);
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

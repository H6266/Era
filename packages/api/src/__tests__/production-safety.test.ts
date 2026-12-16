import assert from "node:assert";
import { createHash, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { Pool } from "pg";
import { app, close } from "../index.js";

async function main() {
  const database = new Pool({
    connectionString: process.env.DATABASE_URL ?? "postgres://era:era@localhost:5432/era",
  });
  const merchantId = `production_safety_${randomUUID()}`;
  const apiKey = `era_live_${randomUUID()}`;
  const apiKeyId = randomUUID();

  await database.query(
    `INSERT INTO merchants (id, name, status) VALUES ($1, $2, 'active')`,
    [merchantId, "Production safety integration test"]
  );
  await database.query(
    `INSERT INTO api_keys (id, merchant_id, key_hash, key_prefix, name, scopes, status)
     VALUES ($1, $2, $3, $4, $5, $6, 'active')`,
    [
      apiKeyId,
      merchantId,
      createHash("sha256").update(apiKey).digest("hex"),
      apiKey.slice(0, 12),
      "Production safety integration test",
      ["payments:write"],
    ]
  );

  const server = createServer(app);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, resolve);
  });
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const base = `http://localhost:${address.port}`;

  try {
    const body = {
      idempotencyKey: randomUUID(),
      merchantId,
      amount: 1000,
      currency: "GHS",
      paymentMethod: "card",
    };
    const sandboxAuth = await fetch(`${base}/payments/initiate`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": process.env.ERA_BOOTSTRAP_API_KEY ?? "sk_test_fallback_only",
      },
      body: JSON.stringify(body),
    });
    assert.equal(sandboxAuth.status, 401);
    await sandboxAuth.arrayBuffer();

    const unavailableMethod = await fetch(`${base}/payments/initiate`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": apiKey,
      },
      body: JSON.stringify({ ...body, idempotencyKey: randomUUID(), paymentMethod: "bank_transfer" }),
    });
    assert.equal(unavailableMethod.status, 503);
    assert.equal((await unavailableMethod.json()).error, "payment_method_unavailable");

    console.log("PASS: production rejects sandbox auth and simulated payment methods");
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await database.query(`DELETE FROM merchants WHERE id = $1`, [merchantId]);
    await database.end();
    await close();
  }
  process.exit(0);
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});

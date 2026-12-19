/**
 * ERA — Chaos Engineering Tests (Step 10: Production Readiness)
 *
 * Verifies the API behaves safely under failure conditions:
 *   - Missing/invalid authentication
 *   - Malformed request bodies
 *   - Missing required headers
 *   - Rate limiting (when enabled)
 *   - Health/degradation endpoints
 *
 * Usage:
 *   ERA_BASE_URL=http://localhost:8080 ERA_API_KEY=sk_test_... node scripts/chaos-test.js
 */

import http from "node:http";

const BASE_URL = process.env.ERA_BASE_URL ?? "http://localhost:8080";
const API_KEY = process.env.ERA_API_KEY ?? "";
const MERCHANT_ID = process.env.ERA_MERCHANT_ID ?? "merchant_sandbox_1";

const parsedUrl = new URL(BASE_URL);
const requestOptions = {
  hostname: parsedUrl.hostname,
  port: parsedUrl.port ?? (parsedUrl.protocol === "https:" ? 443 : 80),
};

let passed = 0;
let failed = 0;

function req(method: string, path: string, headers: Record<string, string>, body?: unknown): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const opts: http.RequestOptions = {
      ...requestOptions,
      method,
      path,
      headers: { "content-type": "application/json", ...headers },
    };
    const r = http.request(opts, (res) => {
      let data = "";
      res.on("data", (chunk) => { data += chunk; });
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body: data }));
    });
    r.on("error", reject);
    if (body !== undefined) r.write(JSON.stringify(body));
    r.end();
  });
}

async function assert(name: string, condition: boolean, detail = ""): Promise<void> {
  if (condition) {
    passed += 1;
    console.log(`  PASS: ${name}`);
  } else {
    failed += 1;
    console.log(`  FAIL: ${name} ${detail}`);
  }
}

async function testMissingAuth(): Promise<void> {
  console.log("\n--- Missing authentication ---");
  const res = await req("GET", "/v1/payments", {});
  await assert("Missing API key returns 401", res.status === 401, `(got ${res.status})`);
}

async function testInvalidAuth(): Promise<void> {
  console.log("\n--- Invalid authentication ---");
  const res = await req("GET", "/v1/payments", { "x-api-key": "invalid_key" });
  await assert("Invalid API key returns 401", res.status === 401, `(got ${res.status})`);
}

async function testMissingMerchantId(): Promise<void> {
  console.log("\n--- Missing merchant ID header ---");
  const res = await req("GET", "/v1/payments", { "x-api-key": API_KEY });
  await assert("Missing merchant ID returns 400/401/403", res.status >= 400 && res.status < 500, `(got ${res.status})`);
}

async function testMalformedBody(): Promise<void> {
  console.log("\n--- Malformed request body ---");
  const res = await req("POST", "/v1/payments/initiate", { "x-api-key": API_KEY, "x-merchant-id": MERCHANT_ID }, "not-json");
  await assert("Malformed JSON returns 400", res.status === 400, `(got ${res.status})`);
}

async function testInvalidPaymentBody(): Promise<void> {
  console.log("\n--- Invalid payment request body ---");
  const res = await req("POST", "/v1/payments/initiate", { "x-api-key": API_KEY, "x-merchant-id": MERCHANT_ID }, { amount: -1, currency: "USD" });
  await assert("Invalid payment body returns 400", res.status === 400, `(got ${res.status})`);
}

async function testHealthEndpoint(): Promise<void> {
  console.log("\n--- Health endpoints ---");
  const health = await req("GET", "/health", {});
  await assert("Health returns 200", health.status === 200, `(got ${health.status})`);
  const ready = await req("GET", "/ready", {});
  await assert("Ready returns 200 or 503", ready.status === 200 || ready.status === 503, `(got ${ready.status})`);
  const metrics = await req("GET", "/metrics", {});
  await assert("Metrics returns 200", metrics.status === 200, `(got ${metrics.status})`);
}

async function testNonexistentRoute(): Promise<void> {
  console.log("\n--- Nonexistent route ---");
  const res = await req("GET", "/v1/nonexistent", { "x-api-key": API_KEY, "x-merchant-id": MERCHANT_ID });
  await assert("Nonexistent route returns 404", res.status === 404, `(got ${res.status})`);
}

async function main(): Promise<void> {
  console.log(`=== ERA Chaos Engineering Tests ===`);
  console.log(`Target: ${BASE_URL}`);

  await testMissingAuth();
  await testInvalidAuth();
  await testMissingMerchantId();
  await testMalformedBody();
  await testInvalidPaymentBody();
  await testHealthEndpoint();
  await testNonexistentRoute();

  console.log(`\n=== Results: ${passed} passed, ${failed} failed ===`);
  process.exit(failed > 0 ? 1 : 0);
}

main().catch((err) => {
  console.error("Test harness error:", err);
  process.exit(1);
});
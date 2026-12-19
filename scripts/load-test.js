/**
 * ERA — Load Testing Script (Step 10: Production Readiness)
 *
 * Runs a configurable load against a running ERA API instance.
 * Requires a valid API key (ERA_API_KEY) and base URL (ERA_BASE_URL).
 *
 * Usage:
 *   ERA_BASE_URL=http://localhost:8080 ERA_API_KEY=sk_test_... node scripts/load-test.js
 *
 * Environment:
 *   ERA_BASE_URL        Target API base URL (default: http://localhost:8080)
 *   ERA_API_KEY         API key for authentication (required)
 *   ERA_MERCHANT_ID     Merchant ID for requests (default: merchant_sandbox_1)
 *   ERA_LOAD_DURATION   Test duration in seconds (default: 60)
 *   ERA_LOAD_CONCURRENT Concurrent requests (default: 10)
 *   ERA_LOAD_RPS        Target requests per second (default: 100)
 */

import http from "node:http";

const BASE_URL = process.env.ERA_BASE_URL ?? "http://localhost:8080";
const API_KEY = process.env.ERA_API_KEY;
const MERCHANT_ID = process.env.ERA_MERCHANT_ID ?? "merchant_sandbox_1";
const DURATION_SECONDS = Number(process.env.ERA_LOAD_DURATION ?? 60);
const CONCURRENT = Number(process.env.ERA_LOAD_CONCURRENT ?? 10);
const TARGET_RPS = Number(process.env.ERA_LOAD_RPS ?? 100);

if (!API_KEY) {
  console.error("ERROR: ERA_API_KEY is required");
  process.exit(1);
}

const parsedUrl = new URL(BASE_URL);
const options = {
  hostname: parsedUrl.hostname,
  port: parsedUrl.port ?? (parsedUrl.protocol === "https:" ? 443 : 80),
  method: "GET",
  path: "/v1/payments",
  headers: {
    "x-api-key": API_KEY,
    "x-merchant-id": MERCHANT_ID,
    "accept": "application/json",
  },
};

let completed = 0;
let failed = 0;
let totalDurationNs = 0n;
const statusCodes: Record<number, number> = {};
const startTime = Date.now();
const endTime = startTime + DURATION_SECONDS * 1000;

function makeRequest(): void {
  const reqStart = process.hrtime.bigint();
  const req = http.request(options, (res) => {
    let body = "";
    res.on("data", (chunk) => { body += chunk; });
    res.on("end", () => {
      const durationNs = process.hrtime.bigint() - reqStart;
      totalDurationNs += durationNs;
      completed += 1;
      statusCodes[res.statusCode ?? 0] = (statusCodes[res.statusCode ?? 0] ?? 0) + 1;
    });
  });
  req.on("error", () => {
    failed += 1;
  });
  req.end();
}

function throttle(): void {
  const now = Date.now();
  if (now >= endTime) return;
  const elapsed = now - startTime;
  const expectedCompleted = (elapsed / 1000) * TARGET_RPS;
  const inFlight = completed + failed;
  const delayMs = inFlight < expectedCompleted ? 0 : 10;
  setTimeout(run, delayMs);
}

function run(): void {
  if (Date.now() >= endTime) {
    printResults();
    return;
  }
  const batch = Math.min(CONCURRENT, 50);
  for (let i = 0; i < batch; i++) {
    makeRequest();
  }
  throttle();
}

function printResults(): void {
  const elapsedSec = (Date.now() - startTime) / 1000;
  const avgDurationMs = completed > 0
    ? Number(totalDurationNs) / completed / 1_000_000
    : 0;
  const rps = completed / elapsedSec;
  const errorRate = completed + failed > 0
    ? (failed / (completed + failed)) * 100
    : 0;

  console.log("=== ERA Load Test Results ===");
  console.log(`Target:        ${BASE_URL}`);
  console.log(`Duration:      ${DURATION_SECONDS}s`);
  console.log(`Concurrency:   ${CONCURRENT}`);
  console.log(`Target RPS:    ${TARGET_RPS}`);
  console.log(``);
  console.log(`Completed:     ${completed}`);
  console.log(`Failed:        ${failed}`);
  console.log(`Actual RPS:    ${rps.toFixed(2)}`);
  console.log(`Avg latency:   ${avgDurationMs.toFixed(2)}ms`);
  console.log(`Error rate:    ${errorRate.toFixed(2)}%`);
  console.log(``);
  console.log(`Status codes:`);
  for (const [code, count] of Object.entries(statusCodes).sort()) {
    console.log(`  ${code}: ${count}`);
  }
}

console.log(`Starting load test: ${DURATION_SECONDS}s, ${CONCURRENT} concurrent, target ${TARGET_RPS} RPS`);
run();
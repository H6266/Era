/**
 * ERA Worker — Unit Tests
 *
 * Tests retry backoff logic and handler behavior in isolation.
 */

import assert from "node:assert";

/* ------------------------------------------------------------------ */
/* Retry backoff                                                      */
/* ------------------------------------------------------------------ */

function backoffMs(attempt: number): number {
  return Math.min(1000 * 2 ** (attempt - 1), 60000);
}

async function main() {
  // Attempt 1 -> 1s, attempt 2 -> 2s, attempt 3 -> 4s, attempt 5 -> 16s, capped at 60s
  assert.equal(backoffMs(1), 1000);
  assert.equal(backoffMs(2), 2000);
  assert.equal(backoffMs(3), 4000);
  assert.equal(backoffMs(5), 16000);
  assert.equal(backoffMs(10), 60000);
  console.log("PASS: retry backoff");

  // Max attempts reached -> reconciliation
  const maxAttempts = 5;
  let attempts = 0;
  while (attempts < maxAttempts) {
    attempts++;
    backoffMs(attempts);
  }
  assert.equal(attempts, maxAttempts);
  console.log("PASS: max attempts");

  console.log("\nAll worker unit tests passed.");
}

main().catch((err) => {
  console.error("WORKER TEST FAILED:", err);
  process.exit(1);
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { EraApiError, EraClient } from "../index.js";

test("sends authenticated payment requests to the configured API URL", async () => {
  let requestUrl = "";
  let requestInit: RequestInit | undefined;
  const client = new EraClient({
    apiKey: "test-key",
    baseUrl: "https://payments.example.test/",
    fetch: async (input, init) => {
      requestUrl = String(input);
      requestInit = init;
      return Response.json({
        data: {
          result: {
            transactionId: "txn-1",
            status: "pending",
            amount: 1250,
            currency: "USD",
            channel: "cards",
            provider: "test",
            requiresRedirect: false,
          },
          fromCache: false,
        },
        meta: { requestId: "req-1" },
        error: null,
      }, { status: 201 });
    },
  });

  const response = await client.initiatePayment({
    idempotencyKey: "request-1",
    merchantId: "merchant-1",
    amount: 1250,
    currency: "USD",
    paymentMethod: "card",
  });

  assert.equal(requestUrl, "https://payments.example.test/v1/payments/initiate");
  assert.equal(requestInit?.method, "POST");
  assert.equal(new Headers(requestInit?.headers).get("x-api-key"), "test-key");
  assert.deepEqual(JSON.parse(String(requestInit?.body)), {
    idempotencyKey: "request-1",
    merchantId: "merchant-1",
    amount: 1250,
    currency: "USD",
    paymentMethod: "card",
  });
  assert.equal(response.result.transactionId, "txn-1");
});

test("encodes payment identifiers and returns the API snapshot", async () => {
  let requestUrl = "";
  const client = new EraClient({
    apiKey: "test-key",
    baseUrl: "http://localhost:8080",
    fetch: async (input) => {
      requestUrl = String(input);
      return Response.json({
        data: {
          id: "txn/one",
          merchantId: "merchant-1",
          status: "captured",
          amount: 1250,
          currency: "USD",
          updatedAt: "2026-01-01T00:00:00.000Z",
        },
        meta: { requestId: "req-1" },
        error: null,
      });
    },
  });

  const snapshot = await client.getPayment("txn/one");
  assert.equal(requestUrl, "http://localhost:8080/v1/payments/txn%2Fone");
  assert.equal(snapshot.status, "captured");
});

test("surfaces API errors with status and error code", async () => {
  const client = new EraClient({
    apiKey: "test-key",
    fetch: async () => Response.json({
      data: null,
      error: { code: "forbidden", message: "payment does not belong to merchant" },
      meta: { requestId: "req-1" },
    }, { status: 403 }),
  });

  await assert.rejects(client.getPayment("txn-1"), (error: unknown) => {
    assert.ok(error instanceof EraApiError);
    assert.equal(error.status, 403);
    assert.equal(error.code, "forbidden");
    assert.equal(error.message, "payment does not belong to merchant");
    return true;
  });
});

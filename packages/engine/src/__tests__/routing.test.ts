import assert from "node:assert";
import {
  NoProviderAvailableError,
  ProviderRouter,
  type ChannelAdapter,
  type PaymentRequest,
} from "../index.js";

function adapter(channel: ChannelAdapter["channel"], provider: string): ChannelAdapter {
  const result = {
    transactionId: "txn-routing-test",
    status: "authorized" as const,
    amount: 100,
    currency: "USD" as const,
    channel,
    provider,
    requiresRedirect: false,
  };
  return {
    channel,
    provider,
    initiate: async () => result,
    verify: async () => result,
    capture: async () => result,
    refund: async () => result,
    handleWebhook: async () => result,
  };
}

const request: PaymentRequest = {
  idempotencyKey: "routing-test",
  merchantId: "merchant-test",
  amount: 100,
  currency: "USD",
  paymentMethod: "card",
};

async function main(): Promise<void> {
  const preferred = adapter("cards", "preferred");
  const fallback = adapter("cards", "fallback");
  const router = new ProviderRouter([
    { adapter: fallback, paymentMethods: ["card"], currencies: ["USD"], priority: 20 },
    { adapter: preferred, paymentMethods: ["card"], currencies: ["USD"], priority: 10 },
  ], { failureThreshold: 2, cooldownMs: 100, now: () => 1_000 });

  assert.equal((await router.selectChannel(request)).provider, "preferred");
  router.recordResult("cards", "preferred", false, 100);
  router.recordResult("cards", "preferred", false, 200);
  assert.equal((await router.selectChannel(request)).provider, "fallback");
  assert.equal(router.getProviderHealth()[0].circuitState, "open");

  const currencyLimited = new ProviderRouter([
    { adapter: preferred, paymentMethods: ["card"], currencies: ["GHS"] },
  ]);
  await assert.rejects(
    currencyLimited.selectChannel(request),
    (error: unknown) => error instanceof NoProviderAvailableError && error.reason === "unsupported"
  );

  let now = 1_000;
  const halfOpenRouter = new ProviderRouter([
    { adapter: preferred, paymentMethods: ["card"], currencies: ["USD"] },
  ], { failureThreshold: 1, cooldownMs: 50, now: () => now });
  halfOpenRouter.recordResult("cards", "preferred", false, 10);
  await assert.rejects(
    halfOpenRouter.selectChannel(request),
    (error: unknown) => error instanceof NoProviderAvailableError && error.reason === "unhealthy"
  );
  now += 50;
  const probe = await halfOpenRouter.selectChannel(request);
  assert.equal(probe.health.circuitState, "half_open");
  await assert.rejects(
    halfOpenRouter.selectChannel(request),
    (error: unknown) => error instanceof NoProviderAvailableError && error.reason === "unhealthy"
  );
  halfOpenRouter.recordResult("cards", "preferred", true, 80);
  assert.equal(halfOpenRouter.getProviderHealth()[0].circuitState, "closed");

  console.log("PASS: provider routing and circuit breaker tests");
}

void main();

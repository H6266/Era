import type {
  Channel,
  Currency,
  PaymentMethod,
  PaymentRequest,
  ProviderHealth,
} from "./types.js";
import type { ChannelAdapter, RoutingEngine } from "./orchestrator.js";

export class NoProviderAvailableError extends Error {
  constructor(readonly reason: "unsupported" | "unhealthy") {
    super(reason === "unsupported"
      ? "No provider supports this payment method and currency"
      : "All providers for this payment method and currency are unhealthy");
    this.name = "NoProviderAvailableError";
  }
}

export interface ProviderRoute {
  adapter: ChannelAdapter;
  paymentMethods: readonly PaymentMethod[];
  currencies: readonly Currency[];
  priority?: number;
  enabled?: boolean;
}

interface ProviderSample {
  succeeded: boolean;
  latencyMs: number;
}

interface ProviderCircuit {
  consecutiveFailures: number;
  openUntil: number | null;
  halfOpenInFlight: boolean;
  lastCheckedAt: string;
  samples: ProviderSample[];
}

export interface ProviderRouterOptions {
  failureThreshold?: number;
  cooldownMs?: number;
  sampleWindowSize?: number;
  now?: () => number;
}

export class ProviderRouter implements RoutingEngine {
  private readonly routes: ProviderRoute[];
  private readonly circuits = new Map<string, ProviderCircuit>();
  private readonly failureThreshold: number;
  private readonly cooldownMs: number;
  private readonly sampleWindowSize: number;
  private readonly now: () => number;

  constructor(routes: readonly ProviderRoute[], options: ProviderRouterOptions = {}) {
    this.failureThreshold = options.failureThreshold ?? 3;
    this.cooldownMs = options.cooldownMs ?? 30_000;
    this.sampleWindowSize = options.sampleWindowSize ?? 100;
    this.now = options.now ?? Date.now;
    if (
      !Number.isSafeInteger(this.failureThreshold) || this.failureThreshold < 1 ||
      !Number.isSafeInteger(this.cooldownMs) || this.cooldownMs < 1 ||
      !Number.isSafeInteger(this.sampleWindowSize) || this.sampleWindowSize < 1
    ) {
      throw new Error("Provider router settings must be positive integers");
    }

    const routeKeys = new Set<string>();
    this.routes = routes.map((route) => {
      if (
        !route.adapter.provider ||
        route.paymentMethods.length === 0 ||
        route.currencies.length === 0
      ) {
        throw new Error("Provider routes require a provider, methods, and currencies");
      }
      const key = this.keyFor(route.adapter.channel, route.adapter.provider);
      if (routeKeys.has(key)) throw new Error(`Duplicate provider route: ${key}`);
      routeKeys.add(key);
      this.circuits.set(key, {
        consecutiveFailures: 0,
        openUntil: null,
        halfOpenInFlight: false,
        lastCheckedAt: new Date(this.now()).toISOString(),
        samples: [],
      });
      return route;
    }).sort((left, right) =>
      (left.priority ?? 100) - (right.priority ?? 100) ||
      left.adapter.provider.localeCompare(right.adapter.provider)
    );
  }

  async selectChannel(request: PaymentRequest): Promise<{
    channel: Channel;
    provider: string;
    health: ProviderHealth;
    adapter: ChannelAdapter;
  }> {
    const compatible = this.routes.filter((route) =>
      route.enabled !== false &&
      route.paymentMethods.includes(request.paymentMethod) &&
      route.currencies.includes(request.currency)
    );
    if (compatible.length === 0) throw new NoProviderAvailableError("unsupported");

    for (const route of compatible) {
      const circuit = this.circuitFor(route.adapter.channel, route.adapter.provider);
      const now = this.now();
      if (circuit.openUntil !== null) {
        if (now < circuit.openUntil || circuit.halfOpenInFlight) continue;
        circuit.halfOpenInFlight = true;
      }

      return {
        channel: route.adapter.channel,
        provider: route.adapter.provider,
        health: this.healthFor(route.adapter.channel, route.adapter.provider),
        adapter: route.adapter,
      };
    }

    throw new NoProviderAvailableError("unhealthy");
  }

  recordResult(channel: Channel, provider: string, succeeded: boolean, latencyMs: number): void {
    const circuit = this.circuitFor(channel, provider);
    const wasHalfOpenProbe = circuit.halfOpenInFlight;
    circuit.halfOpenInFlight = false;
    circuit.lastCheckedAt = new Date(this.now()).toISOString();
    circuit.samples.push({ succeeded, latencyMs: Math.max(0, latencyMs) });
    if (circuit.samples.length > this.sampleWindowSize) circuit.samples.shift();

    if (succeeded) {
      circuit.consecutiveFailures = 0;
      if (wasHalfOpenProbe) circuit.openUntil = null;
      return;
    }

    circuit.consecutiveFailures++;
    if (wasHalfOpenProbe || circuit.consecutiveFailures >= this.failureThreshold) {
      circuit.openUntil = this.now() + this.cooldownMs;
    }
  }

  getProviderHealth(): ProviderHealth[] {
    return this.routes.map((route) =>
      this.healthFor(route.adapter.channel, route.adapter.provider)
    );
  }

  private healthFor(channel: Channel, provider: string): ProviderHealth {
    const circuit = this.circuitFor(channel, provider);
    const successes = circuit.samples.filter((sample) => sample.succeeded).length;
    const latencyTotal = circuit.samples.reduce((sum, sample) => sum + sample.latencyMs, 0);
    const now = this.now();
    const circuitState = circuit.openUntil === null
      ? "closed"
      : now < circuit.openUntil
        ? "open"
        : "half_open";

    return {
      provider,
      channel,
      healthy: circuitState !== "open",
      circuitState,
      successRate: circuit.samples.length ? successes / circuit.samples.length : 0,
      avgLatencyMs: circuit.samples.length ? latencyTotal / circuit.samples.length : 0,
      lastCheckedAt: circuit.lastCheckedAt,
      consecutiveFailures: circuit.consecutiveFailures,
    };
  }

  private circuitFor(channel: Channel, provider: string): ProviderCircuit {
    const circuit = this.circuits.get(this.keyFor(channel, provider));
    if (!circuit) throw new Error(`Unknown provider route: ${channel}:${provider}`);
    return circuit;
  }

  private keyFor(channel: Channel, provider: string): string {
    return `${channel}:${provider}`;
  }
}

/**
 * ERA Stripe Provider Adapter
 *
 * A production-pattern implementation of the ChannelAdapter interface for card
 * payments against a Stripe-compatible provider API. Demonstrates how real
 * provider integrations plug into ERA's orchestrator:
 *
 *   - HTTP client with bearer-token authentication
 *   - Provider-specific request/response mapping to ERA's normalized model
 *   - Idempotency key propagation to the provider
 *   - Webhook signature verification
 *   - Configurable base URL for sandbox vs production
 */

import type { Channel, Currency, PaymentRequest, PaymentResult, TransactionStatus } from "./types.js";
import { ChannelAdapter, type EventPublisher } from "./orchestrator.js";
import { createHmac, timingSafeEqual } from "node:crypto";

interface StripePaymentIntent {
  id: string;
  status: string;
  amount: number;
  currency: string;
  client_secret?: string;
  latest_charge?: string;
  failure_message?: string;
}

interface StripeCharge {
  id: string;
  status: string;
  amount: number;
  currency: string;
  receipt_url?: string;
  failure_message?: string;
}

interface StripeRefund {
  id: string;
  status: string;
  amount: number;
  currency: string;
  payment_intent?: string;
}

interface StripeWebhookEvent {
  id: string;
  type: string;
  data: { object: unknown };
}

interface StripeErrorResponse {
  error?: {
    code?: unknown;
    type?: unknown;
  };
}

export class StripeRequestError extends Error {
  constructor(
    readonly code: string,
    readonly retryable: boolean,
    readonly statusCode?: number,
    cause?: unknown
  ) {
    super(`stripe: ${code}`, { cause });
    this.name = "StripeRequestError";
  }
}

function paymentIntentStatusToEra(status: string): TransactionStatus {
  switch (status) {
    case "requires_payment_method":
    case "requires_confirmation":
    case "requires_action":
    case "processing":
      return "pending";
    case "requires_capture":
      return "authorized";
    case "succeeded":
    case "captured":
      return "captured";
    case "canceled":
      return "cancelled";
    case "failed":
      return "failed";
    default:
      return "pending";
  }
}

function refundStatusToEra(status: string): TransactionStatus {
  switch (status) {
    case "succeeded":
      return "refunded";
    case "pending":
      return "pending";
    case "failed":
    case "canceled":
      return "failed";
    default:
      return "pending";
  }
}

export class StripeAdapter implements ChannelAdapter {
  readonly channel: Channel = "cards";
  readonly provider = "stripe";

  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly events: EventPublisher;
  private readonly timeoutMs: number;

  constructor(
    events: EventPublisher,
    options: { apiKey: string; baseUrl?: string; timeoutMs?: number }
  ) {
    const timeoutMs = options.timeoutMs ?? 10_000;
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1) {
      throw new Error("Stripe request timeout must be a positive integer");
    }
    this.apiKey = options.apiKey;
    this.baseUrl = options.baseUrl ?? "https://api.stripe.com/v1";
    this.events = events;
    this.timeoutMs = timeoutMs;
  }

  private async request(
    method: string,
    path: string,
    body?: unknown,
    idempotencyKey?: string
  ): Promise<unknown> {
    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.apiKey}`,
      "Content-Type": "application/json",
    };
    if (idempotencyKey) {
      headers["Idempotency-Key"] = idempotencyKey;
    }

    let res: Response;
    try {
      res = await fetch(`${this.baseUrl}${path}`, {
        method,
        headers,
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (error) {
      const name = error instanceof Error ? error.name : "";
      const code = name === "TimeoutError" || name === "AbortError"
        ? "timeout"
        : "network_error";
      throw new StripeRequestError(code, true, undefined, error);
    }

    if (!res.ok) {
      const errorBody = await res.json().catch(() => undefined) as StripeErrorResponse | undefined;
      const providerCode = errorBody?.error?.code ?? errorBody?.error?.type;
      const code = typeof providerCode === "string" &&
        providerCode.length <= 64 &&
        /^[A-Za-z0-9_]+$/.test(providerCode)
        ? providerCode
        : "request_failed";
      throw new StripeRequestError(
        code,
        res.status === 408 || res.status === 429 || res.status >= 500,
        res.status
      );
    }

    try {
      return await res.json();
    } catch (error) {
      throw new StripeRequestError("invalid_response", false, res.status, error);
    }
  }

  async initiate(request: PaymentRequest): Promise<PaymentResult> {
    const intent = (await this.request(
      "POST",
      "/payment_intents",
      {
        amount: request.amount,
        currency: request.currency.toLowerCase(),
        automatic_payment_methods: { enabled: true },
        description: request.description,
        metadata: request.metadata ?? undefined,
      },
      request.idempotencyKey
    )) as StripePaymentIntent;

    const status = paymentIntentStatusToEra(intent.status);

    await this.events.publish("payment.authorized", {
      transactionId: request.idempotencyKey,
      providerReference: intent.id,
      status,
      amount: request.amount,
      currency: request.currency,
    });

    return {
      transactionId: request.idempotencyKey,
      status,
      amount: request.amount,
      currency: request.currency,
      channel: this.channel,
      provider: this.provider,
      providerReference: intent.id,
      requiresRedirect: false,
      authorizedAt: new Date().toISOString(),
    };
  }

  async verify(
    transactionId: string,
    providerReference?: string
  ): Promise<PaymentResult> {
    const ref = providerReference ?? transactionId;
    const intent = (await this.request("GET", `/payment_intents/${ref}`)) as StripePaymentIntent;
    const status = paymentIntentStatusToEra(intent.status);

    return {
      transactionId,
      status,
      amount: intent.amount,
      currency: intent.currency.toUpperCase() as Currency,
      channel: this.channel,
      provider: this.provider,
      providerReference: intent.id,
      requiresRedirect: false,
    };
  }

  async capture(
    transactionId: string,
    amount: number,
    providerReference?: string
  ): Promise<PaymentResult> {
    const ref = providerReference ?? transactionId;
    const charge = (await this.request(
      "POST",
      `/payment_intents/${ref}/capture`,
      { amount_to_capture: amount }
    )) as StripeCharge;

    const status = paymentIntentStatusToEra(charge.status);

    await this.events.publish("payment.captured", {
      transactionId: charge.id,
      providerReference: charge.id,
      status,
      amount,
      currency: charge.currency.toUpperCase() as Currency,
    });

    return {
      transactionId,
      status,
      amount,
      currency: charge.currency.toUpperCase() as Currency,
      channel: this.channel,
      provider: this.provider,
      providerReference: charge.id,
      requiresRedirect: false,
      capturedAt: new Date().toISOString(),
    };
  }

  async refund(
    transactionId: string,
    amount: number,
    providerReference?: string
  ): Promise<PaymentResult> {
    const ref = providerReference ?? transactionId;
    const refund = (await this.request("POST", "/refunds", {
      payment_intent: ref,
      amount,
    })) as StripeRefund;

    const status = refundStatusToEra(refund.status);

    await this.events.publish("payment.refunded", {
      transactionId: refund.payment_intent ?? ref,
      providerReference: refund.id,
      status,
      amount,
      currency: refund.currency.toUpperCase() as Currency,
    });

    return {
      transactionId,
      status,
      amount,
      currency: refund.currency.toUpperCase() as Currency,
      channel: this.channel,
      provider: this.provider,
      providerReference: refund.id,
      requiresRedirect: false,
    };
  }

  async handleWebhook(payload: unknown): Promise<PaymentResult> {
    const event = payload as StripeWebhookEvent;

    const statusMap: Record<string, TransactionStatus> = {
      "payment_intent.succeeded": "authorized",
      "payment_intent.captured": "captured",
      "payment_intent.payment_failed": "failed",
      "payment_intent.canceled": "cancelled",
      "charge.refunded": "refunded",
      "charge.updated": "partially_refunded",
    };

    const status = statusMap[event.type] ?? "pending";
    const intent = event.data.object as { id?: string; amount?: number; currency?: string };

    return {
      transactionId: String(intent.id ?? "webhook"),
      status,
      amount: typeof intent.amount === "number" ? intent.amount : 0,
      currency: typeof intent.currency === "string" ? (intent.currency.toUpperCase() as Currency) : "USD",
      channel: this.channel,
      provider: this.provider,
      providerReference: String(intent.id ?? ""),
      requiresRedirect: false,
    };
  }

  verifyWebhookSignature(
    signatureHeader: string,
    payload: string,
    secret: string,
    toleranceMs = 300_000
  ): boolean {
    try {
      const parts = signatureHeader.split(",").map((part) => part.trim());
      const timestampText = parts
        .find((part) => part.startsWith("t="))
        ?.slice(2);
      const timestamp = Number(timestampText);
      if (!Number.isFinite(timestamp)) return false;

      const ageSeconds = Math.abs(Date.now() / 1000 - timestamp);
      if (ageSeconds > toleranceMs / 1000) return false;

      const signedPayload = `${timestampText}.${payload}`;
      const expected = createHmac("sha256", secret).update(signedPayload).digest();
      const signatures = parts
        .filter((part) => part.startsWith("v1="))
        .map((part) => part.slice(3))
        .filter((signature) => /^[a-f0-9]+$/i.test(signature));

      return signatures.some((signature) => {
        const provided = Buffer.from(signature, "hex");
        return provided.length === expected.length &&
          timingSafeEqual(provided, expected);
      });
    } catch {
      return false;
    }
  }
}
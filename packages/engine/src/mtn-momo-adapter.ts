/**
 * ERA MTN Mobile Money Provider Adapter
 *
 * Production-pattern implementation of the ChannelAdapter interface for mobile
 * money payments against MTN MoMo (Ghana and other MTN markets).
 *
 * MTN MoMo API reference: https://docs.momodeveloper.mtn.com
 *
 * Authentication flow:
 *   1. Create API user (POST /v1_0/apiuser) — returns UUID
 *   2. Create API key (POST /v1_0/apiuser/{userId}/apikey) — returns API key
 *   3. OAuth token (POST /collection/token/) — Basic auth userId:apiKey
 *   4. Request to Pay (POST /collection/v1_0/requesttopay) — Bearer token
 *   5. Transaction status (GET /collection/v1_0/requesttopay/{id}) — Bearer token
 *   6. Refund (POST /collection/v1_0/refund) — Bearer token
 */

import { createHmac, timingSafeEqual } from "node:crypto";
import type {
  Channel,
  Currency,
  PaymentRequest,
  PaymentResult,
  TransactionStatus,
} from "./types.js";
import { ChannelAdapter, type EventPublisher } from "./orchestrator.js";

interface MomoApiUserResponse {
  id: string;
}

interface MomoAccessToken {
  access_token: string;
  expires_in: number;
}

interface MomoTransactionResponse {
  transactionId: string;
  status: string;
  amount: number;
  currency: string;
  externalId: string;
  payer: { partyIdType: string; partyId: string };
  payeeNote?: string;
  payerMessage?: string;
}

interface MomoRefundResponse {
  transactionId: string;
  status: string;
  amount: number;
  currency: string;
}

interface MomoErrorResponse {
  message?: string;
  code?: string;
}

export class MomoRequestError extends Error {
  readonly code: string;
  readonly retryable: boolean;
  readonly statusCode?: number;

  constructor(code: string, retryable: boolean, statusCode?: number, cause?: unknown) {
    super(`mtn_momo: ${code}`, { cause });
    this.name = "MomoRequestError";
    this.code = code;
    this.retryable = retryable;
    this.statusCode = statusCode;
  }
}

function momoStatusToEra(status: string): TransactionStatus {
  switch (status) {
    case "PENDING":
      return "pending";
    case "SUCCESSFUL":
    case "SUCCESS":
      return "captured";
    case "FAILED":
      return "failed";
    case "CANCELLED":
    case "CANCELED":
      return "cancelled";
    default:
      return "pending";
  }
}

export class MtnMomoAdapter implements ChannelAdapter {
  readonly channel: Channel = "mobile_money";
  readonly provider = "mtn_momo";

  private readonly baseUrl: string;
  private readonly collectionUserId: string;
  private readonly collectionApiKey: string;
  private readonly subscriptionKey: string;
  private readonly targetEnvironment: "sandbox" | "production";
  private readonly events: EventPublisher;
  private readonly timeoutMs: number;
  private accessToken: string | null = null;
  private tokenExpiresAt = 0;

  constructor(
    events: EventPublisher,
    options: {
      collectionUserId: string;
      collectionApiKey: string;
      subscriptionKey: string;
      targetEnvironment?: "sandbox" | "production";
      baseUrl?: string;
      timeoutMs?: number;
    }
  ) {
    const timeoutMs = options.timeoutMs ?? 10_000;
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1) {
      throw new Error("MTN MoMo request timeout must be a positive integer");
    }
    this.collectionUserId = options.collectionUserId;
    this.collectionApiKey = options.collectionApiKey;
    this.subscriptionKey = options.subscriptionKey;
    this.targetEnvironment = options.targetEnvironment ?? "sandbox";
    this.baseUrl = options.baseUrl ??
      (this.targetEnvironment === "production"
        ? "https://momodeveloper.mtn.com"
        : "https://sandbox.momodeveloper.mtn.com");
    this.events = events;
    this.timeoutMs = timeoutMs;
  }

  private async request(
    method: string,
    path: string,
    body?: unknown,
    idempotencyKey?: string
  ): Promise<unknown> {
    const token = await this.getAccessToken();
    const headers: Record<string, string> = {
      Authorization: `Bearer ${token}`,
      "X-Target-Environment": this.targetEnvironment,
      "Content-Type": "application/json",
      "Ocp-Apim-Subscription-Key": this.subscriptionKey,
    };
    if (idempotencyKey) {
      headers["X-Reference-Id"] = idempotencyKey;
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
      throw new MomoRequestError(code, true, undefined, error);
    }

    if (!res.ok) {
      const errorBody = await res.json().catch(() => undefined) as MomoErrorResponse | undefined;
      const code = errorBody?.code ?? errorBody?.message ?? "request_failed";
      throw new MomoRequestError(
        String(code),
        res.status === 408 || res.status === 429 || res.status >= 500,
        res.status
      );
    }

    const text = await res.text();
    if (!text) return undefined;
    try {
      return JSON.parse(text);
    } catch {
      return text;
    }
  }

  private async getAccessToken(): Promise<string> {
    if (this.accessToken && Date.now() < this.tokenExpiresAt - 60_000) {
      return this.accessToken;
    }

    const credentials = `${this.collectionUserId}:${this.collectionApiKey}`;
    const encoded = Buffer.from(credentials).toString("base64");

    const res = await fetch(`${this.baseUrl}/collection/token/`, {
      method: "POST",
      headers: {
        Authorization: `Basic ${encoded}`,
        "Ocp-Apim-Subscription-Key": this.subscriptionKey,
        "Content-Type": "application/json",
      },
      signal: AbortSignal.timeout(this.timeoutMs),
    });

    if (!res.ok) {
      throw new MomoRequestError("token_failed", true, res.status);
    }

    const token = (await res.json() as MomoAccessToken);
    this.accessToken = token.access_token;
    this.tokenExpiresAt = Date.now() + token.expires_in * 1000;
    return this.accessToken;
  }

  private async ensureApiUser(): Promise<void> {
    const res = await fetch(`${this.baseUrl}/v1_0/apiuser`, {
      method: "POST",
      headers: {
        "Ocp-Apim-Subscription-Key": this.subscriptionKey,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ providerCallbackUrl: `${this.baseUrl}/webhooks/mtn-momo` }),
      signal: AbortSignal.timeout(this.timeoutMs),
    });

    if (!res.ok && res.status !== 409) {
      const errorBody = await res.json().catch(() => undefined) as MomoErrorResponse | undefined;
      throw new MomoRequestError(
        errorBody?.message ?? "api_user_creation_failed",
        res.status >= 500,
        res.status
      );
    }
  }

  private async ensureApiKey(): Promise<void> {
    await this.ensureApiUser();
    const res = await fetch(
      `${this.baseUrl}/v1_0/apiuser/${this.collectionUserId}/apikey`,
      {
        method: "POST",
        headers: {
          "Ocp-Apim-Subscription-Key": this.subscriptionKey,
          "Content-Type": "application/json",
        },
        signal: AbortSignal.timeout(this.timeoutMs),
      }
    );
    if (!res.ok && res.status !== 409) {
      const errorBody = await res.json().catch(() => undefined) as MomoErrorResponse | undefined;
      throw new MomoRequestError(
        errorBody?.message ?? "api_key_creation_failed",
        res.status >= 500,
        res.status
      );
    }
  }

  async initiate(request: PaymentRequest): Promise<PaymentResult> {
    await this.ensureApiKey();

    const externalId = request.idempotencyKey;
    const payer = {
      partyIdType: "MSISDN",
      partyId: request.customerId ?? "",
    };

    const result = (await this.request(
      "POST",
      "/collection/v1_0/requesttopay",
      {
        amount: request.amount,
        currency: request.currency,
        externalId,
        payer,
        payeeNote: request.description,
        payerMessage: request.description,
      },
      externalId
    )) as MomoTransactionResponse;

    const status = momoStatusToEra(result.status);

    await this.events.publish("payment.authorized", {
      transactionId: externalId,
      providerReference: result.transactionId,
      status,
      amount: request.amount,
      currency: request.currency,
    });

    return {
      transactionId: externalId,
      status,
      amount: request.amount,
      currency: request.currency,
      channel: this.channel,
      provider: this.provider,
      providerReference: result.transactionId,
      requiresRedirect: false,
    };
  }

  async verify(
    transactionId: string,
    providerReference?: string
  ): Promise<PaymentResult> {
    const ref = providerReference ?? transactionId;
    const result = (await this.request(
      "GET",
      `/collection/v1_0/requesttopay/${ref}`
    )) as MomoTransactionResponse;

    const status = momoStatusToEra(result.status);

    return {
      transactionId,
      status,
      amount: result.amount,
      currency: result.currency as Currency,
      channel: this.channel,
      provider: this.provider,
      providerReference: result.transactionId,
      requiresRedirect: false,
    };
  }

  async capture(
    transactionId: string,
    amount: number,
    providerReference?: string
  ): Promise<PaymentResult> {
    // MTN MoMo Request to Pay is immediate capture; no separate capture step.
    // Verify the transaction status instead.
    return this.verify(transactionId, providerReference);
  }

  async refund(
    transactionId: string,
    amount: number,
    providerReference?: string
  ): Promise<PaymentResult> {
    await this.ensureApiKey();

    const result = (await this.request(
      "POST",
      "/collection/v1_0/refund",
      {
        amount,
        currency: "GHS",
        externalId: transactionId,
        transactionId: providerReference ?? transactionId,
      },
      transactionId
    )) as MomoRefundResponse;

    const status = momoStatusToEra(result.status);

    await this.events.publish("payment.refunded", {
      transactionId,
      providerReference: result.transactionId,
      status,
      amount,
      currency: result.currency as Currency,
    });

    return {
      transactionId,
      status,
      amount,
      currency: result.currency as Currency,
      channel: this.channel,
      provider: this.provider,
      providerReference: result.transactionId,
      requiresRedirect: false,
    };
  }

  async handleWebhook(payload: unknown): Promise<PaymentResult> {
    const event = payload as {
      externalId?: string;
      transactionId?: string;
      status?: string;
      amount?: number;
      currency?: string;
      payer?: { partyId: string };
    };

    const status = momoStatusToEra(event.status ?? "PENDING");

    return {
      transactionId: String(event.externalId ?? "webhook"),
      status,
      amount: typeof event.amount === "number" ? event.amount : 0,
      currency: typeof event.currency === "string" ? (event.currency as Currency) : "USD",
      channel: this.channel,
      provider: this.provider,
      providerReference: String(event.transactionId ?? ""),
      requiresRedirect: false,
    };
  }

  verifyWebhookSignature(
    signatureHeader: string,
    payload: string,
    secret: string
  ): boolean {
    try {
      const expected = createHmac("sha256", secret).update(payload).digest();
      const provided = Buffer.from(signatureHeader, "hex");
      return provided.length === expected.length && timingSafeEqual(provided, expected);
    } catch {
      return false;
    }
  }
}

export type Currency = "USD" | "NGN" | "GHS" | "KES" | "UGX" | "ZAR";

export type PaymentMethod = "card" | "bank_transfer" | "mobile_money" | "ussd" | "qr" | "tap";

export type Channel = "cards" | "bank_transfer" | "mobile_money" | "ussd" | "qr" | "tap";

export type TransactionStatus =
  | "pending"
  | "authorized"
  | "captured"
  | "settled"
  | "failed"
  | "refunded"
  | "partially_refunded"
  | "chargebacked"
  | "cancelled";

export interface PaymentRequest {
  idempotencyKey: string;
  merchantId: string;
  amount: number;
  currency: Currency;
  paymentMethod: PaymentMethod;
  description?: string;
  customerId?: string;
  metadata?: Record<string, string>;
  returnUrl?: string;
  callbackUrl?: string;
}

export interface PaymentResult {
  transactionId: string;
  status: TransactionStatus;
  amount: number;
  currency: Currency;
  channel: Channel;
  provider: string;
  providerReference?: string;
  requiresRedirect: boolean;
  redirectUrl?: string;
  authorizedAt?: string;
  capturedAt?: string;
  settledAt?: string;
  failureReason?: string;
}

export interface PaymentSnapshot {
  id: string;
  merchantId: string;
  status: TransactionStatus;
  amount: number;
  currency: Currency;
  updatedAt: string;
}

export interface EraClientOptions {
  apiKey: string;
  baseUrl?: string;
  fetch?: typeof fetch;
}

export class EraApiError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly code?: string,
    public readonly responseBody?: unknown
  ) {
    super(message);
    this.name = "EraApiError";
  }
}

export class EraClient {
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly fetcher: typeof fetch;

  constructor(options: EraClientOptions) {
    if (!options.apiKey.trim()) {
      throw new TypeError("apiKey must not be empty");
    }

    this.apiKey = options.apiKey;
    this.baseUrl = (options.baseUrl ?? "https://api.era.io").replace(/\/+$/, "");
    this.fetcher = options.fetch ?? globalThis.fetch;
  }

  initiatePayment(payment: PaymentRequest): Promise<{ result: PaymentResult; fromCache: boolean }> {
    return this.request("/payments/initiate", "POST", payment);
  }

  verifyPayment(
    transactionId: string,
    providerReference?: string
  ): Promise<{ result: PaymentResult }> {
    return this.request("/payments/verify", "POST", { transactionId, providerReference });
  }

  capturePayment(transactionId: string, amount: number): Promise<{ result: PaymentResult }> {
    return this.request(`/payments/${encodeURIComponent(transactionId)}/capture`, "POST", { amount });
  }

  refundPayment(transactionId: string, amount: number): Promise<{ result: PaymentResult }> {
    return this.request(`/payments/${encodeURIComponent(transactionId)}/refund`, "POST", { amount });
  }

  getPayment(transactionId: string): Promise<PaymentSnapshot> {
    return this.request(`/payments/${encodeURIComponent(transactionId)}`, "GET");
  }

  private async request<T>(
    path: string,
    method: "GET" | "POST",
    body?: unknown
  ): Promise<T> {
    const response = await this.fetcher(`${this.baseUrl}${path}`, {
      method,
      headers: {
        Accept: "application/json",
        "x-api-key": this.apiKey,
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });

    const text = await response.text();
    let payload: unknown;
    try {
      payload = text ? JSON.parse(text) : undefined;
    } catch {
      if (response.ok) {
        throw new EraApiError("ERA API returned invalid JSON", response.status, "invalid_response", text);
      }
      payload = text;
    }

    if (!response.ok) {
      const errorBody = typeof payload === "object" && payload !== null
        ? payload as { error?: unknown; message?: unknown }
        : undefined;
      const code = typeof errorBody?.error === "string" ? errorBody.error : undefined;
      const message = typeof errorBody?.message === "string"
        ? errorBody.message
        : code ?? `ERA API request failed with status ${response.status}`;
      throw new EraApiError(message, response.status, code, payload);
    }

    if (payload === undefined) {
      throw new EraApiError("ERA API returned an empty response", response.status, "invalid_response");
    }

    return payload as T;
  }
}

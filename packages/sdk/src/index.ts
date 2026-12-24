/**
 * ERA Payment SDK — TypeScript client for the ERA Payment API.
 *
 * Covers all v1 API modules: payments, transfers, chargebacks, refunds,
 * webhooks, API keys, checkout sessions, payment links, customers, payouts,
 * balances, invoices, reports, and the developer platform.
 */

export type Currency = "USD" | "EUR" | "GBP" | "NGN" | "GHS" | "KES" | "UGX" | "ZAR";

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

/* ------------------------------------------------------------------ */
/* Response envelope                                                  */
/* ------------------------------------------------------------------ */

export interface ApiMeta {
  requestId: string;
}

export interface ApiSuccessResponse<T = unknown> {
  data: T;
  meta: ApiMeta;
  error: null;
}

export interface ApiErrorInfo {
  code: string;
  message: string;
  issues?: Record<string, string[]>;
}

export interface ApiErrorResponse {
  data: null;
  error: ApiErrorInfo;
  meta: ApiMeta;
}

export type ApiResponse<T = unknown> = ApiSuccessResponse<T> | ApiErrorResponse;

function isSuccessResponse<T>(payload: unknown): payload is ApiSuccessResponse<T> {
  return (
    typeof payload === "object" &&
    payload !== null &&
    "error" in payload &&
    (payload as ApiErrorResponse).error === null &&
    "data" in payload
  );
}

/* ------------------------------------------------------------------ */
/* Pagination                                                         */
/* ------------------------------------------------------------------ */

export interface PaginationMeta {
  page: number;
  limit: number;
  total: number;
  totalPages: number;
}

export interface PaginatedResponse<T> {
  items: T[];
  pagination: PaginationMeta;
}

/* ------------------------------------------------------------------ */
/* Customers                                                          */
/* ------------------------------------------------------------------ */

export interface Customer {
  id: string;
  merchantId: string;
  email: string;
  name: string | null;
  phone: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

export interface CustomerCreateInput {
  email: string;
  name?: string;
  phone?: string;
  metadata?: Record<string, unknown>;
}

export interface CustomerUpdateInput {
  email?: string;
  name?: string;
  phone?: string;
  metadata?: Record<string, unknown>;
}

export interface CustomerListResponse extends PaginatedResponse<Customer> {
  items: Customer[];
}

/* ------------------------------------------------------------------ */
/* Customer payment methods                                           */
/* ------------------------------------------------------------------ */

export interface CustomerPaymentMethod {
  id: string;
  customerId: string;
  merchantId: string;
  type: string;
  providerReference: string;
  isDefault: boolean;
  metadata: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

export interface CustomerPaymentMethodCreateInput {
  type: "card" | "bank_account" | "mobile_money" | "ussd" | "qr" | "tap";
  providerReference: string;
  isDefault?: boolean;
  metadata?: Record<string, unknown>;
}

/* ------------------------------------------------------------------ */
/* Checkout sessions                                                  */
/* ------------------------------------------------------------------ */

export interface CheckoutSession {
  id: string;
  merchantId: string;
  customerId: string | null;
  amount: number;
  currency: Currency;
  status: "open" | "completed" | "expired" | "canceled";
  paymentMethodTypes?: string[];
  successUrl: string | null;
  cancelUrl: string | null;
  customerEmail: string | null;
  metadata: Record<string, unknown>;
  expiresAt: string;
  createdAt: string;
  updatedAt: string;
}

export interface CheckoutSessionCreateInput {
  customerId?: string;
  amount: number;
  currency: Currency;
  paymentMethodTypes?: string[];
  successUrl?: string;
  cancelUrl?: string;
  customerEmail?: string;
  metadata?: Record<string, unknown>;
  expiresInSeconds?: number;
}

export interface CheckoutSessionListResponse extends PaginatedResponse<CheckoutSession> {
  items: CheckoutSession[];
}

/* ------------------------------------------------------------------ */
/* Payment links                                                      */
/* ------------------------------------------------------------------ */

export interface PaymentLink {
  id: string;
  merchantId: string;
  customerId: string | null;
  amount: number | null;
  currency: Currency | null;
  status: "active" | "disabled" | "expired";
  title: string;
  description: string | null;
  checkoutSessionId: string | null;
  maxUses: number | null;
  currentUses: number;
  expiresAt: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

export interface PaymentLinkCreateInput {
  customerId?: string;
  amount?: number;
  currency?: Currency;
  title: string;
  description?: string;
  checkoutSessionId?: string;
  maxUses?: number;
  expiresInSeconds?: number;
  metadata?: Record<string, unknown>;
}

export interface PaymentLinkListResponse extends PaginatedResponse<PaymentLink> {
  items: PaymentLink[];
}

/* ------------------------------------------------------------------ */
/* Payouts                                                            */
/* ------------------------------------------------------------------ */

export interface Payout {
  id: string;
  merchantId: string;
  destinationAccount: string;
  destinationType: "bank_account" | "mobile_money" | "card";
  amount: number;
  currency: Currency;
  status: "pending" | "authorized" | "completed" | "failed" | "canceled";
  provider: string | null;
  providerReference: string | null;
  failureReason: string | null;
  metadata: Record<string, unknown>;
  idempotencyKey: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface PayoutCreateInput {
  idempotencyKey: string;
  destinationAccount: string;
  destinationType: "bank_account" | "mobile_money" | "card";
  amount: number;
  currency: Currency;
  metadata?: Record<string, unknown>;
}

export interface PayoutListResponse extends PaginatedResponse<Payout> {
  items: Payout[];
}

/* ------------------------------------------------------------------ */
/* Balances                                                           */
/* ------------------------------------------------------------------ */

export interface MerchantBalance {
  id: string;
  merchantId: string;
  currency: Currency;
  available: number;
  pending: number;
  reserved: number;
  updatedAt: string;
}

export interface BalanceCreditDebitInput {
  amount: number;
}

export interface WalletAccount {
  id: string;
  merchantId: string;
  ownerType: "merchant" | "customer";
  customerId: string | null;
  currency: Currency;
  status: "active" | "frozen" | "closed";
  balanceMinor: string;
  createdAt: string;
  updatedAt: string;
}

export type WalletCreateInput =
  | { ownerType: "merchant"; currency: Currency }
  | { ownerType: "customer"; customerId: string; currency: Currency };

export interface WalletTransfer {
  id: string;
  merchantId: string;
  sourceWalletId: string;
  destinationWalletId: string;
  amountMinor: string;
  currency: Currency;
  status: "posted";
  createdAt: string;
}

export interface WalletTransferInput {
  destinationWalletId: string;
  amountMinor: string;
  idempotencyKey: string;
}

/* ------------------------------------------------------------------ */
/* Invoices                                                           */
/* ------------------------------------------------------------------ */

export interface Invoice {
  id: string;
  merchantId: string;
  customerId: string | null;
  status: "draft" | "open" | "paid" | "void" | "uncollectible";
  currency: Currency;
  amount: number;
  amountPaid: number;
  amountRemaining: number;
  dueAt: string | null;
  paidAt: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

export interface InvoiceCreateInput {
  customerId?: string;
  currency: Currency;
  dueInSeconds?: number;
  metadata?: Record<string, unknown>;
}

export interface InvoiceListResponse extends PaginatedResponse<Invoice> {
  items: Invoice[];
}

export interface InvoiceItem {
  id: string;
  invoiceId: string;
  description: string;
  quantity: number;
  unitAmount: number;
  amount: number;
  currency: Currency;
  createdAt: string;
}

export interface InvoiceItemCreateInput {
  description: string;
  quantity?: number;
  unitAmount: number;
  currency: Currency;
}

/* ------------------------------------------------------------------ */
/* Reports                                                            */
/* ------------------------------------------------------------------ */

export interface Report {
  id: string;
  merchantId: string;
  type: "settlement" | "transaction" | "refund" | "payout" | "balance";
  status: "pending" | "completed" | "failed";
  parameters: Record<string, unknown>;
  url: string | null;
  expiresAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ReportCreateInput {
  type: "settlement" | "transaction" | "refund" | "payout" | "balance";
  parameters?: Record<string, unknown>;
}

export interface ReportListResponse extends PaginatedResponse<Report> {
  items: Report[];
}

/* ------------------------------------------------------------------ */
/* Transfers                                                          */
/* ------------------------------------------------------------------ */

export interface Transfer {
  id: string;
  merchantId: string;
  sourceAccount: string;
  destinationAccount: string;
  amount: number;
  currency: Currency;
  status: "pending" | "authorized" | "completed" | "failed" | "canceled";
  provider: string | null;
  providerReference: string | null;
  description: string | null;
  metadata: Record<string, string> | null;
  idempotencyKey: string | null;
  failureReason: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface TransferCreateInput {
  idempotencyKey: string;
  merchantId: string;
  sourceAccount: string;
  destinationAccount: string;
  amount: number;
  currency: Currency;
  description?: string;
  metadata?: Record<string, string>;
}

export interface TransferListResponse extends PaginatedResponse<Transfer> {
  items: Transfer[];
}

/* ------------------------------------------------------------------ */
/* Chargebacks                                                        */
/* ------------------------------------------------------------------ */

export interface Chargeback {
  id: string;
  transactionId: string;
  merchantId: string;
  amount: number;
  currency: Currency;
  reason: string;
  status: "pending" | "accepted" | "contested" | "won" | "lost" | "cancelled";
  provider: string | null;
  providerReference: string | null;
  evidence: unknown;
  evidenceSubmittedAt: string | null;
  resolvedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ChargebackCreateInput {
  transactionId: string;
  merchantId: string;
  amount: number;
  currency: Currency;
  reason: string;
  evidence?: Record<string, unknown>;
}

export interface ChargebackListResponse extends PaginatedResponse<Chargeback> {
  items: Chargeback[];
}

/* ------------------------------------------------------------------ */
/* Refunds                                                            */
/* ------------------------------------------------------------------ */

export interface Refund {
  id: string;
  transactionId: string;
  status: string;
  currency: Currency;
  providerReference: string | null;
  amountMinor: string;
  lastError: string | null;
  createdAt: string;
  source: string;
}

export interface RefundListResponse extends PaginatedResponse<Refund> {
  items: Refund[];
}

/* ------------------------------------------------------------------ */
/* Webhooks                                                           */
/* ------------------------------------------------------------------ */

export interface WebhookEndpoint {
  id: string;
  merchantId: string;
  url: string;
  events: string[];
  active: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface WebhookEndpointCreateInput {
  url: string;
  secret: string;
  events: string[];
}

export interface WebhookEndpointUpdateInput {
  url?: string;
  secret?: string;
  events?: string[];
  active?: boolean;
}

export interface WebhookEndpointListResponse {
  items: WebhookEndpoint[];
}

export interface WebhookDelivery {
  id: string;
  endpointId: string;
  eventType: string;
  payload: unknown;
  status: "pending" | "delivered" | "failed" | "dead";
  attempts: number;
  replayOfId: string | null;
  lastError: string | null;
  responseCode: number | null;
  responseBody: string | null;
  scheduledAt: string;
  deliveredAt: string | null;
  createdAt: string;
}

export interface WebhookDeliveryListResponse {
  items: WebhookDelivery[];
}

/* ------------------------------------------------------------------ */
/* API Keys                                                           */
/* ------------------------------------------------------------------ */

export interface ApiKey {
  id: string;
  keyPrefix: string;
  name: string;
  scopes: string[];
  status: string;
  expiresAt: string | null;
  lastUsedAt: string | null;
  createdAt: string;
}

export interface ApiKeyCreateInput {
  name: string;
  scopes: string[];
  expiresAt?: string;
}

export interface ApiKeyListResponse {
  items: ApiKey[];
}

/* ------------------------------------------------------------------ */
/* Developer platform                                                 */
/* ------------------------------------------------------------------ */

export interface Developer {
  id: string;
  email: string;
  displayName: string;
  status: "active" | "suspended" | "pending";
  tierId: string;
  emailVerified: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface DeveloperRegisterInput {
  email: string;
  displayName: string;
}

export interface DeveloperProject {
  id: string;
  developerId: string;
  name: string;
  description: string | null;
  status: "active" | "suspended" | "deleted";
  environmentPreference: "sandbox" | "live" | "both";
  createdAt: string;
  updatedAt: string;
}

export interface DeveloperProjectCreateInput {
  name: string;
  description?: string;
  environmentPreference?: "sandbox" | "live" | "both";
  rateLimitPerMinute?: number;
}

export interface DeveloperProjectListResponse {
  items: DeveloperProject[];
}

export interface ProjectEnvironment {
  id: string;
  projectId: string;
  environment: "sandbox" | "live";
  status: "active" | "suspended";
  rateLimitPerMinute: number;
  createdAt: string;
  updatedAt: string;
}

export interface ProjectEnvironmentCreateInput {
  environment: "sandbox" | "live";
  rateLimitPerMinute?: number;
}

export interface ProjectEnvironmentListResponse {
  items: ProjectEnvironment[];
}

export interface DeveloperApiKey {
  id: string;
  projectId: string;
  environment: "sandbox" | "live";
  keyPrefix: string;
  name: string;
  scopes: string[];
  status: "active" | "revoked" | "expired";
  expiresAt: string | null;
  lastUsedAt: string | null;
  createdAt: string;
  keyValue?: string;
}

export interface DeveloperApiKeyCreateInput {
  environment: "sandbox" | "live";
  name: string;
  scopes?: string[];
  expiresAt?: string;
}

export interface DeveloperApiKeyListResponse {
  items: DeveloperApiKey[];
}

export interface DeveloperTier {
  id: string;
  name: string;
  rateLimitPerMinute: number;
  maxProjects: number;
  maxApiKeysPerProject: number;
  features: string[];
}

export interface DeveloperTierListResponse {
  items: DeveloperTier[];
}

/* ------------------------------------------------------------------ */
/* Settlements                                                        */
/* ------------------------------------------------------------------ */

export interface SettlementBatch {
  id: string;
  merchantId: string;
  currency: Currency;
  totalAmount: number;
  totalAmountMinor: string;
  transactionCount: number;
  status: "open" | "settled" | "paid";
  settlementType: "t1" | "instant" | "split";
  scheduleAt: string;
  createdAt: string;
  paidAt: string | null;
}

export interface SettlementListResponse {
  items: SettlementBatch[];
}

/* ------------------------------------------------------------------ */
/* Error                                                              */
/* ------------------------------------------------------------------ */

export class EraApiError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly code?: string,
    public readonly responseBody?: unknown,
    public readonly issues?: Record<string, string[]>
  ) {
    super(message);
    this.name = "EraApiError";
  }
}

/* ------------------------------------------------------------------ */
/* HTTP client                                                        */
/* ------------------------------------------------------------------ */

export interface EraClientOptions {
  apiKey: string;
  baseUrl?: string;
  fetch?: typeof fetch;
  maxRetries?: number;
  retryDelayMs?: number;
}

const DEFAULT_MAX_RETRIES = 3;
const DEFAULT_RETRY_DELAY_MS = 500;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class EraClient {
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly fetcher: typeof fetch;
  private readonly maxRetries: number;
  private readonly retryDelayMs: number;

  constructor(options: EraClientOptions) {
    if (!options.apiKey.trim()) {
      throw new TypeError("apiKey must not be empty");
    }

    this.apiKey = options.apiKey;
    this.baseUrl = (options.baseUrl ?? "https://api.era.io").replace(/\/+$/, "");
    this.fetcher = options.fetch ?? globalThis.fetch;
    this.maxRetries = options.maxRetries ?? DEFAULT_MAX_RETRIES;
    this.retryDelayMs = options.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS;
  }

  /* ------------------------------------------------------------------ */
  /* Low-level request                                                  */
  /* ------------------------------------------------------------------ */

  private async request<T>(
    path: string,
    method: "GET" | "POST" | "PATCH" | "DELETE",
    body?: unknown,
    idempotencyKey?: string
  ): Promise<ApiResponse<T>> {
    let lastError: Error | undefined;
    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      try {
        const response = await this.fetcher(`${this.baseUrl}${path}`, {
          method,
          headers: {
            Accept: "application/json",
            "x-api-key": this.apiKey,
            ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {}),
            ...(body === undefined ? {} : { "Content-Type": "application/json" }),
          },
          ...(body === undefined || method === "DELETE"
            ? {}
            : { body: JSON.stringify(body) }),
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
            ? (payload as { error?: unknown; message?: unknown; issues?: unknown })
            : undefined;
          const error = errorBody?.error as { code?: string; message?: string; issues?: Record<string, string[]> } | undefined;
          const code = error?.code;
          const message = error?.message ?? code ?? `ERA API request failed with status ${response.status}`;
          const issues = error?.issues;
          const status = response.status;

          if (status === 429 || status >= 500) {
            lastError = new EraApiError(message, status, code, payload, issues);
            if (attempt < this.maxRetries) {
              await sleep(this.retryDelayMs * (attempt + 1));
              continue;
            }
          }
          throw new EraApiError(message, status, code, payload, issues);
        }

        if (payload === undefined) {
          throw new EraApiError("ERA API returned an empty response", response.status, "invalid_response");
        }

        return payload as ApiResponse<T>;
      } catch (error) {
        if (error instanceof EraApiError) {
          const shouldRetry = (error.status === 429 || error.status >= 500) && attempt < this.maxRetries;
          if (shouldRetry) {
            lastError = error;
            await sleep(this.retryDelayMs * (attempt + 1));
            continue;
          }
          throw error;
        }
        throw error;
      }
    }
    throw lastError ?? new EraApiError("ERA API request failed after retries", 0, "request_failed");
  }

  /* ------------------------------------------------------------------ */
  /* Helpers                                                            */
  /* ------------------------------------------------------------------ */

  private extractData<T>(response: ApiResponse<T>): T {
    if (!isSuccessResponse(response)) {
      throw new EraApiError(
        response.error.message,
        0,
        response.error.code,
        response.error,
        response.error.issues
      );
    }
    return response.data;
  }

  private paginate<T>(items: T[], pagination: PaginationMeta): PaginatedResponse<T> {
    return { items, pagination };
  }

  /* ------------------------------------------------------------------ */
  /* Payments                                                           */
  /* ------------------------------------------------------------------ */

  initiatePayment(payment: PaymentRequest): Promise<{ result: PaymentResult; fromCache: boolean }> {
    return this.request<{ result: PaymentResult; fromCache: boolean }>(
      "/v1/payments/initiate",
      "POST",
      payment,
      payment.idempotencyKey
    ).then((r) => this.extractData(r));
  }

  verifyPayment(
    transactionId: string,
    providerReference?: string
  ): Promise<{ result: PaymentResult }> {
    return this.request<{ result: PaymentResult }>(
      "/v1/payments/verify",
      "POST",
      { transactionId, providerReference }
    ).then((r) => this.extractData(r));
  }

  capturePayment(transactionId: string, amount: number): Promise<{ result: PaymentResult }> {
    return this.request<{ result: PaymentResult }>(
      `/v1/payments/${encodeURIComponent(transactionId)}/capture`,
      "POST",
      { amount }
    ).then((r) => this.extractData(r));
  }

  refundPayment(transactionId: string, amount: number): Promise<{ result: PaymentResult; refund: { id: string; status: string }; fromCache: boolean }> {
    return this.request<{ result: PaymentResult; refund: { id: string; status: string }; fromCache: boolean }>(
      `/v1/payments/${encodeURIComponent(transactionId)}/refund`,
      "POST",
      { amount }
    ).then((r) => this.extractData(r));
  }

  getPayment(transactionId: string): Promise<PaymentSnapshot> {
    return this.request<PaymentSnapshot>(`/v1/payments/${encodeURIComponent(transactionId)}`, "GET").then((r) => this.extractData(r));
  }

  listPayments(merchantId: string, options?: {
    page?: number; limit?: number; status?: string; currency?: Currency;
    search?: string; from?: string; to?: string; minAmount?: number; maxAmount?: number;
  }): Promise<{ payments: PaymentSnapshot[]; pagination: PaginationMeta }> {
    const params = new URLSearchParams();
    if (options?.page) params.set("page", String(options.page));
    if (options?.limit) params.set("limit", String(options.limit));
    if (options?.status) params.set("status", options.status);
    if (options?.currency) params.set("currency", options.currency);
    if (options?.search) params.set("search", options.search);
    if (options?.from) params.set("from", options.from);
    if (options?.to) params.set("to", options.to);
    if (options?.minAmount !== undefined) params.set("minAmount", String(options.minAmount));
    if (options?.maxAmount !== undefined) params.set("maxAmount", String(options.maxAmount));
    const path = `/v1/payments?${params.toString()}`;
    return this.request<{ transactions: PaymentSnapshot[]; pagination: PaginationMeta }>(path, "GET")
      .then((r) => this.extractData(r))
      .then(({ transactions, pagination }) => ({ payments: transactions, pagination }));
  }

  /* ------------------------------------------------------------------ */
  /* Refunds                                                            */
  /* ------------------------------------------------------------------ */

  listRefunds(merchantId: string, options?: { page?: number; limit?: number }): Promise<RefundListResponse> {
    const params = new URLSearchParams();
    if (options?.page) params.set("page", String(options.page));
    if (options?.limit) params.set("limit", String(options.limit));
    return this.request<{ refunds: Refund[]; pagination: PaginationMeta }>(
      `/v1/refunds?${params.toString()}`,
      "GET"
    ).then((r) => this.extractData(r))
    .then(({ refunds, pagination }) => this.paginate(refunds, pagination));
  }

  /* ------------------------------------------------------------------ */
  /* Transfers                                                          */
  /* ------------------------------------------------------------------ */

  createTransfer(transfer: TransferCreateInput): Promise<{ result: Transfer; fromCache: boolean }> {
    return this.request<{ result: Transfer; fromCache: boolean }>(
      "/v1/transfers/create",
      "POST",
      transfer,
      transfer.idempotencyKey
    ).then((r) => this.extractData(r));
  }

  verifyTransfer(transferId: string): Promise<{ result: Transfer }> {
    return this.request<{ result: Transfer }>(
      `/v1/transfers/${encodeURIComponent(transferId)}/verify`,
      "POST"
    ).then((r) => this.extractData(r));
  }

  listTransfers(options?: { limit?: number }): Promise<TransferListResponse> {
    const params = new URLSearchParams();
    if (options?.limit) params.set("limit", String(options.limit));
    return this.request<{ transfers: Transfer[] }>(`/v1/transfers?${params.toString()}`, "GET")
      .then((r) => this.extractData(r))
      .then(({ transfers }) => this.paginate(transfers, { page: 1, limit: options?.limit ?? 50, total: transfers.length, totalPages: 1 }));
  }

  getTransfer(transferId: string): Promise<Transfer> {
    return this.request<{ transfer: Transfer }>(`/v1/transfers/${encodeURIComponent(transferId)}`, "GET")
      .then((r) => this.extractData(r))
      .then(({ transfer }) => transfer);
  }

  /* ------------------------------------------------------------------ */
  /* Chargebacks                                                        */
  /* ------------------------------------------------------------------ */

  createChargeback(chargeback: ChargebackCreateInput): Promise<{ result: Chargeback }> {
    return this.request<{ result: Chargeback }>("/v1/chargebacks/create", "POST", chargeback)
      .then((r) => this.extractData(r));
  }

  listChargebacks(options?: { limit?: number }): Promise<ChargebackListResponse> {
    const params = new URLSearchParams();
    if (options?.limit) params.set("limit", String(options.limit));
    return this.request<{ chargebacks: Chargeback[] }>(`/v1/chargebacks?${params.toString()}`, "GET")
      .then((r) => this.extractData(r))
      .then(({ chargebacks }) => this.paginate(chargebacks, { page: 1, limit: options?.limit ?? 50, total: chargebacks.length, totalPages: 1 }));
  }

  getChargeback(chargebackId: string): Promise<Chargeback> {
    return this.request<{ chargeback: Chargeback }>(`/v1/chargebacks/${encodeURIComponent(chargebackId)}`, "GET")
      .then((r) => this.extractData(r))
      .then(({ chargeback }) => chargeback);
  }

  contestChargeback(chargebackId: string, evidence: Record<string, unknown>): Promise<{ result: Chargeback }> {
    return this.request<{ result: Chargeback }>(
      `/v1/chargebacks/${encodeURIComponent(chargebackId)}/contest`,
      "POST",
      { evidence }
    ).then((r) => this.extractData(r));
  }

  acceptChargeback(chargebackId: string): Promise<{ result: Chargeback }> {
    return this.request<{ result: Chargeback }>(
      `/v1/chargebacks/${encodeURIComponent(chargebackId)}/accept`,
      "POST"
    ).then((r) => this.extractData(r));
  }

  resolveChargeback(chargebackId: string, won: boolean): Promise<{ result: Chargeback }> {
    return this.request<{ result: Chargeback }>(
      `/v1/chargebacks/${encodeURIComponent(chargebackId)}/resolve`,
      "POST",
      { won }
    ).then((r) => this.extractData(r));
  }

  /* ------------------------------------------------------------------ */
  /* API Keys                                                           */
  /* ------------------------------------------------------------------ */

  listApiKeys(): Promise<ApiKeyListResponse> {
    return this.request<{ apiKeys: ApiKey[] }>("/v1/api-keys", "GET")
      .then((r) => this.extractData(r))
      .then(({ apiKeys }) => ({ items: apiKeys }));
  }

  createApiKey(input: ApiKeyCreateInput): Promise<{ apiKey: ApiKey & { key: string } }> {
    return this.request<{ apiKey: ApiKey & { key: string } }>("/v1/api-keys", "POST", input)
      .then((r) => this.extractData(r));
  }

  rotateApiKey(apiKeyId: string): Promise<{ apiKey: ApiKey & { key: string } }> {
    return this.request<{ apiKey: ApiKey & { key: string } }>(
      `/v1/api-keys/${encodeURIComponent(apiKeyId)}/rotate`,
      "POST"
    ).then((r) => this.extractData(r));
  }

  revokeApiKey(apiKeyId: string): Promise<void> {
    return this.request<never>(`/v1/api-keys/${encodeURIComponent(apiKeyId)}`, "DELETE")
      .then(() => {});
  }

  listApiKeyAudit(): Promise<{ events: unknown[] }> {
    return this.request<{ events: unknown[] }>("/v1/api-keys/audit", "GET").then((r) => this.extractData(r));
  }

  /* ------------------------------------------------------------------ */
  /* Webhooks                                                           */
  /* ------------------------------------------------------------------ */

  listWebhookEndpoints(): Promise<WebhookEndpointListResponse> {
    return this.request<{ endpoints: WebhookEndpoint[] }>("/v1/webhooks", "GET")
      .then((r) => this.extractData(r))
      .then(({ endpoints }) => ({ items: endpoints }));
  }

  createWebhookEndpoint(input: WebhookEndpointCreateInput): Promise<{ endpoint: WebhookEndpoint }> {
    return this.request<{ endpoint: WebhookEndpoint }>("/v1/webhooks", "POST", input).then((r) => this.extractData(r));
  }

  listWebhookDeliveries(endpointId: string, limit?: number): Promise<WebhookDeliveryListResponse> {
    const params = new URLSearchParams();
    if (limit) params.set("limit", String(limit));
    return this.request<{ deliveries: WebhookDelivery[] }>(
      `/v1/webhooks/${encodeURIComponent(endpointId)}/deliveries?${params.toString()}`,
      "GET"
    ).then((r) => this.extractData(r))
    .then(({ deliveries }) => ({ items: deliveries }));
  }

  replayWebhookDelivery(deliveryId: string): Promise<{ delivery: WebhookDelivery }> {
    return this.request<{ delivery: WebhookDelivery }>(
      `/v1/webhooks/deliveries/${encodeURIComponent(deliveryId)}/replay`,
      "POST"
    ).then((r) => this.extractData(r));
  }

  updateWebhookEndpoint(endpointId: string, input: WebhookEndpointUpdateInput): Promise<{ endpoint: WebhookEndpoint }> {
    return this.request<{ endpoint: WebhookEndpoint }>(
      `/v1/webhooks/${encodeURIComponent(endpointId)}`,
      "PATCH",
      input
    ).then((r) => this.extractData(r));
  }

  deleteWebhookEndpoint(endpointId: string): Promise<void> {
    return this.request<never>(`/v1/webhooks/${encodeURIComponent(endpointId)}`, "DELETE").then(() => {});
  }

  /* ------------------------------------------------------------------ */
  /* Refund policies                                                    */
  /* ------------------------------------------------------------------ */

  createRefundPolicy(input: {
    maxRefundPercentage?: number;
    maxRefundAmount?: number;
    allowPartialRefunds?: boolean;
    refundWindowDays?: number;
  }): Promise<{ policy: unknown }> {
    return this.request<{ policy: unknown }>("/v1/refund-policies", "POST", input).then((r) => this.extractData(r));
  }

  getRefundPolicy(): Promise<{ policy: unknown }> {
    return this.request<{ policy: unknown }>("/v1/refund-policies", "GET").then((r) => this.extractData(r));
  }

  updateRefundPolicy(input: {
    maxRefundPercentage?: number;
    maxRefundAmount?: number;
    allowPartialRefunds?: boolean;
    refundWindowDays?: number;
  }): Promise<{ policy: unknown }> {
    return this.request<{ policy: unknown }>("/v1/refund-policies", "PATCH", input).then((r) => this.extractData(r));
  }

  /* ------------------------------------------------------------------ */
  /* Reconciliation                                                     */
  /* ------------------------------------------------------------------ */

  reconcileTransaction(input: {
    transactionId: string;
    expectedStatus: string;
    expectedAmount: number;
    expectedProviderRef?: string;
  }): Promise<{ record: unknown }> {
    return this.request<{ record: unknown }>(
      `/v1/reconciliation/${encodeURIComponent(input.transactionId)}`,
      "POST",
      {
        expectedStatus: input.expectedStatus,
        expectedAmount: input.expectedAmount,
        expectedProviderRef: input.expectedProviderRef,
      }
    ).then((r) => this.extractData(r));
  }

  verifyProviderReconciliation(transactionId: string): Promise<{ record: unknown }> {
    return this.request<{ record: unknown }>(
      `/v1/reconciliation/${encodeURIComponent(transactionId)}/verify-provider`,
      "POST",
      {}
    ).then((r) => this.extractData(r));
  }

  listReconciliationMismatches(limit?: number): Promise<{ mismatches: unknown[] }> {
    const params = new URLSearchParams();
    if (limit) params.set("limit", String(limit));
    return this.request<{ mismatches: unknown[] }>(
      `/v1/reconciliation/mismatches?${params.toString()}`,
      "GET"
    ).then((r) => this.extractData(r));
  }

  resolveReconciliation(reconciliationId: string): Promise<void> {
    return this.request<never>(
      `/v1/reconciliation/${encodeURIComponent(reconciliationId)}/resolve`,
      "POST"
    ).then(() => {});
  }

  /* ------------------------------------------------------------------ */
  /* Settlements                                                        */
  /* ------------------------------------------------------------------ */

  listSettlements(options?: { limit?: number }): Promise<SettlementListResponse> {
    const params = new URLSearchParams();
    if (options?.limit) params.set("limit", String(options.limit));
    return this.request<{ settlements: SettlementBatch[] }>(`/v1/settlements?${params.toString()}`, "GET")
      .then((r) => this.extractData(r))
      .then(({ settlements }) => ({ items: settlements }));
  }

  getSettlement(settlementId: string): Promise<SettlementBatch> {
    return this.request<{ settlement: SettlementBatch }>(`/v1/settlements/${encodeURIComponent(settlementId)}`, "GET")
      .then((r) => this.extractData(r))
      .then(({ settlement }) => settlement);
  }

  /* ------------------------------------------------------------------ */
  /* Outbox DLQ                                                         */
  /* ------------------------------------------------------------------ */

  listOutboxDLQ(limit?: number): Promise<{ dlq: unknown[] }> {
    const params = new URLSearchParams();
    if (limit) params.set("limit", String(limit));
    return this.request<{ dlq: unknown[] }>(`/v1/outbox/dlq?${params.toString()}`, "GET").then((r) => this.extractData(r));
  }

  /* ------------------------------------------------------------------ */
  /* Customers                                                          */
  /* ------------------------------------------------------------------ */

  createCustomer(input: CustomerCreateInput): Promise<{ customer: Customer }> {
    return this.request<{ customer: Customer }>("/v1/customers", "POST", input).then((r) => this.extractData(r));
  }

  listCustomers(options?: { page?: number; limit?: number }): Promise<CustomerListResponse> {
    const params = new URLSearchParams();
    if (options?.page) params.set("page", String(options.page));
    if (options?.limit) params.set("limit", String(options.limit));
    return this.request<{ customers: Customer[]; pagination: PaginationMeta }>(
      `/v1/customers?${params.toString()}`,
      "GET"
    ).then((r) => this.extractData(r))
    .then(({ customers, pagination }) => this.paginate(customers, pagination));
  }

  getCustomer(customerId: string): Promise<Customer> {
    return this.request<{ customer: Customer }>(`/v1/customers/${encodeURIComponent(customerId)}`, "GET")
      .then((r) => this.extractData(r))
      .then(({ customer }) => customer);
  }

  updateCustomer(customerId: string, input: CustomerUpdateInput): Promise<{ customer: Customer }> {
    return this.request<{ customer: Customer }>(
      `/v1/customers/${encodeURIComponent(customerId)}`,
      "PATCH",
      input
    ).then((r) => this.extractData(r));
  }

  deleteCustomer(customerId: string): Promise<void> {
    return this.request<never>(`/v1/customers/${encodeURIComponent(customerId)}`, "DELETE").then(() => {});
  }

  /* ------------------------------------------------------------------ */
  /* Customer payment methods                                           */
  /* ------------------------------------------------------------------ */

  listCustomerPaymentMethods(customerId: string): Promise<{ paymentMethods: CustomerPaymentMethod[] }> {
    return this.request<{ paymentMethods: CustomerPaymentMethod[] }>(
      `/v1/customers/${encodeURIComponent(customerId)}/payment-methods`,
      "GET"
    ).then((r) => this.extractData(r));
  }

  createCustomerPaymentMethod(customerId: string, input: CustomerPaymentMethodCreateInput): Promise<{ paymentMethod: CustomerPaymentMethod }> {
    return this.request<{ paymentMethod: CustomerPaymentMethod }>(
      `/v1/customers/${encodeURIComponent(customerId)}/payment-methods`,
      "POST",
      input
    ).then((r) => this.extractData(r));
  }

  deleteCustomerPaymentMethod(customerId: string, paymentMethodId: string): Promise<void> {
    return this.request<never>(
      `/v1/customers/${encodeURIComponent(customerId)}/payment-methods/${encodeURIComponent(paymentMethodId)}`,
      "DELETE"
    ).then(() => {});
  }

  /* ------------------------------------------------------------------ */
  /* Checkout sessions                                                  */
  /* ------------------------------------------------------------------ */

  createCheckoutSession(input: CheckoutSessionCreateInput): Promise<{ session: CheckoutSession }> {
    return this.request<{ session: CheckoutSession }>("/v1/checkout/sessions", "POST", input).then((r) => this.extractData(r));
  }

  listCheckoutSessions(options?: { page?: number; limit?: number }): Promise<CheckoutSessionListResponse> {
    const params = new URLSearchParams();
    if (options?.page) params.set("page", String(options.page));
    if (options?.limit) params.set("limit", String(options.limit));
    return this.request<{ sessions: CheckoutSession[]; pagination: PaginationMeta }>(
      `/v1/checkout/sessions?${params.toString()}`,
      "GET"
    ).then((r) => this.extractData(r))
    .then(({ sessions, pagination }) => this.paginate(sessions, pagination));
  }

  getCheckoutSession(sessionId: string): Promise<CheckoutSession> {
    return this.request<{ session: CheckoutSession }>(`/v1/checkout/sessions/${encodeURIComponent(sessionId)}`, "GET")
      .then((r) => this.extractData(r))
      .then(({ session }) => session);
  }

  updateCheckoutSession(sessionId: string, status: "open" | "completed" | "expired" | "canceled"): Promise<{ session: CheckoutSession }> {
    return this.request<{ session: CheckoutSession }>(
      `/v1/checkout/sessions/${encodeURIComponent(sessionId)}`,
      "PATCH",
      { status }
    ).then((r) => this.extractData(r));
  }

  /* ------------------------------------------------------------------ */
  /* Payment links                                                      */
  /* ------------------------------------------------------------------ */

  createPaymentLink(input: PaymentLinkCreateInput): Promise<{ link: PaymentLink }> {
    return this.request<{ link: PaymentLink }>("/v1/payment-links", "POST", input).then((r) => this.extractData(r));
  }

  listPaymentLinks(options?: { page?: number; limit?: number }): Promise<PaymentLinkListResponse> {
    const params = new URLSearchParams();
    if (options?.page) params.set("page", String(options.page));
    if (options?.limit) params.set("limit", String(options.limit));
    return this.request<{ links: PaymentLink[]; pagination: PaginationMeta }>(
      `/v1/payment-links?${params.toString()}`,
      "GET"
    ).then((r) => this.extractData(r))
    .then(({ links, pagination }) => this.paginate(links, pagination));
  }

  getPaymentLink(linkId: string): Promise<PaymentLink> {
    return this.request<{ link: PaymentLink }>(`/v1/payment-links/${encodeURIComponent(linkId)}`, "GET")
      .then((r) => this.extractData(r))
      .then(({ link }) => link);
  }

  updatePaymentLink(linkId: string, status: "active" | "disabled" | "expired"): Promise<{ link: PaymentLink }> {
    return this.request<{ link: PaymentLink }>(
      `/v1/payment-links/${encodeURIComponent(linkId)}`,
      "PATCH",
      { status }
    ).then((r) => this.extractData(r));
  }

  /* ------------------------------------------------------------------ */
  /* Payouts                                                            */
  /* ------------------------------------------------------------------ */

  /** @deprecated Payout creation is disabled until available funds and provider execution are verified. */
  createPayout(input: PayoutCreateInput): Promise<{ payout: Payout }> {
    return this.request<{ payout: Payout }>("/v1/payouts", "POST", input, input.idempotencyKey)
      .then((r) => this.extractData(r));
  }

  listPayouts(options?: { page?: number; limit?: number }): Promise<PayoutListResponse> {
    const params = new URLSearchParams();
    if (options?.page) params.set("page", String(options.page));
    if (options?.limit) params.set("limit", String(options.limit));
    return this.request<{ payouts: Payout[]; pagination: PaginationMeta }>(
      `/v1/payouts?${params.toString()}`,
      "GET"
    ).then((r) => this.extractData(r))
    .then(({ payouts, pagination }) => this.paginate(payouts, pagination));
  }

  getPayout(payoutId: string): Promise<Payout> {
    return this.request<{ payout: Payout }>(`/v1/payouts/${encodeURIComponent(payoutId)}`, "GET")
      .then((r) => this.extractData(r))
      .then(({ payout }) => payout);
  }

  /** @deprecated Payout status can only be changed by verified provider processing. */
  updatePayout(payoutId: string, input: {
    status?: "pending" | "authorized" | "completed" | "failed" | "canceled";
    providerReference?: string;
    failureReason?: string;
  }): Promise<{ payout: Payout }> {
    return this.request<{ payout: Payout }>(
      `/v1/payouts/${encodeURIComponent(payoutId)}`,
      "PATCH",
      input
    ).then((r) => this.extractData(r));
  }

  /* ------------------------------------------------------------------ */
  /* Balances                                                           */
  /* ------------------------------------------------------------------ */

  listBalances(): Promise<{ balances: MerchantBalance[] }> {
    return this.request<{ balances: MerchantBalance[] }>("/v1/balances", "GET").then((r) => this.extractData(r));
  }

  getBalance(currency: Currency): Promise<{ balance: MerchantBalance }> {
    return this.request<{ balance: MerchantBalance }>(`/v1/balances/${encodeURIComponent(currency)}`, "GET")
      .then((r) => this.extractData(r));
  }

  /* ------------------------------------------------------------------ */
  /* Wallets                                                            */
  /* ------------------------------------------------------------------ */

  createWallet(input: WalletCreateInput): Promise<{ wallet: WalletAccount }> {
    return this.request<{ wallet: WalletAccount }>("/v1/wallets", "POST", input)
      .then((r) => this.extractData(r));
  }

  listWallets(): Promise<{ wallets: WalletAccount[] }> {
    return this.request<{ wallets: WalletAccount[] }>("/v1/wallets", "GET")
      .then((r) => this.extractData(r));
  }

  getWallet(walletId: string): Promise<WalletAccount> {
    return this.request<{ wallet: WalletAccount }>(`/v1/wallets/${encodeURIComponent(walletId)}`, "GET")
      .then((r) => this.extractData(r))
      .then(({ wallet }) => wallet);
  }

  transferWallet(walletId: string, input: WalletTransferInput): Promise<{
    transfer: WalletTransfer;
    replayed: boolean;
  }> {
    return this.request<{ transfer: WalletTransfer; replayed: boolean }>(
      `/v1/wallets/${encodeURIComponent(walletId)}/transfers`,
      "POST",
      input,
      input.idempotencyKey
    ).then((r) => this.extractData(r));
  }

  /** @deprecated Direct balance credits are disabled; use verified funding workflows. */
  creditBalance(currency: Currency, amount: number): Promise<{ balance: MerchantBalance }> {
    return this.request<{ balance: MerchantBalance }>(`/v1/balances/${encodeURIComponent(currency)}/credit`, "POST", { amount })
      .then((r) => this.extractData(r));
  }

  /** @deprecated Direct balance debits are disabled; use authorized payout workflows. */
  debitBalance(currency: Currency, amount: number): Promise<{ balance: MerchantBalance }> {
    return this.request<{ balance: MerchantBalance }>(`/v1/balances/${encodeURIComponent(currency)}/debit`, "POST", { amount })
      .then((r) => this.extractData(r));
  }

  /* ------------------------------------------------------------------ */
  /* Invoices                                                           */
  /* ------------------------------------------------------------------ */

  createInvoice(input: InvoiceCreateInput): Promise<{ invoice: Invoice }> {
    return this.request<{ invoice: Invoice }>("/v1/invoices", "POST", input).then((r) => this.extractData(r));
  }

  listInvoices(options?: { page?: number; limit?: number }): Promise<InvoiceListResponse> {
    const params = new URLSearchParams();
    if (options?.page) params.set("page", String(options.page));
    if (options?.limit) params.set("limit", String(options.limit));
    return this.request<{ invoices: Invoice[]; pagination: PaginationMeta }>(
      `/v1/invoices?${params.toString()}`,
      "GET"
    ).then((r) => this.extractData(r))
    .then(({ invoices, pagination }) => this.paginate(invoices, pagination));
  }

  getInvoice(invoiceId: string): Promise<{ invoice: Invoice; items: InvoiceItem[] }> {
    return this.request<{ invoice: Invoice; items: InvoiceItem[] }>(`/v1/invoices/${encodeURIComponent(invoiceId)}`, "GET")
      .then((r) => this.extractData(r));
  }

  updateInvoice(invoiceId: string, status: "draft" | "open" | "paid" | "void" | "uncollectible"): Promise<{ invoice: Invoice }> {
    return this.request<{ invoice: Invoice }>(
      `/v1/invoices/${encodeURIComponent(invoiceId)}`,
      "PATCH",
      { status }
    ).then((r) => this.extractData(r));
  }

  createInvoiceItem(invoiceId: string, input: InvoiceItemCreateInput): Promise<{ item: InvoiceItem }> {
    return this.request<{ item: InvoiceItem }>(
      `/v1/invoices/${encodeURIComponent(invoiceId)}/items`,
      "POST",
      input
    ).then((r) => this.extractData(r));
  }

  /* ------------------------------------------------------------------ */
  /* Reports                                                            */
  /* ------------------------------------------------------------------ */

  createReport(input: ReportCreateInput): Promise<{ report: Report }> {
    return this.request<{ report: Report }>("/v1/reports", "POST", input).then((r) => this.extractData(r));
  }

  listReports(options?: { page?: number; limit?: number }): Promise<ReportListResponse> {
    const params = new URLSearchParams();
    if (options?.page) params.set("page", String(options.page));
    if (options?.limit) params.set("limit", String(options.limit));
    return this.request<{ reports: Report[]; pagination: PaginationMeta }>(
      `/v1/reports?${params.toString()}`,
      "GET"
    ).then((r) => this.extractData(r))
    .then(({ reports, pagination }) => this.paginate(reports, pagination));
  }

  getReport(reportId: string): Promise<Report> {
    return this.request<{ report: Report }>(`/v1/reports/${encodeURIComponent(reportId)}`, "GET")
      .then((r) => this.extractData(r))
      .then(({ report }) => report);
  }

  /* ------------------------------------------------------------------ */
  /* Developer platform                                                 */
  /* ------------------------------------------------------------------ */

  registerDeveloper(input: DeveloperRegisterInput): Promise<{ developer: Developer }> {
    return this.request<{ developer: Developer }>("/v1/developers/register", "POST", input).then((r) => this.extractData(r));
  }

  getDeveloperProfile(): Promise<{ developer: Developer }> {
    return this.request<{ developer: Developer }>("/v1/developers/me", "GET").then((r) => this.extractData(r));
  }

  listDeveloperProjects(): Promise<DeveloperProjectListResponse> {
    return this.request<{ projects: DeveloperProject[] }>("/v1/projects", "GET")
      .then((r) => this.extractData(r))
      .then(({ projects }) => ({ items: projects }));
  }

  createDeveloperProject(input: DeveloperProjectCreateInput): Promise<{ project: DeveloperProject }> {
    return this.request<{ project: DeveloperProject }>("/v1/projects", "POST", input).then((r) => this.extractData(r));
  }

  getDeveloperProject(projectId: string): Promise<{ project: DeveloperProject }> {
    return this.request<{ project: DeveloperProject }>(`/v1/projects/${encodeURIComponent(projectId)}`, "GET")
      .then((r) => this.extractData(r));
  }

  deleteDeveloperProject(projectId: string): Promise<void> {
    return this.request<never>(`/v1/projects/${encodeURIComponent(projectId)}`, "DELETE").then(() => {});
  }

  listProjectEnvironments(projectId: string): Promise<ProjectEnvironmentListResponse> {
    return this.request<{ environments: ProjectEnvironment[] }>(
      `/v1/projects/${encodeURIComponent(projectId)}/environments`,
      "GET"
    ).then((r) => this.extractData(r))
    .then(({ environments }) => ({ items: environments }));
  }

  createProjectEnvironment(projectId: string, input: ProjectEnvironmentCreateInput): Promise<{ environment: ProjectEnvironment }> {
    return this.request<{ environment: ProjectEnvironment }>(
      `/v1/projects/${encodeURIComponent(projectId)}/environments`,
      "POST",
      input
    ).then((r) => this.extractData(r));
  }

  listDeveloperApiKeys(projectId: string): Promise<DeveloperApiKeyListResponse> {
    return this.request<{ apiKeys: DeveloperApiKey[] }>(
      `/v1/projects/${encodeURIComponent(projectId)}/api-keys`,
      "GET"
    ).then((r) => this.extractData(r))
    .then(({ apiKeys }) => ({ items: apiKeys }));
  }

  createDeveloperApiKey(projectId: string, input: DeveloperApiKeyCreateInput): Promise<{ apiKey: DeveloperApiKey & { key: string } }> {
    return this.request<{ apiKey: DeveloperApiKey & { key: string } }>(
      `/v1/projects/${encodeURIComponent(projectId)}/api-keys`,
      "POST",
      input
    ).then((r) => this.extractData(r));
  }

  revokeDeveloperApiKey(apiKeyId: string): Promise<void> {
    return this.request<never>(`/v1/api-keys/${encodeURIComponent(apiKeyId)}`, "DELETE").then(() => {});
  }

  listDeveloperTiers(): Promise<DeveloperTierListResponse> {
    return this.request<{ tiers: DeveloperTier[] }>("/v1/tiers", "GET")
      .then((r) => this.extractData(r))
      .then(({ tiers }) => ({ items: tiers }));
  }
}

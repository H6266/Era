import type {
  AuthenticationResponseJSON,
  PublicKeyCredentialCreationOptionsJSON,
  PublicKeyCredentialRequestOptionsJSON,
  RegistrationResponseJSON,
} from "@simplewebauthn/browser";

export interface MerchantMembership {
  merchantId: string;
  merchantName: string;
  role: "owner" | "admin" | "developer" | "finance" | "viewer" | "operator" | "auditor";
}

export interface PortalSession {
  user: {
    email: string;
    displayName: string;
  };
  onboardingRequired?: boolean;
  memberships: MerchantMembership[];
  selectedMerchantId: string;
  scopes: ApiScope[];
  csrfToken: string;
  environment: "sandbox" | "live" | "unknown";
}

export interface PortalAuthStatus {
  configured: boolean;
  sessionConfigured: boolean;
  providers: {
    google: boolean;
    apple: boolean;
    microsoft: boolean;
    custom: boolean;
  };
  missingConfiguration: {
    session: string[];
    providers: Record<PortalAuthProvider, string[]>;
  };
  invalidConfiguration: string[];
}

export type PortalAuthProvider = keyof PortalAuthStatus["providers"];
export type PortalAuthIntent = "login" | "signup";

export interface PortalAuthActivityEvent {
  provider: PortalAuthProvider | "password";
  event:
    | "login_started"
    | "login_succeeded"
    | "login_denied"
    | "signup_requested"
    | "logout"
    | "identity_linked"
    | "identity_unlinked";
  outcome: "started" | "success" | "denied" | "pending";
  reason_code: string | null;
  request_id: string;
  created_at: string;
}

export interface PortalIdentity {
  provider: PortalAuthProvider | "password" | "other";
  linkedAt: string;
}

export interface AuthRegisterRequest {
  fullName: string;
  email: string;
  countryCode: string;
  password: string;
  acceptedTerms: boolean;
  acceptedPrivacy: boolean;
  testSignupAcknowledged?: true;
}

export interface AuthRegisterResponse {
  requiresOtp: boolean;
  email: string;
  expiresAt: string;
  message: string;
}

export interface AuthLoginRequest {
  email: string;
  password: string;
}

export interface AuthLoginResponse {
  requiresOtp: boolean;
  email: string;
  expiresAt: string;
  message: string;
}

export interface PortalOnboardingBusiness {
  legalName: string;
  tradingName?: string | null;
  country: string;
  businessType: "registered_company" | "sole_proprietor" | "freelancer" | "partnership" | "other";
  industry?: string | null;
  kybStatus: string;
  createdAt?: string;
}

export interface PortalOnboardingBusinessResponse {
  business: PortalOnboardingBusiness | null;
}

export interface AuthVerifyOtpRequest {
  email: string;
  otp: string;
  purpose: "login" | "signup" | "password_reset" | "email_change";
}

export interface AuthVerifyOtpResponse {
  requiresMfa?: boolean;
  emailVerified?: boolean;
  sessionCreated?: boolean;
  onboardingRequired?: boolean;
  user?: {
    id: string;
    email: string;
    displayName: string;
  };
  memberships?: MerchantMembership[];
  hasMembership?: boolean;
  selectedMerchantId?: string;
  message: string;
}

export interface AuthMfaLoginChallengeResponse {
  sessionCreated: boolean;
  onboardingRequired?: boolean;
  selectedMerchantId?: string | null;
  message: string;
}

export interface AuthVerifyEmailRequest {
  email: string;
  token: string;
}

export interface AuthVerifyEmailResponse {
  emailVerified: boolean;
  message: string;
}

export interface AuthResendOtpRequest {
  email: string;
  purpose: "login" | "signup" | "password_reset" | "email_change";
}

export interface AuthResendOtpResponse {
  requiresOtp: boolean;
  email: string;
  expiresAt: string;
  message: string;
}

export interface AuthPhoneVerifyRequest {
  phone: string;
  purpose: "login" | "signup" | "password_reset" | "phone_add";
}

export interface AuthPhoneVerifyResponse {
  requiresOtp: boolean;
  phone: string;
  expiresAt: string;
  message: string;
}

export interface AuthPhoneVerifyOtpRequest {
  phone: string;
  otp: string;
  purpose: "login" | "signup" | "password_reset" | "phone_add" | "phone_verify";
}

export interface AuthPhoneVerifyOtpResponse {
  phoneVerified: boolean;
  phone: string;
  message: string;
}

export interface AuthPhoneResendRequest {
  phone: string;
  purpose: "login" | "signup" | "password_reset" | "phone_add";
}

export interface AuthPhoneResendResponse {
  requiresOtp: boolean;
  phone: string;
  expiresAt: string;
  message: string;
}

export interface AuthPasswordResetRequest {
  email: string;
}

export interface AuthPasswordResetResponse {
  message: string;
}

export interface AuthPasswordResetConfirm {
  token: string;
  password: string;
}

export interface AuthPasswordResetConfirmResponse {
  message: string;
}

export interface AuthSessionRecord {
  id: string;
  merchantId: string;
  authProvider: string;
  expiresAt: string;
  createdAt: string;
  lastSeenAt: string;
  isCurrent: boolean;
  ipAddress: string | null;
  userAgent: string | null;
}

export interface AuthSessionsResponse {
  sessions: AuthSessionRecord[];
}

export interface MfaMethod {
  id: string;
  methodType: "totp" | "webauthn" | "sms";
  name: string;
  isVerified: boolean;
  isPrimary: boolean;
  lastUsedAt: string | null;
}

export interface AuthMfaMethodsResponse {
  methods: MfaMethod[];
  primaryMethod: string | null;
}

export interface AuthMfaTotpEnrollRequest {
  name: string;
}

export interface AuthMfaTotpEnrollResponse {
  methodId: string;
  secret: string;
  provisioningUri: string;
  isPrimary: boolean;
  message: string;
}

export interface AuthMfaTotpVerifyRequest {
  methodId: string;
  code: string;
}

export interface AuthMfaTotpVerifyResponse {
  message: string;
}

export interface AuthMfaRecoveryCodesResponse {
  codes: string[];
  message: string;
}

export interface AuthMfaRemoveMethodResponse {
  message: string;
}

export interface BusinessProfile {
  id: string;
  merchantId: string;
  legalName: string;
  tradingName: string | null;
  country: string;
  businessType: string;
  industry: string | null;
  registrationNumber: string | null;
  taxIdentificationNumber: string | null;
  registeredAddressLine1: string | null;
  registeredAddressLine2: string | null;
  registeredAddressCity: string | null;
  registeredAddressState: string | null;
  registeredAddressPostalCode: string | null;
  registeredAddressCountry: string | null;
  operatingAddressLine1: string | null;
  operatingAddressLine2: string | null;
  operatingAddressCity: string | null;
  operatingAddressState: string | null;
  operatingAddressPostalCode: string | null;
  operatingAddressCountry: string | null;
  website: string | null;
  contactEmail: string | null;
  contactPhone: string | null;
  registrationDate: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface KybApplication {
  id: string;
  merchantId: string;
  userId: string | null;
  status: string;
  submittedAt: string | null;
  reviewedAt: string | null;
  reviewedBy: string | null;
  rejectionReason: string | null;
  additionalInfoRequestedAt: string | null;
  expiresAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface KybDocument {
  id: string;
  kybApplicationId: string;
  merchantId: string;
  documentType: string;
  documentName: string;
  storageKey: string;
  contentType: string;
  sizeBytes: number;
  sha256: string;
  status: string;
  reviewedBy: string | null;
  rejectionReason: string | null;
  reviewedAt: string | null;
  expiresAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface Invitation {
  id: string;
  merchantId: string;
  invitedByUserId: string;
  invitedEmail: string;
  role: string;
  status: string;
  tokenHash: string;
  expiresAt: string;
  acceptedAt: string | null;
  revokedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface OnboardingStatus {
  emailVerified: boolean;
  phoneVerified: boolean;
  mfaEnrolled: boolean;
  businessProfileComplete: boolean;
  kybStatus: string | null;
  kybApplication: KybApplication | null;
  hasMembership: boolean;
  nextAction: string;
}

export type ApiScope =
  | "payments:write"
  | "payments:read"
  | "refunds:read"
  | "refunds:write"
  | "webhooks:write"
  | "webhooks:read"
  | "policies:write"
  | "policies:read"
  | "transfers:write"
  | "transfers:read"
  | "chargebacks:write"
  | "reconciliation:write"
  | "reconciliation:read"
  | "operations:read"
  | "operations:write"
  | "settlements:read"
  | "api_keys:read"
  | "api_keys:write";

export interface ApiKeyRecord {
  id: string;
  key_prefix: string;
  name: string;
  scopes: ApiScope[];
  status: "active" | "revoked" | "expired";
  expires_at: string | null;
  last_used_at: string | null;
  created_at: string;
}

export interface ApiKeyAuditEvent {
  id: string;
  api_key_id: string;
  actor_api_key_id: string | null;
  actor_user_id: string | null;
  action: "created" | "rotated" | "revoked";
  correlation_id: string | null;
  created_at: string;
}

export interface IssuedApiKey {
  id: string;
  key: string;
  prefix: string;
  name: string;
  scopes: ApiScope[];
  expiresAt: string | null;
}

export interface WebhookEndpoint {
  id: string;
  merchantId: string;
  url: string;
  events: string[];
  active: boolean;
  createdAt: string;
  updatedAt: string;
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
  scheduledAt: string | null;
  deliveredAt: string | null;
  createdAt: string;
}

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

export interface ReconciliationRecord {
  id: string;
  transactionId: string;
  expectedStatus: TransactionStatus | null;
  actualStatus: TransactionStatus | null;
  expectedAmount: number | null;
  actualAmount: number | null;
  expectedProviderRef?: string | null;
  actualProviderRef?: string | null;
  status: "pending_evidence" | "matched" | "mismatched" | "resolved" | "ignored";
  resolvedBy?: string | null;
  resolvedAt?: string | null;
  evidenceSource?: string | null;
  evidenceReference?: string | null;
  evidenceIngestedAt?: string | null;
  currency?: string | null;
  actualCurrency?: string | null;
  reconciliationType?: string | null;
  createdAt: string;
}

export interface TransactionListItem {
  id: string;
  status: TransactionStatus;
  amountMinor: string;
  currency: string;
  paymentMethod: string;
  provider: string;
  providerReference: string | null;
  customerId: string | null;
  description: string | null;
  createdAt: string;
  updatedAt: string;
  authorizedAt: string | null;
  capturedAt: string | null;
  settledAt: string | null;
  failureReason: string | null;
}

export type SupportedCurrency = "USD" | "NGN" | "GHS" | "KES" | "UGX" | "ZAR";
export type SupportedPaymentMethod = "card" | "bank_transfer" | "mobile_money" | "ussd" | "qr" | "tap";

export interface PaymentInitiationResult {
  transactionId: string;
  status: TransactionStatus;
  amount: number;
  currency: SupportedCurrency;
  channel: string;
  provider: string;
  providerReference?: string;
  requiresRedirect: boolean;
  redirectUrl?: string;
  failureReason?: string;
}

export interface TransactionDetails extends TransactionListItem {
  merchantId: string;
  refundedAmountMinor: string;
  reservedRefundAmountMinor: string;
  refundableAmountMinor: string;
}

export interface Pagination {
  page: number;
  limit: number;
  total: number;
  totalPages: number;
}

export interface TransactionListFilters {
  page?: number;
  limit?: number;
  status?: TransactionStatus;
  currency?: string;
  search?: string;
  from?: string;
  to?: string;
  minAmount?: number;
  maxAmount?: number;
}

export interface MerchantCurrencySummary {
  currency: string;
  transactionCount: number;
  pendingCount: number;
  pendingAmountMinor: string;
  failedCount: number;
  capturedCount: number;
  settledCount: number;
  refundedCount: number;
  capturedGrossMinor: string;
  refundedMinor: string;
  netCapturedMinor: string;
}

export interface RefundSummary {
  id: string;
  transactionId: string;
  status: "processing" | "completed" | "unknown" | "failed";
  currency: string;
  providerReference: string | null;
  amountMinor: string;
  lastError: string | null;
  createdAt: string;
  source: "refund_record" | "ledger_aggregate";
}

export interface RefundPolicy {
  id: string;
  merchantId: string;
  maxRefundPercentage: number;
  maxRefundAmount: number | null;
  allowPartialRefunds: boolean;
  refundWindowDays: number;
  createdAt: string;
  updatedAt: string;
}

export interface SettlementBatch {
  id: string;
  merchantId: string;
  currency: string;
  totalAmount?: number;
  totalAmountMinor: string;
  transactionCount: number;
  status: "open" | "settled" | "paid";
  settlementType: "t1" | "instant" | "split";
  scheduleAt: string;
  createdAt: string;
  paidAt?: string;
}

export interface TransferRecord {
  id: string;
  merchantId: string;
  sourceAccount: string;
  destinationAccount: string;
  amountMinor: string;
  currency: string;
  status: "pending" | "authorized" | "completed" | "failed" | "cancelled";
  provider: string | null;
  providerReference: string | null;
  description: string | null;
  metadata: unknown;
  idempotencyKey: string;
  failureReason: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ChargebackRecord {
  id: string;
  transactionId: string;
  merchantId: string;
  amountMinor: string;
  currency: string;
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

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string | null = null
  ) {
    super(message);
    this.name = "ApiError";
  }
}

async function request<T>(
  path: string,
  options: RequestInit = {},
  csrfToken?: string
): Promise<T> {
  const headers = new Headers(options.headers);
  headers.set("Accept", "application/json");
  if (options.body && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  if (csrfToken) headers.set("X-CSRF-Token", csrfToken);

  const response = await fetch(path, {
    ...options,
    headers,
    credentials: "include"
  });

  if (!response.ok) {
    let message = `Request failed (${response.status})`;
    let code: string | null = null;
    try {
      const body = (await response.json()) as { error?: string; message?: string };
      message = body.message ?? body.error ?? message;
      code = body.error ?? null;
    } catch {
      // The response body is optional; the HTTP status remains the source of truth.
    }
    throw new ApiError(message, response.status, code);
  }

  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
}

export const portalApi = {
  getAuthStatus: () => request<PortalAuthStatus>("/auth/oidc/status"),
  getIdentities: async () =>
    (await request<{ identities: PortalIdentity[] }>("/auth/identities")).identities,
  startIdentityLink: (provider: Exclude<PortalAuthProvider, "custom">, csrfToken: string) =>
    request<{ authorizationUrl: string }>(
      `/auth/oidc/${encodeURIComponent(provider)}/link`,
      { method: "POST" },
      csrfToken
    ),
  unlinkIdentity: (provider: Exclude<PortalAuthProvider, "custom">, csrfToken: string) =>
    request<void>(
      `/auth/oidc/${encodeURIComponent(provider)}/link`,
      { method: "DELETE" },
      csrfToken
    ),
  getAuthActivity: async () =>
    (await request<{ events: PortalAuthActivityEvent[] }>("/auth/activity")).events,
  getSession: () => request<PortalSession>("/auth/session"),
  getOnboardingBusiness: () =>
    request<PortalOnboardingBusinessResponse>("/v1/auth/onboarding/business"),
  submitOnboardingBusiness: (
    body: Omit<PortalOnboardingBusiness, "kybStatus" | "createdAt">,
    csrfToken: string
  ) => request<PortalOnboardingBusinessResponse & { access: "onboarding_only"; message: string }>(
    "/v1/auth/onboarding/business",
    { method: "POST", body: JSON.stringify(body) },
    csrfToken
  ),
  initiatePayment: (
    body: {
      idempotencyKey: string;
      merchantId: string;
      amount: number;
      currency: SupportedCurrency;
      paymentMethod: SupportedPaymentMethod;
      description?: string;
    },
    csrfToken: string
  ) => request<{ result: PaymentInitiationResult; fromCache: boolean }>(
    "/payments/initiate",
    { method: "POST", body: JSON.stringify(body) },
    csrfToken
  ),
  getMerchantSummary: async () =>
    (await request<{ currencies: MerchantCurrencySummary[] }>("/merchant/summary")).currencies,
  getTransactions: async (filters: TransactionListFilters = {}) => {
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(filters)) {
      if (value !== undefined && value !== "") query.set(key, String(value));
    }
    return request<{ transactions: TransactionListItem[]; pagination: Pagination }>(
      `/payments${query.size ? `?${query.toString()}` : ""}`
    );
  },
  getTransaction: (id: string) =>
    request<TransactionDetails>(`/payments/${encodeURIComponent(id)}`),
  getRefunds: async (page = 1, limit = 25) =>
    request<{ refunds: RefundSummary[]; pagination: Pagination }>(
      `/refunds?page=${page}&limit=${limit}`
    ),
  getRefundPolicy: async () =>
    (await request<{ policy: RefundPolicy }>("/refund-policies")).policy,
  createRefundPolicy: async (
    body: {
      maxRefundPercentage: number;
      maxRefundAmount: number | null;
      allowPartialRefunds: boolean;
      refundWindowDays: number;
    },
    csrfToken: string
  ) =>
    (await request<{ policy: RefundPolicy }>(
      "/refund-policies",
      { method: "POST", body: JSON.stringify(body) },
      csrfToken
    )).policy,
  updateRefundPolicy: async (
    body: Partial<{
      maxRefundPercentage: number;
      maxRefundAmount: number | null;
      allowPartialRefunds: boolean;
      refundWindowDays: number;
    }>,
    csrfToken: string
  ) =>
    (await request<{ policy: RefundPolicy }>(
      "/refund-policies",
      { method: "PATCH", body: JSON.stringify(body) },
      csrfToken
    )).policy,
  getSettlements: async (limit = 50) =>
    (await request<{ settlements: SettlementBatch[] }>(`/settlements?limit=${limit}`)).settlements,
  getSettlement: async (id: string) =>
    (await request<{ settlement: SettlementBatch }>(`/settlements/${encodeURIComponent(id)}`)).settlement,
  getTransfers: async (limit = 50) =>
    (await request<{ transfers: TransferRecord[] }>(`/transfers?limit=${limit}`)).transfers,
  getTransfer: async (id: string) =>
    (await request<{ transfer: TransferRecord }>(`/transfers/${encodeURIComponent(id)}`)).transfer,
  createTransfer: async (
    body: {
      idempotencyKey: string;
      merchantId: string;
      sourceAccount: string;
      destinationAccount: string;
      amount: number;
      currency: string;
      description?: string;
    },
    csrfToken: string
  ) =>
    request<{ result: unknown; fromCache: boolean }>(
      "/transfers/create",
      { method: "POST", body: JSON.stringify(body) },
      csrfToken
    ),
  verifyTransfer: async (id: string, csrfToken: string) =>
    (await request<{ result: unknown }>(
      `/transfers/${encodeURIComponent(id)}/verify`,
      { method: "POST", body: "{}" },
      csrfToken
    )).result,
  getChargebacks: async (limit = 50) =>
    (await request<{ chargebacks: ChargebackRecord[] }>(`/chargebacks?limit=${limit}`)).chargebacks,
  getChargeback: async (id: string) =>
    (await request<{ chargeback: ChargebackRecord }>(`/chargebacks/${encodeURIComponent(id)}`)).chargeback,
  reconcileTransaction: async (
    transactionId: string,
    body: {
      expectedStatus: TransactionStatus;
      expectedAmount: number;
      expectedProviderRef?: string;
    },
    csrfToken: string
  ) =>
    (await request<{ record: ReconciliationRecord }>(
      `/reconciliation/${encodeURIComponent(transactionId)}`,
      { method: "POST", body: JSON.stringify(body) },
      csrfToken
    )).record,
  verifyProviderReconciliation: async (transactionId: string, csrfToken: string) =>
    (await request<{ record: ReconciliationRecord }>(
      `/reconciliation/${encodeURIComponent(transactionId)}/verify-provider`,
      { method: "POST", body: "{}" },
      csrfToken
    )).record,
  createChargeback: async (
    body: {
      transactionId: string;
      merchantId: string;
      amount: number;
      currency: string;
      reason: string;
      evidence?: Record<string, unknown>;
    },
    csrfToken: string
  ) =>
    request<{ result: { chargebackId: string; status: string } }>(
      "/chargebacks/create",
      { method: "POST", body: JSON.stringify(body) },
      csrfToken
    ),
  contestChargeback: async (id: string, evidence: Record<string, unknown>, csrfToken: string) =>
    request<{ result: unknown }>(
      `/chargebacks/${encodeURIComponent(id)}/contest`,
      { method: "POST", body: JSON.stringify({ evidence }) },
      csrfToken
    ),
  acceptChargeback: async (id: string, csrfToken: string) =>
    request<{ result: unknown }>(
      `/chargebacks/${encodeURIComponent(id)}/accept`,
      { method: "POST", body: "{}" },
      csrfToken
    ),
  resolveChargeback: async (id: string, won: boolean, csrfToken: string) =>
    request<{ result: unknown }>(
      `/chargebacks/${encodeURIComponent(id)}/resolve`,
      { method: "POST", body: JSON.stringify({ won }) },
      csrfToken
    ),
  initiateRefund: (id: string, amount: number, idempotencyKey: string, csrfToken: string) =>
    request<{ result: { status: TransactionStatus }; refund: { id: string; status: string }; fromCache: boolean }>(
      `/payments/${encodeURIComponent(id)}/refund`,
      {
        method: "POST",
        headers: { "Idempotency-Key": idempotencyKey },
        body: JSON.stringify({ amount })
      },
      csrfToken
    ),
  getApiKeys: async () => (await request<{ apiKeys: ApiKeyRecord[] }>("/api-keys")).apiKeys,
  getApiKeyAudit: async () => (await request<{ events: ApiKeyAuditEvent[] }>("/api-keys/audit")).events,
  createApiKey: async (body: { name: string; scopes: ApiScope[] }, csrfToken: string) =>
    (await request<{ apiKey: IssuedApiKey }>(
      "/api-keys",
      { method: "POST", body: JSON.stringify(body) },
      csrfToken
    )).apiKey,
  rotateApiKey: async (id: string, csrfToken: string) =>
    (await request<{ apiKey: IssuedApiKey }>(
      `/api-keys/${encodeURIComponent(id)}/rotate`,
      { method: "POST", body: JSON.stringify({}) },
      csrfToken
    )).apiKey,
  revokeApiKey: (id: string, csrfToken: string) =>
    request<void>(
      `/api-keys/${encodeURIComponent(id)}`,
      { method: "DELETE" },
      csrfToken
    ),
  getWebhooks: async () =>
    (await request<{ endpoints: WebhookEndpoint[] }>("/webhooks")).endpoints,
  getWebhookDeliveries: async (endpointId: string) =>
    (await request<{ deliveries: WebhookDelivery[] }>(
      `/webhooks/${encodeURIComponent(endpointId)}/deliveries?limit=50`
    )).deliveries,
  createWebhook: async (
    body: { url: string; secret: string; events: string[] },
    csrfToken: string
  ) =>
    (await request<{ endpoint: WebhookEndpoint }>(
      "/webhooks",
      { method: "POST", body: JSON.stringify(body) },
      csrfToken
    )).endpoint,
  updateWebhook: async (
    id: string,
    body: Partial<Pick<WebhookEndpoint, "url" | "events" | "active">>,
    csrfToken: string
  ) =>
    (await request<{ endpoint: WebhookEndpoint }>(
      `/webhooks/${encodeURIComponent(id)}`,
      { method: "PATCH", body: JSON.stringify(body) },
      csrfToken
    )).endpoint,
  deleteWebhook: (id: string, csrfToken: string) =>
    request<void>(
      `/webhooks/${encodeURIComponent(id)}`,
      { method: "DELETE" },
      csrfToken
    ),
  replayWebhook: async (id: string, csrfToken: string) =>
    (await request<{ delivery: WebhookDelivery }>(
      `/webhooks/deliveries/${encodeURIComponent(id)}/replay`,
      { method: "POST", body: JSON.stringify({}) },
      csrfToken
    )).delivery,
  logout: (csrfToken: string) =>
    request<void>("/auth/logout", { method: "POST" }, csrfToken),
  selectMerchant: (merchantId: string, csrfToken: string) =>
    request<{ selectedMerchantId: string }>(
      "/auth/merchant",
      { method: "POST", body: JSON.stringify({ merchantId }) },
      csrfToken
    ),
  register: (body: AuthRegisterRequest) =>
    request<AuthRegisterResponse>("/v1/auth/register", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  login: (body: AuthLoginRequest) =>
    request<AuthLoginResponse>("/v1/auth/login", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  verifyOtp: (body: AuthVerifyOtpRequest) =>
    request<AuthVerifyOtpResponse>("/v1/auth/verify-otp", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  verifyEmail: (body: AuthVerifyEmailRequest) =>
    request<AuthVerifyEmailResponse>("/v1/auth/verify-email", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  resendOtp: (body: AuthResendOtpRequest) =>
    request<AuthResendOtpResponse>("/v1/auth/resend-otp", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  passwordResetRequest: (body: AuthPasswordResetRequest) =>
    request<AuthPasswordResetResponse>("/v1/auth/password-reset-request", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  passwordResetConfirm: (body: AuthPasswordResetConfirm) =>
    request<AuthPasswordResetConfirmResponse>("/v1/auth/password-reset-confirm", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  getSessions: () => request<AuthSessionsResponse>("/v1/auth/sessions"),
  revokeSession: (sessionId: string, csrfToken: string) =>
    request<void>(
      `/v1/auth/sessions/${encodeURIComponent(sessionId)}/revoke`,
      { method: "POST" },
      csrfToken
    ),
  revokeAllSessions: (csrfToken: string) =>
    request<void>("/v1/auth/sessions/revoke-all", { method: "POST" }, csrfToken),
  getMfaMethods: () => request<AuthMfaMethodsResponse>("/v1/auth/mfa/methods"),
  enrollMfaTotp: (body: AuthMfaTotpEnrollRequest, csrfToken: string) =>
    request<AuthMfaTotpEnrollResponse>("/v1/auth/mfa/totp/enroll", {
      method: "POST",
      body: JSON.stringify(body),
    }, csrfToken),
  verifyMfaTotp: (body: AuthMfaTotpVerifyRequest, csrfToken: string) =>
    request<AuthMfaTotpVerifyResponse>("/v1/auth/mfa/totp/verify", {
      method: "POST",
      body: JSON.stringify(body),
    }, csrfToken),
  createMfaRecoveryCodes: (code: string, csrfToken: string) =>
    request<AuthMfaRecoveryCodesResponse>("/v1/auth/mfa/recovery-codes", {
      method: "POST",
      body: JSON.stringify({ code }),
    }, csrfToken),
  getWebAuthnRegistrationOptions: (csrfToken: string) =>
    request<PublicKeyCredentialCreationOptionsJSON>("/v1/auth/mfa/webauthn/registration/options", {
      method: "POST",
      body: JSON.stringify({}),
    }, csrfToken),
  verifyWebAuthnRegistration: (
    name: string,
    response: RegistrationResponseJSON,
    csrfToken: string
  ) => request<{ methodId: string; isPrimary: boolean; verified: boolean; message: string }>(
    "/v1/auth/mfa/webauthn/registration/verify",
    { method: "POST", body: JSON.stringify({ name, response }) },
    csrfToken
  ),
  getWebAuthnLoginOptions: () =>
    request<PublicKeyCredentialRequestOptionsJSON>("/v1/auth/mfa/webauthn/login/options", {
      method: "POST",
      body: JSON.stringify({}),
    }),
  verifyWebAuthnLogin: (response: AuthenticationResponseJSON) =>
    request<AuthMfaLoginChallengeResponse>("/v1/auth/mfa/webauthn/login/verify", {
      method: "POST",
      body: JSON.stringify({ response }),
    }),
  verifyMfaLoginChallenge: (code: string) =>
    request<AuthMfaLoginChallengeResponse>("/v1/auth/mfa/login-challenge", {
      method: "POST",
      body: JSON.stringify({ code }),
    }),
  removeMfaMethod: (methodId: string, code: string | undefined, csrfToken: string) =>
    request<AuthMfaRemoveMethodResponse>(
      `/v1/auth/mfa/methods/${encodeURIComponent(methodId)}`,
      { method: "DELETE", body: JSON.stringify(code ? { code } : {}) },
      csrfToken
    ),
  phoneVerifyRequest: (body: AuthPhoneVerifyRequest) =>
    request<AuthPhoneVerifyResponse>("/v1/auth/phone/verify-request", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  phoneVerifyOtp: (body: AuthPhoneVerifyOtpRequest) =>
    request<AuthPhoneVerifyOtpResponse>("/v1/auth/phone/verify-otp", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  phoneResend: (body: AuthPhoneResendRequest) =>
    request<AuthPhoneResendResponse>("/v1/auth/phone/resend", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  startLogin: (provider: PortalAuthProvider, intent: PortalAuthIntent) => {
    window.location.assign(`/auth/oidc/${provider}/start?intent=${intent}`);
  },
  registerBusiness: (body: {
    legalName: string;
    tradingName?: string;
    country: string;
    businessType: string;
    industry?: string;
    registrationNumber?: string;
    taxIdentificationNumber?: string;
    registeredAddressLine1?: string;
    registeredAddressLine2?: string;
    registeredAddressCity?: string;
    registeredAddressState?: string;
    registeredAddressPostalCode?: string;
    registeredAddressCountry?: string;
    operatingAddressLine1?: string;
    operatingAddressLine2?: string;
    operatingAddressCity?: string;
    operatingAddressState?: string;
    operatingAddressPostalCode?: string;
    operatingAddressCountry?: string;
    website?: string;
    contactEmail?: string;
    contactPhone?: string;
    registrationDate?: string;
  }) =>
    request<{ business: BusinessProfile; message: string }>("/v1/businesses/register", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  getBusinessProfile: () =>
    request<{ business: BusinessProfile }>("/v1/businesses/profile"),
  updateBusinessProfile: (body: Partial<{
    legalName: string;
    tradingName: string;
    country: string;
    businessType: string;
    industry: string;
    registrationNumber: string;
    taxIdentificationNumber: string;
    registeredAddressLine1: string;
    registeredAddressLine2: string;
    registeredAddressCity: string;
    registeredAddressState: string;
    registeredAddressPostalCode: string;
    registeredAddressCountry: string;
    operatingAddressLine1: string;
    operatingAddressLine2: string;
    operatingAddressCity: string;
    operatingAddressState: string;
    operatingAddressPostalCode: string;
    operatingAddressCountry: string;
    website: string;
    contactEmail: string;
    contactPhone: string;
    registrationDate: string;
  }>) =>
    request<{ business: BusinessProfile; message: string }>("/v1/businesses/profile", {
      method: "PATCH",
      body: JSON.stringify(body),
    }),
  getKybApplication: () =>
    request<{ kybApplication: KybApplication | null }>("/v1/businesses/kyb"),
  startKyb: () =>
    request<{ kybApplication: KybApplication; message: string }>("/v1/businesses/kyb/start", {
      method: "POST",
    }),
  transitionKyb: (body: {
    status: string;
    rejectionReason?: string;
  }) =>
    request<{ kybApplication: KybApplication; message: string }>("/v1/businesses/kyb/transition", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  uploadKybDocument: (body: {
    documentType: string;
    documentName: string;
    storageKey: string;
    contentType: string;
    sizeBytes: number;
    sha256: string;
    expiryDate?: string;
  }) =>
    request<{ document: KybDocument; message: string }>("/v1/businesses/kyb/documents", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  listKybDocuments: () =>
    request<{ documents: KybDocument[] }>("/v1/businesses/kyb/documents"),
  createInvitation: (body: { invitedEmail: string; role: string }) =>
    request<{ invitation: Invitation; token: string; message: string }>("/v1/businesses/invitations", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  getInvitations: () =>
    request<{ invitations: Invitation[] }>("/v1/businesses/invitations"),
  revokeInvitation: (invitationId: string) =>
    request<void>(`/v1/businesses/invitations/${encodeURIComponent(invitationId)}`, {
      method: "DELETE",
    }),
  acceptInvitation: (token: string) =>
    request<{ merchantId: string; role: string; message: string }>("/v1/businesses/invitations/accept", {
      method: "POST",
      body: JSON.stringify({ token }),
    }),
  getOnboardingStatus: () =>
    request<{ onboarding: OnboardingStatus }>("/v1/auth/onboarding-status"),
};

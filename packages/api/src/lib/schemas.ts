import { z } from "zod";
import { SUPPORTED_CURRENCIES } from "@era/engine";

export { SUPPORTED_CURRENCIES };
export const CurrencySchema = z.enum(SUPPORTED_CURRENCIES);

export const PaymentRequestSchema = z.object({
  idempotencyKey: z.string().min(1),
  merchantId: z.string().min(1),
  amount: z.number().int().positive().safe(),
  currency: CurrencySchema,
  paymentMethod: z.enum(["card", "bank_transfer", "mobile_money", "ussd", "qr", "tap"]),
  description: z.string().optional(),
  customerId: z.string().optional(),
  metadata: z.record(z.string(), z.string()).optional(),
  returnUrl: z.string().url().optional(),
  callbackUrl: z.string().url().optional(),
});

export const VerifySchema = z.object({
  providerReference: z.string().optional(),
});

export const PaymentStatusSchema = z.enum([
  "pending", "authorized", "captured", "settled", "failed",
  "refunded", "partially_refunded", "chargebacked", "cancelled",
]);

export const MerchantPageQuerySchema = z.object({
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(25),
}).strict();

export const SettlementListQuerySchema = z.object({
  limit: z.coerce.number().int().safe().min(1).default(50),
}).strict();

export const PaymentListQuerySchema = MerchantPageQuerySchema.extend({
  status: PaymentStatusSchema.optional(),
  currency: CurrencySchema.optional(),
  search: z.string().trim().min(1).max(100).optional(),
  from: z.string().datetime().optional(),
  to: z.string().datetime().optional(),
  minAmount: z.coerce.number().int().nonnegative().safe().optional(),
  maxAmount: z.coerce.number().int().nonnegative().safe().optional(),
}).strict().refine(
  (value) => !value.from || !value.to || value.from <= value.to,
  { message: "from must be earlier than or equal to to", path: ["from"] }
).refine(
  (value) => value.minAmount === undefined || value.maxAmount === undefined ||
    value.minAmount <= value.maxAmount,
  { message: "minAmount must be less than or equal to maxAmount", path: ["minAmount"] }
);

export const CaptureSchema = z.object({
  amount: z.number().int().positive().safe(),
});

export const RefundSchema = z.object({
  amount: z.number().int().positive().safe(),
}).strict();

export const IdempotencyKeySchema = z.string().trim().min(1).max(255);

export const WebhookEndpointSchema = z.object({
  url: z.string().url(),
  secret: z.string().min(16),
  events: z.array(z.string()).min(1),
});

export const WebhookEndpointUpdateSchema = z.object({
  url: z.string().url().optional(),
  secret: z.string().min(16).optional(),
  events: z.array(z.string()).min(1).optional(),
  active: z.boolean().optional(),
}).strict().refine(
  (value) => Object.keys(value).length > 0,
  { message: "At least one webhook endpoint field must be provided" }
);

export const WebhookDeliveryLimitSchema = z.coerce.number().int().min(1).max(100).default(50);

export const RefundPolicySchema = z.object({
  maxRefundPercentage: z.number().int().min(1).max(100).optional(),
  maxRefundAmount: z.number().int().positive().optional(),
  allowPartialRefunds: z.boolean().optional(),
  refundWindowDays: z.number().int().positive().optional(),
});

export const ReconciliationSchema = z.object({
  expectedStatus: z.enum([
    "pending", "authorized", "captured", "settled", "failed",
    "refunded", "partially_refunded", "chargebacked", "cancelled"
  ]),
  expectedAmount: z.number().int().safe().positive(),
  expectedProviderRef: z.string().optional(),
});

export const TransferCreateSchema = z.object({
  idempotencyKey: z.string().min(1),
  merchantId: z.string().min(1),
  sourceAccount: z.string().min(1),
  destinationAccount: z.string().min(1),
  amount: z.number().int().positive().safe(),
  currency: CurrencySchema,
  description: z.string().optional(),
  metadata: z.record(z.string(), z.string()).optional(),
});

export const TransferVerifySchema = z.object({});

export const ChargebackCreateSchema = z.object({
  transactionId: z.string().uuid(),
  merchantId: z.string().min(1),
  amount: z.number().int().positive().safe(),
  currency: CurrencySchema,
  reason: z.enum(["fraud", "not_received", "duplicate", "product_not_as_described", "credit_not_processed", "general"]),
  evidence: z.record(z.string(), z.unknown()).optional(),
});

export const ApiKeyCreateSchema = z.object({
  name: z.string().trim().min(1).max(100),
  scopes: z.array(z.enum(["payments:write", "payments:read", "refunds:read", "refunds:write", "webhooks:write", "webhooks:read", "policies:write", "policies:read", "transfers:write", "transfers:read", "chargebacks:write", "reconciliation:write", "reconciliation:read", "settlements:read", "operations:read", "operations:write", "api_keys:read", "api_keys:write", "wallets:read", "wallets:write"] as const)).min(1).max(20),
  expiresAt: z.string().datetime().optional(),
}).strict().refine(
  (value) => !value.expiresAt || new Date(value.expiresAt).getTime() > Date.now(),
  { message: "expiresAt must be in the future", path: ["expiresAt"] }
);

export const PortalRoleSchema = z.enum([
  "owner",
  "admin",
  "developer",
  "finance",
  "viewer",
  "operator",
  "auditor",
]);
export type PortalRole = z.infer<typeof PortalRoleSchema>;

export const API_SCOPES = [
  "payments:write",
  "payments:read",
  "refunds:read",
  "refunds:write",
  "webhooks:write",
  "webhooks:read",
  "policies:write",
  "policies:read",
  "transfers:write",
  "transfers:read",
  "chargebacks:write",
  "reconciliation:write",
  "reconciliation:read",
  "settlements:read",
  "operations:read",
  "operations:write",
  "api_keys:read",
  "api_keys:write",
  "wallets:read",
  "wallets:write",
] as const;

export type ApiScope = (typeof API_SCOPES)[number];

export const API_KEY_SCOPES = [...API_SCOPES];

export const PORTAL_ROLE_SCOPES: Record<PortalRole, ApiScope[]> = {
  owner: [
    "payments:read", "payments:write", "refunds:read", "refunds:write", "webhooks:read", "webhooks:write",
    "policies:read", "policies:write", "transfers:read", "transfers:write",
    "chargebacks:write", "reconciliation:read", "reconciliation:write",
    "settlements:read", "wallets:read", "wallets:write", "api_keys:read", "api_keys:write",
  ],
  admin: [
    "payments:read", "payments:write", "refunds:read", "refunds:write", "webhooks:read", "webhooks:write",
    "policies:read", "policies:write", "transfers:read", "transfers:write",
    "chargebacks:write", "reconciliation:read", "reconciliation:write",
    "settlements:read", "wallets:read", "wallets:write", "api_keys:read", "api_keys:write",
  ],
  developer: [
    "payments:read", "payments:write", "webhooks:read", "webhooks:write",
    "api_keys:read", "api_keys:write",
  ],
  finance: [
    "payments:read", "refunds:read", "refunds:write", "transfers:read", "chargebacks:write",
    "reconciliation:read", "reconciliation:write", "settlements:read", "wallets:read",
  ],
  viewer: [
    "payments:read", "refunds:read", "webhooks:read", "reconciliation:read", "settlements:read", "wallets:read",
  ],
  operator: [
    "payments:read", "payments:write", "refunds:read", "webhooks:read",
  ],
  auditor: [
    "payments:read", "refunds:read", "webhooks:read", "reconciliation:read", "settlements:read", "wallets:read",
    "api_keys:read",
  ],
};

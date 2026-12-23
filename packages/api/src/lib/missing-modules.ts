/**
 * ERA Missing Modules — Library
 *
 * Customers, checkout sessions, payment links, payouts, balances, invoices,
 * and reports. All operations are merchant-scoped and use the same
 * PostgreSQL connection pool as the rest of the API.
 */

import { Pool, type PoolClient } from "pg";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { z } from "zod";
import type { Currency } from "@era/engine";

/* ------------------------------------------------------------------ */
/* Types                                                              */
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

export interface CheckoutSession {
  id: string;
  merchantId: string;
  customerId: string | null;
  amount: number;
  currency: Currency;
  status: "open" | "completed" | "expired" | "canceled";
  paymentMethodTypes: string[];
  successUrl: string | null;
  cancelUrl: string | null;
  customerEmail: string | null;
  metadata: Record<string, unknown>;
  expiresAt: string;
  createdAt: string;
  updatedAt: string;
}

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

export interface Payout {
  id: string;
  merchantId: string;
  destinationAccount: string;
  destinationType: string;
  amount: number;
  currency: Currency;
  status: "pending" | "authorized" | "processing" | "payout_initiated" | "completed" | "paid" | "failed" | "canceled" | "cancelled";
  provider: string | null;
  providerReference: string | null;
  failureReason: string | null;
  metadata: Record<string, unknown>;
  idempotencyKey: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface MerchantBalance {
  id: string;
  merchantId: string;
  currency: Currency;
  available: number;
  pending: number;
  reserved: number;
  settled: number;
  payable: number;
  updatedAt: string;
}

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

export interface MerchantDashboard {
  currency: string | null;
  dateFrom: string | null;
  dateTo: string | null;
  totals: {
    transactionCount: number;
    successfulVolume: number;
    failedVolume: number;
    pendingVolume: number;
    refundCount: number;
    refundVolume: number;
    transferCount: number;
    transferVolume: number;
    payoutCount: number;
    payoutVolume: number;
    feeVolume: number;
    reconciliationExceptionCount: number;
  };
  balances: Array<{
    currency: string;
    available: number;
    pending: number;
    reserved: number;
    settled: number;
    payable: number;
  }>;
  trends: Array<{
    businessDate: string;
    currency: string;
    transactionCount: number;
    successfulVolume: number;
    failedVolume: number;
  }>;
}

/* ------------------------------------------------------------------ */
/* Validation schemas                                                 */
/* ------------------------------------------------------------------ */

export const CustomerCreateSchema = z.object({
  email: z.string().trim().email().max(320),
  name: z.string().trim().min(1).max(200).optional(),
  phone: z.string().trim().max(50).optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
}).strict();

export const CustomerUpdateSchema = z.object({
  email: z.string().trim().email().max(320).optional(),
  name: z.string().trim().min(1).max(200).optional(),
  phone: z.string().trim().max(50).optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
}).strict().refine(
  (value) => Object.keys(value).length > 0,
  { message: "At least one customer field must be provided" }
);

export const CustomerPaymentMethodCreateSchema = z.object({
  type: z.enum(["card", "bank_account", "mobile_money", "ussd", "qr", "tap"]),
  providerReference: z.string().trim().min(1).max(255),
  isDefault: z.boolean().optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
}).strict();

export const CheckoutSessionCreateSchema = z.object({
  customerId: z.string().optional(),
  amount: z.number().int().positive().safe(),
  currency: z.enum(["USD", "NGN", "GHS", "KES", "UGX", "ZAR"]),
  paymentMethodTypes: z.array(z.string()).min(1).max(10).optional(),
  successUrl: z.string().url().optional(),
  cancelUrl: z.string().url().optional(),
  customerEmail: z.string().trim().email().max(320).optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
  expiresInSeconds: z.coerce.number().int().min(300).max(604800).default(86400),
}).strict();

export const PaymentLinkCreateSchema = z.object({
  customerId: z.string().optional(),
  amount: z.number().int().positive().safe().optional(),
  currency: z.enum(["USD", "NGN", "GHS", "KES", "UGX", "ZAR"]).optional(),
  title: z.string().trim().min(1).max(200),
  description: z.string().trim().max(500).optional(),
  checkoutSessionId: z.string().optional(),
  maxUses: z.coerce.number().int().min(1).optional(),
  expiresInSeconds: z.coerce.number().int().min(300).max(604800).optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
}).strict().refine(
  (value) => value.amount === undefined || value.currency !== undefined,
  { message: "currency is required when amount is provided", path: ["currency"] }
);

export const PayoutCreateSchema = z.object({
  idempotencyKey: z.string().min(1),
  destinationAccount: z.string().trim().min(1).max(255),
  destinationType: z.enum(["bank_account", "mobile_money", "card"]),
  amount: z.number().int().positive().safe(),
  currency: z.enum(["USD", "NGN", "GHS", "KES", "UGX", "ZAR"]),
  metadata: z.record(z.string(), z.unknown()).optional(),
}).strict();

export const InvoiceCreateSchema = z.object({
  customerId: z.string().optional(),
  currency: z.enum(["USD", "NGN", "GHS", "KES", "UGX", "ZAR"]),
  dueInSeconds: z.coerce.number().int().min(0).max(31536000).optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
}).strict();

export const InvoiceItemCreateSchema = z.object({
  description: z.string().trim().min(1).max(500),
  quantity: z.coerce.number().int().min(1).default(1),
  unitAmount: z.number().int().positive().safe(),
  currency: z.enum(["USD", "NGN", "GHS", "KES", "UGX", "ZAR"]),
}).strict();

export const ReportCreateSchema = z.object({
  type: z.enum(["settlement", "transaction", "refund", "payout", "balance"]),
  parameters: z.object({
    currency: z.enum(["USD","NGN","GHS","KES","UGX","ZAR","EUR","GBP"]).optional(),
    dateFrom: z.string().datetime().optional(),
    dateTo: z.string().datetime().optional(),
    format: z.enum(["csv"]).default("csv"),
  }).passthrough().optional(),
}).strict();

/* ------------------------------------------------------------------ */
/* Hashing                                                            */
/* ------------------------------------------------------------------ */

function hashPayoutIdempotencyKey(key: string): string {
  return createHash("sha256").update(key).digest("hex");
}

function csvCell(value: unknown): string {
  if (value === null || value === undefined) return "";
  const text = typeof value === "object" ? JSON.stringify(value) : String(value);
  if (/[",\n\r]/.test(text)) return `"${text.replace(/"/g, '""')}"`;
  return text;
}

/* ------------------------------------------------------------------ */
/* Repositories                                                       */
/* ------------------------------------------------------------------ */

export class CustomerRepository {
  constructor(private readonly pool: Pool) {}

  async create(merchantId: string, data: z.infer<typeof CustomerCreateSchema>): Promise<Customer> {
    const id = randomUUID();
    const result = await this.pool.query(
      `INSERT INTO customers (id, merchant_id, email, name, phone, metadata)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING id, merchant_id, email, name, phone, metadata, created_at, updated_at`,
      [id, merchantId, data.email, data.name ?? null, data.phone ?? null, JSON.stringify(data.metadata ?? {})]
    );
    return this.mapCustomer(result.rows[0]);
  }

  async list(merchantId: string, limit: number, offset: number): Promise<{ customers: Customer[]; total: number }> {
    const [countResult, rowsResult] = await Promise.all([
      this.pool.query(`SELECT COUNT(*)::TEXT AS total FROM customers WHERE merchant_id = $1`, [merchantId]),
      this.pool.query(
        `SELECT id, merchant_id, email, name, phone, metadata, created_at, updated_at
         FROM customers WHERE merchant_id = $1
         ORDER BY created_at DESC
         LIMIT $2 OFFSET $3`,
        [merchantId, limit, offset]
      ),
    ]);
    return {
      customers: rowsResult.rows.map((row) => this.mapCustomer(row)),
      total: Number(countResult.rows[0].total),
    };
  }

  async findById(id: string, merchantId: string): Promise<Customer | null> {
    const result = await this.pool.query(
      `SELECT id, merchant_id, email, name, phone, metadata, created_at, updated_at
       FROM customers WHERE id = $1 AND merchant_id = $2`,
      [id, merchantId]
    );
    if (!result.rows[0]) return null;
    return this.mapCustomer(result.rows[0]);
  }

  async update(id: string, merchantId: string, data: z.infer<typeof CustomerUpdateSchema>): Promise<Customer | null> {
    const fields: string[] = [];
    const values: unknown[] = [];
    let idx = 1;

    if (data.email !== undefined) { fields.push(`email = $${idx++}`); values.push(data.email); }
    if (data.name !== undefined) { fields.push(`name = $${idx++}`); values.push(data.name); }
    if (data.phone !== undefined) { fields.push(`phone = $${idx++}`); values.push(data.phone); }
    if (data.metadata !== undefined) { fields.push(`metadata = $${idx++}`); values.push(JSON.stringify(data.metadata)); }

    if (fields.length === 0) return this.findById(id, merchantId);

    fields.push(`updated_at = NOW()`);
    values.push(id, merchantId);

    const result = await this.pool.query(
      `UPDATE customers SET ${fields.join(", ")}
       WHERE id = $${idx} AND merchant_id = $${idx + 1}
       RETURNING id, merchant_id, email, name, phone, metadata, created_at, updated_at`,
      values
    );
    if (!result.rows[0]) return null;
    return this.mapCustomer(result.rows[0]);
  }

  async delete(id: string, merchantId: string): Promise<boolean> {
    const result = await this.pool.query(
      `DELETE FROM customers WHERE id = $1 AND merchant_id = $2 RETURNING id`,
      [id, merchantId]
    );
    return result.rows.length > 0;
  }

  private mapCustomer(row: {
    id: string; merchant_id: string; email: string; name: string | null;
    phone: string | null; metadata: unknown; created_at: Date; updated_at: Date;
  }): Customer {
    return {
      id: row.id,
      merchantId: row.merchant_id,
      email: row.email,
      name: row.name,
      phone: row.phone,
      metadata: typeof row.metadata === "object" ? row.metadata as Record<string, unknown> : {},
      createdAt: row.created_at.toISOString(),
      updatedAt: row.updated_at.toISOString(),
    };
  }
}

export class CustomerPaymentMethodRepository {
  constructor(private readonly pool: Pool) {}

  async create(customerId: string, merchantId: string, data: z.infer<typeof CustomerPaymentMethodCreateSchema>): Promise<CustomerPaymentMethod> {
    const id = randomUUID();
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");

      if (data.isDefault) {
        await client.query(
          `UPDATE customer_payment_methods SET is_default = FALSE WHERE customer_id = $1`,
          [customerId]
        );
      }

      const result = await client.query(
        `INSERT INTO customer_payment_methods (id, customer_id, merchant_id, type, provider_reference, is_default, metadata)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         RETURNING id, customer_id, merchant_id, type, provider_reference, is_default, metadata, created_at, updated_at`,
        [id, customerId, merchantId, data.type, data.providerReference, data.isDefault ?? false, JSON.stringify(data.metadata ?? {})]
      );
      await client.query("COMMIT");
      return this.mapPaymentMethod(result.rows[0]);
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  }

  async listByCustomer(customerId: string, merchantId: string): Promise<CustomerPaymentMethod[]> {
    const result = await this.pool.query(
      `SELECT id, customer_id, merchant_id, type, provider_reference, is_default, metadata, created_at, updated_at
       FROM customer_payment_methods
       WHERE customer_id = $1 AND merchant_id = $2
       ORDER BY is_default DESC, created_at DESC`,
      [customerId, merchantId]
    );
    return result.rows.map((row) => this.mapPaymentMethod(row));
  }

  async findById(id: string, merchantId: string): Promise<CustomerPaymentMethod | null> {
    const result = await this.pool.query(
      `SELECT id, customer_id, merchant_id, type, provider_reference, is_default, metadata, created_at, updated_at
       FROM customer_payment_methods WHERE id = $1 AND merchant_id = $2`,
      [id, merchantId]
    );
    if (!result.rows[0]) return null;
    return this.mapPaymentMethod(result.rows[0]);
  }

  async delete(id: string, merchantId: string): Promise<boolean> {
    const result = await this.pool.query(
      `DELETE FROM customer_payment_methods WHERE id = $1 AND merchant_id = $2 RETURNING id`,
      [id, merchantId]
    );
    return result.rows.length > 0;
  }

  private mapPaymentMethod(row: {
    id: string; customer_id: string; merchant_id: string; type: string;
    provider_reference: string; is_default: boolean; metadata: unknown;
    created_at: Date; updated_at: Date;
  }): CustomerPaymentMethod {
    return {
      id: row.id,
      customerId: row.customer_id,
      merchantId: row.merchant_id,
      type: row.type,
      providerReference: row.provider_reference,
      isDefault: row.is_default,
      metadata: typeof row.metadata === "object" ? row.metadata as Record<string, unknown> : {},
      createdAt: row.created_at.toISOString(),
      updatedAt: row.updated_at.toISOString(),
    };
  }
}

export class CheckoutSessionRepository {
  constructor(private readonly pool: Pool) {}

  async create(merchantId: string, data: z.infer<typeof CheckoutSessionCreateSchema>): Promise<CheckoutSession> {
    const id = randomUUID();
    const expiresAt = new Date(Date.now() + data.expiresInSeconds * 1000);
    const result = await this.pool.query(
      `INSERT INTO checkout_sessions (id, merchant_id, customer_id, amount, currency, status,
               payment_method_types, success_url, cancel_url, customer_email, metadata, expires_at)
       VALUES ($1, $2, $3, $4, $5, 'open', $6, $7, $8, $9, $10, $11)
       RETURNING id, merchant_id, customer_id, amount, currency, status, payment_method_types,
                 success_url, cancel_url, customer_email, metadata, expires_at, created_at, updated_at`,
      [
        id, merchantId, data.customerId ?? null, data.amount, data.currency,
        JSON.stringify(data.paymentMethodTypes ?? ["card", "mobile_money"]),
        data.successUrl ?? null, data.cancelUrl ?? null, data.customerEmail ?? null,
        JSON.stringify(data.metadata ?? {}), expiresAt
      ]
    );
    return this.mapCheckoutSession(result.rows[0]);
  }

  async list(merchantId: string, limit: number, offset: number): Promise<{ sessions: CheckoutSession[]; total: number }> {
    const [countResult, rowsResult] = await Promise.all([
      this.pool.query(`SELECT COUNT(*)::TEXT AS total FROM checkout_sessions WHERE merchant_id = $1`, [merchantId]),
      this.pool.query(
        `SELECT id, merchant_id, customer_id, amount, currency, status, payment_method_types,
                 success_url, cancel_url, customer_email, metadata, expires_at, created_at, updated_at
         FROM checkout_sessions WHERE merchant_id = $1
         ORDER BY created_at DESC
         LIMIT $2 OFFSET $3`,
        [merchantId, limit, offset]
      ),
    ]);
    return {
      sessions: rowsResult.rows.map((row) => this.mapCheckoutSession(row)),
      total: Number(countResult.rows[0].total),
    };
  }

  async findById(id: string, merchantId: string): Promise<CheckoutSession | null> {
    const result = await this.pool.query(
      `SELECT id, merchant_id, customer_id, amount, currency, status, payment_method_types,
               success_url, cancel_url, customer_email, metadata, expires_at, created_at, updated_at
       FROM checkout_sessions WHERE id = $1 AND merchant_id = $2`,
      [id, merchantId]
    );
    if (!result.rows[0]) return null;
    return this.mapCheckoutSession(result.rows[0]);
  }

  async updateStatus(id: string, merchantId: string, status: CheckoutSession["status"]): Promise<CheckoutSession | null> {
    const result = await this.pool.query(
      `UPDATE checkout_sessions SET status = $3, updated_at = NOW()
       WHERE id = $1 AND merchant_id = $2
       RETURNING id, merchant_id, customer_id, amount, currency, status, payment_method_types,
                 success_url, cancel_url, customer_email, metadata, expires_at, created_at, updated_at`,
      [id, merchantId, status]
    );
    if (!result.rows[0]) return null;
    return this.mapCheckoutSession(result.rows[0]);
  }

  private mapCheckoutSession(row: {
    id: string; merchant_id: string; customer_id: string | null; amount: number; currency: string;
    status: string; payment_method_types: unknown; success_url: string | null; cancel_url: string | null;
    customer_email: string | null; metadata: unknown; expires_at: Date; created_at: Date; updated_at: Date;
  }): CheckoutSession {
    return {
      id: row.id,
      merchantId: row.merchant_id,
      customerId: row.customer_id,
      amount: row.amount,
      currency: row.currency as Currency,
      status: row.status as CheckoutSession["status"],
      paymentMethodTypes: Array.isArray(row.payment_method_types) ? row.payment_method_types as string[] : [],
      successUrl: row.success_url,
      cancelUrl: row.cancel_url,
      customerEmail: row.customer_email,
      metadata: typeof row.metadata === "object" ? row.metadata as Record<string, unknown> : {},
      expiresAt: row.expires_at.toISOString(),
      createdAt: row.created_at.toISOString(),
      updatedAt: row.updated_at.toISOString(),
    };
  }
}

export class PaymentLinkRepository {
  constructor(private readonly pool: Pool) {}

  async create(merchantId: string, data: z.infer<typeof PaymentLinkCreateSchema>): Promise<PaymentLink> {
    const id = randomUUID();
    let expiresAt: Date | null = null;
    if (data.expiresInSeconds) {
      expiresAt = new Date(Date.now() + data.expiresInSeconds * 1000);
    }
    const result = await this.pool.query(
      `INSERT INTO payment_links (id, merchant_id, customer_id, amount, currency, status, title,
               description, checkout_session_id, max_uses, current_uses, expires_at, metadata)
       VALUES ($1, $2, $3, $4, $5, 'active', $6, $7, $8, $9, 0, $10, $11)
       RETURNING id, merchant_id, customer_id, amount, currency, status, title, description,
                 checkout_session_id, max_uses, current_uses, expires_at, metadata, created_at, updated_at`,
      [
        id, merchantId, data.customerId ?? null, data.amount ?? null, data.currency ?? null,
        data.title, data.description ?? null, data.checkoutSessionId ?? null,
        data.maxUses ?? null, expiresAt, JSON.stringify(data.metadata ?? {})
      ]
    );
    return this.mapPaymentLink(result.rows[0]);
  }

  async list(merchantId: string, limit: number, offset: number): Promise<{ links: PaymentLink[]; total: number }> {
    const [countResult, rowsResult] = await Promise.all([
      this.pool.query(`SELECT COUNT(*)::TEXT AS total FROM payment_links WHERE merchant_id = $1`, [merchantId]),
      this.pool.query(
        `SELECT id, merchant_id, customer_id, amount, currency, status, title, description,
                 checkout_session_id, max_uses, current_uses, expires_at, metadata, created_at, updated_at
         FROM payment_links WHERE merchant_id = $1
         ORDER BY created_at DESC
         LIMIT $2 OFFSET $3`,
        [merchantId, limit, offset]
      ),
    ]);
    return {
      links: rowsResult.rows.map((row) => this.mapPaymentLink(row)),
      total: Number(countResult.rows[0].total),
    };
  }

  async findById(id: string, merchantId: string): Promise<PaymentLink | null> {
    const result = await this.pool.query(
      `SELECT id, merchant_id, customer_id, amount, currency, status, title, description,
               checkout_session_id, max_uses, current_uses, expires_at, metadata, created_at, updated_at
       FROM payment_links WHERE id = $1 AND merchant_id = $2`,
      [id, merchantId]
    );
    if (!result.rows[0]) return null;
    return this.mapPaymentLink(result.rows[0]);
  }

  async updateStatus(id: string, merchantId: string, status: PaymentLink["status"]): Promise<PaymentLink | null> {
    const result = await this.pool.query(
      `UPDATE payment_links SET status = $3, updated_at = NOW()
       WHERE id = $1 AND merchant_id = $2
       RETURNING id, merchant_id, customer_id, amount, currency, status, title, description,
                 checkout_session_id, max_uses, current_uses, expires_at, metadata, created_at, updated_at`,
      [id, merchantId, status]
    );
    if (!result.rows[0]) return null;
    return this.mapPaymentLink(result.rows[0]);
  }

  private mapPaymentLink(row: {
    id: string; merchant_id: string; customer_id: string | null; amount: number | null;
    currency: string | null; status: string; title: string; description: string | null;
    checkout_session_id: string | null; max_uses: number | null; current_uses: number;
    expires_at: Date | null; metadata: unknown; created_at: Date; updated_at: Date;
  }): PaymentLink {
    return {
      id: row.id,
      merchantId: row.merchant_id,
      customerId: row.customer_id,
      amount: row.amount,
      currency: row.currency as Currency | null,
      status: row.status as PaymentLink["status"],
      title: row.title,
      description: row.description,
      checkoutSessionId: row.checkout_session_id,
      maxUses: row.max_uses,
      currentUses: row.current_uses,
      expiresAt: row.expires_at?.toISOString() ?? null,
      metadata: typeof row.metadata === "object" ? row.metadata as Record<string, unknown> : {},
      createdAt: row.created_at.toISOString(),
      updatedAt: row.updated_at.toISOString(),
    };
  }
}

export class PayoutRepository {
  constructor(private readonly pool: Pool) {}

  async create(merchantId: string, data: z.infer<typeof PayoutCreateSchema>): Promise<Payout> {
    const id = randomUUID();
    const idempotencyHash = hashPayoutIdempotencyKey(data.idempotencyKey);
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const existing = await client.query(
        `SELECT id, merchant_id, destination_account, destination_type, amount, currency,
                status, provider, provider_reference, failure_reason, metadata, idempotency_key,
                created_at, updated_at
         FROM payouts WHERE merchant_id = $1 AND idempotency_key = $2`,
        [merchantId, idempotencyHash]
      );
      if (existing.rows[0]) {
        await client.query("COMMIT");
        return this.mapPayout(existing.rows[0]);
      }

      const balance = await client.query(
        `SELECT available FROM merchant_balances
         WHERE merchant_id = $1 AND currency = $2
         FOR UPDATE`,
        [merchantId, data.currency]
      );
      if (!balance.rows[0] || Number(balance.rows[0].available) < data.amount) {
        throw new Error("Insufficient available funds");
      }
      await client.query(
        `UPDATE merchant_balances
         SET available = available - $3, reserved = reserved + $3, updated_at = NOW()
         WHERE merchant_id = $1 AND currency = $2`,
        [merchantId, data.currency, data.amount]
      );
      const result = await client.query(
        `INSERT INTO payouts (id, merchant_id, destination_account, destination_type, amount, currency,
                 status, metadata, idempotency_key)
         VALUES ($1, $2, $3, $4, $5, $6, 'pending', $7, $8)
         RETURNING id, merchant_id, destination_account, destination_type, amount, currency,
                   status, provider, provider_reference, failure_reason, metadata, idempotency_key,
                   created_at, updated_at`,
        [id, merchantId, data.destinationAccount, data.destinationType, data.amount, data.currency,
         JSON.stringify(data.metadata ?? {}), idempotencyHash]
      );
      await client.query(
        `INSERT INTO financial_audit_events
           (id, merchant_id, actor_type, actor_id, operation, reference_id,
            before_state, after_state, created_at)
         VALUES ($1,$2,'merchant',NULL,'payout.create',$3,NULL,$4,NOW())`,
        [
          randomUUID(),
          merchantId,
          id,
          JSON.stringify({ status: "pending", amount: data.amount, currency: data.currency }),
        ]
      );
      await client.query("COMMIT");
      return this.mapPayout(result.rows[0]);
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }

  async list(merchantId: string, limit: number, offset: number): Promise<{ payouts: Payout[]; total: number }> {
    const [countResult, rowsResult] = await Promise.all([
      this.pool.query(`SELECT COUNT(*)::TEXT AS total FROM payouts WHERE merchant_id = $1`, [merchantId]),
      this.pool.query(
        `SELECT id, merchant_id, destination_account, destination_type, amount, currency,
                 status, provider, provider_reference, failure_reason, metadata, idempotency_key,
                 created_at, updated_at
         FROM payouts WHERE merchant_id = $1
         ORDER BY created_at DESC
         LIMIT $2 OFFSET $3`,
        [merchantId, limit, offset]
      ),
    ]);
    return {
      payouts: rowsResult.rows.map((row) => this.mapPayout(row)),
      total: Number(countResult.rows[0].total),
    };
  }

  async findById(id: string, merchantId: string): Promise<Payout | null> {
    const result = await this.pool.query(
      `SELECT id, merchant_id, destination_account, destination_type, amount, currency,
               status, provider, provider_reference, failure_reason, metadata, idempotency_key,
               created_at, updated_at
       FROM payouts WHERE id = $1 AND merchant_id = $2`,
      [id, merchantId]
    );
    if (!result.rows[0]) return null;
    return this.mapPayout(result.rows[0]);
  }

  async updateStatus(id: string, merchantId: string, status: Payout["status"], providerReference?: string, failureReason?: string): Promise<Payout | null> {
    if (["completed", "paid", "payout_initiated"].includes(status) && !providerReference) {
      throw new Error("A payout provider reference is required");
    }
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const existing = await client.query(
        `SELECT status, amount, currency
         FROM payouts WHERE id = $1 AND merchant_id = $2
         FOR UPDATE`,
        [id, merchantId]
      );
      if (!existing.rows[0]) {
        await client.query("ROLLBACK");
        return null;
      }
      const allowed: Record<string, string[]> = {
        pending: ["authorized", "failed", "canceled", "cancelled"],
        authorized: ["processing", "payout_initiated", "failed", "canceled", "cancelled"],
        processing: ["payout_initiated", "failed", "canceled", "cancelled"],
        payout_initiated: ["completed", "paid", "failed", "canceled", "cancelled"],
        completed: ["paid", "failed"],
        paid: [],
        failed: [],
        canceled: [],
        cancelled: [],
      };
      if (!allowed[existing.rows[0].status]?.includes(status)) {
        throw new Error(`Invalid payout state transition: ${existing.rows[0].status} -> ${status}`);
      }
      const result = await client.query(
        `UPDATE payouts SET status = $3, provider_reference = COALESCE($4, provider_reference),
                 failure_reason = $5,
                 confirmed_at = CASE WHEN $3 IN ('paid','completed') THEN NOW() ELSE confirmed_at END,
                 payout_provider = CASE WHEN $3 IN ('paid','completed','payout_initiated') THEN 'era_provider'
                                      ELSE payout_provider END,
                 updated_at = NOW()
         WHERE id = $1 AND merchant_id = $2
         RETURNING id, merchant_id, destination_account, destination_type, amount, currency,
                   status, provider, provider_reference, failure_reason, metadata, idempotency_key,
                   created_at, updated_at`,
        [id, merchantId, status, providerReference ?? null, failureReason ?? null]
      );
      if (["paid", "completed", "failed", "canceled", "cancelled"].includes(status)) {
        if (["failed", "canceled", "cancelled"].includes(status)) {
          await client.query(
            `UPDATE merchant_balances
             SET available = available + $3,
                 reserved = GREATEST(0, reserved - $3),
                 updated_at = NOW()
             WHERE merchant_id = $1 AND currency = $2`,
            [merchantId, existing.rows[0].currency, Number(existing.rows[0].amount)]
          );
        } else {
          await client.query(
            `UPDATE merchant_balances
             SET reserved = GREATEST(0, reserved - $3),
                 settled = settled + $3,
                 updated_at = NOW()
             WHERE merchant_id = $1 AND currency = $2`,
            [merchantId, existing.rows[0].currency, Number(existing.rows[0].amount)]
          );
        }
      }
      await client.query(
        `INSERT INTO financial_audit_events
           (id, merchant_id, actor_type, actor_id, operation, reference_id,
            before_state, after_state, created_at)
         VALUES ($1,$2,'merchant',NULL,'payout.status_change',$3,$4,$5,NOW())`,
        [
          randomUUID(),
          merchantId,
          id,
          JSON.stringify({ status: existing.rows[0].status }),
          JSON.stringify({ status, providerReference: providerReference ?? null }),
        ]
      );
      await client.query("COMMIT");
      return this.mapPayout(result.rows[0]);
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }

  private mapPayout(row: {
    id: string; merchant_id: string; destination_account: string; destination_type: string;
    amount: number; currency: string; status: string; provider: string | null;
    provider_reference: string | null; failure_reason: string | null; metadata: unknown;
    idempotency_key: string | null; created_at: Date; updated_at: Date;
  }): Payout {
    return {
      id: row.id,
      merchantId: row.merchant_id,
      destinationAccount: row.destination_account,
      destinationType: row.destination_type,
      amount: row.amount,
      currency: row.currency as Currency,
      status: row.status as Payout["status"],
      provider: row.provider,
      providerReference: row.provider_reference,
      failureReason: row.failure_reason,
      metadata: typeof row.metadata === "object" ? row.metadata as Record<string, unknown> : {},
      idempotencyKey: row.idempotency_key,
      createdAt: row.created_at.toISOString(),
      updatedAt: row.updated_at.toISOString(),
    };
  }
}

export class MerchantBalanceRepository {
  constructor(private readonly pool: Pool) {}

  async getOrCreate(merchantId: string, currency: Currency): Promise<MerchantBalance> {
    let result = await this.pool.query(
      `SELECT id, merchant_id, currency, available, pending, reserved, settled, payable, updated_at
       FROM merchant_balances WHERE merchant_id = $1 AND currency = $2`,
      [merchantId, currency]
    );
    if (result.rows[0]) return this.mapBalance(result.rows[0]);

    result = await this.pool.query(
      `INSERT INTO merchant_balances (id, merchant_id, currency, available, pending, reserved, settled, payable)
       VALUES ($1, $2, $3, 0, 0, 0, 0, 0)
       RETURNING id, merchant_id, currency, available, pending, reserved, settled, payable, updated_at`,
      [randomUUID(), merchantId, currency]
    );
    return this.mapBalance(result.rows[0]);
  }

  async list(merchantId: string): Promise<MerchantBalance[]> {
    const result = await this.pool.query(
      `SELECT id, merchant_id, currency, available, pending, reserved, settled, payable, updated_at
       FROM merchant_balances WHERE merchant_id = $1
       ORDER BY currency`,
      [merchantId]
    );
    return result.rows.map((row) => this.mapBalance(row));
  }

  async credit(merchantId: string, currency: Currency, amount: number): Promise<MerchantBalance> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        `INSERT INTO merchant_balances (id, merchant_id, currency, available, pending, reserved, settled, payable)
         VALUES ($1, $2, $3, $4, 0, 0, 0, 0)
         ON CONFLICT (merchant_id, currency) DO UPDATE SET
           available = merchant_balances.available + $4,
           updated_at = NOW()`,
        [randomUUID(), merchantId, currency, amount]
      );
      const result = await client.query(
        `SELECT id, merchant_id, currency, available, pending, reserved, settled, payable, updated_at
         FROM merchant_balances WHERE merchant_id = $1 AND currency = $2`,
        [merchantId, currency]
      );
      await client.query("COMMIT");
      return this.mapBalance(result.rows[0]);
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  }

  async debit(merchantId: string, currency: Currency, amount: number): Promise<MerchantBalance | null> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const result = await client.query(
        `SELECT available FROM merchant_balances WHERE merchant_id = $1 AND currency = $2 FOR UPDATE`,
        [merchantId, currency]
      );
      if (!result.rows[0] || result.rows[0].available < amount) {
        await client.query("ROLLBACK");
        return null;
      }
      await client.query(
        `UPDATE merchant_balances SET available = available - $3, updated_at = NOW()
         WHERE merchant_id = $1 AND currency = $2`,
        [merchantId, currency, amount]
      );
      const updated = await client.query(
        `SELECT id, merchant_id, currency, available, pending, reserved, settled, payable, updated_at
         FROM merchant_balances WHERE merchant_id = $1 AND currency = $2`,
        [merchantId, currency]
      );
      await client.query("COMMIT");
      return this.mapBalance(updated.rows[0]);
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  }

  private mapBalance(row: {
    id: string; merchant_id: string; currency: string; available: number; pending: number;
    reserved: number; settled: number; payable: number; updated_at: Date;
  }): MerchantBalance {
    return {
      id: row.id,
      merchantId: row.merchant_id,
      currency: row.currency as Currency,
      available: row.available,
      pending: row.pending,
      reserved: row.reserved,
      settled: Number(row.settled ?? 0),
      payable: Number(row.payable ?? 0),
      updatedAt: row.updated_at.toISOString(),
    };
  }
}

export class InvoiceRepository {
  constructor(private readonly pool: Pool) {}

  async create(merchantId: string, data: z.infer<typeof InvoiceCreateSchema>): Promise<Invoice> {
    const id = randomUUID();
    let dueAt: Date | null = null;
    if (data.dueInSeconds !== undefined) {
      dueAt = new Date(Date.now() + data.dueInSeconds * 1000);
    }
    const result = await this.pool.query(
      `INSERT INTO invoices (id, merchant_id, customer_id, status, currency, amount,
               amount_paid, amount_remaining, due_at, metadata)
       VALUES ($1, $2, $3, 'draft', $4, 0, 0, 0, $5, $6)
       RETURNING id, merchant_id, customer_id, status, currency, amount, amount_paid,
                 amount_remaining, due_at, paid_at, metadata, created_at, updated_at`,
      [id, merchantId, data.customerId ?? null, data.currency, dueAt, JSON.stringify(data.metadata ?? {})]
    );
    return this.mapInvoice(result.rows[0]);
  }

  async list(merchantId: string, limit: number, offset: number): Promise<{ invoices: Invoice[]; total: number }> {
    const [countResult, rowsResult] = await Promise.all([
      this.pool.query(`SELECT COUNT(*)::TEXT AS total FROM invoices WHERE merchant_id = $1`, [merchantId]),
      this.pool.query(
        `SELECT id, merchant_id, customer_id, status, currency, amount, amount_paid,
                 amount_remaining, due_at, paid_at, metadata, created_at, updated_at
         FROM invoices WHERE merchant_id = $1
         ORDER BY created_at DESC
         LIMIT $2 OFFSET $3`,
        [merchantId, limit, offset]
      ),
    ]);
    return {
      invoices: rowsResult.rows.map((row) => this.mapInvoice(row)),
      total: Number(countResult.rows[0].total),
    };
  }

  async findById(id: string, merchantId: string): Promise<Invoice | null> {
    const result = await this.pool.query(
      `SELECT id, merchant_id, customer_id, status, currency, amount, amount_paid,
               amount_remaining, due_at, paid_at, metadata, created_at, updated_at
       FROM invoices WHERE id = $1 AND merchant_id = $2`,
      [id, merchantId]
    );
    if (!result.rows[0]) return null;
    return this.mapInvoice(result.rows[0]);
  }

  async updateStatus(id: string, merchantId: string, status: Invoice["status"]): Promise<Invoice | null> {
    const result = await this.pool.query(
      `UPDATE invoices SET status = $3, updated_at = NOW()
       WHERE id = $1 AND merchant_id = $2
       RETURNING id, merchant_id, customer_id, status, currency, amount, amount_paid,
                 amount_remaining, due_at, paid_at, metadata, created_at, updated_at`,
      [id, merchantId, status]
    );
    if (!result.rows[0]) return null;
    return this.mapInvoice(result.rows[0]);
  }

  private mapInvoice(row: {
    id: string; merchant_id: string; customer_id: string | null; status: string; currency: string;
    amount: number; amount_paid: number; amount_remaining: number; due_at: Date | null;
    paid_at: Date | null; metadata: unknown; created_at: Date; updated_at: Date;
  }): Invoice {
    return {
      id: row.id,
      merchantId: row.merchant_id,
      customerId: row.customer_id,
      status: row.status as Invoice["status"],
      currency: row.currency as Currency,
      amount: row.amount,
      amountPaid: row.amount_paid,
      amountRemaining: row.amount_remaining,
      dueAt: row.due_at?.toISOString() ?? null,
      paidAt: row.paid_at?.toISOString() ?? null,
      metadata: typeof row.metadata === "object" ? row.metadata as Record<string, unknown> : {},
      createdAt: row.created_at.toISOString(),
      updatedAt: row.updated_at.toISOString(),
    };
  }
}

export class InvoiceItemRepository {
  constructor(private readonly pool: Pool) {}

  async create(invoiceId: string, data: z.infer<typeof InvoiceItemCreateSchema>): Promise<InvoiceItem> {
    const id = randomUUID();
    const amount = data.quantity * data.unitAmount;
    const result = await this.pool.query(
      `INSERT INTO invoice_items (id, invoice_id, description, quantity, unit_amount, amount, currency)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING id, invoice_id, description, quantity, unit_amount, amount, currency, created_at`,
      [id, invoiceId, data.description, data.quantity, data.unitAmount, amount, data.currency]
    );
    return this.mapInvoiceItem(result.rows[0]);
  }

  async listByInvoice(invoiceId: string): Promise<InvoiceItem[]> {
    const result = await this.pool.query(
      `SELECT id, invoice_id, description, quantity, unit_amount, amount, currency, created_at
       FROM invoice_items WHERE invoice_id = $1
       ORDER BY created_at`,
      [invoiceId]
    );
    return result.rows.map((row) => this.mapInvoiceItem(row));
  }

  private mapInvoiceItem(row: {
    id: string; invoice_id: string; description: string; quantity: number;
    unit_amount: number; amount: number; currency: string; created_at: Date;
  }): InvoiceItem {
    return {
      id: row.id,
      invoiceId: row.invoice_id,
      description: row.description,
      quantity: row.quantity,
      unitAmount: row.unit_amount,
      amount: row.amount,
      currency: row.currency as Currency,
      createdAt: row.created_at.toISOString(),
    };
  }
}

export class ReportingRepository {
  constructor(private readonly pool: Pool) {}

  async getDashboard(
    merchantId: string,
    currency?: Currency,
    dateFrom?: string,
    dateTo?: string
  ): Promise<MerchantDashboard> {
    await this.pool.query(
      `SELECT refresh_reporting_daily($1, $2, NULL)`,
      [merchantId, currency ?? null]
    );

    const conditions = ["merchant_id = $1"];
    const values: unknown[] = [merchantId];
    let index = 2;
    if (currency) {
      conditions.push(`currency = $${index++}`);
      values.push(currency);
    }
    if (dateFrom) {
      conditions.push(`business_date >= $${index++}::DATE`);
      values.push(dateFrom.slice(0, 10));
    }
    if (dateTo) {
      conditions.push(`business_date <= $${index++}::DATE`);
      values.push(dateTo.slice(0, 10));
    }
    const where = conditions.join(" AND ");

    const [aggregate, balances, trends] = await Promise.all([
      this.pool.query(
        `SELECT
           COALESCE(SUM(transaction_count),0)::INTEGER AS transaction_count,
           COALESCE(SUM(successful_volume),0)::TEXT AS successful_volume,
           COALESCE(SUM(failed_volume),0)::TEXT AS failed_volume,
           COALESCE(SUM(pending_volume),0)::TEXT AS pending_volume,
           COALESCE(SUM(refund_count),0)::INTEGER AS refund_count,
           COALESCE(SUM(refund_volume),0)::TEXT AS refund_volume,
           COALESCE(SUM(transfer_count),0)::INTEGER AS transfer_count,
           COALESCE(SUM(transfer_volume),0)::TEXT AS transfer_volume,
           COALESCE(SUM(payout_count),0)::INTEGER AS payout_count,
           COALESCE(SUM(payout_volume),0)::TEXT AS payout_volume,
           COALESCE(SUM(fee_volume),0)::TEXT AS fee_volume,
           COALESCE(SUM(reconciliation_exception_count),0)::INTEGER AS reconciliation_exception_count
         FROM reporting_daily WHERE ${where}`,
        values
      ),
      this.pool.query(
        `SELECT currency, available, pending, reserved, settled, payable
         FROM merchant_balances
         WHERE merchant_id = $1 ${currency ? "AND currency = $2" : ""}
         ORDER BY currency`,
        currency ? [merchantId, currency] : [merchantId]
      ),
      this.pool.query(
        `SELECT business_date, currency, transaction_count,
                successful_volume, failed_volume
         FROM reporting_daily
         WHERE ${where}
         ORDER BY business_date ASC, currency ASC
         LIMIT 366`,
        values
      ),
    ]);

    const row = aggregate.rows[0];
    return {
      currency: currency ?? null,
      dateFrom: dateFrom ?? null,
      dateTo: dateTo ?? null,
      totals: {
        transactionCount: Number(row.transaction_count ?? 0),
        successfulVolume: Number(row.successful_volume ?? 0),
        failedVolume: Number(row.failed_volume ?? 0),
        pendingVolume: Number(row.pending_volume ?? 0),
        refundCount: Number(row.refund_count ?? 0),
        refundVolume: Number(row.refund_volume ?? 0),
        transferCount: Number(row.transfer_count ?? 0),
        transferVolume: Number(row.transfer_volume ?? 0),
        payoutCount: Number(row.payout_count ?? 0),
        payoutVolume: Number(row.payout_volume ?? 0),
        feeVolume: Number(row.fee_volume ?? 0),
        reconciliationExceptionCount: Number(row.reconciliation_exception_count ?? 0),
      },
      balances: balances.rows.map((balance) => ({
        currency: balance.currency,
        available: Number(balance.available),
        pending: Number(balance.pending),
        reserved: Number(balance.reserved),
        settled: Number(balance.settled ?? 0),
        payable: Number(balance.payable ?? 0),
      })),
      trends: trends.rows.map((trend) => ({
        businessDate: trend.business_date instanceof Date
          ? trend.business_date.toISOString().slice(0, 10)
          : String(trend.business_date),
        currency: trend.currency,
        transactionCount: Number(trend.transaction_count),
        successfulVolume: Number(trend.successful_volume),
        failedVolume: Number(trend.failed_volume),
      })),
    };
  }
}

export class ReportRepository {
  constructor(private readonly pool: Pool) {}

  async create(merchantId: string, data: z.infer<typeof ReportCreateSchema>): Promise<Report> {
    const id = randomUUID();
    const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
    const result = await this.pool.query(
      `INSERT INTO reports (id, merchant_id, type, status, parameters, expires_at)
       VALUES ($1, $2, $3, 'pending', $4, $5)
       RETURNING id, merchant_id, type, status, parameters, url, expires_at, created_at, updated_at`,
      [id, merchantId, data.type, JSON.stringify(data.parameters ?? {}), expiresAt]
    );
    return this.mapReport(result.rows[0]);
  }

  async list(merchantId: string, limit: number, offset: number): Promise<{ reports: Report[]; total: number }> {
    const [countResult, rowsResult] = await Promise.all([
      this.pool.query(`SELECT COUNT(*)::TEXT AS total FROM reports WHERE merchant_id = $1`, [merchantId]),
      this.pool.query(
        `SELECT id, merchant_id, type, status, parameters, url, expires_at, created_at, updated_at
         FROM reports WHERE merchant_id = $1
         ORDER BY created_at DESC
         LIMIT $2 OFFSET $3`,
        [merchantId, limit, offset]
      ),
    ]);
    return {
      reports: rowsResult.rows.map((row) => this.mapReport(row)),
      total: Number(countResult.rows[0].total),
    };
  }

  async findById(id: string, merchantId: string): Promise<Report | null> {
    const result = await this.pool.query(
      `SELECT id, merchant_id, type, status, parameters, url, expires_at, created_at, updated_at
       FROM reports WHERE id = $1 AND merchant_id = $2`,
      [id, merchantId]
    );
    if (!result.rows[0]) return null;
    return this.mapReport(result.rows[0]);
  }

  async complete(id: string, merchantId: string, url: string): Promise<Report | null> {
    const result = await this.pool.query(
      `UPDATE reports SET status = 'completed', url = $3, updated_at = NOW()
       WHERE id = $1 AND merchant_id = $2
       RETURNING id, merchant_id, type, status, parameters, url, expires_at, created_at, updated_at`,
      [id, merchantId, url]
    );
    if (!result.rows[0]) return null;
    return this.mapReport(result.rows[0]);
  }

  async generate(id: string, merchantId: string): Promise<Report | null> {
    const report = await this.findById(id, merchantId);
    if (!report || report.status !== "pending") return report;
    const parameters = report.parameters as {
      currency?: Currency;
      dateFrom?: string;
      dateTo?: string;
      format?: "csv";
    };
    if (parameters.format && parameters.format !== "csv") {
      throw new Error("Only CSV report format is supported");
    }

    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const currency = parameters.currency ?? null;
      const dateFrom = parameters.dateFrom ? new Date(parameters.dateFrom) : null;
      const dateTo = parameters.dateTo ? new Date(parameters.dateTo) : null;
      if (dateFrom && dateTo && dateFrom > dateTo) {
        throw new Error("dateFrom must be before or equal to dateTo");
      }

      const conditions = ["merchant_id = $1"];
      const values: unknown[] = [merchantId];
      let index = 2;
      if (currency) {
        conditions.push(`currency = $${index++}`);
        values.push(currency);
      }
      if (dateFrom) {
        conditions.push(`created_at >= $${index++}`);
        values.push(dateFrom.toISOString());
      }
      if (dateTo) {
        conditions.push(`created_at <= $${index++}`);
        values.push(dateTo.toISOString());
      }
      const tableByType: Record<Report["type"], string> = {
        transaction: "transactions",
        refund: "refunds",
        payout: "payouts",
        settlement: "settlement_batch_items",
        balance: "merchant_balances",
      };
      let query: string;
      if (report.type === "settlement") {
        query = `
          SELECT sbi.id, sbi.batch_id, sbi.transaction_id, sbi.merchant_id,
                 sbi.amount, sbi.currency, sbi.net_amount, sbi.fee_amount,
                 sbi.created_at, sb.status AS batch_status
          FROM settlement_batch_items sbi
          JOIN settlement_batches sb ON sb.id = sbi.batch_id
          WHERE sbi.merchant_id = $1
            ${currency ? `AND sbi.currency = $2` : ""}
            ${dateFrom ? `AND sbi.created_at >= $${currency ? 3 : 2}` : ""}
            ${dateTo ? `AND sbi.created_at <= $${currency ? (dateFrom ? 4 : 3) : (dateFrom ? 3 : 2)}` : ""}
          ORDER BY sbi.created_at ASC`;
      } else if (report.type === "balance") {
        query = `
          SELECT merchant_id, currency, available, pending, reserved, settled, payable, updated_at
          FROM merchant_balances
          WHERE ${conditions.join(" AND ")}
          ORDER BY currency`;
      } else {
        query = `
          SELECT *
          FROM ${tableByType[report.type]}
          WHERE ${conditions.join(" AND ")}
          ORDER BY created_at ASC`;
      }

      let rows;
      if (report.type === "settlement") {
        const settlementValues: unknown[] = [merchantId];
        let settlementIndex = 2;
        if (currency) settlementValues.push(currency);
        if (dateFrom) settlementValues.push(dateFrom.toISOString());
        if (dateTo) settlementValues.push(dateTo.toISOString());
        rows = await client.query(query, settlementValues);
      } else {
        rows = await client.query(query, values);
      }

      const columns = rows.rows.length
        ? Object.keys(rows.rows[0])
        : this.reportColumns(report.type);
      const csvRows = [columns.join(","), ...rows.rows.map((row) =>
        columns.map((column) => csvCell(row[column])).join(",")
      )];
      const csv = csvRows.join("\n");
      const token = randomBytes(32).toString("base64url");
      const tokenHash = createHash("sha256").update(token).digest("hex");
      const expiresAt = new Date(Date.now() + 15 * 60 * 1000);

      await client.query(
        `UPDATE reports
         SET status = 'completed', url = $3, expires_at = $4,
             download_token_hash = $5, row_count = $6,
             format = 'csv', updated_at = NOW()
         WHERE id = $1 AND merchant_id = $2`,
        [id, merchantId, `/v1/reports/${id}/download?token=${token}`, expiresAt, tokenHash, rows.rows.length]
      );
      await client.query(
        `INSERT INTO report_download_tokens
           (id, report_id, merchant_id, token_hash, expires_at)
         VALUES ($1,$2,$3,$4,$5)`,
        [randomUUID(), id, merchantId, tokenHash, expiresAt]
      );
      await client.query(
        `INSERT INTO reporting_audit_events
           (id, merchant_id, actor_type, actor_id, report_id, operation, parameters)
         VALUES ($1,$2,'merchant',NULL,$3,'generated',$4)`,
        [randomUUID(), merchantId, id, JSON.stringify(parameters)]
      );
      await client.query("COMMIT");

      const completed = await this.findById(id, merchantId);
      return completed;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      await this.pool.query(
        `UPDATE reports SET status = 'failed', failure_reason = $3, updated_at = NOW()
         WHERE id = $1 AND merchant_id = $2`,
        [id, merchantId, error instanceof Error ? error.message : String(error)]
      ).catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }

  async download(id: string, merchantId: string, token: string): Promise<{ csv: string; expiresAt: string } | null> {
    const report = await this.findById(id, merchantId);
    if (!report || report.status !== "completed") return null;
    const tokenHash = createHash("sha256").update(token).digest("hex");
    const result = await this.pool.query(
      `SELECT r.url, r.expires_at, r.parameters, r.type, r.download_token_hash
       FROM reports r
       JOIN report_download_tokens t
         ON t.report_id = r.id AND t.merchant_id = r.merchant_id
       WHERE r.id = $1 AND r.merchant_id = $2
         AND r.download_token_hash = $3
         AND t.token_hash = $3
         AND t.expires_at > NOW()
         AND r.expires_at > NOW()
       LIMIT 1`,
      [id, merchantId, tokenHash]
    );
    if (!result.rows[0]) return null;
    await this.pool.query(
      `UPDATE report_download_tokens SET downloaded_at = COALESCE(downloaded_at, NOW())
       WHERE report_id = $1 AND merchant_id = $2 AND token_hash = $3`,
      [id, merchantId, tokenHash]
    );
    await this.pool.query(
      `INSERT INTO reporting_audit_events
         (id, merchant_id, actor_type, actor_id, report_id, operation, parameters)
       VALUES ($1,$2,'merchant',NULL,$3,'downloaded','{}'::jsonb)`,
      [randomUUID(), merchantId, id]
    );
    const generated = await this.generateCompletedCsv(id, merchantId, result.rows[0].parameters, result.rows[0].type);
    return generated
      ? { csv: generated, expiresAt: result.rows[0].expires_at.toISOString() }
      : null;
  }

  private async queryReportRows(
    _id: string,
    merchantId: string,
    parameters: unknown,
    type: Report["type"]
  ): Promise<{ rows: Array<Record<string, unknown>> } | null> {
    const params = (parameters ?? {}) as {
      currency?: Currency;
      dateFrom?: string;
      dateTo?: string;
    };
    const values: unknown[] = [merchantId];
    let index = 2;
    const conditions = ["merchant_id = $1"];
    if (params.currency) {
      conditions.push(`currency = $${index++}`);
      values.push(params.currency);
    }
    if (params.dateFrom) {
      conditions.push(`created_at >= $${index++}`);
      values.push(new Date(params.dateFrom).toISOString());
    }
    if (params.dateTo) {
      conditions.push(`created_at <= $${index++}`);
      values.push(new Date(params.dateTo).toISOString());
    }

    let query: string;
    if (type === "settlement") {
      query = `
        SELECT sbi.id, sbi.batch_id, sbi.transaction_id, sbi.merchant_id,
               sbi.amount, sbi.currency, sbi.net_amount, sbi.fee_amount,
               sbi.created_at, sb.status AS batch_status
        FROM settlement_batch_items sbi
        JOIN settlement_batches sb ON sb.id = sbi.batch_id
        WHERE sbi.merchant_id = $1
          ${params.currency ? `AND sbi.currency = $2` : ""}
          ${params.dateFrom ? `AND sbi.created_at >= $${params.currency ? 3 : 2}` : ""}
          ${params.dateTo ? `AND sbi.created_at <= $${params.currency ? (params.dateFrom ? 4 : 3) : (params.dateFrom ? 3 : 2)}` : ""}
        ORDER BY sbi.created_at ASC`;
      const settlementValues: unknown[] = [merchantId];
      if (params.currency) settlementValues.push(params.currency);
      if (params.dateFrom) settlementValues.push(new Date(params.dateFrom).toISOString());
      if (params.dateTo) settlementValues.push(new Date(params.dateTo).toISOString());
      return this.pool.query(query, settlementValues);
    }
    if (type === "balance") {
      query = `
        SELECT merchant_id, currency, available, pending, reserved, settled, payable, updated_at
        FROM merchant_balances
        WHERE ${conditions.join(" AND ").replace(/created_at/g, "updated_at")}
        ORDER BY currency`;
    } else {
      const table = type === "transaction" ? "transactions"
        : type === "refund" ? "refunds"
        : "payouts";
      query = `
        SELECT * FROM ${table}
        WHERE ${conditions.join(" AND ")}
        ORDER BY created_at ASC`;
    }
    return this.pool.query(query, values);
  }

  private reportColumns(type: Report["type"]): string[] {
    const columns: Record<Report["type"], string[]> = {
      transaction: ["id","merchant_id","status","amount","currency","provider_reference","created_at"],
      refund: ["id","merchant_id","transaction_id","amount","currency","status","provider_reference","created_at"],
      payout: ["id","merchant_id","destination_account","amount","currency","status","provider_reference","created_at"],
      settlement: ["id","batch_id","transaction_id","merchant_id","amount","currency","net_amount","fee_amount","batch_status","created_at"],
      balance: ["merchant_id","currency","available","pending","reserved","settled","payable","updated_at"],
    };
    return columns[type];
  }

  private async generateCompletedCsv(
    id: string,
    merchantId: string,
    parameters: unknown,
    type: Report["type"]
  ): Promise<string | null> {
    const data = await this.queryReportRows(id, merchantId, parameters, type);
    if (!data) return null;
    const columns = data.rows.length ? Object.keys(data.rows[0]) : this.reportColumns(type);
    return [columns.join(","), ...data.rows.map((row) =>
      columns.map((column) => csvCell(row[column])).join(",")
    )].join("\n");
  }

  private mapReport(row: {
    id: string; merchant_id: string; type: string; status: string; parameters: unknown;
    url: string | null; expires_at: Date | null; created_at: Date; updated_at: Date;
  }): Report {
    return {
      id: row.id,
      merchantId: row.merchant_id,
      type: row.type as Report["type"],
      status: row.status as Report["status"],
      parameters: typeof row.parameters === "object" ? row.parameters as Record<string, unknown> : {},
      url: row.url,
      expiresAt: row.expires_at?.toISOString() ?? null,
      createdAt: row.created_at.toISOString(),
      updatedAt: row.updated_at.toISOString(),
    };
  }
}

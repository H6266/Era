/**
 * Transaction Repository — PostgreSQL persistence
 *
 * Persists durable transaction state before contacting external providers.
 * Every write is part of the transaction lifecycle audit trail.
 */

import pg from "pg";
import type {
  Currency,
  TransactionStatus,
  Money,
  PaymentResult,
  LedgerEntry,
  Channel,
} from "./types.js";

const { Pool } = pg;

export interface TransactionRow {
  id: string;
  merchant_id: string;
  status: TransactionStatus;
  amount: number;
  currency: string;
  channel: Channel;
  provider: string;
  provider_reference?: string;
  customer_id?: string;
  description?: string;
  metadata?: Record<string, string>;
  return_url?: string;
  callback_url?: string;
  requires_redirect: boolean;
  redirect_url?: string;
  authorized_at?: string;
  captured_at?: string;
  settled_at?: string;
  failure_reason?: string;
  created_at: string;
  updated_at: string;
}

export interface TransactionRepository {
  create(row: Omit<TransactionRow, "created_at" | "updated_at">): Promise<TransactionRow>;
  findById(id: string): Promise<TransactionRow | null>;
  findByMerchant(merchantId: string, limit?: number): Promise<TransactionRow[]>;
  updateStatus(
    id: string,
    status: TransactionStatus,
    updates?: Partial<Pick<TransactionRow, "provider_reference" | "failure_reason" | "authorized_at" | "captured_at" | "settled_at" | "redirect_url" | "requires_redirect">>
  ): Promise<TransactionRow | null>;
  listPending(limit?: number): Promise<TransactionRow[]>;
}

export class PostgresTransactionRepository implements TransactionRepository {
  private readonly pool: pg.Pool;

  constructor(connectionString: string) {
    this.pool = new Pool({
      connectionString,
      max: 20,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 5000,
    });
  }

  async end(): Promise<void> {
    await this.pool.end();
  }

  async create(row: Omit<TransactionRow, "created_at" | "updated_at">): Promise<TransactionRow> {
    const now = new Date().toISOString();
    const {
      id,
      merchant_id,
      status,
      amount,
      currency,
      channel,
      provider,
      provider_reference,
      customer_id,
      description,
      metadata,
      return_url,
      callback_url,
      requires_redirect,
      redirect_url,
      authorized_at,
      captured_at,
      settled_at,
      failure_reason,
    } = row;

    const query = `
      INSERT INTO transactions (
        id, merchant_id, status, amount, currency, channel, provider,
        provider_reference, customer_id, description, metadata, return_url,
        callback_url, requires_redirect, redirect_url, authorized_at,
        captured_at, settled_at, failure_reason, created_at, updated_at
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21)
      RETURNING id, merchant_id, status, amount, currency, channel, provider,
        provider_reference, customer_id, description, metadata, return_url,
        callback_url, requires_redirect, redirect_url, authorized_at,
        captured_at, settled_at, failure_reason, created_at, updated_at
    `;
    const values = [
      id,
      merchant_id,
      status,
      amount,
      currency,
      channel,
      provider,
      provider_reference ?? null,
      customer_id ?? null,
      description ?? null,
      metadata ? JSON.stringify(metadata) : null,
      return_url ?? null,
      callback_url ?? null,
      requires_redirect,
      redirect_url ?? null,
      authorized_at ?? null,
      captured_at ?? null,
      settled_at ?? null,
      failure_reason ?? null,
      now,
      now,
    ];

    const result = await this.pool.query<TransactionRow>(query, values);
    return result.rows[0];
  }

  async findById(id: string): Promise<TransactionRow | null> {
    const query = `SELECT * FROM transactions WHERE id = $1`;
    const result = await this.pool.query<TransactionRow>(query, [id]);
    return result.rows[0] ?? null;
  }

  async findByMerchant(merchantId: string, limit = 50): Promise<TransactionRow[]> {
    const query = `SELECT * FROM transactions WHERE merchant_id = $1 ORDER BY created_at DESC LIMIT $2`;
    const result = await this.pool.query<TransactionRow>(query, [merchantId, limit]);
    return result.rows;
  }

  async updateStatus(
    id: string,
    status: TransactionStatus,
    updates: Partial<Pick<
      TransactionRow,
      "provider_reference" | "failure_reason" | "authorized_at" | "captured_at" | "settled_at" | "redirect_url" | "requires_redirect"
    >> = {}
  ): Promise<TransactionRow | null> {
    const now = new Date().toISOString();
    const fields: string[] = ["status = $2", "updated_at = $3"];
    const values: unknown[] = [id, status, now];

    let idx = 4;
    const allowedKeys = [
      "provider_reference",
      "failure_reason",
      "authorized_at",
      "captured_at",
      "settled_at",
      "redirect_url",
      "requires_redirect",
    ] as const;

    for (const key of allowedKeys) {
      if (key in updates) {
        fields.push(`${key} = $${idx}`);
        values.push((updates as Record<string, unknown>)[key] ?? null);
        idx++;
      }
    }

    const query = `
      UPDATE transactions SET ${fields.join(", ")}
      WHERE id = $1
      RETURNING id, merchant_id, status, amount, currency, channel, provider,
        provider_reference, customer_id, description, metadata, return_url,
        callback_url, requires_redirect, redirect_url, authorized_at,
        captured_at, settled_at, failure_reason, created_at, updated_at
    `;
    const result = await this.pool.query<TransactionRow>(query, values);
    return result.rows[0] ?? null;
  }

  async listPending(limit = 100): Promise<TransactionRow[]> {
    const query = `SELECT * FROM transactions WHERE status = 'pending' ORDER BY created_at ASC LIMIT $1`;
    const result = await this.pool.query<TransactionRow>(query, [limit]);
    return result.rows;
  }
}

export interface LedgerRepository {
  create(entry: Omit<LedgerEntry, "id" | "createdAt">): Promise<LedgerEntry>;
}

export class PostgresLedgerRepository implements LedgerRepository {
  private readonly pool: pg.Pool;

  constructor(connectionString: string) {
    this.pool = new Pool({
      connectionString,
      max: 20,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 5000,
    });
  }

  async end(): Promise<void> {
    await this.pool.end();
  }

  async create(entry: Omit<LedgerEntry, "id" | "created_at">): Promise<LedgerEntry> {
    const now = new Date().toISOString();
    const id = crypto.randomUUID();
    const query = `
      INSERT INTO ledger_entries (id, transaction_id, account, credit, debit, currency, reference, created_at)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
      RETURNING id, transaction_id, account, credit, debit, currency, reference, created_at
    `;
    const values = [id, entry.transactionId, entry.account, entry.credit, entry.debit, entry.currency, entry.reference, now];
    const result = await this.pool.query<LedgerEntry>(query, values);
    return result.rows[0];
  }
}

export interface SettlementBatch {
  id: string;
  merchantId: string;
  currency: Currency;
  totalAmount: number;
  transactionCount: number;
  status: "open" | "settled" | "paid";
  createdAt: string;
  paidAt?: string;
}

export interface SettlementRepository {
  create(batch: Omit<SettlementBatch, "id" | "created_at">): Promise<SettlementBatch>;
  findById(id: string): Promise<SettlementBatch | null>;
  markPaid(id: string): Promise<SettlementBatch | null>;
}

export class PostgresSettlementRepository implements SettlementRepository {
  private readonly pool: pg.Pool;

  constructor(connectionString: string) {
    this.pool = new Pool({
      connectionString,
      max: 20,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 5000,
    });
  }

  async end(): Promise<void> {
    await this.pool.end();
  }

  async create(batch: Omit<SettlementBatch, "id" | "created_at">): Promise<SettlementBatch> {
    const now = new Date().toISOString();
    const id = crypto.randomUUID();
    const query = `
      INSERT INTO settlement_batches (id, merchant_id, currency, total_amount, transaction_count, status, created_at)
      VALUES ($1,$2,$3,$4,$5,$6,$7)
      RETURNING id, merchant_id, currency, total_amount, transaction_count, status, created_at, paid_at
    `;
    const values = [id, batch.merchantId, batch.currency, batch.totalAmount, batch.transactionCount, batch.status, now];
    const result = await this.pool.query<SettlementBatch & { paid_at?: string }>(query, values);
    return result.rows[0] as SettlementBatch;
  }

  async findById(id: string): Promise<SettlementBatch | null> {
    const query = `SELECT * FROM settlement_batches WHERE id = $1`;
    const result = await this.pool.query<SettlementBatch & { paid_at?: string }>(query, [id]);
    return result.rows[0] ?? null;
  }

  async markPaid(id: string): Promise<SettlementBatch | null> {
    const now = new Date().toISOString();
    const query = `
      UPDATE settlement_batches SET status = 'paid', paid_at = $2
      WHERE id = $1 AND status = 'open'
      RETURNING id, merchant_id, currency, total_amount, transaction_count, status, created_at, paid_at
    `;
    const result = await this.pool.query<SettlementBatch & { paid_at?: string }>(query, [id, now]);
    return result.rows[0] ?? null;
  }
}

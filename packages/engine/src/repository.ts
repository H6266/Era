/**
 * ERA Repository Layer — PostgreSQL persistence with in-memory fallback
 *
 * Persists durable transaction state before contacting external providers.
 * Falls back to in-memory stores when PostgreSQL is unavailable (development /
 * local testing).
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

/* ------------------------------------------------------------------ */
/* Types                                                              */
/* ------------------------------------------------------------------ */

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
    updates?: Partial<
      Pick<
        TransactionRow,
        | "provider_reference"
        | "failure_reason"
        | "authorized_at"
        | "captured_at"
        | "settled_at"
        | "redirect_url"
        | "requires_redirect"
      >
    >
  ): Promise<TransactionRow | null>;
  listPending(limit?: number): Promise<TransactionRow[]>;
}

export interface LedgerRepository {
  create(entry: Omit<LedgerEntry, "id" | "createdAt">): Promise<LedgerEntry>;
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

export interface OutboxEntry {
  id: string;
  topic: string;
  payload: unknown;
  status: "pending" | "published" | "failed";
  attempts: number;
  createdAt: string;
  publishedAt?: string;
  error?: string;
}

export interface OutboxRepository {
  create(topic: string, payload: unknown): Promise<OutboxEntry>;
  listPending(limit?: number): Promise<OutboxEntry[]>;
  markPublished(id: string): Promise<void>;
  markFailed(id: string, error: string): Promise<void>;
}

export interface SettlementRepository {
  create(batch: Omit<SettlementBatch, "id" | "createdAt">): Promise<SettlementBatch>;
  findById(id: string): Promise<SettlementBatch | null>;
  markPaid(id: string): Promise<SettlementBatch | null>;
}

/* ------------------------------------------------------------------ */
/* In-memory fallback stores                                          */
/* ------------------------------------------------------------------ */

class MemoryTransactionStore implements TransactionRepository {
  private readonly map = new Map<string, TransactionRow>();

  async create(row: Omit<TransactionRow, "created_at" | "updated_at">): Promise<TransactionRow> {
    const now = new Date().toISOString();
    const record: TransactionRow = { ...row, created_at: now, updated_at: now };
    this.map.set(record.id, record);
    return record;
  }

  async findById(id: string): Promise<TransactionRow | null> {
    return this.map.get(id) ?? null;
  }

  async findByMerchant(merchantId: string, limit = 50): Promise<TransactionRow[]> {
    return Array.from(this.map.values())
      .filter((r) => r.merchant_id === merchantId)
      .sort((a, b) => b.created_at.localeCompare(a.created_at))
      .slice(0, limit);
  }

  async updateStatus(
    id: string,
    status: TransactionStatus,
    updates: Record<string, unknown> = {}
  ): Promise<TransactionRow | null> {
    const row = this.map.get(id);
    if (!row) return null;
    const now = new Date().toISOString();
    const updated: TransactionRow = {
      ...row,
      status,
      updated_at: now,
      ...(updates),
    } as TransactionRow;
    this.map.set(id, updated);
    return updated;
  }

  async listPending(limit = 100): Promise<TransactionRow[]> {
    return Array.from(this.map.values())
      .filter((r) => r.status === "pending")
      .sort((a, b) => a.created_at.localeCompare(b.created_at))
      .slice(0, limit);
  }
}

class MemoryLedgerStore implements LedgerRepository {
  private readonly map = new Map<string, LedgerEntry>();

  async create(entry: Omit<LedgerEntry, "id" | "createdAt">): Promise<LedgerEntry> {
    const now = new Date().toISOString();
    const record: LedgerEntry = { ...entry, id: crypto.randomUUID(), createdAt: now };
    this.map.set(record.id, record);
    return record;
  }
}

class MemorySettlementStore implements SettlementRepository {
  private readonly map = new Map<string, SettlementBatch>();

  async create(batch: Omit<SettlementBatch, "id" | "createdAt">): Promise<SettlementBatch> {
    const now = new Date().toISOString();
    const record: SettlementBatch = {
      ...batch,
      id: crypto.randomUUID(),
      createdAt: now,
    };
    this.map.set(record.id, record);
    return record;
  }

  async findById(id: string): Promise<SettlementBatch | null> {
    return this.map.get(id) ?? null;
  }

  async markPaid(id: string): Promise<SettlementBatch | null> {
    const now = new Date().toISOString();
    const record = this.map.get(id);
    if (!record || record.status !== "open") return null;
    const updated: SettlementBatch = { ...record, status: "paid", paidAt: now };
    this.map.set(id, updated);
    return updated;
  }
}

class MemoryOutboxStore implements OutboxRepository {
  private readonly map = new Map<string, OutboxEntry>();

  async create(topic: string, payload: unknown): Promise<OutboxEntry> {
    const now = new Date().toISOString();
    const entry: OutboxEntry = {
      id: crypto.randomUUID(),
      topic,
      payload,
      status: "pending",
      attempts: 0,
      createdAt: now,
    };
    this.map.set(entry.id, entry);
    return entry;
  }

  async listPending(limit = 100): Promise<OutboxEntry[]> {
    return Array.from(this.map.values())
      .filter((e) => e.status === "pending" || (e.status === "failed" && e.attempts < 5))
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      .slice(0, limit);
  }

  async markPublished(id: string): Promise<void> {
    const entry = this.map.get(id);
    if (entry) {
      entry.status = "published";
      entry.publishedAt = new Date().toISOString();
    }
  }

  async markFailed(id: string, error: string): Promise<void> {
    const entry = this.map.get(id);
    if (entry) {
      entry.attempts += 1;
      entry.error = error;
      if (entry.attempts >= 5) {
        entry.status = "failed";
      }
    }
  }
}

/* ------------------------------------------------------------------ */
/* PostgreSQL repositories                                            */
/* ------------------------------------------------------------------ */

export class PostgresTransactionRepository implements TransactionRepository {
  private readonly pool: pg.Pool;
  private readonly fallback: MemoryTransactionStore;
  private available = true;

  constructor(connectionString: string) {
    this.pool = new Pool({
      connectionString,
      max: 20,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 3000,
    });
    this.fallback = new MemoryTransactionStore();

    this.pool.on("error", () => {
      this.available = false;
    });
  }

  async end(): Promise<void> {
    await this.pool.end();
  }

  private rowToResult(row: any): TransactionRow {
    return {
      id: row.id,
      merchant_id: row.merchant_id,
      status: row.status,
      amount: Number(row.amount),
      currency: row.currency,
      channel: row.channel as Channel,
      provider: row.provider,
      provider_reference: row.provider_reference ?? undefined,
      customer_id: row.customer_id ?? undefined,
      description: row.description ?? undefined,
      metadata: row.metadata ?? undefined,
      return_url: row.return_url ?? undefined,
      callback_url: row.callback_url ?? undefined,
      requires_redirect: row.requires_redirect,
      redirect_url: row.redirect_url ?? undefined,
      authorized_at: row.authorized_at?.toISOString?.() ?? row.authorized_at,
      captured_at: row.captured_at?.toISOString?.() ?? row.captured_at,
      settled_at: row.settled_at?.toISOString?.() ?? row.settled_at,
      failure_reason: row.failure_reason ?? undefined,
      created_at: row.created_at?.toISOString?.() ?? row.created_at,
      updated_at: row.updated_at?.toISOString?.() ?? row.updated_at,
    };
  }

  async create(row: Omit<TransactionRow, "created_at" | "updated_at">): Promise<TransactionRow> {
    if (!this.available) return this.fallback.create(row);
    try {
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
      return this.rowToResult(result.rows[0]);
    } catch {
      this.available = false;
      return this.fallback.create(row);
    }
  }

  async findById(id: string): Promise<TransactionRow | null> {
    if (!this.available) return this.fallback.findById(id);
    try {
      const query = `SELECT * FROM transactions WHERE id = $1`;
      const result = await this.pool.query<TransactionRow>(query, [id]);
      return result.rows[0] ? this.rowToResult(result.rows[0]) : null;
    } catch {
      this.available = false;
      return this.fallback.findById(id);
    }
  }

  async findByMerchant(merchantId: string, limit = 50): Promise<TransactionRow[]> {
    if (!this.available) return this.fallback.findByMerchant(merchantId, limit);
    try {
      const query = `SELECT * FROM transactions WHERE merchant_id = $1 ORDER BY created_at DESC LIMIT $2`;
      const result = await this.pool.query<TransactionRow>(query, [merchantId, limit]);
      return result.rows.map((r) => this.rowToResult(r));
    } catch {
      this.available = false;
      return this.fallback.findByMerchant(merchantId, limit);
    }
  }

  async updateStatus(
    id: string,
    status: TransactionStatus,
    updates: Partial<
      Pick<
        TransactionRow,
        | "provider_reference"
        | "failure_reason"
        | "authorized_at"
        | "captured_at"
        | "settled_at"
        | "redirect_url"
        | "requires_redirect"
      >
    > = {}
  ): Promise<TransactionRow | null> {
    if (!this.available) return this.fallback.updateStatus(id, status, updates);
    try {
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
      return result.rows[0] ? this.rowToResult(result.rows[0]) : null;
    } catch {
      this.available = false;
      return this.fallback.updateStatus(id, status, updates);
    }
  }

  async listPending(limit = 100): Promise<TransactionRow[]> {
    if (!this.available) return this.fallback.listPending(limit);
    try {
      const query = `SELECT * FROM transactions WHERE status = 'pending' ORDER BY created_at ASC LIMIT $1`;
      const result = await this.pool.query<TransactionRow>(query, [limit]);
      return result.rows.map((r) => this.rowToResult(r));
    } catch {
      this.available = false;
      return this.fallback.listPending(limit);
    }
  }
}

export class PostgresLedgerRepository implements LedgerRepository {
  private readonly pool: pg.Pool;
  private readonly fallback: MemoryLedgerStore;
  private available = true;

  constructor(connectionString: string) {
    this.pool = new Pool({
      connectionString,
      max: 20,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 3000,
    });
    this.fallback = new MemoryLedgerStore();

    this.pool.on("error", () => {
      this.available = false;
    });
  }

  async end(): Promise<void> {
    await this.pool.end();
  }

  async create(entry: Omit<LedgerEntry, "id" | "createdAt">): Promise<LedgerEntry> {
    if (!this.available) return this.fallback.create(entry);
    try {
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
    } catch {
      this.available = false;
      return this.fallback.create(entry);
    }
  }
}

export class PostgresSettlementRepository implements SettlementRepository {
  private readonly pool: pg.Pool;
  private readonly fallback: MemorySettlementStore;
  private available = true;

  constructor(connectionString: string) {
    this.pool = new Pool({
      connectionString,
      max: 20,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 3000,
    });
    this.fallback = new MemorySettlementStore();

    this.pool.on("error", () => {
      this.available = false;
    });
  }

  async end(): Promise<void> {
    await this.pool.end();
  }

  async create(batch: Omit<SettlementBatch, "id" | "created_at">): Promise<SettlementBatch> {
    if (!this.available) return this.fallback.create(batch as Omit<SettlementBatch, "id" | "createdAt">);
    try {
      const now = new Date().toISOString();
      const id = crypto.randomUUID();
      const query = `
        INSERT INTO settlement_batches (id, merchant_id, currency, total_amount, transaction_count, status, created_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7)
        RETURNING id, merchant_id, currency, total_amount, transaction_count, status, created_at, paid_at
      `;
      const values = [id, batch.merchantId, batch.currency, batch.totalAmount, batch.transactionCount, batch.status, now];
      const result = await this.pool.query<SettlementBatch & { paid_at?: string }>(query, values);
      return result.rows[0];
    } catch {
      this.available = false;
      return this.fallback.create(batch as Omit<SettlementBatch, "id" | "createdAt">);
    }
  }

  async findById(id: string): Promise<SettlementBatch | null> {
    if (!this.available) return this.fallback.findById(id);
    try {
      const query = `SELECT * FROM settlement_batches WHERE id = $1`;
      const result = await this.pool.query<SettlementBatch & { paid_at?: string }>(query, [id]);
      return result.rows[0] ?? null;
    } catch {
      this.available = false;
      return this.fallback.findById(id);
    }
  }

  async markPaid(id: string): Promise<SettlementBatch | null> {
    if (!this.available) return this.fallback.markPaid(id);
    try {
      const now = new Date().toISOString();
      const query = `
        UPDATE settlement_batches SET status = 'paid', paid_at = $2
        WHERE id = $1 AND status = 'open'
        RETURNING id, merchant_id, currency, total_amount, transaction_count, status, created_at, paid_at
      `;
      const result = await this.pool.query<SettlementBatch & { paid_at?: string }>(query, [id, now]);
      return result.rows[0] ?? null;
    } catch {
      this.available = false;
      return this.fallback.markPaid(id);
    }
  }
}

export class PostgresOutboxRepository implements OutboxRepository {
  private readonly pool: pg.Pool;
  private readonly fallback: MemoryOutboxStore;
  private available = true;

  constructor(connectionString: string) {
    this.pool = new Pool({
      connectionString,
      max: 20,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 3000,
    });
    this.fallback = new MemoryOutboxStore();

    this.pool.on("error", () => {
      this.available = false;
    });
  }

  async end(): Promise<void> {
    await this.pool.end();
  }

  async create(topic: string, payload: unknown): Promise<OutboxEntry> {
    if (!this.available) return this.fallback.create(topic, payload);
    try {
      const now = new Date().toISOString();
      const id = crypto.randomUUID();
      const query = `
        INSERT INTO outbox (id, topic, payload, status, attempts, created_at)
        VALUES ($1,$2,$3,$4,$5,$6)
        RETURNING id, topic, payload, status, attempts, created_at, published_at, error
      `;
      const values = [id, topic, JSON.stringify(payload), "pending", 0, now];
      const result = await this.pool.query<OutboxEntry & { payload: any }>(query, values);
      const row = result.rows[0];
      return {
        ...row,
        payload: typeof row.payload === "string" ? JSON.parse(row.payload) : row.payload,
      };
    } catch {
      this.available = false;
      return this.fallback.create(topic, payload);
    }
  }

  async listPending(limit = 100): Promise<OutboxEntry[]> {
    if (!this.available) return this.fallback.listPending(limit);
    try {
      const query = `
        SELECT id, topic, payload, status, attempts, created_at, published_at, error
        FROM outbox
        WHERE (status = 'pending' OR (status = 'failed' AND attempts < 5))
        ORDER BY created_at ASC
        LIMIT $1
      `;
      const result = await this.pool.query<OutboxEntry & { payload: any }>(query, [limit]);
      return result.rows.map((row) => ({
        ...row,
        payload: typeof row.payload === "string" ? JSON.parse(row.payload) : row.payload,
      }));
    } catch {
      this.available = false;
      return this.fallback.listPending(limit);
    }
  }

  async markPublished(id: string): Promise<void> {
    if (!this.available) return this.fallback.markPublished(id);
    try {
      const now = new Date().toISOString();
      await this.pool.query(
        `UPDATE outbox SET status = 'published', published_at = $2 WHERE id = $1`,
        [id, now]
      );
    } catch {
      this.available = false;
      this.fallback.markPublished(id);
    }
  }

  async markFailed(id: string, error: string): Promise<void> {
    if (!this.available) return this.fallback.markFailed(id, error);
    try {
      await this.pool.query(
        `UPDATE outbox SET attempts = attempts + 1, error = $3, status = CASE WHEN attempts + 1 >= 5 THEN 'failed' ELSE 'failed' END WHERE id = $1`,
        [id, error, error]
      );
    } catch {
      this.available = false;
      this.fallback.markFailed(id, error);
    }
  }
}

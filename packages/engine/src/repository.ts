/**
 * ERA Repository Layer — PostgreSQL persistence with in-memory fallback
 *
 * Persists durable transaction state before contacting external providers.
 * Falls back to in-memory stores when PostgreSQL is unavailable (development /
 * local testing).
 */

import pg from "pg";
import { ChargebackValidationError } from "./chargeback-risk.js";
import type {
  Currency,
  TransactionStatus,
  Money,
  PaymentResult,
  LedgerEntry,
  Channel,
  OutboxEntry,
  WebhookEndpoint,
  WebhookDelivery,
  RefundPolicy,
  ReconciliationRecord,
  SettlementBatch,
  SettlementBatchItem,
  SettlementType,
  Transfer,
  TransferRequest,
  TransferResult,
  Chargeback,
  ChargebackRequest,
  ChargebackResult,
} from "./types.js";

export type {
  OutboxEntry,
  WebhookEndpoint,
  WebhookDelivery,
  RefundPolicy,
  ReconciliationRecord,
  SettlementBatch,
  SettlementBatchItem,
  SettlementType,
  LedgerEntry,
  Transfer,
  TransferRequest,
  TransferResult,
  Chargeback,
  ChargebackRequest,
  ChargebackResult,
} from "./types.js";

const { Pool } = pg;

function createFallbackStore<T extends object>(store: T): T {
  return new Proxy(store, {
    get(target, property, receiver) {
      const member = Reflect.get(target, property, receiver);
      if (typeof member !== "function") return member;
      return (...args: unknown[]) => {
        if (process.env.NODE_ENV === "production") {
          throw new Error("PostgreSQL unavailable; refusing volatile in-memory repository fallback");
        }
        return Reflect.apply(member, target, args);
      };
    },
  });
}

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

export type LedgerPosting = Omit<LedgerEntry, "id" | "createdAt">;

export function validateLedgerBatch(entries: readonly LedgerPosting[]): void {
  if (entries.length < 2) {
    throw new Error("A ledger posting must contain at least two entries");
  }

  const totals = new Map<Currency, { credit: number; debit: number }>();
  for (const entry of entries) {
    if (
      !Number.isSafeInteger(entry.credit) || entry.credit < 0 ||
      !Number.isSafeInteger(entry.debit) || entry.debit < 0 ||
      (entry.credit === 0) === (entry.debit === 0)
    ) {
      throw new Error("Ledger entries must have one positive, safe-integer side");
    }

    const total = totals.get(entry.currency) ?? { credit: 0, debit: 0 };
    total.credit += entry.credit;
    total.debit += entry.debit;
    if (!Number.isSafeInteger(total.credit) || !Number.isSafeInteger(total.debit)) {
      throw new Error("Ledger posting totals exceed safe integer precision");
    }
    totals.set(entry.currency, total);
  }

  for (const [currency, total] of totals) {
    if (total.credit !== total.debit) {
      throw new Error(
        `Ledger imbalance for ${currency}: credit ${total.credit} != debit ${total.debit}`
      );
    }
  }
}

export interface LedgerRepository {
  createBatch(entries: readonly LedgerPosting[]): Promise<LedgerEntry[]>;
  findByTransaction(transactionId: string): Promise<LedgerEntry[]>;
  getAccountBalance(account: string, currency: Currency): Promise<{ credit: number; debit: number }>;
}

export interface SettlementRepository {
  create(batch: Omit<SettlementBatch, "id" | "createdAt">): Promise<SettlementBatch>;
  findById(id: string): Promise<SettlementBatch | null>;
  findByMerchant(merchantId: string, limit?: number): Promise<SettlementBatch[]>;
  markPaid(id: string): Promise<SettlementBatch | null>;
  findDueForSettlement(limit?: number): Promise<SettlementBatch[]>;
  updateStatus(id: string, status: "open" | "settled" | "paid"): Promise<SettlementBatch | null>;
}

export interface SettlementBatchItemRepository {
  create(item: Omit<SettlementBatchItem, "id" | "createdAt">): Promise<SettlementBatchItem>;
  findByBatch(batchId: string): Promise<SettlementBatchItem[]>;
  findByTransaction(transactionId: string): Promise<SettlementBatchItem | null>;
}

export interface WebhookEndpointRepository {
  create(endpoint: Omit<WebhookEndpoint, "id" | "createdAt" | "updatedAt">): Promise<WebhookEndpoint>;
  findById(id: string): Promise<WebhookEndpoint | null>;
  findByMerchant(merchantId: string): Promise<WebhookEndpoint[]>;
  findActiveByEvent(eventType: string): Promise<WebhookEndpoint[]>;
  update(id: string, updates: Partial<Pick<WebhookEndpoint, "url" | "secret" | "events" | "active">>): Promise<WebhookEndpoint | null>;
  delete(id: string): Promise<void>;
}

export interface WebhookDeliveryRepository {
  create(delivery: Omit<WebhookDelivery, "id" | "createdAt">): Promise<WebhookDelivery>;
  findById(id: string): Promise<WebhookDelivery | null>;
  findDue(limit?: number): Promise<WebhookDelivery[]>;
  markDelivered(id: string, responseCode: number, responseBody: string): Promise<void>;
  markFailed(id: string, error: string, responseCode?: number, responseBody?: string): Promise<void>;
  findByEndpoint(endpointId: string, limit?: number): Promise<WebhookDelivery[]>;
  replay(id: string): Promise<WebhookDelivery | null>;
}

export interface RefundPolicyRepository {
  create(policy: Omit<RefundPolicy, "id" | "createdAt" | "updatedAt">): Promise<RefundPolicy>;
  findByMerchant(merchantId: string): Promise<RefundPolicy | null>;
  update(merchantId: string, updates: Partial<Pick<RefundPolicy, "maxRefundPercentage" | "maxRefundAmount" | "allowPartialRefunds" | "refundWindowDays">>): Promise<RefundPolicy | null>;
}

export interface ReconciliationRepository {
  create(record: Omit<ReconciliationRecord, "id" | "createdAt">): Promise<ReconciliationRecord>;
  findByTransaction(transactionId: string): Promise<ReconciliationRecord | null>;
  findMismatched(limit?: number): Promise<ReconciliationRecord[]>;
  markResolved(id: string, resolvedBy: string): Promise<void>;
}

export interface TransferRepository {
  create(transfer: Omit<Transfer, "id" | "createdAt" | "updatedAt">): Promise<Transfer>;
  findById(id: string): Promise<Transfer | null>;
  findByMerchant(merchantId: string, limit?: number): Promise<Transfer[]>;
  findByIdempotencyKey(key: string): Promise<Transfer | null>;
  updateStatus(id: string, status: Transfer["status"], updates?: Partial<Pick<Transfer, "provider" | "providerReference" | "failureReason">>): Promise<Transfer | null>;
}

export interface ChargebackRepository {
  create(chargeback: Omit<Chargeback, "id" | "createdAt" | "updatedAt">): Promise<Chargeback>;
  findById(id: string): Promise<Chargeback | null>;
  findByTransaction(transactionId: string): Promise<Chargeback | null>;
  findByMerchant(merchantId: string, limit?: number): Promise<Chargeback[]>;
  updateStatus(id: string, status: Chargeback["status"], updates?: Partial<Pick<Chargeback, "provider" | "providerReference" | "evidence" | "evidenceSubmittedAt" | "resolvedAt">>): Promise<Chargeback | null>;
}

export interface OutboxRepository {
  create(topic: string, payload: unknown): Promise<OutboxEntry>;
  listPending(limit?: number): Promise<OutboxEntry[]>;
  markPublished(id: string): Promise<void>;
  markFailed(id: string, error: string): Promise<void>;
}

export interface OutboxDLQRepository {
  moveToDLQ(entry: OutboxEntry, error: string): Promise<void>;
  list(limit?: number): Promise<OutboxEntry[]>;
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

  async createBatch(entries: readonly LedgerPosting[]): Promise<LedgerEntry[]> {
    validateLedgerBatch(entries);
    const now = new Date().toISOString();
    const records = entries.map((entry) => ({
      ...entry,
      id: crypto.randomUUID(),
      createdAt: now,
    }));
    for (const record of records) this.map.set(record.id, record);
    return records;
  }

  async findByTransaction(transactionId: string): Promise<LedgerEntry[]> {
    return Array.from(this.map.values())
      .filter((e) => e.transactionId === transactionId)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  async getAccountBalance(account: string, currency: Currency): Promise<{ credit: number; debit: number }> {
    let credit = 0;
    let debit = 0;
    for (const entry of this.map.values()) {
      if (entry.account === account && entry.currency === currency) {
        credit += entry.credit;
        debit += entry.debit;
      }
    }
    return { credit, debit };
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

  async findByMerchant(merchantId: string, limit = 50): Promise<SettlementBatch[]> {
    return Array.from(this.map.values())
      .filter((b) => b.merchantId === merchantId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, limit);
  }

  async markPaid(id: string): Promise<SettlementBatch | null> {
    const now = new Date().toISOString();
    const record = this.map.get(id);
    if (!record || record.status !== "open") return null;
    const updated: SettlementBatch = { ...record, status: "paid", paidAt: now };
    this.map.set(id, updated);
    return updated;
  }

  async findDueForSettlement(limit = 100): Promise<SettlementBatch[]> {
    const now = new Date().toISOString();
    return Array.from(this.map.values())
      .filter((b) => b.status === "open" && b.scheduleAt <= now)
      .sort((a, b) => a.scheduleAt.localeCompare(b.scheduleAt))
      .slice(0, limit);
  }

  async updateStatus(id: string, status: "open" | "settled" | "paid"): Promise<SettlementBatch | null> {
    const record = this.map.get(id);
    if (!record) return null;
    const updated: SettlementBatch = { ...record, status };
    if (status === "paid") updated.paidAt = new Date().toISOString();
    this.map.set(id, updated);
    return updated;
  }
}

class MemorySettlementBatchItemStore implements SettlementBatchItemRepository {
  private readonly map = new Map<string, SettlementBatchItem>();

  async create(item: Omit<SettlementBatchItem, "id" | "createdAt">): Promise<SettlementBatchItem> {
    const now = new Date().toISOString();
    const record: SettlementBatchItem = { ...item, id: crypto.randomUUID(), createdAt: now };
    this.map.set(record.id, record);
    return record;
  }

  async findByBatch(batchId: string): Promise<SettlementBatchItem[]> {
    return Array.from(this.map.values())
      .filter((i) => i.batchId === batchId)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  async findByTransaction(transactionId: string): Promise<SettlementBatchItem | null> {
    return Array.from(this.map.values())
      .find((i) => i.transactionId === transactionId) ?? null;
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

class MemoryOutboxDLQStore implements OutboxDLQRepository {
  private readonly map = new Map<string, OutboxEntry>();

  async moveToDLQ(entry: OutboxEntry, error: string): Promise<void> {
    const now = new Date().toISOString();
    const dlqEntry: OutboxEntry = {
      ...entry,
      id: crypto.randomUUID(),
      attempts: entry.attempts + 1,
      error,
      createdAt: now,
    };
    this.map.set(dlqEntry.id, dlqEntry);
  }

  async list(limit = 100): Promise<OutboxEntry[]> {
    return Array.from(this.map.values())
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, limit);
  }
}

class MemoryWebhookEndpointStore implements WebhookEndpointRepository {
  private readonly map = new Map<string, WebhookEndpoint>();

  async create(endpoint: Omit<WebhookEndpoint, "id" | "createdAt" | "updatedAt">): Promise<WebhookEndpoint> {
    const now = new Date().toISOString();
    const record: WebhookEndpoint = {
      ...endpoint,
      id: crypto.randomUUID(),
      createdAt: now,
      updatedAt: now,
    };
    this.map.set(record.id, record);
    return record;
  }

  async findById(id: string): Promise<WebhookEndpoint | null> {
    return this.map.get(id) ?? null;
  }

  async findByMerchant(merchantId: string): Promise<WebhookEndpoint[]> {
    return Array.from(this.map.values())
      .filter((e) => e.merchantId === merchantId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async findActiveByEvent(eventType: string): Promise<WebhookEndpoint[]> {
    return Array.from(this.map.values())
      .filter((e) => e.active && e.events.includes(eventType));
  }

  async update(id: string, updates: Partial<Pick<WebhookEndpoint, "url" | "secret" | "events" | "active">>): Promise<WebhookEndpoint | null> {
    const record = this.map.get(id);
    if (!record) return null;
    const updated: WebhookEndpoint = {
      ...record,
      ...updates,
      updatedAt: new Date().toISOString(),
    };
    this.map.set(id, updated);
    return updated;
  }

  async delete(id: string): Promise<void> {
    this.map.delete(id);
  }
}

class MemoryWebhookDeliveryStore implements WebhookDeliveryRepository {
  private readonly map = new Map<string, WebhookDelivery>();

  async create(delivery: Omit<WebhookDelivery, "id" | "createdAt">): Promise<WebhookDelivery> {
    if (delivery.sourceEventId) {
      const existing = Array.from(this.map.values()).find((current) =>
        current.endpointId === delivery.endpointId &&
        current.sourceEventId === delivery.sourceEventId
      );
      if (existing) return existing;
    }

    const now = new Date().toISOString();
    const record: WebhookDelivery = {
      ...delivery,
      id: crypto.randomUUID(),
      createdAt: now,
    };
    this.map.set(record.id, record);
    return record;
  }

  async findById(id: string): Promise<WebhookDelivery | null> {
    return this.map.get(id) ?? null;
  }

  async findDue(limit = 100): Promise<WebhookDelivery[]> {
    const now = new Date().toISOString();
    return Array.from(this.map.values())
      .filter((d) => d.status === "pending" && d.scheduledAt <= now)
      .sort((a, b) => a.scheduledAt.localeCompare(b.scheduledAt))
      .slice(0, limit);
  }

  async markDelivered(id: string, responseCode: number, responseBody: string): Promise<void> {
    const delivery = this.map.get(id);
    if (delivery) {
      delivery.status = "delivered";
      delivery.deliveredAt = new Date().toISOString();
      delivery.responseCode = responseCode;
      delivery.responseBody = responseBody;
    }
  }

  async markFailed(id: string, error: string, responseCode?: number, responseBody?: string): Promise<void> {
    const delivery = this.map.get(id);
    if (delivery) {
      delivery.attempts += 1;
      delivery.lastError = error;
      delivery.responseCode = responseCode;
      delivery.responseBody = responseBody;
      if (delivery.attempts >= 5) {
        delivery.status = "dead";
      }
    }
  }

  async findByEndpoint(endpointId: string, limit = 100): Promise<WebhookDelivery[]> {
    return Array.from(this.map.values())
      .filter((d) => d.endpointId === endpointId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, limit);
  }

  async replay(id: string): Promise<WebhookDelivery | null> {
    const original = this.map.get(id);
    if (!original || !["failed", "dead"].includes(original.status)) return null;
    const previousReplay = Array.from(this.map.values()).find((delivery) => delivery.replayOfId === id);
    if (previousReplay) return previousReplay;

    return this.create({
      endpointId: original.endpointId,
      eventType: original.eventType,
      payload: original.payload,
      signature: original.signature,
      status: "pending",
      attempts: 0,
      replayOfId: original.id,
      scheduledAt: new Date().toISOString(),
    });
  }
}

class MemoryRefundPolicyStore implements RefundPolicyRepository {
  private readonly map = new Map<string, RefundPolicy>();

  async create(policy: Omit<RefundPolicy, "id" | "createdAt" | "updatedAt">): Promise<RefundPolicy> {
    const now = new Date().toISOString();
    const record: RefundPolicy = {
      ...policy,
      id: crypto.randomUUID(),
      createdAt: now,
      updatedAt: now,
    };
    this.map.set(record.merchantId, record);
    return record;
  }

  async findByMerchant(merchantId: string): Promise<RefundPolicy | null> {
    return this.map.get(merchantId) ?? null;
  }

  async update(merchantId: string, updates: Partial<Pick<RefundPolicy, "maxRefundPercentage" | "maxRefundAmount" | "allowPartialRefunds" | "refundWindowDays">>): Promise<RefundPolicy | null> {
    const record = this.map.get(merchantId);
    if (!record) return null;
    const updated: RefundPolicy = {
      ...record,
      ...updates,
      updatedAt: new Date().toISOString(),
    };
    this.map.set(merchantId, updated);
    return updated;
  }
}

class MemoryReconciliationStore implements ReconciliationRepository {
  private readonly map = new Map<string, ReconciliationRecord>();

  async create(record: Omit<ReconciliationRecord, "id" | "createdAt">): Promise<ReconciliationRecord> {
    const now = new Date().toISOString();
    const rec: ReconciliationRecord = {
      ...record,
      id: crypto.randomUUID(),
      createdAt: now,
    };
    this.map.set(rec.id, rec);
    return rec;
  }

  async findByTransaction(transactionId: string): Promise<ReconciliationRecord | null> {
    return Array.from(this.map.values())
      .find((r) => r.transactionId === transactionId) ?? null;
  }

  async findMismatched(limit = 100): Promise<ReconciliationRecord[]> {
    return Array.from(this.map.values())
      .filter((r) => r.status === "mismatched")
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      .slice(0, limit);
  }

  async markResolved(id: string, resolvedBy: string): Promise<void> {
    const record = this.map.get(id);
    if (record) {
      record.status = "resolved";
      record.resolvedBy = resolvedBy;
      record.resolvedAt = new Date().toISOString();
    }
  }
}

class MemoryTransferStore implements TransferRepository {
  private readonly map = new Map<string, Transfer>();

  async create(transfer: Omit<Transfer, "id" | "createdAt" | "updatedAt">): Promise<Transfer> {
    const now = new Date().toISOString();
    const record: Transfer = { ...transfer, id: crypto.randomUUID(), createdAt: now, updatedAt: now };
    this.map.set(record.id, record);
    return record;
  }

  async findById(id: string): Promise<Transfer | null> {
    return this.map.get(id) ?? null;
  }

  async findByMerchant(merchantId: string, limit = 50): Promise<Transfer[]> {
    return Array.from(this.map.values())
      .filter((t) => t.merchantId === merchantId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, limit);
  }

  async findByIdempotencyKey(key: string): Promise<Transfer | null> {
    return Array.from(this.map.values()).find((t) => t.idempotencyKey === key) ?? null;
  }

  async updateStatus(
    id: string,
    status: Transfer["status"],
    updates: Partial<Pick<Transfer, "provider" | "providerReference" | "failureReason">> = {}
  ): Promise<Transfer | null> {
    const record = this.map.get(id);
    if (!record) return null;
    const now = new Date().toISOString();
    const updated: Transfer = { ...record, status, updatedAt: now, ...updates };
    this.map.set(id, updated);
    return updated;
  }
}

class MemoryChargebackStore implements ChargebackRepository {
  private readonly map = new Map<string, Chargeback>();

  async create(chargeback: Omit<Chargeback, "id" | "createdAt" | "updatedAt">): Promise<Chargeback> {
    if (
      ["pending", "accepted", "contested"].includes(chargeback.status) &&
      Array.from(this.map.values()).some((existing) =>
        existing.transactionId === chargeback.transactionId &&
        ["pending", "accepted", "contested"].includes(existing.status)
      )
    ) {
      throw new ChargebackValidationError("An active chargeback already exists for this transaction");
    }
    const now = new Date().toISOString();
    const record: Chargeback = { ...chargeback, id: crypto.randomUUID(), createdAt: now, updatedAt: now };
    this.map.set(record.id, record);
    return record;
  }

  async findById(id: string): Promise<Chargeback | null> {
    return this.map.get(id) ?? null;
  }

  async findByTransaction(transactionId: string): Promise<Chargeback | null> {
    return Array.from(this.map.values())
      .reverse()
      .find((chargeback) => chargeback.transactionId === transactionId) ?? null;
  }

  async findByMerchant(merchantId: string, limit = 50): Promise<Chargeback[]> {
    return Array.from(this.map.values())
      .filter((c) => c.merchantId === merchantId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, limit);
  }

  async updateStatus(
    id: string,
    status: Chargeback["status"],
    updates: Partial<Pick<Chargeback, "provider" | "providerReference" | "evidence" | "evidenceSubmittedAt" | "resolvedAt">> = {}
  ): Promise<Chargeback | null> {
    const record = this.map.get(id);
    if (!record) return null;
    const now = new Date().toISOString();
    const updated: Chargeback = { ...record, status, updatedAt: now, ...updates };
    this.map.set(id, updated);
    return updated;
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
    this.fallback = createFallbackStore(new MemoryTransactionStore());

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
    this.fallback = createFallbackStore(new MemoryLedgerStore());

    this.pool.on("error", () => {
      this.available = false;
    });
  }

  async end(): Promise<void> {
    await this.pool.end();
  }

  async createBatch(entries: readonly LedgerPosting[]): Promise<LedgerEntry[]> {
    validateLedgerBatch(entries);
    if (!this.available) return this.fallback.createBatch(entries);
    let client: pg.PoolClient;
    try {
      client = await this.pool.connect();
    } catch {
      this.available = false;
      return this.fallback.createBatch(entries);
    }

    try {
      await client.query("BEGIN");
      const now = new Date().toISOString();
      const records: LedgerEntry[] = [];
      for (const entry of entries) {
        const result = await client.query<LedgerEntry>(
          `INSERT INTO ledger_entries
             (id, transaction_id, account, credit, debit, currency, reference, created_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
           RETURNING id, transaction_id, account, credit, debit, currency, reference, created_at`,
          [
            crypto.randomUUID(),
            entry.transactionId,
            entry.account,
            entry.credit,
            entry.debit,
            entry.currency,
            entry.reference,
            now,
          ]
        );
        records.push(result.rows[0]);
      }
      await client.query("COMMIT");
      return records;
    } catch (error) {
      try {
        await client.query("ROLLBACK");
      } catch (rollbackError) {
        throw new AggregateError(
          [error, rollbackError],
          "Ledger posting failed and rollback could not be confirmed"
        );
      }
      throw error;
    } finally {
      client.release();
    }
  }

  async findByTransaction(transactionId: string): Promise<LedgerEntry[]> {
    if (!this.available) return this.fallback.findByTransaction(transactionId);
    try {
      const query = `SELECT * FROM ledger_entries WHERE transaction_id = $1 ORDER BY created_at ASC`;
      const result = await this.pool.query<LedgerEntry>(query, [transactionId]);
      return result.rows;
    } catch {
      this.available = false;
      return this.fallback.findByTransaction(transactionId);
    }
  }

  async getAccountBalance(account: string, currency: Currency): Promise<{ credit: number; debit: number }> {
    if (!this.available) return this.fallback.getAccountBalance(account, currency);
    try {
      const query = `
        SELECT 
          COALESCE(SUM(credit), 0) as credit,
          COALESCE(SUM(debit), 0) as debit
        FROM ledger_entries
        WHERE account = $1 AND currency = $2
      `;
      const result = await this.pool.query(query, [account, currency]);
      return {
        credit: Number(result.rows[0]?.credit ?? 0),
        debit: Number(result.rows[0]?.debit ?? 0),
      };
    } catch {
      this.available = false;
      return this.fallback.getAccountBalance(account, currency);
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
    this.fallback = createFallbackStore(new MemorySettlementStore());

    this.pool.on("error", () => {
      this.available = false;
    });
  }

  async end(): Promise<void> {
    await this.pool.end();
  }

  async create(batch: Omit<SettlementBatch, "id" | "createdAt">): Promise<SettlementBatch> {
    if (!this.available) return this.fallback.create(batch as Omit<SettlementBatch, "id" | "createdAt">);
    try {
      const now = new Date().toISOString();
      const id = crypto.randomUUID();
      const query = `
        INSERT INTO settlement_batches (id, merchant_id, currency, total_amount, transaction_count, status, settlement_type, schedule_at, created_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
        RETURNING id, merchant_id, currency, total_amount, transaction_count, status, settlement_type, schedule_at, created_at, paid_at
      `;
      const values = [id, batch.merchantId, batch.currency, batch.totalAmount, batch.transactionCount, batch.status, batch.settlementType, batch.scheduleAt, now];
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

  async findByMerchant(merchantId: string, limit = 50): Promise<SettlementBatch[]> {
    if (!this.available) return this.fallback.findByMerchant(merchantId, limit);
    try {
      const query = `SELECT * FROM settlement_batches WHERE merchant_id = $1 ORDER BY created_at DESC LIMIT $2`;
      const result = await this.pool.query<SettlementBatch & { paid_at?: string }>(query, [merchantId, limit]);
      return result.rows;
    } catch {
      this.available = false;
      return this.fallback.findByMerchant(merchantId, limit);
    }
  }

  async markPaid(id: string): Promise<SettlementBatch | null> {
    if (!this.available) return this.fallback.markPaid(id);
    try {
      const now = new Date().toISOString();
      const query = `
        UPDATE settlement_batches SET status = 'paid', paid_at = $2
        WHERE id = $1 AND status = 'open'
        RETURNING id, merchant_id, currency, total_amount, transaction_count, status, settlement_type, schedule_at, created_at, paid_at
      `;
      const result = await this.pool.query<SettlementBatch & { paid_at?: string }>(query, [id, now]);
      return result.rows[0] ?? null;
    } catch {
      this.available = false;
      return this.fallback.markPaid(id);
    }
  }

  async findDueForSettlement(limit = 100): Promise<SettlementBatch[]> {
    if (!this.available) return this.fallback.findDueForSettlement(limit);
    try {
      const now = new Date().toISOString();
      const query = `
        SELECT * FROM settlement_batches
        WHERE status = 'open' AND schedule_at <= $1
        ORDER BY schedule_at ASC
        LIMIT $2
      `;
      const result = await this.pool.query<SettlementBatch & { paid_at?: string }>(query, [now, limit]);
      return result.rows;
    } catch {
      this.available = false;
      return this.fallback.findDueForSettlement(limit);
    }
  }

  async updateStatus(id: string, status: "open" | "settled" | "paid"): Promise<SettlementBatch | null> {
    if (!this.available) return this.fallback.updateStatus(id, status);
    try {
      const query = `
        UPDATE settlement_batches SET status = $2
        WHERE id = $1
        RETURNING id, merchant_id, currency, total_amount, transaction_count, status, settlement_type, schedule_at, created_at, paid_at
      `;
      const result = await this.pool.query<SettlementBatch & { paid_at?: string }>(query, [id, status]);
      return result.rows[0] ?? null;
    } catch {
      this.available = false;
      return this.fallback.updateStatus(id, status);
    }
  }
}

export class PostgresSettlementBatchItemRepository implements SettlementBatchItemRepository {
  private readonly pool: pg.Pool;
  private readonly fallback: MemorySettlementBatchItemStore;
  private available = true;

  constructor(connectionString: string) {
    this.pool = new Pool({
      connectionString,
      max: 20,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 3000,
    });
    this.fallback = createFallbackStore(new MemorySettlementBatchItemStore());

    this.pool.on("error", () => {
      this.available = false;
    });
  }

  async end(): Promise<void> {
    await this.pool.end();
  }

  async create(item: Omit<SettlementBatchItem, "id" | "createdAt">): Promise<SettlementBatchItem> {
    if (!this.available) return this.fallback.create(item);
    try {
      const now = new Date().toISOString();
      const id = crypto.randomUUID();
      const query = `
        INSERT INTO settlement_batch_items (id, batch_id, transaction_id, merchant_id, amount, currency, net_amount, fee_amount, created_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
        RETURNING id, batch_id, transaction_id, merchant_id, amount, currency, net_amount, fee_amount, created_at
      `;
      const values = [id, item.batchId, item.transactionId, item.merchantId, item.amount, item.currency, item.netAmount, item.feeAmount, now];
      const result = await this.pool.query<SettlementBatchItem>(query, values);
      return result.rows[0];
    } catch {
      this.available = false;
      return this.fallback.create(item);
    }
  }

  async findByBatch(batchId: string): Promise<SettlementBatchItem[]> {
    if (!this.available) return this.fallback.findByBatch(batchId);
    try {
      const query = `SELECT * FROM settlement_batch_items WHERE batch_id = $1 ORDER BY created_at ASC`;
      const result = await this.pool.query<SettlementBatchItem>(query, [batchId]);
      return result.rows;
    } catch {
      this.available = false;
      return this.fallback.findByBatch(batchId);
    }
  }

  async findByTransaction(transactionId: string): Promise<SettlementBatchItem | null> {
    if (!this.available) return this.fallback.findByTransaction(transactionId);
    try {
      const query = `SELECT * FROM settlement_batch_items WHERE transaction_id = $1`;
      const result = await this.pool.query<SettlementBatchItem>(query, [transactionId]);
      return result.rows[0] ?? null;
    } catch {
      this.available = false;
      return this.fallback.findByTransaction(transactionId);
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
    this.fallback = createFallbackStore(new MemoryOutboxStore());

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
        `UPDATE outbox SET attempts = attempts + 1, error = $2, status = CASE WHEN attempts + 1 >= 5 THEN 'failed' ELSE 'failed' END WHERE id = $1`,
        [id, error]
      );
    } catch {
      this.available = false;
      this.fallback.markFailed(id, error);
    }
  }
}

export class PostgresOutboxDLQRepository implements OutboxDLQRepository {
  private readonly pool: pg.Pool;
  private readonly fallback: MemoryOutboxDLQStore;
  private available = true;

  constructor(connectionString: string) {
    this.pool = new Pool({
      connectionString,
      max: 20,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 3000,
    });
    this.fallback = createFallbackStore(new MemoryOutboxDLQStore());

    this.pool.on("error", () => {
      this.available = false;
    });
  }

  async end(): Promise<void> {
    await this.pool.end();
  }

  async moveToDLQ(entry: OutboxEntry, error: string): Promise<void> {
    if (!this.available) return this.fallback.moveToDLQ(entry, error);
    try {
      const now = new Date().toISOString();
      const id = crypto.randomUUID();
      const query = `
        INSERT INTO outbox_dlq (id, original_outbox_id, topic, payload, attempts, last_error, created_at, moved_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
      `;
      const values = [id, entry.id, entry.topic, JSON.stringify(entry.payload), entry.attempts, error, entry.createdAt, now];
      await this.pool.query(query, values);
    } catch {
      this.available = false;
      this.fallback.moveToDLQ(entry, error);
    }
  }

  async list(limit = 100): Promise<OutboxEntry[]> {
    if (!this.available) return this.fallback.list(limit);
    try {
      const query = `
        SELECT id, topic, payload, attempts, last_error as error, created_at, moved_at as published_at
        FROM outbox_dlq
        ORDER BY moved_at DESC
        LIMIT $1
      `;
      const result = await this.pool.query<OutboxEntry & { payload: any }>(query, [limit]);
      return result.rows.map((row) => ({
        ...row,
        payload: typeof row.payload === "string" ? JSON.parse(row.payload) : row.payload,
      }));
    } catch {
      this.available = false;
      return this.fallback.list(limit);
    }
  }
}

export class PostgresWebhookEndpointRepository implements WebhookEndpointRepository {
  private readonly pool: pg.Pool;
  private readonly fallback: MemoryWebhookEndpointStore;
  private available = true;

  constructor(connectionString: string) {
    this.pool = new Pool({
      connectionString,
      max: 20,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 3000,
    });
    this.fallback = createFallbackStore(new MemoryWebhookEndpointStore());

    this.pool.on("error", () => {
      this.available = false;
    });
  }

  async end(): Promise<void> {
    await this.pool.end();
  }

  async create(endpoint: Omit<WebhookEndpoint, "id" | "createdAt" | "updatedAt">): Promise<WebhookEndpoint> {
    if (!this.available) return this.fallback.create(endpoint);
    try {
      const now = new Date().toISOString();
      const id = crypto.randomUUID();
      const query = `
        INSERT INTO webhook_endpoints (id, merchant_id, url, secret, events, active, created_at, updated_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
        RETURNING id, merchant_id, url, secret, events, active, created_at, updated_at
      `;
      const values = [id, endpoint.merchantId, endpoint.url, endpoint.secret, endpoint.events, endpoint.active, now, now];
      const result = await this.pool.query<WebhookEndpoint>(query, values);
      return result.rows[0];
    } catch {
      this.available = false;
      return this.fallback.create(endpoint);
    }
  }

  async findById(id: string): Promise<WebhookEndpoint | null> {
    if (!this.available) return this.fallback.findById(id);
    try {
      const query = `SELECT * FROM webhook_endpoints WHERE id = $1`;
      const result = await this.pool.query<WebhookEndpoint>(query, [id]);
      return result.rows[0] ?? null;
    } catch {
      this.available = false;
      return this.fallback.findById(id);
    }
  }

  async findByMerchant(merchantId: string): Promise<WebhookEndpoint[]> {
    if (!this.available) return this.fallback.findByMerchant(merchantId);
    try {
      const query = `SELECT * FROM webhook_endpoints WHERE merchant_id = $1 ORDER BY created_at DESC`;
      const result = await this.pool.query<WebhookEndpoint>(query, [merchantId]);
      return result.rows;
    } catch {
      this.available = false;
      return this.fallback.findByMerchant(merchantId);
    }
  }

  async findActiveByEvent(eventType: string): Promise<WebhookEndpoint[]> {
    if (!this.available) return this.fallback.findActiveByEvent(eventType);
    try {
      const query = `SELECT * FROM webhook_endpoints WHERE active = TRUE AND $1 = ANY(events)`;
      const result = await this.pool.query<WebhookEndpoint>(query, [eventType]);
      return result.rows;
    } catch {
      this.available = false;
      return this.fallback.findActiveByEvent(eventType);
    }
  }

  async update(id: string, updates: Partial<Pick<WebhookEndpoint, "url" | "secret" | "events" | "active">>): Promise<WebhookEndpoint | null> {
    if (!this.available) return this.fallback.update(id, updates);
    try {
      const now = new Date().toISOString();
      const fields: string[] = ["updated_at = $2"];
      const values: unknown[] = [id, now];
      let idx = 3;

      for (const [key, value] of Object.entries(updates)) {
        if (value !== undefined) {
          fields.push(`${key} = $${idx}`);
          values.push(value);
          idx++;
        }
      }

      const query = `
        UPDATE webhook_endpoints SET ${fields.join(", ")}
        WHERE id = $1
        RETURNING id, merchant_id, url, secret, events, active, created_at, updated_at
      `;
      const result = await this.pool.query<WebhookEndpoint>(query, values);
      return result.rows[0] ?? null;
    } catch {
      this.available = false;
      return this.fallback.update(id, updates);
    }
  }

  async delete(id: string): Promise<void> {
    if (!this.available) return this.fallback.delete(id);
    try {
      await this.pool.query(`DELETE FROM webhook_endpoints WHERE id = $1`, [id]);
    } catch {
      this.available = false;
      this.fallback.delete(id);
    }
  }
}

export class PostgresWebhookDeliveryRepository implements WebhookDeliveryRepository {
  private readonly pool: pg.Pool;
  private readonly fallback: MemoryWebhookDeliveryStore;
  private available = true;

  constructor(connectionString: string) {
    this.pool = new Pool({
      connectionString,
      max: 20,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 3000,
    });
    this.fallback = createFallbackStore(new MemoryWebhookDeliveryStore());

    this.pool.on("error", () => {
      this.available = false;
    });
  }

  async end(): Promise<void> {
    await this.pool.end();
  }

  private rowToDelivery(row: {
    id: string;
    endpoint_id: string;
    event_type: string;
    payload: unknown;
    signature: string;
    status: WebhookDelivery["status"];
    attempts: number;
    source_event_id: string | null;
    replay_of_id: string | null;
    last_error: string | null;
    response_code: number | null;
    response_body: string | null;
    scheduled_at: Date | string;
    delivered_at: Date | string | null;
    created_at: Date | string;
  }): WebhookDelivery {
    const asIso = (value: Date | string | null | undefined): string | undefined =>
      value == null ? undefined : value instanceof Date ? value.toISOString() : value;

    return {
      id: row.id,
      endpointId: row.endpoint_id,
      eventType: row.event_type,
      payload: typeof row.payload === "string" ? JSON.parse(row.payload) : row.payload,
      signature: row.signature,
      status: row.status,
      attempts: row.attempts,
      sourceEventId: row.source_event_id ?? undefined,
      replayOfId: row.replay_of_id ?? undefined,
      lastError: row.last_error ?? undefined,
      responseCode: row.response_code ?? undefined,
      responseBody: row.response_body ?? undefined,
      scheduledAt: asIso(row.scheduled_at)!,
      deliveredAt: asIso(row.delivered_at),
      createdAt: asIso(row.created_at)!,
    };
  }

  async create(delivery: Omit<WebhookDelivery, "id" | "createdAt">): Promise<WebhookDelivery> {
    if (!this.available) return this.fallback.create(delivery);
    try {
      const now = new Date().toISOString();
      const id = crypto.randomUUID();
      const query = `
        INSERT INTO webhook_deliveries (id, endpoint_id, event_type, payload, signature, status, attempts, source_event_id, replay_of_id, scheduled_at, created_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
        ON CONFLICT (endpoint_id, source_event_id) WHERE source_event_id IS NOT NULL DO NOTHING
        RETURNING *
      `;
      const values = [
        id,
        delivery.endpointId,
        delivery.eventType,
        JSON.stringify(delivery.payload),
        delivery.signature,
        delivery.status,
        delivery.attempts,
        delivery.sourceEventId ?? null,
        delivery.replayOfId ?? null,
        delivery.scheduledAt,
        now,
      ];
      const result = await this.pool.query(query, values);
      if (result.rows[0]) return this.rowToDelivery(result.rows[0]);
      const existing = await this.pool.query(
        `SELECT * FROM webhook_deliveries WHERE endpoint_id = $1 AND source_event_id = $2`,
        [delivery.endpointId, delivery.sourceEventId]
      );
      return this.rowToDelivery(existing.rows[0]);
    } catch {
      this.available = false;
      return this.fallback.create(delivery);
    }
  }

  async findById(id: string): Promise<WebhookDelivery | null> {
    if (!this.available) return this.fallback.findById(id);
    try {
      const result = await this.pool.query(`SELECT * FROM webhook_deliveries WHERE id = $1`, [id]);
      return result.rows[0] ? this.rowToDelivery(result.rows[0]) : null;
    } catch {
      this.available = false;
      return this.fallback.findById(id);
    }
  }

  async findDue(limit = 100): Promise<WebhookDelivery[]> {
    if (!this.available) return this.fallback.findDue(limit);
    try {
      const now = new Date().toISOString();
      const query = `
        SELECT * FROM webhook_deliveries
        WHERE status = 'pending' AND scheduled_at <= $1
        ORDER BY scheduled_at ASC
        LIMIT $2
      `;
      const result = await this.pool.query(query, [now, limit]);
      return result.rows.map((row) => this.rowToDelivery(row));
    } catch {
      this.available = false;
      return this.fallback.findDue(limit);
    }
  }

  async markDelivered(id: string, responseCode: number, responseBody: string): Promise<void> {
    if (!this.available) return this.fallback.markDelivered(id, responseCode, responseBody);
    try {
      const now = new Date().toISOString();
      await this.pool.query(
        `UPDATE webhook_deliveries SET status = 'delivered', delivered_at = $2, response_code = $3, response_body = $4 WHERE id = $1`,
        [id, now, responseCode, responseBody]
      );
    } catch {
      this.available = false;
      this.fallback.markDelivered(id, responseCode, responseBody);
    }
  }

  async markFailed(id: string, error: string, responseCode?: number, responseBody?: string): Promise<void> {
    if (!this.available) return this.fallback.markFailed(id, error, responseCode, responseBody);
    try {
      await this.pool.query(
        `UPDATE webhook_deliveries SET attempts = attempts + 1, last_error = $2, response_code = $3, response_body = $4, status = CASE WHEN attempts + 1 >= 5 THEN 'dead' ELSE 'pending' END WHERE id = $1`,
        [id, error, responseCode ?? null, responseBody ?? null]
      );
    } catch {
      this.available = false;
      this.fallback.markFailed(id, error, responseCode, responseBody);
    }
  }

  async findByEndpoint(endpointId: string, limit = 100): Promise<WebhookDelivery[]> {
    if (!this.available) return this.fallback.findByEndpoint(endpointId, limit);
    try {
      const query = `SELECT * FROM webhook_deliveries WHERE endpoint_id = $1 ORDER BY created_at DESC LIMIT $2`;
      const result = await this.pool.query(query, [endpointId, limit]);
      return result.rows.map((row) => this.rowToDelivery(row));
    } catch {
      this.available = false;
      return this.fallback.findByEndpoint(endpointId, limit);
    }
  }

  async replay(id: string): Promise<WebhookDelivery | null> {
    if (!this.available) return this.fallback.replay(id);
    try {
      const now = new Date().toISOString();
      const existing = await this.pool.query(
        `SELECT * FROM webhook_deliveries WHERE replay_of_id = $1`,
        [id]
      );
      if (existing.rows[0]) return this.rowToDelivery(existing.rows[0]);

      const original = await this.pool.query(
        `SELECT wd.*
         FROM webhook_deliveries wd
         JOIN webhook_endpoints endpoint ON endpoint.id = wd.endpoint_id
         WHERE wd.id = $1
           AND wd.status IN ('failed', 'dead')
           AND endpoint.active = TRUE`,
        [id]
      );
      if (!original.rows[0]) return null;

      const row = original.rows[0];
      const replayId = crypto.randomUUID();
      const inserted = await this.pool.query(
        `INSERT INTO webhook_deliveries
           (id, endpoint_id, event_type, payload, signature, status, attempts,
            source_event_id, replay_of_id, scheduled_at, created_at)
         VALUES ($1, $2, $3, $4, $5, 'pending', 0, NULL, $6, $7, $7)
         RETURNING *`,
        [
          replayId,
          row.endpoint_id,
          row.event_type,
          row.payload,
          row.signature,
          id,
          now,
        ]
      );
      return inserted.rows[0] ? this.rowToDelivery(inserted.rows[0]) : null;
    } catch {
      this.available = false;
      return this.fallback.replay(id);
    }
  }
}

export class PostgresRefundPolicyRepository implements RefundPolicyRepository {
  private readonly pool: pg.Pool;
  private readonly fallback: MemoryRefundPolicyStore;
  private available = true;

  constructor(connectionString: string) {
    this.pool = new Pool({
      connectionString,
      max: 20,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 3000,
    });
    this.fallback = createFallbackStore(new MemoryRefundPolicyStore());

    this.pool.on("error", () => {
      this.available = false;
    });
  }

  async end(): Promise<void> {
    await this.pool.end();
  }

  async create(policy: Omit<RefundPolicy, "id" | "createdAt" | "updatedAt">): Promise<RefundPolicy> {
    if (!this.available) return this.fallback.create(policy);
    try {
      const now = new Date().toISOString();
      const id = crypto.randomUUID();
      const query = `
        INSERT INTO refund_policies (id, merchant_id, max_refund_percentage, max_refund_amount, allow_partial_refunds, refund_window_days, created_at, updated_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
        RETURNING id, merchant_id AS "merchantId",
          max_refund_percentage AS "maxRefundPercentage",
          max_refund_amount AS "maxRefundAmount",
          allow_partial_refunds AS "allowPartialRefunds",
          refund_window_days AS "refundWindowDays",
          created_at AS "createdAt", updated_at AS "updatedAt"
      `;
      const values = [id, policy.merchantId, policy.maxRefundPercentage, policy.maxRefundAmount ?? null, policy.allowPartialRefunds, policy.refundWindowDays, now, now];
      const result = await this.pool.query<RefundPolicy>(query, values);
      return result.rows[0];
    } catch {
      this.available = false;
      return this.fallback.create(policy);
    }
  }

  async findByMerchant(merchantId: string): Promise<RefundPolicy | null> {
    if (!this.available) return this.fallback.findByMerchant(merchantId);
    try {
      const query = `
        SELECT id, merchant_id AS "merchantId",
          max_refund_percentage AS "maxRefundPercentage",
          max_refund_amount AS "maxRefundAmount",
          allow_partial_refunds AS "allowPartialRefunds",
          refund_window_days AS "refundWindowDays",
          created_at AS "createdAt", updated_at AS "updatedAt"
        FROM refund_policies WHERE merchant_id = $1
      `;
      const result = await this.pool.query<RefundPolicy>(query, [merchantId]);
      return result.rows[0] ?? null;
    } catch {
      this.available = false;
      return this.fallback.findByMerchant(merchantId);
    }
  }

  async update(merchantId: string, updates: Partial<Pick<RefundPolicy, "maxRefundPercentage" | "maxRefundAmount" | "allowPartialRefunds" | "refundWindowDays">>): Promise<RefundPolicy | null> {
    if (!this.available) return this.fallback.update(merchantId, updates);
    try {
      const now = new Date().toISOString();
      const fields: string[] = ["updated_at = $2"];
      const values: unknown[] = [merchantId, now];
      let idx = 3;

      const updateColumns = [
        ["maxRefundPercentage", "max_refund_percentage"],
        ["maxRefundAmount", "max_refund_amount"],
        ["allowPartialRefunds", "allow_partial_refunds"],
        ["refundWindowDays", "refund_window_days"],
      ] as const;
      for (const [key, column] of updateColumns) {
        const value = updates[key];
        if (value !== undefined) {
          fields.push(`${column} = $${idx}`);
          values.push(value);
          idx++;
        }
      }

      const query = `
        UPDATE refund_policies SET ${fields.join(", ")}
        WHERE merchant_id = $1
        RETURNING id, merchant_id AS "merchantId",
          max_refund_percentage AS "maxRefundPercentage",
          max_refund_amount AS "maxRefundAmount",
          allow_partial_refunds AS "allowPartialRefunds",
          refund_window_days AS "refundWindowDays",
          created_at AS "createdAt", updated_at AS "updatedAt"
      `;
      const result = await this.pool.query<RefundPolicy>(query, values);
      return result.rows[0] ?? null;
    } catch {
      this.available = false;
      return this.fallback.update(merchantId, updates);
    }
  }
}

type ReconciliationDbRow = Omit<ReconciliationRecord, "createdAt" | "resolvedAt" | "expectedAmount" | "actualAmount"> & {
  expectedAmount: number | string;
  actualAmount: number | string;
  createdAt: string | Date;
  resolvedAt?: string | Date | null;
};

function reconciliationRecordFromDb(row: ReconciliationDbRow): ReconciliationRecord {
  return {
    ...row,
    expectedAmount: Number(row.expectedAmount),
    actualAmount: Number(row.actualAmount),
    createdAt: row.createdAt instanceof Date ? row.createdAt.toISOString() : row.createdAt,
    resolvedAt: row.resolvedAt instanceof Date ? row.resolvedAt.toISOString() : row.resolvedAt,
  };
}

const RECONCILIATION_RECORD_COLUMNS = `
  id,
  transaction_id AS "transactionId",
  expected_status AS "expectedStatus",
  actual_status AS "actualStatus",
  expected_amount AS "expectedAmount",
  actual_amount AS "actualAmount",
  expected_provider_ref AS "expectedProviderRef",
  actual_provider_ref AS "actualProviderRef",
  status,
  resolved_by AS "resolvedBy",
  resolved_at AS "resolvedAt",
  created_at AS "createdAt"
`;

export class PostgresReconciliationRepository implements ReconciliationRepository {
  private readonly pool: pg.Pool;
  private readonly fallback: MemoryReconciliationStore;
  private available = true;

  constructor(connectionString: string) {
    this.pool = new Pool({
      connectionString,
      max: 20,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 3000,
    });
    this.fallback = createFallbackStore(new MemoryReconciliationStore());

    this.pool.on("error", () => {
      this.available = false;
    });
  }

  async end(): Promise<void> {
    await this.pool.end();
  }

  async create(record: Omit<ReconciliationRecord, "id" | "createdAt">): Promise<ReconciliationRecord> {
    if (!this.available) return this.fallback.create(record);
    try {
      const now = new Date().toISOString();
      const id = crypto.randomUUID();
      const query = `
        INSERT INTO reconciliation_records (id, transaction_id, expected_status, actual_status, expected_amount, actual_amount, expected_provider_ref, actual_provider_ref, status, resolved_by, resolved_at, created_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
        RETURNING ${RECONCILIATION_RECORD_COLUMNS}
      `;
      const values = [id, record.transactionId, record.expectedStatus, record.actualStatus, record.expectedAmount, record.actualAmount, record.expectedProviderRef ?? null, record.actualProviderRef ?? null, record.status, record.resolvedBy ?? null, record.resolvedAt ?? null, now];
      const result = await this.pool.query<ReconciliationDbRow>(query, values);
      return reconciliationRecordFromDb(result.rows[0]);
    } catch {
      this.available = false;
      return this.fallback.create(record);
    }
  }

  async findByTransaction(transactionId: string): Promise<ReconciliationRecord | null> {
    if (!this.available) return this.fallback.findByTransaction(transactionId);
    try {
      const query = `SELECT ${RECONCILIATION_RECORD_COLUMNS} FROM reconciliation_records WHERE transaction_id = $1 ORDER BY created_at DESC LIMIT 1`;
      const result = await this.pool.query<ReconciliationDbRow>(query, [transactionId]);
      return result.rows[0] ? reconciliationRecordFromDb(result.rows[0]) : null;
    } catch {
      this.available = false;
      return this.fallback.findByTransaction(transactionId);
    }
  }

  async findMismatched(limit = 100): Promise<ReconciliationRecord[]> {
    if (!this.available) return this.fallback.findMismatched(limit);
    try {
      const query = `SELECT ${RECONCILIATION_RECORD_COLUMNS} FROM reconciliation_records WHERE status = 'mismatched' ORDER BY created_at ASC LIMIT $1`;
      const result = await this.pool.query<ReconciliationDbRow>(query, [limit]);
      return result.rows.map(reconciliationRecordFromDb);
    } catch {
      this.available = false;
      return this.fallback.findMismatched(limit);
    }
  }

  async markResolved(id: string, resolvedBy: string): Promise<void> {
    if (!this.available) return this.fallback.markResolved(id, resolvedBy);
    try {
      const now = new Date().toISOString();
      await this.pool.query(
        `UPDATE reconciliation_records SET status = 'resolved', resolved_by = $2, resolved_at = $3 WHERE id = $1`,
        [id, resolvedBy, now]
      );
    } catch {
      this.available = false;
      this.fallback.markResolved(id, resolvedBy);
    }
  }
}

export class PostgresTransferRepository implements TransferRepository {
  private readonly pool: pg.Pool;
  private readonly fallback: MemoryTransferStore;
  private available = true;

  constructor(connectionString: string) {
    this.pool = new Pool({
      connectionString,
      max: 20,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 3000,
    });
    this.fallback = createFallbackStore(new MemoryTransferStore());

    this.pool.on("error", () => {
      this.available = false;
    });
  }

  async end(): Promise<void> {
    await this.pool.end();
  }

  private rowToResult(row: any): Transfer {
    return {
      id: row.id,
      merchantId: row.merchant_id,
      sourceAccount: row.source_account,
      destinationAccount: row.destination_account,
      amount: Number(row.amount),
      currency: row.currency,
      status: row.status,
      provider: row.provider ?? undefined,
      providerReference: row.provider_reference ?? undefined,
      description: row.description ?? undefined,
      metadata: row.metadata ?? undefined,
      idempotencyKey: row.idempotency_key,
      failureReason: row.failure_reason ?? undefined,
      createdAt: row.created_at?.toISOString?.() ?? row.created_at,
      updatedAt: row.updated_at?.toISOString?.() ?? row.updated_at,
    };
  }

  async create(transfer: Omit<Transfer, "id" | "createdAt" | "updatedAt">): Promise<Transfer> {
    if (!this.available) return this.fallback.create(transfer);
    try {
      const now = new Date().toISOString();
      const id = crypto.randomUUID();
      const query = `
        INSERT INTO transfers (id, merchant_id, source_account, destination_account, amount, currency, status, provider, provider_reference, description, metadata, idempotency_key, failure_reason, created_at, updated_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
        RETURNING id, merchant_id, source_account, destination_account, amount, currency, status, provider, provider_reference, description, metadata, idempotency_key, failure_reason, created_at, updated_at
      `;
      const values = [id, transfer.merchantId, transfer.sourceAccount, transfer.destinationAccount, transfer.amount, transfer.currency, transfer.status, transfer.provider ?? null, transfer.providerReference ?? null, transfer.description ?? null, transfer.metadata ? JSON.stringify(transfer.metadata) : null, transfer.idempotencyKey, transfer.failureReason ?? null, now, now];
      const result = await this.pool.query(query, values);
      return this.rowToResult(result.rows[0]);
    } catch {
      this.available = false;
      return this.fallback.create(transfer);
    }
  }

  async findById(id: string): Promise<Transfer | null> {
    if (!this.available) return this.fallback.findById(id);
    try {
      const query = `SELECT * FROM transfers WHERE id = $1`;
      const result = await this.pool.query(query, [id]);
      return result.rows[0] ? this.rowToResult(result.rows[0]) : null;
    } catch {
      this.available = false;
      return this.fallback.findById(id);
    }
  }

  async findByMerchant(merchantId: string, limit = 50): Promise<Transfer[]> {
    if (!this.available) return this.fallback.findByMerchant(merchantId, limit);
    try {
      const query = `SELECT * FROM transfers WHERE merchant_id = $1 ORDER BY created_at DESC LIMIT $2`;
      const result = await this.pool.query(query, [merchantId, limit]);
      return result.rows.map((r) => this.rowToResult(r));
    } catch {
      this.available = false;
      return this.fallback.findByMerchant(merchantId, limit);
    }
  }

  async findByIdempotencyKey(key: string): Promise<Transfer | null> {
    if (!this.available) return this.fallback.findByIdempotencyKey(key);
    try {
      const query = `SELECT * FROM transfers WHERE idempotency_key = $1`;
      const result = await this.pool.query(query, [key]);
      return result.rows[0] ? this.rowToResult(result.rows[0]) : null;
    } catch {
      this.available = false;
      return this.fallback.findByIdempotencyKey(key);
    }
  }

  async updateStatus(id: string, status: Transfer["status"], updates: Partial<Pick<Transfer, "provider" | "providerReference" | "failureReason">> = {}): Promise<Transfer | null> {
    if (!this.available) return this.fallback.updateStatus(id, status, updates);
    try {
      const now = new Date().toISOString();
      const fields: string[] = ["status = $2", "updated_at = $3"];
      const values: unknown[] = [id, status, now];
      let idx = 4;

      if (updates.provider !== undefined) {
        fields.push(`provider = $${idx}`);
        values.push(updates.provider);
        idx++;
      }
      if (updates.providerReference !== undefined) {
        fields.push(`provider_reference = $${idx}`);
        values.push(updates.providerReference);
        idx++;
      }
      if (updates.failureReason !== undefined) {
        fields.push(`failure_reason = $${idx}`);
        values.push(updates.failureReason);
        idx++;
      }

      const query = `
        UPDATE transfers SET ${fields.join(", ")}
        WHERE id = $1
        RETURNING id, merchant_id, source_account, destination_account, amount, currency, status, provider, provider_reference, description, metadata, idempotency_key, failure_reason, created_at, updated_at
      `;
      const result = await this.pool.query(query, values);
      return result.rows[0] ? this.rowToResult(result.rows[0]) : null;
    } catch {
      this.available = false;
      return this.fallback.updateStatus(id, status, updates);
    }
  }
}

export class PostgresChargebackRepository implements ChargebackRepository {
  private readonly pool: pg.Pool;
  private readonly fallback: MemoryChargebackStore;
  private available = true;

  constructor(connectionString: string) {
    this.pool = new Pool({
      connectionString,
      max: 20,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 3000,
    });
    this.fallback = createFallbackStore(new MemoryChargebackStore());

    this.pool.on("error", () => {
      this.available = false;
    });
  }

  async end(): Promise<void> {
    await this.pool.end();
  }

  private rowToResult(row: any): Chargeback {
    return {
      id: row.id,
      transactionId: row.transaction_id,
      merchantId: row.merchant_id,
      amount: Number(row.amount),
      currency: row.currency,
      reason: row.reason,
      status: row.status,
      provider: row.provider ?? undefined,
      providerReference: row.provider_reference ?? undefined,
      evidence: row.evidence ?? undefined,
      evidenceSubmittedAt: row.evidence_submitted_at?.toISOString?.() ?? row.evidence_submitted_at,
      resolvedAt: row.resolved_at?.toISOString?.() ?? row.resolved_at,
      createdAt: row.created_at?.toISOString?.() ?? row.created_at,
      updatedAt: row.updated_at?.toISOString?.() ?? row.updated_at,
    };
  }

  async create(chargeback: Omit<Chargeback, "id" | "createdAt" | "updatedAt">): Promise<Chargeback> {
    if (!this.available) return this.fallback.create(chargeback);
    try {
      const now = new Date().toISOString();
      const id = crypto.randomUUID();
      const query = `
        INSERT INTO chargebacks (id, transaction_id, merchant_id, amount, currency, reason, status, provider, provider_reference, evidence, evidence_submitted_at, resolved_at, created_at, updated_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
        RETURNING id, transaction_id, merchant_id, amount, currency, reason, status, provider, provider_reference, evidence, evidence_submitted_at, resolved_at, created_at, updated_at
      `;
      const values = [id, chargeback.transactionId, chargeback.merchantId, chargeback.amount, chargeback.currency, chargeback.reason, chargeback.status, chargeback.provider ?? null, chargeback.providerReference ?? null, chargeback.evidence ? JSON.stringify(chargeback.evidence) : null, chargeback.evidenceSubmittedAt ?? null, chargeback.resolvedAt ?? null, now, now];
      const result = await this.pool.query(query, values);
      return this.rowToResult(result.rows[0]);
    } catch (error) {
      if (
        typeof error === "object" && error !== null &&
        "code" in error && error.code === "23505" &&
        "constraint" in error &&
        error.constraint === "idx_chargebacks_one_active_per_transaction"
      ) {
        throw new ChargebackValidationError("An active chargeback already exists for this transaction");
      }
      this.available = false;
      return this.fallback.create(chargeback);
    }
  }

  async findById(id: string): Promise<Chargeback | null> {
    if (!this.available) return this.fallback.findById(id);
    try {
      const query = `SELECT * FROM chargebacks WHERE id = $1`;
      const result = await this.pool.query(query, [id]);
      return result.rows[0] ? this.rowToResult(result.rows[0]) : null;
    } catch {
      this.available = false;
      return this.fallback.findById(id);
    }
  }

  async findByTransaction(transactionId: string): Promise<Chargeback | null> {
    if (!this.available) return this.fallback.findByTransaction(transactionId);
    try {
      const query = `SELECT * FROM chargebacks WHERE transaction_id = $1 ORDER BY created_at DESC LIMIT 1`;
      const result = await this.pool.query(query, [transactionId]);
      return result.rows[0] ? this.rowToResult(result.rows[0]) : null;
    } catch {
      this.available = false;
      return this.fallback.findByTransaction(transactionId);
    }
  }

  async findByMerchant(merchantId: string, limit = 50): Promise<Chargeback[]> {
    if (!this.available) return this.fallback.findByMerchant(merchantId, limit);
    try {
      const query = `SELECT * FROM chargebacks WHERE merchant_id = $1 ORDER BY created_at DESC LIMIT $2`;
      const result = await this.pool.query(query, [merchantId, limit]);
      return result.rows.map((r) => this.rowToResult(r));
    } catch {
      this.available = false;
      return this.fallback.findByMerchant(merchantId, limit);
    }
  }

  async updateStatus(id: string, status: Chargeback["status"], updates: Partial<Pick<Chargeback, "provider" | "providerReference" | "evidence" | "evidenceSubmittedAt" | "resolvedAt">> = {}): Promise<Chargeback | null> {
    if (!this.available) return this.fallback.updateStatus(id, status, updates);
    try {
      const now = new Date().toISOString();
      const fields: string[] = ["status = $2", "updated_at = $3"];
      const values: unknown[] = [id, status, now];
      let idx = 4;

      if (updates.provider !== undefined) {
        fields.push(`provider = $${idx}`);
        values.push(updates.provider);
        idx++;
      }
      if (updates.providerReference !== undefined) {
        fields.push(`provider_reference = $${idx}`);
        values.push(updates.providerReference);
        idx++;
      }
      if (updates.evidence !== undefined) {
        fields.push(`evidence = $${idx}`);
        values.push(updates.evidence ? JSON.stringify(updates.evidence) : null);
        idx++;
      }
      if (updates.evidenceSubmittedAt !== undefined) {
        fields.push(`evidence_submitted_at = $${idx}`);
        values.push(updates.evidenceSubmittedAt);
        idx++;
      }
      if (updates.resolvedAt !== undefined) {
        fields.push(`resolved_at = $${idx}`);
        values.push(updates.resolvedAt);
        idx++;
      }

      const query = `
        UPDATE chargebacks SET ${fields.join(", ")}
        WHERE id = $1
        RETURNING id, transaction_id, merchant_id, amount, currency, reason, status, provider, provider_reference, evidence, evidence_submitted_at, resolved_at, created_at, updated_at
      `;
      const result = await this.pool.query(query, values);
      return result.rows[0] ? this.rowToResult(result.rows[0]) : null;
    } catch {
      this.available = false;
      return this.fallback.updateStatus(id, status, updates);
    }
  }
}
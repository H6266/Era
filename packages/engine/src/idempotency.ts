/**
 * ERA Idempotency Layer
 *
 * Provides durable idempotency for payment and transfer requests. The API uses
 * PostgreSQL as the authoritative store; Redis and in-memory stores remain
 * available for other callers and tests.
 *
 * Design:
 *   - A key is claimed atomically before the action runs, so concurrent
 *     requests with the same key are serialized.
 *   - Pending claims use a short lease so abandoned requests can be recovered;
 *     completed results are retained for the idempotency window.
 */

import Redis from "ioredis";
import pg from "pg";
import crypto from "node:crypto";
import { createDatabasePool } from "./database/pool.js";
import type { PaymentResult, TransactionStatus } from "./types.js";

const DEFAULT_TTL_SECONDS = 7 * 24 * 60 * 60; // 7 days
const DEFAULT_CLAIM_TTL_SECONDS = 5 * 60; // Longer than the configured provider request timeouts.

export interface IdempotencyStore {
  get<T>(key: string): Promise<IdempotencyRecord<T> | null>;
  set<T>(key: string, record: IdempotencyRecord<T>, ttlSeconds?: number): Promise<void>;
  delete(key: string): Promise<void>;
  claim?: (
    key: string,
    ttlSeconds?: number,
    payloadHash?: string,
    scope?: { merchantId?: string; operation?: string; legacyKey?: string }
  ) => Promise<boolean>;
  release?: (key: string) => void;
}

/* ------------------------------------------------------------------ */
/* Types                                                              */
/* ------------------------------------------------------------------ */

export interface IdempotencyRecord<T = PaymentResult> {
  key: string;
  status: TransactionStatus;
  result: T | null;
  createdAt: string;
  expiresAt: string;
}

/* ------------------------------------------------------------------ */
/* In-memory fallback store                                           */
/* ------------------------------------------------------------------ */

export class IdempotencyInProgressError extends Error {
  constructor(_key: string) {
    super("An operation using this idempotency key is already in progress");
    this.name = "IdempotencyInProgressError";
  }
}

export class IdempotencyPayloadMismatchError extends Error {
  constructor(_key: string) {
    super("The idempotency key was already used with a different request payload");
    this.name = "IdempotencyPayloadMismatchError";
  }
}

export class InMemoryIdempotencyStore implements IdempotencyStore {
  private readonly map = new Map<string, string>();
  private readonly locks = new Set<string>();
  private readonly ttlSeconds: number;

  constructor(ttlSeconds = DEFAULT_TTL_SECONDS) {
    this.ttlSeconds = ttlSeconds;
    // Auto-expire entries
    setInterval(() => {
      const now = Date.now();
      for (const [key, raw] of this.map.entries()) {
        try {
          const rec = JSON.parse(raw) as IdempotencyRecord;
          if (new Date(rec.expiresAt).getTime() < now) {
            this.map.delete(key);
            this.locks.delete(key);
          }
        } catch {
          this.map.delete(key);
        }
      }
    }, 60_000);
  }

  private keyFor(key: string): string {
    return key;
  }

  async get<T>(key: string): Promise<IdempotencyRecord<T> | null> {
    const raw = this.map.get(this.keyFor(key));
    if (!raw) return null;
    return JSON.parse(raw) as IdempotencyRecord<T>;
  }

  async set<T>(key: string, record: IdempotencyRecord<T>, _ttlSeconds?: number): Promise<void> {
    this.map.set(this.keyFor(key), JSON.stringify(record));
    this.locks.delete(key);
  }

  async delete(key: string): Promise<void> {
    this.map.delete(this.keyFor(key));
    this.locks.delete(key);
  }

  /** Atomic claim inside this process. */
  async claim(key: string, ttlSeconds = DEFAULT_CLAIM_TTL_SECONDS, _payloadHash?: string): Promise<boolean> {
    const lockKey = `lock:${key}`;
    if (this.locks.has(lockKey)) return false;
    this.locks.add(lockKey);
    setTimeout(() => this.locks.delete(lockKey), ttlSeconds * 1000);
    return true;
  }

  release(key: string): void {
    this.locks.delete(`lock:${key}`);
  }
}

/* ------------------------------------------------------------------ */
/* Redis store with in-memory fallback                                */
/* ------------------------------------------------------------------ */

export class RedisIdempotencyStore implements IdempotencyStore {
  private readonly redis: Redis;
  private readonly prefix: string;
  private readonly fallback: InMemoryIdempotencyStore;
  private connected = false;

  constructor(redisUrl: string, options?: { prefix?: string; ttlSeconds?: number }) {
    this.redis = new Redis(redisUrl, {
      maxRetriesPerRequest: 1,
      retryStrategy: () => 100,
      lazyConnect: true,
      connectTimeout: 1000,
    });
    this.prefix = options?.prefix ?? "era:idem:";
    this.fallback = new InMemoryIdempotencyStore(options?.ttlSeconds);

    this.redis.on("connect", () => {
      this.connected = true;
    });
    this.redis.on("error", () => {
      this.connected = false;
    });
  }

  private keyFor(key: string): string {
    return `${this.prefix}${key}`;
  }

  async connect(): Promise<void> {
    try {
      await this.redis.connect();
      this.connected = true;
    } catch {
      this.connected = false;
    }
  }

  async disconnect(): Promise<void> {
    await this.redis.quit().catch(() => {});
    this.connected = false;
  }

  async get<T>(key: string): Promise<IdempotencyRecord<T> | null> {
    if (this.connected) {
      try {
        const raw = await this.redis.get(this.keyFor(key));
        if (raw) return JSON.parse(raw) as IdempotencyRecord<T>;
        return null;
      } catch {
        this.connected = false;
      }
    }
    return this.fallback.get(this.keyFor(key));
  }

  async set<T>(key: string, record: IdempotencyRecord<T>, ttlSeconds?: number): Promise<void> {
    const ttl = ttlSeconds ?? DEFAULT_TTL_SECONDS;
    if (this.connected) {
      try {
        await this.redis.set(this.keyFor(key), JSON.stringify(record), "EX", ttl);
        return;
      } catch {
        this.connected = false;
      }
    }
    this.fallback.set(this.keyFor(key), record, ttl);
  }

  async delete(key: string): Promise<void> {
    if (this.connected) {
      try {
        await this.redis.del(this.keyFor(key));
      } catch {
        this.connected = false;
      }
    }
    this.fallback.delete(this.keyFor(key));
  }

  async claim(key: string, ttlSeconds = DEFAULT_CLAIM_TTL_SECONDS, _payloadHash?: string): Promise<boolean> {
    if (this.connected) {
      try {
        const result = await this.redis.set(
          `lock:${this.keyFor(key)}`,
          "1",
          "PX",
          ttlSeconds * 1000,
          "NX"
        );
        return result === "OK";
      } catch {
        this.connected = false;
      }
    }
    return this.fallback.claim(this.keyFor(key), ttlSeconds);
  }

  release(key: string): void {
    this.fallback.release(this.keyFor(key));
  }
}

/* ------------------------------------------------------------------ */
/* Idempotency manager                                                */
/* ------------------------------------------------------------------ */

export class PostgresIdempotencyStore implements IdempotencyStore {
  private readonly pool: pg.Pool;
  private readonly ownsPool: boolean;

  constructor(source: pg.Pool | string) {
    this.ownsPool = typeof source === "string";
    this.pool = typeof source === "string" ? createDatabasePool(source) : source;
  }

  async end(): Promise<void> {
    if (this.ownsPool) await this.pool.end();
  }

  async get<T>(key: string): Promise<IdempotencyRecord<T> | null> {
    const result = await this.pool.query<{
      key: string;
      status: TransactionStatus;
      result: T | null;
      created_at: Date;
      expires_at: Date;
      payload_hash: string | null;
    }>(
      `SELECT key, status, result, created_at, expires_at, payload_hash
       FROM idempotency_records WHERE key = $1 AND expires_at > NOW()`,
      [key]
    );
    const row = result.rows[0];
    if (!row) return null;
    return {
      key: row.key,
      status: row.status,
      result: row.result as T,
      createdAt: row.created_at.toISOString(),
      expiresAt: row.expires_at.toISOString(),
    };
  }

  async set<T>(key: string, record: IdempotencyRecord<T>, ttlSeconds?: number): Promise<void> {
    const ttl = ttlSeconds ?? DEFAULT_TTL_SECONDS;
    await this.pool.query(
      `UPDATE idempotency_records
       SET status = $2, result = $3::jsonb, expires_at = NOW() + ($4 * INTERVAL '1 second')
       WHERE key = $1`,
      [key, record.status, JSON.stringify(record.result), ttl]
    );
  }

  async delete(key: string): Promise<void> {
    await this.pool.query(`DELETE FROM idempotency_records WHERE key = $1`, [key]);
  }

  async claim(
    key: string,
    ttlSeconds = DEFAULT_CLAIM_TTL_SECONDS,
    payloadHash?: string,
    scope?: { merchantId?: string; operation?: string; legacyKey?: string }
  ): Promise<boolean> {
    if (scope?.legacyKey && scope.legacyKey !== key) {
      const legacy = await this.pool.query(
        `SELECT 1
         FROM idempotency_records
         WHERE key = $1 AND expires_at > NOW()
           AND (merchant_id IS NULL OR merchant_id = $2)
           AND (operation IS NULL OR operation = $3)
         LIMIT 1`,
        [scope.legacyKey, scope.merchantId ?? null, scope.operation ?? null]
      );
      if (legacy.rowCount) throw new IdempotencyPayloadMismatchError(key);
    }

    const expiresAt = new Date(Date.now() + ttlSeconds * 1000);
    for (let attempt = 0; attempt < 3; attempt++) {
      const inserted = await this.pool.query(
        `INSERT INTO idempotency_records
           (key, payload_hash, status, result, expires_at, merchant_id, operation, claimed_at)
         VALUES ($1, $2, 'pending', NULL, $3, $4, $5, NOW())
         ON CONFLICT (key) DO UPDATE
         SET payload_hash = EXCLUDED.payload_hash,
             status = 'pending',
             result = NULL,
             created_at = NOW(),
             expires_at = EXCLUDED.expires_at,
             merchant_id = EXCLUDED.merchant_id,
             operation = EXCLUDED.operation,
             claimed_at = NOW()
         WHERE idempotency_records.expires_at <= NOW()
         RETURNING key`,
        [key, payloadHash ?? null, expiresAt, scope?.merchantId ?? null, scope?.operation ?? null]
      );
      if (inserted.rowCount === 1) return true;

      const existing = await this.pool.query<{ payload_hash: string | null }>(
        `SELECT payload_hash FROM idempotency_records WHERE key = $1`,
        [key]
      );
      const row = existing.rows[0];
      if (!row) continue;
      if (payloadHash && row.payload_hash !== payloadHash) {
        throw new IdempotencyPayloadMismatchError(key);
      }
      return false;
    }
    throw new IdempotencyInProgressError(key);
  }
}

export class IdempotencyManager {
  constructor(private readonly store: IdempotencyStore) {}

  async execute<T>(
    key: string,
    action: () => Promise<T>,
    status: TransactionStatus,
    payload?: unknown,
    scope?: { merchantId?: string; operation?: string; legacyKey?: string }
  ): Promise<{ result: T; fromCache: boolean }> {
    const payloadHash = payload === undefined
      ? undefined
      : crypto.createHash("sha256").update(JSON.stringify(payload)).digest("hex");

    // Atomic claim — concurrent requests for the same key are serialized.
    if (this.store.claim && !(await this.store.claim(key, undefined, payloadHash, scope))) {
      for (let attempt = 0; attempt < 20; attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 50));
        const existing = await this.store.get<T>(key);
        if (existing?.result !== undefined && existing?.result !== null) {
          return { result: existing.result, fromCache: true };
        }
      }
      throw new IdempotencyInProgressError(key);
    }

    const existing = await this.store.get<T>(key);
    if (existing?.result) {
      if (this.store.release) this.store.release(key);
      return { result: existing.result, fromCache: true };
    }

    let result: T;
    try {
      result = await action();
    } finally {
      if (this.store.release) this.store.release(key);
    }

    const record: IdempotencyRecord<T> = {
      key,
      status,
      result,
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + DEFAULT_TTL_SECONDS * 1000).toISOString(),
    };
    await this.store.set(key, record);

    return { result, fromCache: false };
  }
}

export { DEFAULT_TTL_SECONDS };

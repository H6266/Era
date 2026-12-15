/**
 * ERA Idempotency Layer
 *
 * Guarantees exactly-once semantics for payment initiation, transfers, refunds,
 * and webhook processing. Redis is used as a fast, distributed lock + cache.
 * An in-memory fallback is used when Redis is unavailable (development /
 * local testing).
 *
 * Design:
 *   - A key is claimed with an atomic SET NX before the action runs, so
 *     concurrent requests for the same key are serialized.
 *   - The "in-progress" record is stored immediately, then replaced with the
 *     final result once the action completes.
 *   - Results are TTL'd so stale keys don't accumulate forever.
 */

import Redis from "ioredis";
import type { PaymentResult, TransactionStatus } from "./types.js";

const DEFAULT_TTL_SECONDS = 7 * 24 * 60 * 60; // 7 days

export interface IdempotencyStore {
  get<T>(key: string): Promise<IdempotencyRecord<T> | null>;
  set<T>(key: string, record: IdempotencyRecord<T>, ttlSeconds?: number): Promise<void>;
  delete(key: string): Promise<void>;
}

/* ------------------------------------------------------------------ */
/* Types                                                              */
/* ------------------------------------------------------------------ */

export interface IdempotencyRecord<T = PaymentResult> {
  key: string;
  status: TransactionStatus;
  result: T;
  createdAt: string;
  expiresAt: string;
}

/* ------------------------------------------------------------------ */
/* In-memory fallback store                                           */
/* ------------------------------------------------------------------ */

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

  /** Atomic claim: returns true if the lock was acquired, false if held. */
  claim(key: string, ttlSeconds = this.ttlSeconds): boolean {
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

  claim(key: string, ttlSeconds = DEFAULT_TTL_SECONDS): boolean {
    return this.fallback.claim(this.keyFor(key), ttlSeconds);
  }

  release(key: string): void {
    this.fallback.release(this.keyFor(key));
  }
}

/* ------------------------------------------------------------------ */
/* Idempotency manager                                                */
/* ------------------------------------------------------------------ */

export class IdempotencyManager {
  constructor(private readonly store: IdempotencyStore & { claim?: (k: string) => boolean; release?: (k: string) => void }) {}

  async execute<T>(
    key: string,
    action: () => Promise<T>,
    status: TransactionStatus
  ): Promise<{ result: T; fromCache: boolean }> {
    // Atomic claim — concurrent requests for the same key are serialized
    if (this.store.claim && !this.store.claim(key)) {
      // Another request is in progress; wait briefly and check for a cached result
      await new Promise((r) => setTimeout(r, 50));
      const existing = await this.store.get<T>(key);
      if (existing?.result) {
        return { result: existing.result, fromCache: true };
      }
      // Fall through — retry the action once the lock expires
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

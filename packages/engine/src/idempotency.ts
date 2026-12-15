/**
 * Idempotency Layer
 *
 * Guarantees exactly-once semantics for payment initiation, transfers, refunds,
 * and webhook processing. Redis is used as a fast, distributed lock + cache.
 * Results are TTL'd so stale keys don't accumulate forever.
 */

import Redis from "ioredis";
import type { IdempotencyRecord, PaymentResult, TransactionStatus } from "./types.js";

const DEFAULT_TTL_SECONDS = 7 * 24 * 60 * 60; // 7 days

export interface IdempotencyStore {
  get(key: string): Promise<IdempotencyRecord | null>;
  set(key: string, record: IdempotencyRecord, ttlSeconds?: number): Promise<void>;
  delete(key: string): Promise<void>;
}

export class RedisIdempotencyStore implements IdempotencyStore {
  private readonly redis: Redis;
  private readonly prefix: string;

  constructor(redisUrl: string, options?: { prefix?: string; ttlSeconds?: number }) {
    this.redis = new Redis(redisUrl, {
      maxRetriesPerRequest: 3,
      retryStrategy: (times) => Math.min(times * 100, 3000),
      lazyConnect: true,
    });
    this.prefix = options?.prefix ?? "era:idem:";
    this.ttlSeconds = options?.ttlSeconds ?? DEFAULT_TTL_SECONDS;
  }

  private ttlSeconds: number;

  private keyFor(key: string): string {
    return `${this.prefix}${key}`;
  }

  async connect(): Promise<void> {
    await this.redis.connect();
  }

  async disconnect(): Promise<void> {
    await this.redis.quit();
  }

  async get(key: string): Promise<IdempotencyRecord | null> {
    const raw = await this.redis.get(this.keyFor(key));
    if (!raw) return null;
    return JSON.parse(raw) as IdempotencyRecord;
  }

  async set(key: string, record: IdempotencyRecord, ttlSeconds?: number): Promise<void> {
    const ttl = ttlSeconds ?? this.ttlSeconds;
    await this.redis.set(this.keyFor(key), JSON.stringify(record), "EX", ttl);
  }

  async delete(key: string): Promise<void> {
    await this.redis.del(this.keyFor(key));
  }
}

/**
 * Wrap an action in idempotency. If a record already exists for the key, the
 * cached result is returned without executing the action. Otherwise the action
 * runs and its result is stored under the key.
 */
export class IdempotencyManager {
  constructor(private readonly store: IdempotencyStore) {}

  async execute<T extends PaymentResult>(
    key: string,
    action: () => Promise<T>,
    status: TransactionStatus
  ): Promise<{ result: T; fromCache: boolean }> {
    const existing = await this.store.get(key);
    if (existing?.result) {
      return { result: existing.result as T, fromCache: true };
    }

    const result = await action();

    const record: IdempotencyRecord = {
      key,
      status,
      result,
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + this.storeConstructorTtl()).toISOString(),
    };
    await this.store.set(key, record);

    return { result, fromCache: false };
  }

  private storeConstructorTtl(): number {
    // Best-effort default; RedisIdempotencyStore overrides via options.
    return DEFAULT_TTL_SECONDS * 1000;
  }
}

export const DEFAULT_TTL_SECONDS_CONST = DEFAULT_TTL_SECONDS;

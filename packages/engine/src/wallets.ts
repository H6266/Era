import { createHash, randomUUID } from "node:crypto";
import pg from "pg";
import type { Currency } from "./types.js";
import { withPgTransaction } from "./database/transaction.js";

export type WalletOwnerType = "merchant" | "customer";

export interface WalletAccount {
  id: string;
  merchantId: string;
  ownerType: WalletOwnerType;
  customerId: string | null;
  currency: Currency;
  status: "active" | "frozen" | "closed";
  balanceMinor: string;
  createdAt: string;
  updatedAt: string;
}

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

export class WalletAccountNotFoundError extends Error {
  constructor() {
    super("Wallet account not found");
    this.name = "WalletAccountNotFoundError";
  }
}

export class WalletAccountInactiveError extends Error {
  constructor() {
    super("Wallet account is not active");
    this.name = "WalletAccountInactiveError";
  }
}

export class WalletCurrencyMismatchError extends Error {
  constructor() {
    super("Wallet transfers require matching currencies");
    this.name = "WalletCurrencyMismatchError";
  }
}

export class WalletSelfTransferError extends Error {
  constructor() {
    super("A wallet cannot transfer funds to itself");
    this.name = "WalletSelfTransferError";
  }
}

export class WalletInsufficientFundsError extends Error {
  constructor() {
    super("Insufficient wallet funds");
    this.name = "WalletInsufficientFundsError";
  }
}

export class WalletIdempotencyConflictError extends Error {
  constructor() {
    super("Idempotency key was already used with a different wallet transfer");
    this.name = "WalletIdempotencyConflictError";
  }
}

interface WalletAccountRow {
  id: string;
  merchant_id: string;
  owner_type: WalletOwnerType;
  customer_id: string | null;
  currency: Currency;
  status: WalletAccount["status"];
  balance_minor: string;
  created_at: Date;
  updated_at: Date;
}

interface WalletTransferRow {
  id: string;
  merchant_id: string;
  source_wallet_id: string;
  destination_wallet_id: string;
  amount: string;
  currency: Currency;
  status: "posted";
  created_at: Date;
  payload_hash: string;
}

const MAX_PG_BIGINT = 9_223_372_036_854_775_807n;

export class PostgresWalletRepository {
  constructor(private readonly pool: pg.Pool) {}

  async createAccount(input: {
    merchantId: string;
    ownerType: WalletOwnerType;
    customerId?: string;
    currency: Currency;
  }): Promise<{ account: WalletAccount; created: boolean }> {
    if ((input.ownerType === "customer") !== Boolean(input.customerId)) {
      throw new Error("Customer wallet accounts require a customer ID; merchant accounts do not");
    }

    return withPgTransaction(this.pool, async (client) => {
      if (input.customerId) {
        const customer = await client.query(
          `SELECT id FROM customers WHERE id = $1 AND merchant_id = $2 FOR KEY SHARE`,
          [input.customerId, input.merchantId]
        );
        if (!customer.rows[0]) throw new WalletAccountNotFoundError();
      }

      const inserted = await client.query<WalletAccountRow>(
        `INSERT INTO wallet_accounts (id, merchant_id, owner_type, customer_id, currency)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT DO NOTHING
         RETURNING id, merchant_id, owner_type, customer_id, currency, status,
                   '0'::TEXT AS balance_minor, created_at, updated_at`,
        [randomUUID(), input.merchantId, input.ownerType, input.customerId ?? null, input.currency]
      );
      if (inserted.rows[0]) {
        await this.insertAudit(client, input.merchantId, "wallet.account.create", inserted.rows[0].id, {
          ownerType: input.ownerType,
          customerId: input.customerId ?? null,
          currency: input.currency,
        });
        return { account: this.mapAccount(inserted.rows[0]), created: true };
      }

      const existing = await client.query<WalletAccountRow>(
        `${this.accountSelect()}
         WHERE wa.merchant_id = $1 AND wa.owner_type = $2 AND wa.currency = $3
           AND (($2 = 'merchant' AND wa.customer_id IS NULL) OR wa.customer_id = $4)
         GROUP BY wa.id`,
        [input.merchantId, input.ownerType, input.currency, input.customerId ?? null]
      );
      if (!existing.rows[0]) {
        throw new Error("Wallet account conflict did not resolve to an existing account");
      }
      return { account: this.mapAccount(existing.rows[0]), created: false };
    });
  }

  async listAccounts(merchantId: string): Promise<WalletAccount[]> {
    const result = await this.pool.query<WalletAccountRow>(
      `${this.accountSelect()}
       WHERE wa.merchant_id = $1
       GROUP BY wa.id
       ORDER BY wa.created_at DESC, wa.id`,
      [merchantId]
    );
    return result.rows.map((row) => this.mapAccount(row));
  }

  async getAccount(merchantId: string, walletId: string): Promise<WalletAccount | null> {
    const result = await this.pool.query<WalletAccountRow>(
      `${this.accountSelect()}
       WHERE wa.merchant_id = $1 AND wa.id = $2
       GROUP BY wa.id`,
      [merchantId, walletId]
    );
    return result.rows[0] ? this.mapAccount(result.rows[0]) : null;
  }

  async transfer(input: {
    merchantId: string;
    sourceWalletId: string;
    destinationWalletId: string;
    amountMinor: bigint;
    idempotencyKey: string;
  }): Promise<{ transfer: WalletTransfer; replayed: boolean }> {
    if (input.amountMinor <= 0n || input.amountMinor > MAX_PG_BIGINT) {
      throw new RangeError("Wallet transfer amount must fit a positive PostgreSQL BIGINT");
    }
    if (!input.idempotencyKey.trim()) throw new Error("Wallet transfer idempotency key is required");
    if (input.sourceWalletId === input.destinationWalletId) {
      throw new WalletSelfTransferError();
    }

    const amountMinor = input.amountMinor.toString();
    const idempotencyKeyHash = createHash("sha256").update(input.idempotencyKey).digest("hex");
    const payloadHash = createHash("sha256").update(JSON.stringify({
      merchantId: input.merchantId,
      sourceWalletId: input.sourceWalletId,
      destinationWalletId: input.destinationWalletId,
      amountMinor,
    })).digest("hex");

    return withPgTransaction(this.pool, async (client) => {
      const existing = await this.findByIdempotencyKey(client, input.merchantId, idempotencyKeyHash);
      if (existing) {
        if (existing.payload_hash !== payloadHash) throw new WalletIdempotencyConflictError();
        return { transfer: this.mapTransfer(existing), replayed: true };
      }

      const accounts = await client.query<{
        id: string;
        merchant_id: string;
        currency: Currency;
        status: WalletAccount["status"];
      }>(
        `SELECT id, merchant_id, currency, status
         FROM wallet_accounts
         WHERE merchant_id = $1 AND id = ANY($2::TEXT[])
         ORDER BY id
         FOR UPDATE`,
        [input.merchantId, [input.sourceWalletId, input.destinationWalletId]]
      );
      if (accounts.rowCount !== 2) throw new WalletAccountNotFoundError();
      const source = accounts.rows.find((account) => account.id === input.sourceWalletId);
      const destination = accounts.rows.find((account) => account.id === input.destinationWalletId);
      if (!source || !destination) throw new WalletAccountNotFoundError();
      if (source.currency !== destination.currency) throw new WalletCurrencyMismatchError();
      if (source.status !== "active" || destination.status !== "active") {
        throw new WalletAccountInactiveError();
      }

      const sourceBalance = await client.query<{ balance_minor: string }>(
        `SELECT COALESCE(SUM(credit::NUMERIC - debit::NUMERIC), 0)::TEXT AS balance_minor
         FROM ledger_entries
         WHERE wallet_id = $1 AND merchant_id = $2 AND currency = $3`,
        [source.id, input.merchantId, source.currency]
      );
      if (BigInt(sourceBalance.rows[0].balance_minor) < input.amountMinor) {
        throw new WalletInsufficientFundsError();
      }

      const transferId = randomUUID();
      const inserted = await client.query<WalletTransferRow>(
        `INSERT INTO wallet_transfers
           (id, merchant_id, source_wallet_id, destination_wallet_id, amount, currency,
            idempotency_key_hash, payload_hash)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         ON CONFLICT (merchant_id, idempotency_key_hash) DO NOTHING
         RETURNING id, merchant_id, source_wallet_id, destination_wallet_id, amount,
                   currency, status, created_at, payload_hash`,
        [
          transferId,
          input.merchantId,
          source.id,
          destination.id,
          amountMinor,
          source.currency,
          idempotencyKeyHash,
          payloadHash,
        ]
      );
      if (!inserted.rows[0]) {
        const raced = await this.findByIdempotencyKey(client, input.merchantId, idempotencyKeyHash);
        if (!raced) throw new Error("Concurrent wallet transfer did not resolve to an idempotency record");
        if (raced.payload_hash !== payloadHash) throw new WalletIdempotencyConflictError();
        return { transfer: this.mapTransfer(raced), replayed: true };
      }

      await client.query(
        `INSERT INTO ledger_entries
           (id, transaction_id, account, credit, debit, currency, reference,
            posting_reference, merchant_id, wallet_id, wallet_transfer_id, created_at)
         VALUES
           ($1, $2, $3, 0, $4, $5, $6, $7, $8, $9, $10, NOW()),
           ($11, $2, $12, $4, 0, $5, $6, $13, $8, $14, $10, NOW())`,
        [
          randomUUID(),
          `wallet-transfer:${transferId}`,
          `wallet:${source.id}`,
          amountMinor,
          source.currency,
          `wallet-transfer:${transferId}`,
          `wallet-transfer:${transferId}:source`,
          input.merchantId,
          source.id,
          transferId,
          randomUUID(),
          `wallet:${destination.id}`,
          `wallet-transfer:${transferId}:destination`,
          destination.id,
        ]
      );
      await client.query(
        `INSERT INTO outbox
           (id, topic, payload, status, attempts, created_at, next_attempt_at)
         VALUES ($1, 'wallet.transfer.posted', $2, 'pending', 0, NOW(), NOW())`,
        [
          randomUUID(),
          JSON.stringify({
            transferId,
            merchantId: input.merchantId,
            sourceWalletId: source.id,
            destinationWalletId: destination.id,
            amountMinor,
            currency: source.currency,
          }),
        ]
      );
      await this.insertAudit(client, input.merchantId, "wallet.transfer.post", transferId, {
        sourceWalletId: source.id,
        destinationWalletId: destination.id,
        amountMinor,
        currency: source.currency,
      });

      return { transfer: this.mapTransfer(inserted.rows[0]), replayed: false };
    });
  }

  private async findByIdempotencyKey(
    client: pg.PoolClient,
    merchantId: string,
    idempotencyKeyHash: string
  ): Promise<WalletTransferRow | null> {
    const result = await client.query<WalletTransferRow>(
      `SELECT id, merchant_id, source_wallet_id, destination_wallet_id, amount,
              currency, status, created_at, payload_hash
       FROM wallet_transfers
       WHERE merchant_id = $1 AND idempotency_key_hash = $2
       FOR UPDATE`,
      [merchantId, idempotencyKeyHash]
    );
    return result.rows[0] ?? null;
  }

  private accountSelect(): string {
    return `SELECT wa.id, wa.merchant_id, wa.owner_type, wa.customer_id, wa.currency, wa.status,
                   COALESCE(SUM(le.credit::NUMERIC - le.debit::NUMERIC), 0)::TEXT AS balance_minor,
                   wa.created_at, wa.updated_at
            FROM wallet_accounts wa
            LEFT JOIN ledger_entries le
              ON le.wallet_id = wa.id AND le.merchant_id = wa.merchant_id AND le.currency = wa.currency`;
  }

  private mapAccount(row: WalletAccountRow): WalletAccount {
    return {
      id: row.id,
      merchantId: row.merchant_id,
      ownerType: row.owner_type,
      customerId: row.customer_id,
      currency: row.currency,
      status: row.status,
      balanceMinor: row.balance_minor,
      createdAt: row.created_at.toISOString(),
      updatedAt: row.updated_at.toISOString(),
    };
  }

  private mapTransfer(row: WalletTransferRow): WalletTransfer {
    return {
      id: row.id,
      merchantId: row.merchant_id,
      sourceWalletId: row.source_wallet_id,
      destinationWalletId: row.destination_wallet_id,
      amountMinor: row.amount,
      currency: row.currency,
      status: row.status,
      createdAt: row.created_at.toISOString(),
    };
  }

  private async insertAudit(
    client: pg.PoolClient,
    merchantId: string,
    operation: string,
    referenceId: string,
    afterState: Record<string, unknown>
  ): Promise<void> {
    await client.query(
      `INSERT INTO financial_audit_events
         (id, merchant_id, actor_type, actor_id, operation, reference_id,
          before_state, after_state, created_at)
       VALUES ($1, $2, 'merchant', NULL, $3, $4, NULL, $5, NOW())`,
      [randomUUID(), merchantId, operation, referenceId, JSON.stringify(afterState)]
    );
  }
}

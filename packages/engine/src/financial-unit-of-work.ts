import crypto from "node:crypto";
import pg from "pg";
import type { Currency, TransactionStatus } from "./types.js";
import { withPgTransaction } from "./database/transaction.js";

export interface CaptureFinalization {
  transactionId: string;
  merchantId: string;
  amount: number;
  currency: Currency;
  providerReference?: string;
  correlationId?: string;
  scheduleAt: string;
}

export interface RefundFinalization {
  transactionId: string;
  merchantId: string;
  amount: number;
  currency: Currency;
  providerReference?: string;
  correlationId?: string;
  idempotencyKeyHash: string;
  reservation?: {
    id: string;
    idempotencyKeyHash: string;
  };
}

export interface TransferFinalization {
  transferId: string;
  merchantId: string;
  sourceAccount: string;
  destinationAccount: string;
  amount: number;
  currency: Currency;
  correlationId?: string;
}

export class FinancialUnitOfWork {
  constructor(private readonly pool: pg.Pool) {}

  async finalizeCapture(input: CaptureFinalization): Promise<void> {
    await withPgTransaction(this.pool, async (client) => {
      const transaction = await client.query<{
        merchant_id: string;
        amount: number;
        currency: string;
        status: TransactionStatus;
      }>(
        `SELECT merchant_id, amount, currency, status
         FROM transactions WHERE id = $1 FOR UPDATE`,
        [input.transactionId]
      );
      const row = transaction.rows[0];
      if (!row) throw new Error(`Transaction not found: ${input.transactionId}`);
      if (row.merchant_id !== input.merchantId) throw new Error("Merchant mismatch");
      if (Number(row.amount) !== input.amount) throw new Error("Transaction amount mismatch");
      if (row.currency !== input.currency) throw new Error("Transaction currency mismatch");
      if (!["authorized", "captured"].includes(row.status)) {
        throw new Error(`Capture is invalid from transaction status ${row.status}`);
      }

      if (row.status !== "captured") {
        await client.query(
          `UPDATE transactions
           SET status = 'captured', provider_reference = COALESCE($2, provider_reference),
               captured_at = COALESCE(captured_at, NOW()), updated_at = NOW()
           WHERE id = $1`,
          [input.transactionId, input.providerReference ?? null]
        );
      }

      await client.query(
        `INSERT INTO ledger_entries
           (id, transaction_id, account, credit, debit, currency, reference,
            posting_reference, merchant_id, created_at)
         VALUES
           ($1,$2,$3,0,$4,$5,$6,$7,$8,NOW()),
           ($9,$2,$10,$4,0,$5,$6,$11,$8,NOW())
         ON CONFLICT (posting_reference) DO NOTHING`,
        [
          crypto.randomUUID(),
          input.transactionId,
          `merchant:${input.merchantId}`,
          input.amount,
          input.currency,
          `capture:${input.transactionId}`,
          `capture:${input.transactionId}:merchant`,
          input.merchantId,
          crypto.randomUUID(),
          `settlement:${input.currency}`,
          `capture:${input.transactionId}:settlement`,
        ]
      );

      await client.query(
        `INSERT INTO merchant_balances
           (id, merchant_id, currency, available, pending, reserved, settled, payable)
         VALUES ($1,$2,$3,0,$4,0,0,0)
         ON CONFLICT (merchant_id, currency) DO UPDATE
         SET pending = merchant_balances.pending + $4, updated_at = NOW()`,
        [crypto.randomUUID(), input.merchantId, input.currency, input.amount]
      );

      const batchId = crypto.randomUUID();
      await client.query(
        `INSERT INTO settlement_batches
           (id, merchant_id, currency, total_amount, transaction_count,
            status, settlement_type, schedule_at, created_at, updated_at)
         VALUES ($1,$2,$3,$4,1,'open','t1',$5,NOW(),NOW())
         ON CONFLICT (id) DO NOTHING`,
        [batchId, input.merchantId, input.currency, input.amount, input.scheduleAt]
      );
      await client.query(
        `INSERT INTO settlement_batch_items
           (id, batch_id, transaction_id, merchant_id, amount, currency,
            net_amount, fee_amount, created_at)
         SELECT $1,$2,$3,$4,$5,$6,$5,0,NOW()
         WHERE NOT EXISTS (
           SELECT 1 FROM settlement_batch_items WHERE transaction_id = $3
         )`,
        [
          crypto.randomUUID(),
          batchId,
          input.transactionId,
          input.merchantId,
          input.amount,
          input.currency,
        ]
      );

      await client.query(
        `INSERT INTO outbox
           (id, topic, payload, status, attempts, correlation_id, created_at, next_attempt_at)
         VALUES ($1,'payment.captured',$2,'pending',0,$3,NOW(),NOW())`,
        [
          crypto.randomUUID(),
          JSON.stringify({ transactionId: input.transactionId, amount: input.amount }),
          input.correlationId ?? null,
        ]
      );
      await this.insertAudit(client, input.merchantId, "payment.capture", input.transactionId,
        input.correlationId, null, { status: "captured", amount: input.amount });
    });
  }

  async finalizeRefund(input: RefundFinalization): Promise<void> {
    await withPgTransaction(this.pool, async (client) => {
      const transaction = await client.query<{
        merchant_id: string;
        amount: number;
        currency: string;
        status: TransactionStatus;
      }>(
        `SELECT merchant_id, amount, currency, status
         FROM transactions WHERE id = $1 FOR UPDATE`,
        [input.transactionId]
      );
      const row = transaction.rows[0];
      if (!row) throw new Error(`Transaction not found: ${input.transactionId}`);
      if (row.merchant_id !== input.merchantId) throw new Error("Merchant mismatch");
      if (row.currency !== input.currency) throw new Error("Transaction currency mismatch");
      if (!["captured", "settled", "refunded", "partially_refunded"].includes(row.status)) {
        throw new Error(`Refund is invalid from transaction status ${row.status}`);
      }

      if (input.reservation) {
        const reservation = await client.query(
          `SELECT id FROM refunds
           WHERE id = $1 AND merchant_id = $2 AND transaction_id = $3
             AND idempotency_key_hash = $4 AND status = 'processing'
           FOR UPDATE`,
          [
            input.reservation.id,
            input.merchantId,
            input.transactionId,
            input.reservation.idempotencyKeyHash,
          ]
        );
        if (!reservation.rows[0]) {
          throw new Error("Refund reservation is no longer processing");
        }
      } else {
        const existingRefund = await client.query(
          `SELECT id FROM refunds
           WHERE merchant_id = $1 AND idempotency_key_hash = $2
           LIMIT 1`,
          [input.merchantId, input.idempotencyKeyHash]
        );
        if (existingRefund.rows[0]) return;
      }

      const refunded = await client.query<{ total: number }>(
        `SELECT COALESCE(SUM(credit), 0)::BIGINT AS total
         FROM ledger_entries
         WHERE transaction_id = $1
           AND merchant_id = $2
           AND account = 'merchant:' || $2
           AND credit > 0
           AND reference LIKE 'refund:%'`,
        [input.transactionId, input.merchantId]
      );
      const refundedAmount = Number(refunded.rows[0]?.total ?? 0);
      if (refundedAmount + input.amount > Number(row.amount)) {
        throw new Error("Refund amount exceeds the remaining refundable amount");
      }

      const refundId = input.reservation?.id ?? crypto.randomUUID();
      if (input.reservation) {
        await client.query(
          `UPDATE refunds
           SET status = 'completed', provider_reference = $2, updated_at = NOW()
           WHERE id = $1`,
          [refundId, input.providerReference ?? null]
        );
      } else {
        await client.query(
          `INSERT INTO refunds
             (id, merchant_id, transaction_id, idempotency_key_hash, amount, currency,
              status, provider_reference, created_at, updated_at)
           VALUES ($1,$2,$3,$4,$5,$6,'completed',$7,NOW(),NOW())
           ON CONFLICT (merchant_id, idempotency_key_hash) DO NOTHING`,
          [
            refundId,
            input.merchantId,
            input.transactionId,
            input.idempotencyKeyHash,
            input.amount,
            input.currency,
            input.providerReference ?? null,
          ]
        );
      }

      const nextStatus = refundedAmount + input.amount === Number(row.amount)
        ? "refunded"
        : "partially_refunded";
      await client.query(
        `UPDATE transactions
         SET status = $2, provider_reference = COALESCE($3, provider_reference), updated_at = NOW()
         WHERE id = $1`,
        [input.transactionId, nextStatus, input.providerReference ?? null]
      );

      await client.query(
        `INSERT INTO ledger_entries
           (id, transaction_id, account, credit, debit, currency, reference,
            posting_reference, merchant_id, created_at)
         VALUES
           ($1,$2,$3,0,$4,$5,$6,$7,$8,NOW()),
           ($9,$2,$10,$4,0,$5,$6,$11,$8,NOW())
         ON CONFLICT (posting_reference) DO NOTHING`,
        [
          crypto.randomUUID(),
          input.transactionId,
          `settlement:${input.currency}`,
          input.amount,
          input.currency,
          `refund:${input.transactionId}:${refundId}`,
          `refund:${input.transactionId}:${refundId}:settlement`,
          input.merchantId,
          crypto.randomUUID(),
          `merchant:${input.merchantId}`,
          `refund:${input.transactionId}:${refundId}:merchant`,
        ]
      );

      await client.query(
        `INSERT INTO merchant_balances
           (id, merchant_id, currency, available, pending, reserved, settled, payable)
         VALUES ($1,$2,$3,0,0,0,0,0)
         ON CONFLICT (merchant_id, currency) DO UPDATE
         SET pending = GREATEST(0, merchant_balances.pending - $4),
             available = GREATEST(0, merchant_balances.available - $4),
             updated_at = NOW()`,
        [crypto.randomUUID(), input.merchantId, input.currency, input.amount]
      );

      await client.query(
        `INSERT INTO outbox
           (id, topic, payload, status, attempts, correlation_id, created_at, next_attempt_at)
         VALUES ($1,'payment.refunded',$2,'pending',0,$3,NOW(),NOW())`,
        [
          crypto.randomUUID(),
          JSON.stringify({ transactionId: input.transactionId, amount: input.amount, status: nextStatus }),
          input.correlationId ?? null,
        ]
      );
      await this.insertAudit(client, input.merchantId, "payment.refund", input.transactionId,
        input.correlationId, null, { status: nextStatus, refundedAmount: refundedAmount + input.amount });
    });
  }

  async finalizeTransfer(input: TransferFinalization): Promise<void> {
    await withPgTransaction(this.pool, async (client) => {
      const source = await client.query<{ available: number }>(
        `SELECT available FROM merchant_balances
         WHERE merchant_id = $1 AND currency = $2
         FOR UPDATE`,
        [input.merchantId, input.currency]
      );
      if (!source.rows[0] || Number(source.rows[0].available) < input.amount) {
        throw new Error("Insufficient available funds");
      }

      await client.query(
        `UPDATE merchant_balances
         SET available = available - $3, reserved = reserved + $3, updated_at = NOW()
         WHERE merchant_id = $1 AND currency = $2`,
        [input.merchantId, input.currency, input.amount]
      );
      await client.query(
        `INSERT INTO ledger_entries
           (id, transaction_id, account, credit, debit, currency, reference,
            posting_reference, merchant_id, created_at)
         VALUES
           ($1,$2,$3,0,$4,$5,$6,$7,$8,NOW()),
           ($9,$2,$10,$4,0,$5,$6,$11,$8,NOW())
         ON CONFLICT (posting_reference) DO NOTHING`,
        [
          crypto.randomUUID(),
          input.transferId,
          input.sourceAccount,
          input.amount,
          input.currency,
          `transfer:${input.transferId}`,
          `transfer:${input.transferId}:source`,
          input.merchantId,
          crypto.randomUUID(),
          input.destinationAccount,
          `transfer:${input.transferId}:destination`,
        ]
      );
      await client.query(
        `UPDATE transfers
         SET status = 'completed', provider = 'era_ledger',
             provider_reference = COALESCE(provider_reference, $2),
             completed_at = NOW(), updated_at = NOW()
         WHERE id = $1 AND merchant_id = $3`,
        [input.transferId, `xfer_${input.transferId.slice(0, 8)}`, input.merchantId]
      );
      await client.query(
        `UPDATE merchant_balances
         SET reserved = GREATEST(0, reserved - $3),
             payable = payable + $3, updated_at = NOW()
         WHERE merchant_id = $1 AND currency = $2`,
        [input.merchantId, input.currency, input.amount]
      );
      await client.query(
        `INSERT INTO outbox
           (id, topic, payload, status, attempts, correlation_id, created_at, next_attempt_at)
         VALUES ($1,'transfer.completed',$2,'pending',0,$3,NOW(),NOW())`,
        [
          crypto.randomUUID(),
          JSON.stringify({ transferId: input.transferId, amount: input.amount }),
          input.correlationId ?? null,
        ]
      );
      await this.insertAudit(client, input.merchantId, "transfer.complete", input.transferId,
        input.correlationId, null, { status: "completed", amount: input.amount });
    });
  }

  private async insertAudit(
    client: pg.PoolClient,
    merchantId: string,
    operation: string,
    transactionId: string,
    correlationId: string | undefined,
    beforeState: unknown,
    afterState: unknown
  ): Promise<void> {
    await client.query(
      `INSERT INTO financial_audit_events
         (id, merchant_id, actor_type, actor_id, operation, transaction_id,
          correlation_id, before_state, after_state, created_at)
       VALUES ($1,$2,'system','payment-engine',$3,$4,$5,$6,$7,NOW())`,
      [
        crypto.randomUUID(),
        merchantId,
        operation,
        transactionId,
        correlationId ?? null,
        beforeState ? JSON.stringify(beforeState) : null,
        afterState ? JSON.stringify(afterState) : null,
      ]
    );
  }
}

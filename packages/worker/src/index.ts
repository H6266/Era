/**
 * ERA Background Worker
 *
 * Runs durable, idempotent consumers for:
 *   - payment retries (bounded exponential backoff)
 *   - provider reconciliation
 *   - settlement scheduler (T+1 / instant / split / payout)
 *   - webhook delivery with replay support
 *   - outbox publishing with DLQ
 */

import { createDatabasePool } from "@era/engine";
import type { Pool } from "pg";
import { Kafka, logLevel, Consumer, EachMessagePayload, Producer } from "kafkajs";
import Redis from "ioredis";
import pino from "pino";
import { createHmac, randomUUID } from "crypto";
import { getSettlementBatchIssue } from "./settlement-validation.js";

/* ------------------------------------------------------------------ */
/* Logger                                                             */
/* ------------------------------------------------------------------ */

const logger = pino({ name: "era-worker" });

/* ------------------------------------------------------------------ */
/* Services (module scope so handlers can reach them)                 */
/* ------------------------------------------------------------------ */

let redisUrl = process.env.REDIS_URL ?? "redis://localhost:6379";
let redis: Redis;
let kafkaProducer: Producer | null = null;
let outboxPool: Pool;
let webhookPool: Pool;

/* ------------------------------------------------------------------ */
/* Helpers                                                            */
/* ------------------------------------------------------------------ */

function backoffMs(attempt: number): number {
  return Math.min(1000 * 2 ** (attempt - 1), 60000);
}

function generateWebhookSignature(payload: string, secret: string): string {
  return createHmac("sha256", secret).update(payload).digest("hex");
}

async function withRetry<T>(
  operation: () => Promise<T>,
  maxAttempts: number,
  label: string
): Promise<T> {
  let lastError: Error | undefined;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await operation();
    } catch (err) {
      lastError = err instanceof Error ? err : new Error(String(err));
      logger.warn({ label, attempt, maxAttempts, error: lastError.message }, "operation failed, retrying");
      if (attempt < maxAttempts) {
        await new Promise((r) => setTimeout(r, backoffMs(attempt)));
      }
    }
  }
  throw lastError;
}

/* ------------------------------------------------------------------ */
/* Handlers                                                           */
/* ------------------------------------------------------------------ */

async function handlePaymentFailed(payload: any) {
  const { transactionId, reason } = payload;
  logger.info({ transactionId, reason }, "handling payment.failed");

  // Idempotent retry key — bounded exponential backoff via Redis
  const retryKey = `era:retry:${transactionId}`;
  const attempts = await redis.incr(retryKey);
  if (attempts === 1) {
    await redis.expire(retryKey, 7 * 24 * 60 * 60); // 7-day TTL
  }

  const maxAttempts = 5;
  if (attempts > maxAttempts) {
    logger.warn({ transactionId, attempts }, "max retry attempts reached; sending to reconciliation");
    await publishReconciliation(transactionId);
    return;
  }

  const delayMs = backoffMs(attempts);
  logger.info({ transactionId, attempt: attempts, delayMs }, "scheduling retry");
  // In production, re-enqueue after backoff via a delayed queue / scheduler
  await redis.set(`era:retry:delay:${transactionId}`, Date.now() + delayMs, "PX", delayMs);
}

async function handlePaymentTerminal(payload: any) {
  const { transactionId, status } = payload;
  logger.info({ transactionId, status }, "handling payment.terminal");

  if (status === "captured" || status === "settled") {
    // Trigger settlement scheduling
    await publishSettlement(transactionId);
  }
}

async function handlePaymentRefunded(payload: any) {
  const { transactionId, amount } = payload;
  logger.info({ transactionId, amount }, "handling payment.refunded");
  await publishReconciliation(transactionId);
}

async function handlePaymentCaptured(payload: any) {
  const { transactionId, amount } = payload;
  logger.info({ transactionId, amount }, "handling payment.captured");
}

async function handleSettlementDue(payload: any) {
  const { batchId } = payload;
  logger.info({ batchId }, "processing settlement batch");
  await processSettlementBatch(batchId);
}

async function handleWebhookDelivery(payload: any) {
  const { deliveryId } = payload;
  logger.info({ deliveryId }, "delivering webhook");
  await deliverWebhook(deliveryId);
}

async function handleOutboxPublish(payload: any) {
  const { entryId } = payload;
  logger.info({ entryId }, "publishing outbox entry");
  await publishOutboxEntry(entryId);
}

async function handlePaymentRetry(payload: any) {
  const { transactionId } = payload;
  if (!transactionId) {
    logger.warn("payment.retry event missing transactionId");
    return;
  }
  const result = await outboxPool.query(
    `SELECT id, status, amount, provider_reference FROM transactions WHERE id = $1`,
    [transactionId]
  );
  const transaction = result.rows[0];
  if (!transaction) {
    logger.warn({ transactionId }, "payment retry target not found");
    return;
  }
  if (transaction.status === "failed" || transaction.status === "pending") {
    await publishReconciliation(transactionId);
  } else {
    logger.info(
      { transactionId, status: transaction.status },
      "payment retry no longer required"
    );
  }
}

async function handleReconciliationDue(payload: any) {
  const { transactionId } = payload;
  if (!transactionId) {
    logger.warn("reconciliation.due event missing transactionId");
    return;
  }
  const result = await outboxPool.query(
    `SELECT id, status, amount, provider_reference FROM transactions WHERE id = $1`,
    [transactionId]
  );
  const transaction = result.rows[0];
  if (!transaction) {
    logger.warn({ transactionId }, "reconciliation target not found");
    return;
  }

  await outboxPool.query(
    `INSERT INTO reconciliation_records (
       id, transaction_id, expected_status, actual_status,
       expected_amount, actual_amount, expected_provider_ref,
       actual_provider_ref, status, evidence_source,
       evidence_reference, evidence_ingested_at, currency,
       reconciliation_type, created_at
     )
     SELECT $1,$2,$3,NULL,$4,NULL,$5,NULL,'pending_evidence',
          NULL,NULL,NULL,$6,'provider_status',NOW()
     WHERE NOT EXISTS (
       SELECT 1 FROM reconciliation_records
       WHERE transaction_id = $2 AND status IN ('pending_evidence','matched','resolved')
     )`,
    [
      randomUUID(),
      transactionId,
      transaction.status,
      transaction.amount,
      transaction.provider_reference ?? null,
      transaction.currency,
    ]
  );
  logger.info({ transactionId }, "reconciliation record awaiting independent provider evidence");
}

/* ------------------------------------------------------------------ */
/* Settlement Processing                                              */
/* ------------------------------------------------------------------ */

async function processSettlementBatch(batchId: string): Promise<void> {
  await withRetry(async () => {
    const client = await outboxPool.connect();
    try {
      await client.query("BEGIN");
      const batchResult = await client.query(
        `UPDATE settlement_batches
         SET status = 'processing', processing_started_at = NOW(), updated_at = NOW()
         WHERE id = $1 AND status = 'open' AND schedule_at <= NOW()
         RETURNING *`,
        [batchId]
      );
      const batch = batchResult.rows[0];
      if (!batch) {
        await client.query("COMMIT");
        logger.info({ batchId }, "settlement batch is not due, missing, or already processed");
        return;
      }

      const itemsResult = await client.query(
        `SELECT * FROM settlement_batch_items WHERE batch_id = $1`,
        [batchId]
      );
      const items = itemsResult.rows;
      const issue = getSettlementBatchIssue(
        {
          merchantId: batch.merchant_id,
          currency: batch.currency,
          totalAmount: batch.total_amount,
        },
        items
      );
      if (issue) {
        await client.query(
          `UPDATE settlement_batches SET status = 'reconciliation_required',
           reconciliation_required_at = NOW(), updated_at = NOW() WHERE id = $1`,
          [batchId]
        );
        await client.query("COMMIT");
        if (issue === "amount_mismatch") {
          const actualAmount = items.reduce((sum, item) => sum + BigInt(item.net_amount), 0n);
          logger.error(
            { batchId, expected: String(batch.total_amount), actual: actualAmount.toString() },
            "settlement amount mismatch"
          );
        } else {
          logger.error({ batchId, issue }, "settlement batch requires reconciliation");
        }
        return;
      }

      const totalAmount = items.reduce((sum, item) => sum + BigInt(item.net_amount), 0n);
      await client.query(
        `UPDATE settlement_batches SET status = 'settled', updated_at = NOW() WHERE id = $1`,
        [batchId]
      );
      await client.query(
        `INSERT INTO outbox (id, topic, payload, status, attempts, created_at, next_attempt_at)
         VALUES ($1, 'settlement.ready', $2, 'pending', 0, NOW(), NOW())`,
        [
          randomUUID(),
          JSON.stringify({
            batchId,
            merchantId: batch.merchant_id,
            totalAmount: totalAmount.toString(),
          }),
        ]
      );
      await client.query("COMMIT");

      logger.info(
        { batchId, totalAmount: totalAmount.toString() },
        "settlement batch validated and queued for payout"
      );
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }, 3, `settlement:${batchId}`);
}

async function publishSettlement(transactionId: string): Promise<void> {
  // Find or create settlement batch for this transaction
  const existingItem = await outboxPool.query(
    `SELECT batch_id FROM settlement_batch_items WHERE transaction_id = $1`,
    [transactionId]
  );

  if (existingItem.rows.length > 0) {
    const batchId = existingItem.rows[0].batch_id;
    await publishToKafka("settlement.due", { batchId });
  }
}

/* ------------------------------------------------------------------ */
/* Reconciliation                                                     */
/* ------------------------------------------------------------------ */

async function publishReconciliation(transactionId: string): Promise<void> {
  await publishToKafka("reconciliation.due", { transactionId });
}

/* ------------------------------------------------------------------ */
/* Webhook Delivery                                                   */
/* ------------------------------------------------------------------ */

async function deliverWebhook(deliveryId: string): Promise<void> {
  const result = await outboxPool.query(
    `SELECT wd.*, we.url as endpoint_url, we.secret as endpoint_secret
     FROM webhook_deliveries wd
     JOIN webhook_endpoints we ON wd.endpoint_id = we.id
     WHERE wd.id = $1 AND wd.status = 'pending'`,
    [deliveryId]
  );

  const delivery = result.rows[0];
  if (!delivery) {
    logger.warn({ deliveryId }, "webhook delivery not found or not pending");
    return;
  }

  const payload = typeof delivery.payload === "string" ? JSON.parse(delivery.payload) : delivery.payload;
  const payloadString = JSON.stringify(payload);
  const expectedSignature = generateWebhookSignature(payloadString, delivery.endpoint_secret);

  try {
    const response = await fetch(delivery.endpoint_url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Era-Signature": `sha256=${expectedSignature}`,
        "X-Era-Event-Type": delivery.event_type,
        "X-Era-Delivery-Id": delivery.id,
        "User-Agent": "ERA-Webhooks/1.0",
      },
      body: payloadString,
      // Timeout after 30 seconds
      signal: AbortSignal.timeout(30000),
    });

    const responseBody = await response.text();

    if (response.ok) {
      await outboxPool.query(
        `UPDATE webhook_deliveries SET status = 'delivered', delivered_at = NOW(), response_code = $2, response_body = $3 WHERE id = $1`,
        [deliveryId, response.status, responseBody]
      );
      logger.info({ deliveryId, status: response.status }, "webhook delivered successfully");
    } else {
      throw new Error(`HTTP ${response.status}: ${responseBody}`);
    }
  } catch (err) {
    const errorMessage = err instanceof Error ? err.message : String(err);
    await outboxPool.query(
      `UPDATE webhook_deliveries SET attempts = attempts + 1, last_error = $2, response_code = $3, status = CASE WHEN attempts + 1 >= 5 THEN 'dead' ELSE 'pending' END WHERE id = $1`,
      [deliveryId, errorMessage, (err as any)?.status ?? 0]
    );

    logger.warn({ deliveryId, error: errorMessage, attempt: delivery.attempts + 1 }, "webhook delivery failed");

    if (delivery.attempts + 1 < 5) {
      // Schedule retry with exponential backoff
      const delayMs = backoffMs(delivery.attempts + 1);
      const scheduledAt = new Date(Date.now() + delayMs).toISOString();
      await outboxPool.query(
        `UPDATE webhook_deliveries SET scheduled_at = $2 WHERE id = $1`,
        [deliveryId, scheduledAt]
      );
      // Re-queue
      await publishToKafka("webhook.deliver", { deliveryId });
    } else {
      logger.error({ deliveryId }, "webhook delivery dead after max attempts");
    }
  }
}

/* ------------------------------------------------------------------ */
/* Outbox Publishing with DLQ                                         */
/* ------------------------------------------------------------------ */

async function publishOutboxEntry(entryId: string): Promise<void> {
  const result = await outboxPool.query(
    `SELECT * FROM outbox
     WHERE id = $1
       AND (
         status IN ('pending','processing')
         OR (status = 'failed' AND attempts < 5)
       )`,
    [entryId]
  );

  const entry = result.rows[0];
  if (!entry) return;

  try {
    if (!kafkaProducer) throw new Error("Kafka producer is not connected");
    await kafkaProducer.send({
      topic: entry.topic,
      messages: [{ value: JSON.stringify(entry.payload) }],
    });
    await outboxPool.query(
      `UPDATE outbox SET status = 'published', published_at = NOW() WHERE id = $1`,
      [entryId]
    );
    logger.info({ entryId, topic: entry.topic }, "outbox entry published");
  } catch (err) {
    const errorMessage = err instanceof Error ? err.message : String(err);
    const newAttempts = entry.attempts + 1;

    if (newAttempts >= 5) {
      // Move to DLQ
      await outboxPool.query(
        `INSERT INTO outbox_dlq (id, original_outbox_id, topic, payload, attempts, last_error, created_at, moved_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,NOW())`,
        [crypto.randomUUID(), entryId, entry.topic, JSON.stringify(entry.payload), newAttempts, errorMessage, entry.created_at]
      );
      await outboxPool.query(
        `UPDATE outbox SET status = 'failed', attempts = $2, error = $3 WHERE id = $1`,
        [entryId, newAttempts, errorMessage]
      );
      logger.error({ entryId, topic: entry.topic, error: errorMessage }, "outbox entry moved to DLQ after max retries");
    } else {
      await outboxPool.query(
        `UPDATE outbox
         SET attempts = $2, error = $3, status = 'failed',
             next_attempt_at = NOW() + (POWER(2, $2) * INTERVAL '1 second')
         WHERE id = $1`,
        [entryId, newAttempts, errorMessage]
      );
      logger.warn({ entryId, topic: entry.topic, attempt: newAttempts, error: errorMessage }, "outbox publish failed, will retry");
    }
  }
}

/* ------------------------------------------------------------------ */
/* Scheduled Jobs                                                     */
/* ------------------------------------------------------------------ */

async function runOutboxPublisher(): Promise<void> {
  try {
    const client = await outboxPool.connect();
    let ids: string[] = [];
    try {
      await client.query("BEGIN");
      const result = await client.query(
        `SELECT id FROM outbox
         WHERE (
           status = 'pending'
           OR (status = 'failed' AND attempts < 5)
           OR (status = 'processing' AND
               (claimed_at IS NULL OR claimed_at < NOW() - INTERVAL '5 minutes'))
         )
           AND next_attempt_at <= NOW()
         ORDER BY created_at ASC
         FOR UPDATE SKIP LOCKED
         LIMIT 100`
      );
      ids = result.rows.map((row) => row.id);
      if (ids.length > 0) {
        await client.query(
          `UPDATE outbox
           SET status = 'processing', claimed_at = NOW(), claimed_by = 'era-worker'
           WHERE id = ANY($1::text[])`,
          [ids]
        );
      }
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally {
      client.release();
    }
    for (const id of ids) {
      await publishToKafka("outbox.publish", { entryId: id });
    }
  } catch (err) {
    logger.error({ err }, "outbox publisher job failed");
  }
}

async function runSettlementScheduler(): Promise<void> {
  try {
    const now = new Date().toISOString();
    const result = await outboxPool.query(
      `SELECT id FROM settlement_batches WHERE status = 'open' AND schedule_at <= $1 LIMIT 50`,
      [now]
    );
    for (const row of result.rows) {
      await publishToKafka("settlement.due", { batchId: row.id });
    }
  } catch (err) {
    logger.error({ err }, "settlement scheduler job failed");
  }
}

async function runWebhookDeliveryScheduler(): Promise<void> {
  try {
    const now = new Date().toISOString();
    const result = await outboxPool.query(
      `SELECT id FROM webhook_deliveries WHERE status = 'pending' AND scheduled_at <= $1 LIMIT 50`,
      [now]
    );
    for (const row of result.rows) {
      await publishToKafka("webhook.deliver", { deliveryId: row.id });
    }
  } catch (err) {
    logger.error({ err }, "webhook delivery scheduler job failed");
  }
}

async function runRetryScheduler(): Promise<void> {
  try {
    const keys = await redis.keys("era:retry:delay:*");
    const now = Date.now();
    for (const key of keys) {
      const scheduled = await redis.get(key);
      if (scheduled && parseInt(scheduled) <= now) {
        const transactionId = key.replace("era:retry:delay:", "");
        await redis.del(key);
        await publishToKafka("payment.retry", { transactionId });
      }
    }
  } catch (err) {
    logger.error({ err }, "retry scheduler job failed");
  }
}

/* ------------------------------------------------------------------ */
/* Publishers                                                         */
/* ------------------------------------------------------------------ */

async function publishToKafka(topic: string, message: unknown): Promise<void> {
  if (!kafkaProducer) throw new Error("Kafka producer is not connected");
  await kafkaProducer.send({
    topic,
    messages: [{ value: JSON.stringify(message) }],
  });
}

/* ------------------------------------------------------------------ */
/* Bootstrap                                                          */
/* ------------------------------------------------------------------ */

async function main() {
  const brokers = (process.env.KAFKA_BROKERS ?? "localhost:9092").split(",");

  outboxPool = createDatabasePool();
  webhookPool = outboxPool;
  redis = new Redis(redisUrl, { lazyConnect: true });
  await redis.connect();

  const kafka = new Kafka({ brokers, logLevel: logLevel.WARN, clientId: "era-worker" });
  const consumer: Consumer = kafka.consumer({ groupId: "era-worker-group" });
  kafkaProducer = kafka.producer();
  await kafkaProducer.connect();

  await consumer.connect();
  logger.info("worker connected to kafka");

  // Subscribe to engine event topics
  await consumer.subscribe({ topic: "payment.failed", fromBeginning: false });
  await consumer.subscribe({ topic: "payment.terminal", fromBeginning: false });
  await consumer.subscribe({ topic: "payment.refunded", fromBeginning: false });
  await consumer.subscribe({ topic: "payment.captured", fromBeginning: false });
  await consumer.subscribe({ topic: "settlement.due", fromBeginning: false });
  await consumer.subscribe({ topic: "reconciliation.due", fromBeginning: false });
  await consumer.subscribe({ topic: "webhook.deliver", fromBeginning: false });
  await consumer.subscribe({ topic: "outbox.publish", fromBeginning: false });
  await consumer.subscribe({ topic: "payment.retry", fromBeginning: false });

  await consumer.run({
    autoCommit: true,
    autoCommitThreshold: 10,
    eachMessage: async (payload: EachMessagePayload) => {
      const { topic, partition, message } = payload;
      const value = message.value ? message.value.toString() : "{}";
      const offset = message.offset?.toString() ?? "unknown";
      let parsed: any = {};
      try { parsed = JSON.parse(value); } catch { parsed = { raw: value }; }

      logger.info({ topic, partition, offset, messageId: message.key }, "received event");

      try {
        switch (topic) {
          case "payment.failed": {
            await handlePaymentFailed(parsed);
            break;
          }
          case "payment.terminal": {
            await handlePaymentTerminal(parsed);
            break;
          }
          case "payment.refunded": {
            await handlePaymentRefunded(parsed);
            break;
          }
          case "payment.captured": {
            await handlePaymentCaptured(parsed);
            break;
          }
          case "settlement.due": {
            await handleSettlementDue(parsed);
            break;
          }
          case "reconciliation.due": {
            await handleReconciliationDue(parsed);
            break;
          }
          case "webhook.deliver": {
            await handleWebhookDelivery(parsed);
            break;
          }
          case "outbox.publish": {
            await handleOutboxPublish(parsed);
            break;
          }
          case "payment.retry": {
            await handlePaymentRetry(parsed);
            break;
          }
          default:
            logger.warn({ topic }, "unhandled topic");
        }
      } catch (err) {
        logger.error({ err, topic, offset }, "message handler failed");
        throw err; // triggers Kafka retry / DLQ
      }
    },
  });

  // Scheduled jobs
  setInterval(runOutboxPublisher, 2000).unref();
  setInterval(runSettlementScheduler, 60000).unref(); // Every minute
  setInterval(runWebhookDeliveryScheduler, 5000).unref(); // Every 5 seconds
  setInterval(runRetryScheduler, 10000).unref(); // Every 10 seconds

  logger.info("worker running with Phase 3 features: settlement, reconciliation, webhook delivery, outbox DLQ");
}

/* ------------------------------------------------------------------ */
/* Entrypoint                                                         */
/* ------------------------------------------------------------------ */

main().catch((err) => {
  logger.fatal({ err }, "worker failed to start");
  process.exit(1);
});

process.on("SIGTERM", async () => {
  logger.info("shutting down worker");
  await kafkaProducer?.disconnect().catch(() => {});
  await redis.quit().catch(() => {});
  await outboxPool.end().catch(() => {});
  process.exit(0);
});
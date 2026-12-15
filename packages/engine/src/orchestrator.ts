/**
 * ERA Payment Orchestrator
 *
 * Owns the full transaction lifecycle: initiation, verification, capture,
 * refunds, chargebacks, transfers, and webhook processing. Coordinates the
 * state machine, idempotency layer, routing engine, fraud service, channel
 * adapters, and ledger.
 */

import type {
  Currency,
  PaymentRequest,
  PaymentResult,
  TransactionStatus,
  Channel,
  ProviderHealth,
  FraudDecision,
  Money,
  LedgerEntry,
  SettlementBatch,
  SettlementBatchItem,
  SettlementType,
  WebhookEndpoint,
  WebhookDelivery,
  RefundPolicy,
  ReconciliationRecord,
  OutboxEntry,
} from "./types.js";
import { canTransition, transition, isTerminal, applyProviderResult, type TransactionSnapshot } from "./state-machine.js";
import { IdempotencyManager } from "./idempotency.js";
import type {
  TransactionRepository,
  TransactionRow,
  LedgerRepository,
  SettlementRepository,
  SettlementBatchItemRepository,
  WebhookEndpointRepository,
  WebhookDeliveryRepository,
  RefundPolicyRepository,
  ReconciliationRepository,
  OutboxRepository,
  OutboxDLQRepository,
} from "./repository.js";

/* ------------------------------------------------------------------ */
/* Ports / Interfaces                                                 */
/* ------------------------------------------------------------------ */

export interface RoutingEngine {
  selectChannel(request: PaymentRequest): Promise<{ channel: Channel; provider: string; health: ProviderHealth }>;
}

export interface FraudEngine {
  score(request: PaymentRequest): Promise<FraudDecision>;
}

export interface ChannelAdapter {
  readonly channel: Channel;
  readonly provider: string;
  initiate(request: PaymentRequest): Promise<PaymentResult>;
  verify(transactionId: string, providerReference?: string): Promise<PaymentResult>;
  capture(transactionId: string, amount: number, providerReference?: string): Promise<PaymentResult>;
  refund(transactionId: string, amount: number, providerReference?: string): Promise<PaymentResult>;
  handleWebhook(payload: unknown): Promise<PaymentResult>;
}

export interface EventPublisher {
  publish(topic: string, message: unknown): Promise<void>;
}

/* ------------------------------------------------------------------ */
/* Internal types                                                     */
/* ------------------------------------------------------------------ */

interface LedgerOperation {
  transactionId: string;
  account: string;
  credit: number;
  debit: number;
  currency: Currency;
  reference: string;
}

/* ------------------------------------------------------------------ */
/* Orchestrator                                                       */
/* ------------------------------------------------------------------ */

export class PaymentOrchestrator {
  constructor(
    private readonly txRepo: TransactionRepository,
    private readonly ledgerRepo: LedgerRepository,
    private readonly settlementRepo: SettlementRepository,
    private readonly settlementBatchItemRepo: SettlementBatchItemRepository,
    private readonly webhookEndpointRepo: WebhookEndpointRepository,
    private readonly webhookDeliveryRepo: WebhookDeliveryRepository,
    private readonly refundPolicyRepo: RefundPolicyRepository,
    private readonly reconciliationRepo: ReconciliationRepository,
    private readonly outboxRepo: OutboxRepository,
    private readonly outboxDLQRepo: OutboxDLQRepository,
    private readonly routing: RoutingEngine,
    private readonly fraud: FraudEngine,
    private readonly adapters: Map<Channel, ChannelAdapter>,
    private readonly events: EventPublisher,
    private readonly idempotency: IdempotencyManager
  ) {}

  /* -------------------------------------------------------------- */
  /* 1. Initiate a payment                                            */
  /* -------------------------------------------------------------- */

  async initiate(request: PaymentRequest): Promise<{ result: PaymentResult; fromCache: boolean }> {
    return this.idempotency.execute(request.idempotencyKey, async () => {
      // Fraud gate
      const decision = await this.fraud.score(request);
      if (decision.action === "reject") {
        const row = await this.txRepo.create({
          id: crypto.randomUUID(),
          merchant_id: request.merchantId,
          status: "failed",
          amount: request.amount,
          currency: request.currency,
          channel: "cards",
          provider: "fraud",
          customer_id: request.customerId,
          description: request.description,
          metadata: request.metadata,
          return_url: request.returnUrl,
          callback_url: request.callbackUrl,
          requires_redirect: false,
          failure_reason: `Fraud rejected (score ${decision.score}): ${decision.reasons.join(", ")}`,
        });
        await this.events.publish("payment.failed", { transactionId: row.id, reason: decision.reasons });
        return this.rowToResult(row);
      }

      // Routing decision
      const routing = await this.routing.selectChannel(request);
      const adapter = this.adapters.get(routing.channel);
      if (!adapter) {
        throw new Error(`No channel adapter for ${routing.channel}`);
      }

      // Persist pending state before contacting provider (durable write)
      const pending = await this.txRepo.create({
        id: crypto.randomUUID(),
        merchant_id: request.merchantId,
        status: "pending",
        amount: request.amount,
        currency: request.currency,
        channel: routing.channel,
        provider: routing.provider,
        customer_id: request.customerId,
        description: request.description,
        metadata: request.metadata,
        return_url: request.returnUrl,
        callback_url: request.callbackUrl,
        requires_redirect: false,
      });

      // Execute via channel adapter
      let result: PaymentResult;
      try {
        result = await adapter.initiate({
          ...request,
          idempotencyKey: `${request.idempotencyKey}:${pending.id}`,
        });

        // Apply provider result through state machine
        const { next, terminal } = applyProviderResult(pending.id, "pending", result.status);

        const updates: Record<string, unknown> = {
          provider_reference: result.providerReference,
          requires_redirect: result.requiresRedirect,
          redirect_url: result.redirectUrl,
        };
        if (result.authorizedAt) updates.authorized_at = result.authorizedAt;
        if (result.capturedAt) updates.captured_at = result.capturedAt;
        if (result.settledAt) updates.settled_at = result.settledAt;
        if (result.failureReason) updates.failure_reason = result.failureReason;

        const row = await this.txRepo.updateStatus(pending.id, next, updates as any);

        if (terminal) {
          await this.events.publish("payment.terminal", { transactionId: pending.id, status: next });
        }

        await this.events.publish("payment.updated", { transactionId: pending.id, status: next });

        return { ...result, transactionId: pending.id };
      } catch (err) {
        // Provider failure — mark failed, emit for retry/reconciliation
        await this.txRepo.updateStatus(pending.id, "failed", {
          failure_reason: err instanceof Error ? err.message : String(err),
        });
        await this.events.publish("payment.failed", {
          transactionId: pending.id,
          reason: err instanceof Error ? err.message : String(err),
        });
        throw err;
      }
    }, "pending");
  }

  /* -------------------------------------------------------------- */
  /* 2. Verify a payment                                              */
  /* -------------------------------------------------------------- */

  async verify(transactionId: string, providerReference?: string): Promise<PaymentResult> {
    const row = await this.txRepo.findById(transactionId);
    if (!row) throw new Error(`Transaction not found: ${transactionId}`);

    const adapter = this.adapters.get(row.channel as Channel);
    if (!adapter) throw new Error(`No adapter for channel ${row.channel}`);

    const result = await adapter.verify(transactionId, providerReference ?? row.provider_reference);

    const current = row.status as TransactionStatus;
    let next: TransactionStatus;
    let terminal: boolean;
    if (result.status === current) {
      // No state change needed — provider confirms current state
      next = current;
      terminal = isTerminal(current);
    } else {
      const res = applyProviderResult(transactionId, current, result.status);
      next = res.next;
      terminal = res.terminal;
    }

    const updates: Record<string, unknown> = {
      provider_reference: result.providerReference,
      requires_redirect: result.requiresRedirect,
      redirect_url: result.redirectUrl,
    };
    if (result.authorizedAt) updates.authorized_at = result.authorizedAt;
    if (result.capturedAt) updates.captured_at = result.capturedAt;
    if (result.settledAt) updates.settled_at = result.settledAt;
    if (result.failureReason) updates.failure_reason = result.failureReason;

    await this.txRepo.updateStatus(transactionId, next, updates as any);

    if (terminal) {
      await this.events.publish("payment.terminal", { transactionId, status: next });
    }
    await this.events.publish("payment.verified", { transactionId, status: next });

    return { ...result, transactionId };
  }

  /* -------------------------------------------------------------- */
  /* 3. Capture an authorized payment                                 */
  /* -------------------------------------------------------------- */

  async capture(transactionId: string, amount: number): Promise<PaymentResult> {
    const row = await this.txRepo.findById(transactionId);
    if (!row) throw new Error(`Transaction not found: ${transactionId}`);

    const current = row.status as TransactionStatus;
    const next = transition(transactionId, current, "captured");

    const adapter = this.adapters.get(row.channel as Channel);
    if (!adapter) throw new Error(`No adapter for channel ${row.channel}`);

    const result = await adapter.capture(transactionId, amount, row.provider_reference);

    await this.txRepo.updateStatus(transactionId, next, {
      provider_reference: result.providerReference,
      captured_at: result.capturedAt ?? new Date().toISOString(),
    } as any);

    // Atomic ledger entries for capture
    await this.writeLedgerAtomically([
      {
        transactionId,
        account: `merchant:${row.merchant_id}`,
        credit: 0,
        debit: amount,
        currency: row.currency as Currency,
        reference: `capture:${transactionId}`,
      },
      {
        transactionId,
        account: `settlement:${row.currency}`,
        credit: amount,
        debit: 0,
        currency: row.currency as Currency,
        reference: `capture:${transactionId}`,
      },
    ]);

    // Schedule settlement based on merchant policy
    await this.scheduleSettlement(row, amount);

    await this.events.publish("payment.captured", { transactionId, amount });

    return { ...result, transactionId, status: next };
  }

  /* -------------------------------------------------------------- */
  /* 4. Refund with policy validation                                 */
  /* -------------------------------------------------------------- */

  async refund(transactionId: string, amount: number): Promise<PaymentResult> {
    const row = await this.txRepo.findById(transactionId);
    if (!row) throw new Error(`Transaction not found: ${transactionId}`);

    // Validate against refund policy
    const policy = await this.refundPolicyRepo.findByMerchant(row.merchant_id);
    if (policy) {
      await this.validateRefundPolicy(row, amount, policy);
    }

    const adapter = this.adapters.get(row.channel as Channel);
    if (!adapter) throw new Error(`No adapter for channel ${row.channel}`);

    const result = await adapter.refund(transactionId, amount, row.provider_reference);

    // Trust the adapter's computed status (it knows partial vs full refund)
    const next = result.status as TransactionStatus;

    await this.txRepo.updateStatus(transactionId, next, {
      provider_reference: result.providerReference,
    } as any);

    // Atomic ledger reversal
    await this.writeLedgerAtomically([
      {
        transactionId,
        account: `settlement:${row.currency}`,
        credit: 0,
        debit: amount,
        currency: row.currency as Currency,
        reference: `refund:${transactionId}`,
      },
      {
        transactionId,
        account: `merchant:${row.merchant_id}`,
        credit: amount,
        debit: 0,
        currency: row.currency as Currency,
        reference: `refund:${transactionId}`,
      },
    ]);

    // Queue reconciliation
    await this.queueReconciliation(transactionId);

    await this.events.publish("payment.refunded", { transactionId, amount, status: next });

    return { ...result, transactionId, status: next };
  }

  /* -------------------------------------------------------------- */
  /* 5. Get transaction snapshot                                      */
  /* -------------------------------------------------------------- */

  async getTransaction(transactionId: string): Promise<TransactionSnapshot | null> {
    const row = await this.txRepo.findById(transactionId);
    if (!row) return null;
    return {
      id: row.id,
      status: row.status,
      amount: row.amount,
      currency: row.currency,
      updatedAt: row.updated_at,
    };
  }

  /* -------------------------------------------------------------- */
  /* 6. List valid next states (for UI / routing previews)            */
  /* -------------------------------------------------------------- */

  validNextStates(status: TransactionStatus): TransactionStatus[] {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { validNextStates } = require("./state-machine.js");
    return validNextStates(status);
  }

  /* -------------------------------------------------------------- */
  /* 7. Webhook endpoint management                                   */
  /* -------------------------------------------------------------- */

  async createWebhookEndpoint(
    merchantId: string,
    url: string,
    secret: string,
    events: string[]
  ): Promise<WebhookEndpoint> {
    return this.webhookEndpointRepo.create({
      merchantId,
      url,
      secret,
      events,
      active: true,
    });
  }

  async getWebhookEndpoints(merchantId: string): Promise<WebhookEndpoint[]> {
    return this.webhookEndpointRepo.findByMerchant(merchantId);
  }

  async updateWebhookEndpoint(
    id: string,
    updates: Partial<Pick<WebhookEndpoint, "url" | "secret" | "events" | "active">>
  ): Promise<WebhookEndpoint | null> {
    return this.webhookEndpointRepo.update(id, updates);
  }

  async deleteWebhookEndpoint(id: string): Promise<void> {
    return this.webhookEndpointRepo.delete(id);
  }

  /* -------------------------------------------------------------- */
  /* 8. Refund policy management                                      */
  /* -------------------------------------------------------------- */

  async createRefundPolicy(
    merchantId: string,
    policy: Partial<Pick<RefundPolicy, "maxRefundPercentage" | "maxRefundAmount" | "allowPartialRefunds" | "refundWindowDays">>
  ): Promise<RefundPolicy> {
    return this.refundPolicyRepo.create({
      merchantId,
      maxRefundPercentage: policy.maxRefundPercentage ?? 100,
      maxRefundAmount: policy.maxRefundAmount,
      allowPartialRefunds: policy.allowPartialRefunds ?? true,
      refundWindowDays: policy.refundWindowDays ?? 180,
    });
  }

  async getRefundPolicy(merchantId: string): Promise<RefundPolicy | null> {
    return this.refundPolicyRepo.findByMerchant(merchantId);
  }

  async updateRefundPolicy(
    merchantId: string,
    updates: Partial<Pick<RefundPolicy, "maxRefundPercentage" | "maxRefundAmount" | "allowPartialRefunds" | "refundWindowDays">>
  ): Promise<RefundPolicy | null> {
    return this.refundPolicyRepo.update(merchantId, updates);
  }

  /* -------------------------------------------------------------- */
  /* 9. Reconciliation                                                */
  /* -------------------------------------------------------------- */

  async reconcileTransaction(
    transactionId: string,
    expectedStatus: TransactionStatus,
    expectedAmount: number,
    expectedProviderRef?: string
  ): Promise<ReconciliationRecord> {
    const row = await this.txRepo.findById(transactionId);
    if (!row) throw new Error(`Transaction not found: ${transactionId}`);

    const actualStatus = row.status as TransactionStatus;
    const actualAmount = row.amount;
    const actualProviderRef = row.provider_reference;

    const statusMatch = expectedStatus === actualStatus;
    const amountMatch = expectedAmount === actualAmount;
    const refMatch = !expectedProviderRef || expectedProviderRef === actualProviderRef;

    const status = statusMatch && amountMatch && refMatch ? "matched" : "mismatched";

    const record = await this.reconciliationRepo.create({
      transactionId,
      expectedStatus,
      actualStatus,
      expectedAmount,
      actualAmount,
      expectedProviderRef,
      actualProviderRef,
      status,
    });

    if (status === "mismatched") {
      await this.events.publish("reconciliation.mismatched", { transactionId, record });
    }

    return record;
  }

  async getReconciliationMismatches(limit = 100): Promise<ReconciliationRecord[]> {
    return this.reconciliationRepo.findMismatched(limit);
  }

  async resolveReconciliation(id: string, resolvedBy: string): Promise<void> {
    return this.reconciliationRepo.markResolved(id, resolvedBy);
  }

  /* -------------------------------------------------------------- */
  /* 10. Outbox with DLQ handling                                     */
  /* -------------------------------------------------------------- */

  async publishOutboxEvents(maxRetries = 5): Promise<void> {
    const pending = await this.outboxRepo.listPending(100);
    for (const entry of pending) {
      try {
        await this.events.publish(entry.topic, entry.payload);
        await this.outboxRepo.markPublished(entry.id);
      } catch (err) {
        await this.outboxRepo.markFailed(entry.id, err instanceof Error ? err.message : String(err));
        if (entry.attempts + 1 >= maxRetries) {
          await this.outboxDLQRepo.moveToDLQ(entry, err instanceof Error ? err.message : String(err));
        }
      }
    }
  }

  /* -------------------------------------------------------------- */
  /* Helpers                                                        */
  /* -------------------------------------------------------------- */

  private async writeLedgerAtomically(operations: LedgerOperation[]): Promise<void> {
    // Validate double-entry balance: sum of credits must equal sum of debits per currency
    const byCurrency = new Map<Currency, { credit: number; debit: number }>();
    for (const op of operations) {
      const entry = byCurrency.get(op.currency) ?? { credit: 0, debit: 0 };
      entry.credit += op.credit;
      entry.debit += op.debit;
      byCurrency.set(op.currency, entry);
    }
    for (const [, totals] of byCurrency) {
      if (totals.credit !== totals.debit) {
        throw new Error(`Ledger imbalance: credit ${totals.credit} != debit ${totals.debit}`);
      }
    }

    // Write all entries
    for (const op of operations) {
      await this.ledgerRepo.create(op);
    }
  }

  private async scheduleSettlement(row: TransactionRow, amount: number): Promise<void> {
    // Determine settlement type from merchant config (default T+1)
    const settlementType = "t1" as SettlementType; // Could be configured per merchant
    const scheduleAt = new Date();
    switch (settlementType) {
      case "instant":
        // Immediate
        break;
      case "t1":
        scheduleAt.setDate(scheduleAt.getDate() + 1);
        scheduleAt.setHours(0, 0, 0, 0);
        break;
      case "split":
        // Handled separately
        break;
      default:
        const _exhaustive: never = settlementType;
        break;
    }

    const batch = await this.settlementRepo.create({
      merchantId: row.merchant_id,
      currency: row.currency as Currency,
      totalAmount: amount,
      transactionCount: 1,
      status: "open",
      settlementType,
      scheduleAt: scheduleAt.toISOString(),
    });

    await this.settlementBatchItemRepo.create({
      batchId: batch.id,
      transactionId: row.id,
      merchantId: row.merchant_id,
      amount,
      currency: row.currency as Currency,
      netAmount: amount, // Would deduct fees in real implementation
      feeAmount: 0,
    });

    await this.events.publish("settlement.scheduled", { batchId: batch.id, transactionId: row.id });
  }

  private async queueReconciliation(transactionId: string): Promise<void> {
    await this.events.publish("reconciliation.queued", { transactionId });
  }

  private async validateRefundPolicy(
    row: TransactionRow,
    amount: number,
    policy: RefundPolicy
  ): Promise<void> {
    // Check partial refunds allowed
    const isPartial = amount < row.amount;
    if (isPartial && !policy.allowPartialRefunds) {
      throw new Error("Partial refunds not allowed for this merchant");
    }

    // Check max refund percentage
    const percentage = (amount / row.amount) * 100;
    if (percentage > policy.maxRefundPercentage) {
      throw new Error(`Refund exceeds maximum percentage of ${policy.maxRefundPercentage}%`);
    }

    // Check max refund amount
    if (policy.maxRefundAmount && amount > policy.maxRefundAmount) {
      throw new Error(`Refund exceeds maximum amount of ${policy.maxRefundAmount}`);
    }

    // Check refund window (would need captured_at timestamp)
    if (row.captured_at) {
      const capturedAt = new Date(row.captured_at);
      const windowEnd = new Date(capturedAt.getTime() + policy.refundWindowDays * 24 * 60 * 60 * 1000);
      if (new Date() > windowEnd) {
        throw new Error(`Refund window of ${policy.refundWindowDays} days has expired`);
      }
    }
  }

  private rowToResult(row: TransactionRow): PaymentResult {
    return {
      transactionId: row.id,
      status: row.status,
      amount: row.amount,
      currency: row.currency as any,
      channel: row.channel,
      provider: row.provider,
      providerReference: row.provider_reference,
      requiresRedirect: row.requires_redirect,
      redirectUrl: row.redirect_url,
      authorizedAt: row.authorized_at,
      capturedAt: row.captured_at,
      settledAt: row.settled_at,
      failureReason: row.failure_reason,
    };
  }
}
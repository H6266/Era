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
  Transfer,
  TransferRequest,
  TransferResult,
  Chargeback,
  ChargebackRequest,
  ChargebackResult,
} from "./types.js";
import { canTransition, transition, isTerminal, applyProviderResult, type TransactionSnapshot } from "./state-machine.js";
import { createProviderReconciliationRecord } from "./reconciliation.js";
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
  TransferRepository,
  ChargebackRepository,
} from "./repository.js";
import crypto from "node:crypto";
import { validateChargebackRequest } from "./chargeback-risk.js";
import { FinancialUnitOfWork } from "./financial-unit-of-work.js";

/* ------------------------------------------------------------------ */
/* Ports / Interfaces                                                 */
/* ------------------------------------------------------------------ */

export interface RoutingEngine {
  selectChannel(request: PaymentRequest): Promise<{
    channel: Channel;
    provider: string;
    health: ProviderHealth;
    adapter?: ChannelAdapter;
  }>;
  recordResult?(
    channel: Channel,
    provider: string,
    succeeded: boolean,
    latencyMs: number
  ): void | Promise<void>;
  getProviderHealth?(): ProviderHealth[];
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

export class RefundStateError extends Error {
  constructor(status: TransactionStatus) {
    super(`Refund is invalid from transaction status ${status}`);
    this.name = "RefundStateError";
  }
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
    private readonly transferRepo: TransferRepository,
    private readonly chargebackRepo: ChargebackRepository,
    private readonly routing: RoutingEngine,
    private readonly fraud: FraudEngine,
    private readonly adapters: Map<Channel, ChannelAdapter> | readonly ChannelAdapter[],
    private readonly events: EventPublisher,
    private readonly idempotency: IdempotencyManager,
    private readonly financialUow?: FinancialUnitOfWork
  ) {}

  private getAdapter(channel: Channel, provider?: string): ChannelAdapter | undefined {
    if (this.adapters instanceof Map) {
      if (provider) {
        const matchingAdapter = Array.from(this.adapters.values()).find(
          (adapter) => adapter.channel === channel && adapter.provider === provider
        );
        if (matchingAdapter) return matchingAdapter;
      }
      return this.adapters.get(channel);
    }

    return this.adapters.find((adapter) =>
      adapter.channel === channel && (!provider || adapter.provider === provider)
    );
  }

  private async callProvider(
    adapter: ChannelAdapter,
    operation: () => Promise<PaymentResult>
  ): Promise<PaymentResult> {
    const startedAt = Date.now();
    try {
      const result = await operation();
      await this.routing.recordResult?.(
        adapter.channel,
        adapter.provider,
        true,
        Date.now() - startedAt
      );
      return result;
    } catch (error) {
      await this.routing.recordResult?.(
        adapter.channel,
        adapter.provider,
        false,
        Date.now() - startedAt
      );
      throw error;
    }
  }

  /* -------------------------------------------------------------- */
  /* 1. Initiate a payment                                            */
  /* -------------------------------------------------------------- */

  async initiate(request: PaymentRequest): Promise<{ result: PaymentResult; fromCache: boolean }> {
    return this.idempotency.execute(`${request.merchantId}:payment:${request.idempotencyKey}`, async () => {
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
      const adapter = routing.adapter ?? this.getAdapter(routing.channel, routing.provider);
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
        result = await this.callProvider(adapter, () => adapter.initiate({
          ...request,
          idempotencyKey: `${request.idempotencyKey}:${pending.id}`,
        }));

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
    }, "pending", request, {
      merchantId: request.merchantId,
      operation: "payment.initiate",
      legacyKey: request.idempotencyKey,
    });
  }

  /* -------------------------------------------------------------- */
  /* 2. Verify a payment                                              */
  /* -------------------------------------------------------------- */

  async verify(transactionId: string, providerReference?: string): Promise<PaymentResult> {
    const row = await this.txRepo.findById(transactionId);
    if (!row) throw new Error(`Transaction not found: ${transactionId}`);

    const adapter = this.getAdapter(row.channel as Channel, row.provider);
    if (!adapter) throw new Error(`No adapter for channel ${row.channel}`);

    const result = await this.callProvider(
      adapter,
      () => adapter.verify(transactionId, providerReference ?? row.provider_reference)
    );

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

    const adapter = this.getAdapter(row.channel as Channel, row.provider);
    if (!adapter) throw new Error(`No adapter for channel ${row.channel}`);

    const result = await this.callProvider(
      adapter,
      () => adapter.capture(transactionId, amount, row.provider_reference)
    );

    if (this.financialUow) {
      const scheduleAt = new Date();
      scheduleAt.setDate(scheduleAt.getDate() + 1);
      scheduleAt.setHours(0, 0, 0, 0);
      await this.financialUow.finalizeCapture({
        transactionId,
        merchantId: row.merchant_id,
        amount,
        currency: row.currency as Currency,
        providerReference: result.providerReference,
        scheduleAt: scheduleAt.toISOString(),
      });
    } else {
      await this.txRepo.updateStatus(transactionId, next, {
        provider_reference: result.providerReference,
        captured_at: result.capturedAt ?? new Date().toISOString(),
      } as any);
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
      await this.scheduleSettlement(row, amount);
    }

    await this.events.publish("payment.captured", { transactionId, amount });

    return { ...result, transactionId, status: next };
  }

  /* -------------------------------------------------------------- */
  /* 4. Refund with policy validation                                 */
  /* -------------------------------------------------------------- */

  async refund(
    transactionId: string,
    amount: number,
    reservation?: { id: string; idempotencyKeyHash: string }
  ): Promise<PaymentResult> {
    const row = await this.txRepo.findById(transactionId);
    if (!row) throw new Error(`Transaction not found: ${transactionId}`);
    if (!["captured", "settled", "partially_refunded"].includes(row.status)) {
      throw new RefundStateError(row.status);
    }

    // Validate against refund policy
    const policy = await this.refundPolicyRepo.findByMerchant(row.merchant_id);
    if (policy) {
      await this.validateRefundPolicy(row, amount, policy);
    }

    const adapter = this.getAdapter(row.channel as Channel, row.provider);
    if (!adapter) throw new Error(`No adapter for channel ${row.channel}`);

    const result = await this.callProvider(
      adapter,
      () => adapter.refund(transactionId, amount, row.provider_reference)
    );

    // Trust the adapter's computed status (it knows partial vs full refund)
    const next = result.status as TransactionStatus;

    if (this.financialUow) {
      const idempotencyKeyHash = crypto.createHash("sha256")
        .update(`${transactionId}:${amount}:${row.currency}`)
        .digest("hex");
      await this.financialUow.finalizeRefund({
        transactionId,
        merchantId: row.merchant_id,
        amount,
        currency: row.currency as Currency,
        providerReference: result.providerReference,
        idempotencyKeyHash,
        reservation,
      });
    } else {
      await this.txRepo.updateStatus(transactionId, next, {
        provider_reference: result.providerReference,
      } as any);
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
    }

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
      merchantId: row.merchant_id,
      status: row.status,
      amount: row.amount,
      currency: row.currency,
      updatedAt: row.updated_at,
    };
  }

  /* -------------------------------------------------------------- */
  /* 5b. Settlement batch lookup                                    */
  /* -------------------------------------------------------------- */

  async getSettlement(settlementId: string): Promise<SettlementBatch | null> {
    return this.settlementRepo.findById(settlementId);
  }

  async listSettlements(merchantId: string, limit = 50): Promise<SettlementBatch[]> {
    return this.settlementRepo.findByMerchant(merchantId, limit);
  }

  /* -------------------------------------------------------------- */
  /* 5c. Outbox DLQ listing                                         */
  /* -------------------------------------------------------------- */

  async listOutboxDLQ(limit = 100): Promise<OutboxEntry[]> {
    return this.outboxDLQRepo.list(limit);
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

  async getWebhookDeliveries(endpointId: string, limit = 100): Promise<WebhookDelivery[]> {
    return this.webhookDeliveryRepo.findByEndpoint(endpointId, limit);
  }

  async getWebhookDelivery(deliveryId: string): Promise<WebhookDelivery | null> {
    return this.webhookDeliveryRepo.findById(deliveryId);
  }

  async replayWebhookDelivery(deliveryId: string): Promise<WebhookDelivery | null> {
    return this.webhookDeliveryRepo.replay(deliveryId);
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
      evidenceSource: "merchant_asserted",
      evidenceReference: expectedProviderRef ?? null,
      evidenceIngestedAt: new Date().toISOString(),
      currency: row.currency,
      actualCurrency: row.currency,
      reconciliationType: "merchant_asserted",
    });

    if (status === "mismatched") {
      await this.events.publish("reconciliation.mismatched", { transactionId, record });
    }

    return record;
  }

  async reconcileWithProvider(transactionId: string): Promise<ReconciliationRecord> {
    const row = await this.txRepo.findById(transactionId);
    if (!row) throw new Error(`Transaction not found: ${transactionId}`);
    const adapter = row.provider_reference
      ? this.getAdapter(row.channel, row.provider)
      : undefined;
    if (!row.provider_reference || !adapter || adapter.provider.startsWith("default_")) {
      return this.reconciliationRepo.create({
        transactionId,
        expectedStatus: row.status,
        actualStatus: null,
        expectedAmount: Number.isSafeInteger(row.amount) ? row.amount : null,
        actualAmount: null,
        expectedProviderRef: row.provider_reference ?? null,
        actualProviderRef: null,
        status: "pending_evidence",
        resolvedBy: null,
        resolvedAt: null,
        evidenceSource: null,
        evidenceReference: null,
        evidenceIngestedAt: null,
        currency: row.currency,
        actualCurrency: null,
        reconciliationType: "provider_status",
      });
    }

    const evidence = await this.callProvider(
      adapter,
      () => adapter.verify(transactionId, row.provider_reference)
    );
    const record = await this.reconciliationRepo.create(
      createProviderReconciliationRecord(
        row,
        evidence,
        adapter.provider === "era_sandbox_card"
          ? `sandbox:${adapter.provider}`
          : `provider:${adapter.provider}`,
        new Date().toISOString()
      )
    );

    if (record.status === "mismatched") {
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
    await this.ledgerRepo.createBatch(operations);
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

  /* -------------------------------------------------------------- */
  /* 11. Transfers (P2P, merchant payouts)                          */
  /* -------------------------------------------------------------- */

  async createTransfer(request: TransferRequest): Promise<{ result: TransferResult; fromCache: boolean }> {
    return this.idempotency.execute(`${request.merchantId}:transfer:${request.idempotencyKey}`, async () => {
      // Check for existing transfer with same idempotency key
      const existing = await this.transferRepo.findByIdempotencyKey(request.idempotencyKey);
      if (existing) {
        return this.transferToResult(existing);
      }

      // Create transfer record
      const transfer = await this.transferRepo.create({
        merchantId: request.merchantId,
        sourceAccount: request.sourceAccount,
        destinationAccount: request.destinationAccount,
        amount: request.amount,
        currency: request.currency,
        status: "pending",
        description: request.description,
        metadata: request.metadata,
        idempotencyKey: request.idempotencyKey,
      });

      if (this.financialUow) {
        await this.financialUow.finalizeTransfer({
          transferId: transfer.id,
          merchantId: request.merchantId,
          sourceAccount: request.sourceAccount,
          destinationAccount: request.destinationAccount,
          amount: request.amount,
          currency: request.currency,
        });
        const completed = await this.transferRepo.findById(transfer.id);
        if (!completed) throw new Error("Transfer finalization failed");
        await this.events.publish("transfer.completed", { transferId: transfer.id, amount: request.amount });
        return this.transferToResult(completed);
      }

      const authorized = await this.transferRepo.updateStatus(transfer.id, "authorized", {
        provider: "era_ledger",
        providerReference: `xfer_${transfer.id.slice(0, 8)}`,
      });
      const completed = await this.transferRepo.updateStatus(authorized!.id, "completed", {
        provider: "era_ledger",
        providerReference: authorized!.providerReference,
      });
      await this.writeLedgerAtomically([
        {
          transactionId: transfer.id,
          account: authorized!.sourceAccount,
          credit: 0,
          debit: request.amount,
          currency: request.currency,
          reference: `transfer:${transfer.id}`,
        },
        {
          transactionId: transfer.id,
          account: authorized!.destinationAccount,
          credit: request.amount,
          debit: 0,
          currency: request.currency,
          reference: `transfer:${transfer.id}`,
        },
      ]);
      await this.events.publish("transfer.completed", { transferId: transfer.id, amount: request.amount });
      return this.transferToResult(completed!);
    }, "pending", request, {
      merchantId: request.merchantId,
      operation: "transfer.create",
      legacyKey: request.idempotencyKey,
    });
  }

  async verifyTransfer(transferId: string): Promise<TransferResult> {
    const transfer = await this.transferRepo.findById(transferId);
    if (!transfer) throw new Error(`Transfer not found: ${transferId}`);

    return this.transferToResult(transfer);
  }

  async getTransfer(transferId: string): Promise<Transfer | null> {
    return this.transferRepo.findById(transferId);
  }

  private transferToResult(transfer: Transfer): TransferResult {
    return {
      transferId: transfer.id,
      status: transfer.status,
      amount: transfer.amount,
      currency: transfer.currency,
      provider: transfer.provider,
      providerReference: transfer.providerReference,
      failureReason: transfer.failureReason,
    };
  }

  /* -------------------------------------------------------------- */
  /* 12. Chargebacks (dispute handling)                             */
  /* -------------------------------------------------------------- */

  async createChargeback(request: ChargebackRequest): Promise<ChargebackResult> {
    const txn = await this.txRepo.findById(request.transactionId);
    if (!txn) throw new Error(`Transaction not found: ${request.transactionId}`);
    const [ledgerEntries, existingChargeback] = await Promise.all([
      this.ledgerRepo.findByTransaction(request.transactionId),
      this.chargebackRepo.findByTransaction(request.transactionId),
    ]);
    validateChargebackRequest(request, txn, ledgerEntries, existingChargeback);

    const chargeback = await this.chargebackRepo.create({
      transactionId: request.transactionId,
      merchantId: request.merchantId,
      amount: request.amount,
      currency: request.currency,
      reason: request.reason,
      status: "pending",
      evidence: request.evidence,
    });

    // Update transaction status to chargebacked
    await this.txRepo.updateStatus(request.transactionId, "chargebacked", {
      failure_reason: `Chargeback: ${request.reason}`,
    } as any);

    // Ledger reversal for chargeback
    await this.writeLedgerAtomically([
      {
        transactionId: request.transactionId,
        account: `merchant:${request.merchantId}`,
        credit: 0,
        debit: request.amount,
        currency: request.currency,
        reference: `chargeback:${chargeback.id}`,
      },
      {
        transactionId: request.transactionId,
        account: `chargeback:${request.currency}`,
        credit: request.amount,
        debit: 0,
        currency: request.currency,
        reference: `chargeback:${chargeback.id}`,
      },
    ]);

    await this.events.publish("chargeback.created", { chargebackId: chargeback.id, transactionId: request.transactionId });

    return this.chargebackToResult(chargeback);
  }

  async getChargeback(chargebackId: string): Promise<Chargeback | null> {
    return this.chargebackRepo.findById(chargebackId);
  }

  async contestChargeback(chargebackId: string, evidence: Record<string, unknown>): Promise<ChargebackResult> {
    const chargeback = await this.chargebackRepo.findById(chargebackId);
    if (!chargeback) throw new Error(`Chargeback not found: ${chargebackId}`);
    if (chargeback.status !== "pending") throw new Error(`Chargeback not in contestable state: ${chargeback.status}`);

    const updated = await this.chargebackRepo.updateStatus(chargebackId, "contested", {
      evidence,
      evidenceSubmittedAt: new Date().toISOString(),
    });

    await this.events.publish("chargeback.contested", { chargebackId });

    return this.chargebackToResult(updated!);
  }

  async acceptChargeback(chargebackId: string): Promise<ChargebackResult> {
    const chargeback = await this.chargebackRepo.findById(chargebackId);
    if (!chargeback) throw new Error(`Chargeback not found: ${chargebackId}`);
    if (chargeback.status !== "pending") throw new Error(`Chargeback not in acceptable state: ${chargeback.status}`);

    const updated = await this.chargebackRepo.updateStatus(chargebackId, "accepted", {
      resolvedAt: new Date().toISOString(),
    });

    await this.events.publish("chargeback.accepted", { chargebackId });

    return this.chargebackToResult(updated!);
  }

  async resolveChargeback(chargebackId: string, won: boolean): Promise<ChargebackResult> {
    const chargeback = await this.chargebackRepo.findById(chargebackId);
    if (!chargeback) throw new Error(`Chargeback not found: ${chargebackId}`);
    if (!["contested", "accepted"].includes(chargeback.status)) throw new Error(`Chargeback not in resolvable state: ${chargeback.status}`);

    const status = won ? "won" : "lost";
    const updated = await this.chargebackRepo.updateStatus(chargebackId, status, {
      resolvedAt: new Date().toISOString(),
    });

    // If merchant won, reverse the chargeback ledger entries
    if (won) {
      await this.writeLedgerAtomically([
        {
          transactionId: chargeback.transactionId,
          account: `chargeback:${chargeback.currency}`,
          credit: 0,
          debit: chargeback.amount,
          currency: chargeback.currency,
          reference: `chargeback_reversal:${chargebackId}`,
        },
        {
          transactionId: chargeback.transactionId,
          account: `merchant:${chargeback.merchantId}`,
          credit: chargeback.amount,
          debit: 0,
          currency: chargeback.currency,
          reference: `chargeback_reversal:${chargebackId}`,
        },
      ]);

      // Restore transaction status
      await this.txRepo.updateStatus(chargeback.transactionId, "settled");
    }

    await this.events.publish("chargeback.resolved", { chargebackId, won });

    return this.chargebackToResult(updated!);
  }

  private chargebackToResult(chargeback: Chargeback): ChargebackResult {
    return {
      chargebackId: chargeback.id,
      status: chargeback.status,
      amount: chargeback.amount,
      currency: chargeback.currency,
      provider: chargeback.provider,
      providerReference: chargeback.providerReference,
    };
  }
}
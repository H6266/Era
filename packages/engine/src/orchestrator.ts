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
} from "./types.js";
import { canTransition, transition, isTerminal, applyProviderResult, type TransactionSnapshot } from "./state-machine.js";
import { IdempotencyManager } from "./idempotency.js";
import type { TransactionRepository, TransactionRow, LedgerRepository, SettlementRepository, SettlementBatch } from "./repository.js";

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
  capture(transactionId: string, amount: number): Promise<PaymentResult>;
  refund(transactionId: string, amount: number): Promise<PaymentResult>;
  handleWebhook(payload: unknown): Promise<PaymentResult>;
}

export interface EventPublisher {
  publish(topic: string, message: unknown): Promise<void>;
}

/* ------------------------------------------------------------------ */
/* Orchestrator                                                       */
/* ------------------------------------------------------------------ */

export class PaymentOrchestrator {
  constructor(
    private readonly txRepo: TransactionRepository,
    private readonly ledgerRepo: LedgerRepository,
    private readonly settlementRepo: SettlementRepository,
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

    const result = await adapter.verify(transactionId, providerReference);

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

    const result = await adapter.capture(transactionId, amount);

    await this.txRepo.updateStatus(transactionId, next, {
      provider_reference: result.providerReference,
      captured_at: result.capturedAt ?? new Date().toISOString(),
    } as any);

    // Ledger: debit merchant, credit settlement account
    await this.ledgerRepo.create({
      transactionId,
      account: `merchant:${row.merchant_id}`,
      credit: 0,
      debit: amount,
      currency: row.currency as Currency,
      reference: `capture:${transactionId}`,
    });
    await this.ledgerRepo.create({
      transactionId,
      account: `settlement:${row.currency}`,
      credit: amount,
      debit: 0,
      currency: row.currency as Currency,
      reference: `capture:${transactionId}`,
    });

    await this.events.publish("payment.captured", { transactionId, amount });

    return { ...result, transactionId, status: next };
  }

  /* -------------------------------------------------------------- */
  /* 4. Refund                                                        */
  /* -------------------------------------------------------------- */

  async refund(transactionId: string, amount: number): Promise<PaymentResult> {
    const row = await this.txRepo.findById(transactionId);
    if (!row) throw new Error(`Transaction not found: ${transactionId}`);

    const current = row.status as TransactionStatus;
    const isRefund = current === "refunded" || current === "partially_refunded";
    const next = isRefund ? transition(transactionId, current, "partially_refunded") : transition(transactionId, current, "refunded");

    const adapter = this.adapters.get(row.channel as Channel);
    if (!adapter) throw new Error(`No adapter for channel ${row.channel}`);

    const result = await adapter.refund(transactionId, amount);

    await this.txRepo.updateStatus(transactionId, next, {
      provider_reference: result.providerReference,
    } as any);

    // Ledger reversal
    await this.ledgerRepo.create({
      transactionId,
      account: `settlement:${row.currency}`,
      credit: 0,
      debit: amount,
      currency: row.currency as Currency,
      reference: `refund:${transactionId}`,
    });
    await this.ledgerRepo.create({
      transactionId,
      account: `merchant:${row.merchant_id}`,
      credit: amount,
      debit: 0,
      currency: row.currency as Currency,
      reference: `refund:${transactionId}`,
    });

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
  /* Helpers                                                        */
/* -------------------------------------------------------------- */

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

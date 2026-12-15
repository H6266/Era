/**
 * ERA Sandbox Card Provider Adapter
 *
 * A realistic sandbox implementation of the ChannelAdapter interface for card
 * payments. Simulates authorization, capture, refund, and webhook delivery
 * against a mock provider. Used for development, testing, and CI before real
 * provider credentials are configured.
 *
 * Behavior:
 *   - Configurable failure rate (default 5%) to simulate provider outages
 *   - Authorized payments can be captured or refunded
 *   - Captured payments can be refunded (full or partial)
 *   - Webhook events are emitted for state transitions
 *   - Instance-scoped state (no module-level leakage between tests)
 */

import type {
  Channel,
  Currency,
  PaymentRequest,
  PaymentResult,
  TransactionStatus,
} from "./types.js";
import { ChannelAdapter, type EventPublisher } from "./orchestrator.js";

/* ------------------------------------------------------------------ */
/* Helpers                                                            */
/* ------------------------------------------------------------------ */

function randomProviderReference(): string {
  return `sandbox_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
}

/* ------------------------------------------------------------------ */
/* Sandbox Card Adapter                                               */
/* ------------------------------------------------------------------ */

export class SandboxCardAdapter implements ChannelAdapter {
  readonly channel: Channel = "cards";
  readonly provider = "era_sandbox_card";
  private readonly events: EventPublisher;
  private readonly store = new Map<string, SandboxTransaction>();
  private failureRate = 0.05;

  constructor(events: EventPublisher) {
    this.events = events;
  }

  /** Set the simulated provider failure rate (0 = never fail, 1 = always fail). */
  setFailureRate(rate: number): void {
    this.failureRate = Math.max(0, Math.min(1, rate));
  }

  private shouldFail(): boolean {
    return Math.random() < this.failureRate;
  }

  async initiate(request: PaymentRequest): Promise<PaymentResult> {
    if (this.shouldFail()) {
      throw new Error("era_sandbox_card: provider timeout");
    }

    const providerReference = randomProviderReference();
    const now = new Date().toISOString();

    const record: SandboxTransaction = {
      providerReference,
      status: "authorized",
      amount: request.amount,
      currency: request.currency,
      authorizedAt: now,
      refundedAmount: 0,
    };
    this.store.set(providerReference, record);

    // Emit webhook for state transition
    await this.events.publish("payment.authorized", {
      transactionId: request.idempotencyKey,
      providerReference,
      status: "authorized",
      amount: request.amount,
      currency: request.currency,
    });

    return {
      transactionId: request.idempotencyKey,
      status: "authorized",
      amount: request.amount,
      currency: request.currency,
      channel: this.channel,
      provider: this.provider,
      providerReference,
      requiresRedirect: false,
      authorizedAt: now,
    };
  }

  async verify(
    transactionId: string,
    providerReference?: string
  ): Promise<PaymentResult> {
    const ref = providerReference ?? transactionId;
    const record = this.store.get(ref);

    if (!record) {
      return {
        transactionId,
        status: "failed",
        amount: 0,
        currency: "USD",
        channel: this.channel,
        provider: this.provider,
        providerReference: ref,
        requiresRedirect: false,
        failureReason: "provider_not_found",
      };
    }

    return {
      transactionId,
      status: record.status,
      amount: record.amount,
      currency: record.currency,
      channel: this.channel,
      provider: this.provider,
      providerReference: record.providerReference,
      requiresRedirect: false,
      authorizedAt: record.authorizedAt,
      capturedAt: record.capturedAt,
    };
  }

  async capture(transactionId: string, amount: number, providerReference?: string): Promise<PaymentResult> {
    if (this.shouldFail()) {
      throw new Error("era_sandbox_card: capture timeout");
    }

    const ref = providerReference ?? transactionId;
    const record = this.store.get(ref);
    if (!record) {
      throw new Error(`era_sandbox_card: transaction ${ref} not found`);
    }
    if (record.status !== "authorized") {
      throw new Error(`era_sandbox_card: cannot capture ${record.status} transaction`);
    }
    if (amount > record.amount) {
      throw new Error(`era_sandbox_card: capture amount ${amount} exceeds authorized ${record.amount}`);
    }

    const now = new Date().toISOString();
    record.status = "captured";
    record.capturedAt = now;

    await this.events.publish("payment.captured", {
      transactionId: record.providerReference,
      providerReference: record.providerReference,
      status: "captured",
      amount,
      currency: record.currency,
    });

    return {
      transactionId,
      status: "captured",
      amount,
      currency: record.currency,
      channel: this.channel,
      provider: this.provider,
      providerReference: record.providerReference,
      requiresRedirect: false,
      capturedAt: now,
    };
  }

  async refund(transactionId: string, amount: number, providerReference?: string): Promise<PaymentResult> {
    if (this.shouldFail()) {
      throw new Error("era_sandbox_card: refund timeout");
    }

    const ref = providerReference ?? transactionId;
    const record = this.store.get(ref);
    if (!record) {
      throw new Error(`era_sandbox_card: transaction ${ref} not found`);
    }
    if (record.status === "failed" || record.status === "refunded") {
      throw new Error(`era_sandbox_card: cannot refund ${record.status} transaction`);
    }
    if (record.refundedAmount + amount > record.amount) {
      throw new Error(`era_sandbox_card: refund amount exceeds remaining balance`);
    }

    record.refundedAmount += amount;
    const now = new Date().toISOString();
    record.status =
      record.refundedAmount >= record.amount ? "refunded" : "partially_refunded";

    await this.events.publish("payment.refunded", {
      transactionId: record.providerReference,
      providerReference: record.providerReference,
      status: record.status,
      amount,
      currency: record.currency,
    });

    return {
      transactionId,
      status: record.status,
      amount,
      currency: record.currency,
      channel: this.channel,
      provider: this.provider,
      providerReference: record.providerReference,
      requiresRedirect: false,
    };
  }

  async handleWebhook(_payload: unknown): Promise<PaymentResult> {
    return {
      transactionId: "webhook",
      status: "pending",
      amount: 0,
      currency: "USD",
      channel: this.channel,
      provider: this.provider,
      requiresRedirect: false,
    };
  }

  /* ------------------------------------------------------------------ */
  /* Test helpers                                                       */
  /* ------------------------------------------------------------------ */

  getTransaction(providerReference: string): SandboxTransaction | undefined {
    return this.store.get(providerReference);
  }

  clear(): void {
    this.store.clear();
  }
}

/* ------------------------------------------------------------------ */
/* Internal types                                                     */
/* ------------------------------------------------------------------ */

interface SandboxTransaction {
  providerReference: string;
  status: TransactionStatus;
  amount: number;
  currency: Currency;
  authorizedAt?: string;
  capturedAt?: string;
  refundedAmount: number;
}

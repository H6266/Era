/**
 * ERA Transaction State Machine
 *
 * Enforces the valid lifecycle of every payment transaction. A transaction can
 * only move forward through explicitly permitted transitions. Invalid transitions
 * are rejected with a clear error. This is the strongest guarantee in the engine:
 * no request from any channel or provider can corrupt transaction state.
 */

import type { TransactionStatus, PaymentResult } from "./types.js";

export class StateMachineError extends Error {
  constructor(
    public readonly transactionId: string,
    public readonly from: TransactionStatus,
    public readonly to: TransactionStatus,
    message?: string
  ) {
    super(
      message ?? `Invalid state transition for transaction ${transactionId}: ${from} -> ${to}`
    );
    this.name = "StateMachineError";
  }
}

/**
 * Valid transitions for each status. The set is closed — anything not listed
 * here is forbidden. This keeps the engine deterministic across all providers.
 */
const ALLOWED: Record<TransactionStatus, Set<TransactionStatus>> = {
  pending: new Set(["authorized", "captured", "failed", "cancelled"]),
  authorized: new Set(["captured", "failed", "cancelled", "refunded"]),
  captured: new Set(["settled", "failed", "refunded", "partially_refunded", "chargebacked"]),
  settled: new Set(["refunded", "partially_refunded", "chargebacked"]),
  failed: new Set([]),
  refunded: new Set(["partially_refunded", "chargebacked"]),
  partially_refunded: new Set(["chargebacked"]),
  chargebacked: new Set(["cancelled"]),
  cancelled: new Set([]),
};

/**
 * Terminal states: once reached, no further transitions are permitted.
 */
const TERMINAL: Set<TransactionStatus> = new Set(["failed", "cancelled"]);

/**
 * Evaluate whether a transition from `from` to `to` is valid.
 */
export function canTransition(from: TransactionStatus, to: TransactionStatus): boolean {
  if (TERMINAL.has(from)) return false;
  return ALLOWED[from]?.has(to) ?? false;
}

/**
 * Attempt a transition. Returns the new status on success, or throws
 * StateMachineError on an invalid transition.
 */
export function transition(
  transactionId: string,
  from: TransactionStatus,
  to: TransactionStatus
): TransactionStatus {
  if (!canTransition(from, to)) {
    throw new StateMachineError(transactionId, from, to);
  }
  return to;
}

/**
 * Whether a status is terminal (no further transitions possible).
 */
export function isTerminal(status: TransactionStatus): boolean {
  return TERMINAL.has(status);
}

/**
 * All valid next states from a given status, useful for routing and UI previews.
 */
export function validNextStates(from: TransactionStatus): TransactionStatus[] {
  return Array.from(ALLOWED[from] ?? []);
}

/**
 * Apply a provider response to a transaction and return the resulting status,
 * plus whether the transaction moved to a terminal state.
 */
export function applyProviderResult(
  transactionId: string,
  current: TransactionStatus,
  providerStatus: TransactionStatus
): { next: TransactionStatus; terminal: boolean } {
  const next = transition(transactionId, current, providerStatus);
  return { next, terminal: isTerminal(next) };
}

export interface TransactionSnapshot {
  id: string;
  merchantId: string;
  status: TransactionStatus;
  amount: number;
  currency: string;
  updatedAt: string;
}

import type { Chargeback, ChargebackRequest, LedgerEntry } from "./types.js";
import type { TransactionRow } from "./repository.js";

export class ChargebackValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ChargebackValidationError";
  }
}

export function validateChargebackRequest(
  request: ChargebackRequest,
  transaction: TransactionRow,
  ledgerEntries: readonly LedgerEntry[],
  existingChargeback: Chargeback | null
): void {
  if (transaction.merchant_id !== request.merchantId) {
    throw new ChargebackValidationError("Transaction merchant mismatch");
  }
  if (transaction.currency !== request.currency) {
    throw new ChargebackValidationError("Chargeback currency must match the transaction");
  }
  if (!Number.isSafeInteger(request.amount) || request.amount <= 0) {
    throw new ChargebackValidationError("Chargeback amount must be a positive whole minor-unit amount");
  }
  if (!["captured", "settled", "refunded", "partially_refunded"].includes(transaction.status)) {
    throw new ChargebackValidationError(`Transaction not eligible for chargeback: ${transaction.status}`);
  }
  if (
    existingChargeback &&
    ["pending", "accepted", "contested"].includes(existingChargeback.status)
  ) {
    throw new ChargebackValidationError("An active chargeback already exists for this transaction");
  }

  const merchantAccount = `merchant:${request.merchantId}`;
  const availableBalance = ledgerEntries.reduce((balance, entry) => {
    if (entry.account !== merchantAccount) return balance;
    return balance + entry.debit - entry.credit;
  }, 0);
  if (!Number.isSafeInteger(availableBalance) || availableBalance < request.amount) {
    throw new ChargebackValidationError(
      "Chargeback amount exceeds the remaining merchant-funded transaction balance"
    );
  }
}

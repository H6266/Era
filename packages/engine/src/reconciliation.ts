import type { PaymentResult, ReconciliationRecord, TransactionStatus } from "./types.js";

export interface ProviderReconciliationSnapshot {
  id: string;
  status: TransactionStatus;
  amount: number;
  currency: string;
  provider_reference?: string;
}

export function createProviderReconciliationRecord(
  transaction: ProviderReconciliationSnapshot,
  evidence: PaymentResult,
  evidenceSource: string,
  evidenceIngestedAt: string
): Omit<ReconciliationRecord, "id" | "createdAt"> {
  const amountsAreSafe =
    Number.isSafeInteger(transaction.amount) &&
    Number.isSafeInteger(evidence.amount);
  const amountsMatch = amountsAreSafe && transaction.amount === evidence.amount;
  const currenciesMatch = transaction.currency === evidence.currency;
  const statusesMatch = transaction.status === evidence.status;
  const providerReferencesMatch =
    Boolean(transaction.provider_reference) &&
    transaction.provider_reference === evidence.providerReference;
  const reconciliationStatus =
    !currenciesMatch || !statusesMatch || !providerReferencesMatch || (amountsAreSafe && !amountsMatch)
      ? "mismatched"
      : amountsAreSafe
        ? "matched"
        : "pending_evidence";

  return {
    transactionId: transaction.id,
    expectedStatus: transaction.status,
    actualStatus: evidence.status,
    expectedAmount: amountsAreSafe ? transaction.amount : null,
    actualAmount: amountsAreSafe ? evidence.amount : null,
    expectedProviderRef: transaction.provider_reference ?? null,
    actualProviderRef: evidence.providerReference ?? null,
    status: reconciliationStatus,
    resolvedBy: null,
    resolvedAt: null,
    evidenceSource,
    evidenceReference: evidence.providerReference ?? transaction.provider_reference ?? null,
    evidenceIngestedAt,
    currency: transaction.currency,
    actualCurrency: evidence.currency,
    reconciliationType: "provider_status",
  };
}

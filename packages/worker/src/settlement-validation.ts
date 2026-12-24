export interface SettlementBatchValidationInput {
  totalAmount: number | string;
  merchantId: string;
  currency: string;
}

export interface SettlementBatchItemValidationInput {
  merchant_id: string;
  currency: string;
  amount: number | string;
  net_amount: number | string;
  fee_amount: number | string;
}

export function getSettlementBatchIssue(
  batch: SettlementBatchValidationInput,
  items: SettlementBatchItemValidationInput[]
): "empty" | "invalid_item" | "amount_mismatch" | null {
  if (items.length === 0) return "empty";

  const invalidItem = items.some((item) =>
    item.merchant_id !== batch.merchantId ||
    item.currency !== batch.currency ||
    BigInt(item.net_amount) < 0n ||
    BigInt(item.amount) < 0n ||
    BigInt(item.fee_amount) < 0n ||
    BigInt(item.amount) !== BigInt(item.net_amount) + BigInt(item.fee_amount)
  );
  if (invalidItem) return "invalid_item";

  const totalAmount = items.reduce((sum, item) => sum + BigInt(item.net_amount), 0n);
  return totalAmount === BigInt(batch.totalAmount) ? null : "amount_mismatch";
}

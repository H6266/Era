import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowDownLeft, ArrowLeft, Clock3, ExternalLink, ReceiptText } from "lucide-react";
import { useRef, useState, type FormEvent } from "react";
import { Link, useParams } from "react-router-dom";
import { ApiError, portalApi } from "../../api";
import { usePortalSession } from "../../session-context";
import { formatMinorUnits } from "./TransactionsPage";

function formatDate(value: string | null): string {
  if (!value) return "Not recorded";
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? "Unavailable"
    : new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(date);
}

export default function TransactionDetailsPage() {
  const { id = "" } = useParams();
  const session = usePortalSession();
  const queryClient = useQueryClient();
  const [refundAmount, setRefundAmount] = useState("");
  const [refundInputError, setRefundInputError] = useState<string | null>(null);
  const [refundOutcome, setRefundOutcome] = useState<"transport" | "provider" | null>(null);
  const [attemptedRefundAmount, setAttemptedRefundAmount] = useState<number | null>(null);
  const idempotencyKeyRef = useRef<string | null>(null);
  const canRefund = session.scopes.includes("refunds:write");
  const transactionQuery = useQuery({
    queryKey: ["transaction", id],
    queryFn: () => portalApi.getTransaction(id),
    enabled: Boolean(id)
  });
  const transaction = transactionQuery.data;
  const refundMutation = useMutation({
    mutationFn: ({ amount, idempotencyKey }: { amount: number; idempotencyKey: string }) =>
      portalApi.initiateRefund(id, amount, idempotencyKey, session.csrfToken),
    onSuccess: async () => {
      idempotencyKeyRef.current = null;
      setAttemptedRefundAmount(null);
      setRefundOutcome(null);
      setRefundAmount("");
      setRefundInputError(null);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["transaction", id] }),
        queryClient.invalidateQueries({ queryKey: ["transactions"] }),
        queryClient.invalidateQueries({ queryKey: ["refunds"] }),
        queryClient.invalidateQueries({ queryKey: ["merchant-summary"] })
      ]);
    },
    onError: (error) => {
      if (error instanceof ApiError && error.status < 500 && error.code !== "refund_outcome_unknown") {
        idempotencyKeyRef.current = null;
        setAttemptedRefundAmount(null);
        setRefundOutcome(null);
      } else if (error instanceof ApiError && error.code === "refund_outcome_unknown") {
        setRefundOutcome("provider");
      } else {
        setRefundOutcome("transport");
      }
    }
  });

  function submitRefund(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!transaction) return;
    const amount = Number(refundAmount);
    if (!Number.isSafeInteger(amount) || amount <= 0) {
      setRefundInputError("Enter a positive whole number of minor units.");
      return;
    }
    if (BigInt(amount) > BigInt(transaction.refundableAmountMinor)) {
      setRefundInputError("The amount exceeds the remaining refundable value.");
      return;
    }
    if (attemptedRefundAmount !== null && amount !== attemptedRefundAmount) {
      setRefundInputError("The amount cannot be changed while the earlier request outcome is uncertain.");
      return;
    }
    if (refundOutcome === "provider") return;
    const confirmation = refundOutcome === "transport"
      ? "The first request may have reached ERA. Check its status using the same idempotency key?"
      : `Submit a refund for ${amount} ${transaction.currency} minor units? ERA will not automatically retry this request.`;
    if (!window.confirm(confirmation)) {
      return;
    }
    const idempotencyKey = idempotencyKeyRef.current ?? crypto.randomUUID();
    idempotencyKeyRef.current = idempotencyKey;
    setAttemptedRefundAmount(amount);
    setRefundInputError(null);
    refundMutation.mutate({ amount, idempotencyKey });
  }

  return (
    <div className="page-wrap">
      <Link to="/transactions" className="back-link"><ArrowLeft size={15} /> Back to transactions</Link>
      {transactionQuery.isPending && <div className="table-state">Loading transaction…</div>}
      {transactionQuery.isError && <div className="notice notice-error" role="alert">{transactionQuery.error.message}</div>}
      {transaction && (
        <>
          <div className="eyebrow">TRANSACTION DETAILS</div>
          <div className="feature-heading transaction-detail-heading">
            <div><h1>Payment record</h1><p className="page-subtitle"><code>{transaction.id}</code></p></div>
            <span className={`status-pill status-${transaction.status}`}>{transaction.status.replaceAll("_", " ")}</span>
          </div>
          <section className="data-card transaction-summary-card">
            <div className="transaction-total"><span>Recorded amount</span><strong>{formatMinorUnits(transaction.amountMinor)} <small>{transaction.currency} · minor units</small></strong></div>
            <div className="transaction-meta-grid">
              <div><span>Payment method</span><strong>{transaction.paymentMethod.replaceAll("_", " ")}</strong></div>
              <div><span>Provider</span><strong>{transaction.provider}</strong></div>
              <div><span>Customer reference</span><strong>{transaction.customerId ?? "Not provided"}</strong></div>
              <div><span>Description</span><strong>{transaction.description ?? "Not provided"}</strong></div>
            </div>
          </section>
          <section className="data-card detail-reference-card">
            <div className="data-card-heading"><div><h2>Refund capacity</h2><p>Completed amounts come from merchant ledger entries; unresolved requests reserve capacity.</p></div><ArrowDownLeft size={16} /></div>
            <div className="refund-capacity-grid">
              <div><span>Refunded</span><strong>{formatMinorUnits(transaction.refundedAmountMinor)} {transaction.currency}</strong></div>
              <div><span>Reserved for verification</span><strong>{formatMinorUnits(transaction.reservedRefundAmountMinor)} {transaction.currency}</strong></div>
              <div><span>Remaining</span><strong>{formatMinorUnits(transaction.refundableAmountMinor)} {transaction.currency}</strong></div>
            </div>
            {["captured", "settled", "partially_refunded"].includes(transaction.status) &&
              transaction.refundableAmountMinor !== "0" &&
              transaction.reservedRefundAmountMinor === "0" &&
              canRefund && (
                <form className="refund-action-form" onSubmit={submitRefund}>
                  <label className="field-label" htmlFor="refund-amount">Refund amount (minor units)</label>
                  <div className="refund-input-row">
                    <input
                      id="refund-amount"
                      className="text-input"
                      type="number"
                      min="1"
                      max={transaction.refundableAmountMinor}
                      step="1"
                      inputMode="numeric"
                      value={refundAmount}
                      disabled={refundMutation.isPending || attemptedRefundAmount !== null}
                      onChange={(event) => setRefundAmount(event.target.value)}
                    />
                    <button className="button button-primary" type="submit" disabled={refundMutation.isPending || refundOutcome === "provider"}>
                      {refundMutation.isPending
                        ? "Submitting…"
                        : refundOutcome === "provider"
                          ? "Verification required"
                          : refundOutcome === "transport"
                            ? "Check same request"
                            : "Submit refund"}
                    </button>
                  </div>
                  {refundInputError && <span className="field-error" role="alert">{refundInputError}</span>}
                  {refundMutation.isError && <div className="notice notice-error refund-mutation-error" role="alert">
                    {refundOutcome === "provider"
                      ? "The refund outcome is unresolved. Do not retry; verify the provider status before taking further action."
                      : refundOutcome === "transport"
                        ? "ERA could not confirm the response. You may manually check the same request; the original amount and idempotency key are retained."
                        : refundMutation.error.message}
                  </div>}
                </form>
              )}
            {transaction.reservedRefundAmountMinor !== "0" && <div className="notice notice-error unresolved-refund-note" role="alert"><div><strong>Another refund requires verification</strong><p>ERA has reserved this amount because it could not confirm the provider result. New refunds are blocked until the outcome is resolved.</p></div></div>}
          </section>
          <section className="data-card detail-reference-card">
            <div className="data-card-heading"><div><h2>References</h2><p>ERA and provider references are kept separate.</p></div><ExternalLink size={16} /></div>
            <div className="reference-row"><span>ERA reference</span><code>{transaction.id}</code></div>
            <div className="reference-row"><span>Provider reference</span><code>{transaction.providerReference ?? "Not recorded"}</code></div>
          </section>
          <section className="data-card detail-timeline-card">
            <div className="data-card-heading"><div><h2>Recorded milestones</h2><p>Current transaction timestamps from ERA.</p></div><Clock3 size={16} /></div>
            <div className="milestone-list">
              <div><span className="milestone-dot" /><span><strong>Created</strong><small>{formatDate(transaction.createdAt)}</small></span></div>
              <div><span className={transaction.authorizedAt ? "milestone-dot" : "milestone-dot milestone-muted"} /><span><strong>Authorized</strong><small>{formatDate(transaction.authorizedAt)}</small></span></div>
              <div><span className={transaction.capturedAt ? "milestone-dot" : "milestone-dot milestone-muted"} /><span><strong>Captured</strong><small>{formatDate(transaction.capturedAt)}</small></span></div>
              <div><span className={transaction.settledAt ? "milestone-dot" : "milestone-dot milestone-muted"} /><span><strong>Settled in ERA</strong><small>{formatDate(transaction.settledAt)}</small></span></div>
            </div>
          </section>
          <div className="notice notice-info detail-history-note">
            <div className="notice-icon"><ReceiptText size={17} /></div>
            <div><strong>Full activity history is not available</strong><p>This view shows the current transaction record and stored milestones. Provider verification attempts, webhook history, and individual refund events are not yet available in a transaction timeline.</p></div>
          </div>
          {transaction.failureReason && <div className="notice notice-error detail-history-note"><div><strong>Recorded failure reason</strong><p>{transaction.failureReason}</p></div></div>}
        </>
      )}
    </div>
  );
}

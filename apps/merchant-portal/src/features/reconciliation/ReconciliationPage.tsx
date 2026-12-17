import { useMutation } from "@tanstack/react-query";
import { GitCompareArrows } from "lucide-react";
import { useState, type FormEvent } from "react";
import { portalApi, type ReconciliationRecord, type TransactionStatus } from "../../api";
import { PageHeader } from "../../components/ui/PageHeader";
import { StatusBadge } from "../../components/ui/StatusBadge";
import { usePortalSession } from "../../session-context";
import { formatMinorUnits } from "../../format";

const transactionStatuses: TransactionStatus[] = [
  "pending",
  "authorized",
  "captured",
  "settled",
  "failed",
  "refunded",
  "partially_refunded",
  "chargebacked",
  "cancelled"
];

export default function ReconciliationPage() {
  const session = usePortalSession();
  const canWrite = session.scopes.includes("reconciliation:write");
  const [transactionId, setTransactionId] = useState("");
  const [expectedStatus, setExpectedStatus] = useState<TransactionStatus>("captured");
  const [expectedAmount, setExpectedAmount] = useState("");
  const [expectedProviderRef, setExpectedProviderRef] = useState("");
  const [inputError, setInputError] = useState<string | null>(null);
  const [record, setRecord] = useState<ReconciliationRecord | null>(null);
  const reconcileMutation = useMutation({
    mutationFn: () => portalApi.reconcileTransaction(
      transactionId.trim(),
      {
        expectedStatus,
        expectedAmount: Number(expectedAmount),
        ...(expectedProviderRef.trim() ? { expectedProviderRef: expectedProviderRef.trim() } : {})
      },
      session.csrfToken
    ),
    onSuccess: (result) => {
      setRecord(result);
      setInputError(null);
    },
    onError: () => setRecord(null)
  });

  function submitReconciliation(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const amount = Number(expectedAmount);
    if (!transactionId.trim()) {
      setInputError("Enter the ERA transaction reference.");
      return;
    }
    if (!Number.isSafeInteger(amount) || amount <= 0) {
      setInputError("Enter a positive whole number of minor units.");
      return;
    }
    setInputError(null);
    setRecord(null);
    reconcileMutation.mutate();
  }

  return (
    <div className="page-wrap">
      <PageHeader
        eyebrow="WORKSPACE"
        title="Reconciliation"
        description="Compare an expected payment record with ERA’s current transaction state."
      />
      <div className="notice notice-info refund-note">
        <div className="notice-icon"><GitCompareArrows size={17} /></div>
        <div>
          <strong>Merchant transaction check</strong>
          <p>Provide the expected values from your trusted external record. ERA checks ownership and compares these values with the current payment record. This does not resolve mismatches or verify a bank payout.</p>
        </div>
      </div>
      {!canWrite && (
        <div className="notice notice-info" role="status">
          <div><strong>Read-only access</strong><p>Your role can open this workspace but cannot submit a reconciliation check. Ask a merchant administrator to review your permissions.</p></div>
        </div>
      )}
      {canWrite && (
        <form className="form-panel reconciliation-form" onSubmit={submitReconciliation}>
          <div className="form-panel-heading">
            <div><h2>Check a transaction</h2><p>Amounts are compared as integer minor units in the transaction’s currency.</p></div>
          </div>
          <div className="reconciliation-fields">
            <label className="filter-control">
              <span>ERA transaction reference</span>
              <input
                className="text-input"
                value={transactionId}
                onChange={(event) => setTransactionId(event.target.value)}
                maxLength={255}
                required
              />
            </label>
            <label className="filter-control">
              <span>Expected status</span>
              <select className="text-input" value={expectedStatus} onChange={(event) => setExpectedStatus(event.target.value as TransactionStatus)}>
                {transactionStatuses.map((status) => <option key={status} value={status}>{status.replaceAll("_", " ")}</option>)}
              </select>
            </label>
            <label className="filter-control">
              <span>Expected amount · minor units</span>
              <input
                className="text-input"
                type="number"
                min="1"
                step="1"
                value={expectedAmount}
                onChange={(event) => setExpectedAmount(event.target.value)}
                required
              />
            </label>
            <label className="filter-control">
              <span>Expected provider reference <small>(optional)</small></span>
              <input
                className="text-input"
                value={expectedProviderRef}
                onChange={(event) => setExpectedProviderRef(event.target.value)}
                maxLength={255}
              />
            </label>
          </div>
          {inputError && <div className="notice notice-error" role="alert">{inputError}</div>}
          {reconcileMutation.isError && <div className="notice notice-error" role="alert">{reconcileMutation.error.message}</div>}
          <div className="form-actions">
            <span>Each submission creates a reconciliation record.</span>
            <button className="button button-primary" type="submit" disabled={reconcileMutation.isPending}>
              {reconcileMutation.isPending ? "Checking…" : "Compare with ERA"}
            </button>
          </div>
        </form>
      )}
      {record && (
        <section className="data-card reconciliation-result" aria-live="polite">
          <div className="data-card-heading">
            <div><h2>Reconciliation result</h2><p>Record <code>{record.id}</code> · {new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(new Date(record.createdAt))}</p></div>
            <StatusBadge status={record.status} />
          </div>
          <div className="reconciliation-comparison">
            <div>
              <h3>Expected</h3>
              <p>Status <strong>{record.expectedStatus.replaceAll("_", " ")}</strong></p>
              <p>Amount <strong>{formatMinorUnits(String(record.expectedAmount))}</strong> minor units</p>
              <p>Provider reference <strong>{record.expectedProviderRef || "Not supplied"}</strong></p>
            </div>
            <div>
              <h3>ERA record</h3>
              <p>Status <strong>{record.actualStatus.replaceAll("_", " ")}</strong></p>
              <p>Amount <strong>{formatMinorUnits(String(record.actualAmount))}</strong> minor units</p>
              <p>Provider reference <strong>{record.actualProviderRef || "Not recorded"}</strong></p>
            </div>
          </div>
          {record.status === "mismatched" && (
            <div className="notice notice-error reconciliation-mismatch" role="alert">
              <div><strong>Values differ</strong><p>This merchant view can report the mismatch but cannot resolve it. Do not treat this result as an external payment or payout confirmation.</p></div>
            </div>
          )}
        </section>
      )}
      <p className="page-note">Mismatch listing and resolution require a separate operations role and are not exposed in the merchant portal.</p>
    </div>
  );
}

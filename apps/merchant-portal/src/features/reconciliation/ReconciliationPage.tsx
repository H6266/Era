import { useMutation } from "@tanstack/react-query";
import { GitCompareArrows } from "lucide-react";
import { useState, type FormEvent } from "react";
import { portalApi, type ReconciliationRecord } from "../../api";
import { PageHeader } from "../../components/ui/PageHeader";
import { StatusBadge } from "../../components/ui/StatusBadge";
import { usePortalSession } from "../../session-context";
import { formatMinorUnits } from "../../format";

function formatDate(value: string | null | undefined): string {
  if (!value) return "Not recorded";
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? "Unavailable"
    : new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(date);
}

export default function ReconciliationPage() {
  const session = usePortalSession();
  const canWrite = session.scopes.includes("reconciliation:write");
  const [transactionId, setTransactionId] = useState("");
  const [inputError, setInputError] = useState<string | null>(null);
  const [record, setRecord] = useState<ReconciliationRecord | null>(null);
  const reconcileMutation = useMutation({
    mutationFn: () => portalApi.verifyProviderReconciliation(transactionId.trim(), session.csrfToken),
    onSuccess: (result) => {
      setRecord(result);
      setInputError(null);
    },
    onError: () => setRecord(null)
  });

  function submitReconciliation(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!transactionId.trim()) {
      setInputError("Enter the ERA transaction reference.");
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
        description="Verify a transaction with its configured payment integration and compare the response with ERA’s record."
      />
      <div className="notice notice-info refund-note">
        <div className="notice-icon"><GitCompareArrows size={17} /></div>
        <div>
          <strong>Configured integration check</strong>
          <p>ERA requests the transaction’s status, amount, currency, and provider reference from its configured provider. A provider response is evidence about that payment, not confirmation of a merchant payout.</p>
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
            <div><h2>Verify a transaction</h2><p>ERA records the provider source, reference, and time for each verification.</p></div>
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
          </div>
          {inputError && <div className="notice notice-error" role="alert">{inputError}</div>}
          {reconcileMutation.isError && <div className="notice notice-error" role="alert">{reconcileMutation.error.message}</div>}
          <div className="form-actions">
            <span>Each submission creates a reconciliation record.</span>
            <button className="button button-primary" type="submit" disabled={reconcileMutation.isPending}>
              {reconcileMutation.isPending ? "Verifying…" : "Verify with provider"}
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
              <h3>ERA record</h3>
              <p>Status <strong>{record.expectedStatus?.replaceAll("_", " ") || "Not available"}</strong></p>
              <p>Amount <strong>{record.expectedAmount === null ? "Not available" : formatMinorUnits(String(record.expectedAmount))}</strong> {record.currency || ""} minor units</p>
              <p>Provider reference <strong>{record.expectedProviderRef || "Not recorded"}</strong></p>
            </div>
            <div>
              <h3>Provider response</h3>
              <p>Status <strong>{record.actualStatus?.replaceAll("_", " ") || "Not available"}</strong></p>
              <p>Amount <strong>{record.actualAmount === null ? "Not available" : formatMinorUnits(String(record.actualAmount))}</strong> {record.actualCurrency || record.currency || ""} minor units</p>
              <p>Provider reference <strong>{record.actualProviderRef || "Not returned"}</strong></p>
            </div>
          </div>
          <p className="page-note">Evidence source: {record.evidenceSource || "Not recorded"} · reference: {record.evidenceReference || "Not recorded"} · received: {formatDate(record.evidenceIngestedAt)}</p>
          {record.status === "mismatched" && (
            <div className="notice notice-error reconciliation-mismatch" role="alert">
              <div><strong>Provider values differ</strong><p>Do not treat this payment as matched. The merchant view cannot resolve the discrepancy, and this result does not confirm a payout.</p></div>
            </div>
          )}
          {record.status === "pending_evidence" && (
            <div className="notice notice-info" role="status">
              <div><strong>Evidence needs review</strong><p>ERA could not obtain or compare all required provider values. This record is not marked matched.</p></div>
            </div>
          )}
          {record.status === "matched" && (
            <div className="notice notice-info" role="status">
              <div><strong>Transaction values matched</strong><p>The configured integration returned matching values. This does not confirm that ERA paid out funds to the merchant.</p></div>
            </div>
          )}
        </section>
      )}
      <p className="page-note">Mismatch listing and resolution require a separate operations role and are not exposed in the merchant portal.</p>
    </div>
  );
}

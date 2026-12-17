import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CircleHelp, Plus } from "lucide-react";
import { useState } from "react";
import { portalApi } from "../../api";
import { usePortalSession } from "../../session-context";
import { formatMinorUnits } from "../../format";
import { PageHeader } from "../../components/ui/PageHeader";
import { StatusBadge } from "../../components/ui/StatusBadge";

function formatDate(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? "Unavailable"
    : new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(date);
}

const reasons = ["fraud", "not_received", "duplicate", "product_not_as_described", "credit_not_processed", "general"] as const;

export default function DisputesPage() {
  const session = usePortalSession();
  const canWrite = session.scopes.includes("chargebacks:write");
  const [formOpen, setFormOpen] = useState(false);
  const [transactionId, setTransactionId] = useState("");
  const [amount, setAmount] = useState("");
  const [currency, setCurrency] = useState("USD");
  const [reason, setReason] = useState<(typeof reasons)[number]>("general");
  const [inputError, setInputError] = useState<string | null>(null);
  const queryClient = useQueryClient();
  const disputesQuery = useQuery({
    queryKey: ["chargebacks"],
    queryFn: () => portalApi.getChargebacks()
  });
  const createMutation = useMutation({
    mutationFn: () => portalApi.createChargeback({
      transactionId: transactionId.trim(),
      merchantId: session.selectedMerchantId,
      amount: Number(amount),
      currency,
      reason
    }, session.csrfToken),
    onSuccess: async () => {
      setFormOpen(false);
      setTransactionId("");
      setAmount("");
      setInputError(null);
      await queryClient.invalidateQueries({ queryKey: ["chargebacks"] });
    }
  });
  const acceptMutation = useMutation({
    mutationFn: (id: string) => portalApi.acceptChargeback(id, session.csrfToken),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["chargebacks"] })
  });
  const operationError = createMutation.error ?? acceptMutation.error;

  return (
    <div className="page-wrap">
      <PageHeader
        eyebrow="WORKSPACE"
        title="Disputes"
        description="Review and act on merchant chargeback records."
        actions={canWrite ? <button className="button button-primary" onClick={() => setFormOpen((open) => !open)}><Plus size={16} /> Record dispute</button> : undefined}
      />
      <div className="notice notice-info refund-note">
        <div className="notice-icon"><CircleHelp size={17} /></div>
        <div><strong>Dispute outcomes require evidence</strong><p>ERA creates and tracks chargebacks; external provider deadlines and evidence requirements must be reconciled before financial resolution.</p></div>
      </div>
      {operationError && <div className="notice notice-error" role="alert">{operationError.message}</div>}
      {formOpen && canWrite && (
        <form className="form-panel" onSubmit={(event) => {
          event.preventDefault();
          const minorAmount = Number(amount);
          if (!transactionId.trim()) {
            setInputError("Enter the ERA transaction reference.");
            return;
          }
          if (!Number.isSafeInteger(minorAmount) || minorAmount <= 0) {
            setInputError("Enter a positive whole number of currency minor units.");
            return;
          }
          setInputError(null);
          createMutation.mutate();
        }}>
          <div className="form-panel-heading"><div><h2>Record chargeback</h2><p>The transaction must belong to the selected merchant.</p></div></div>
          <div className="refund-policy-grid">
            <label className="filter-control"><span>ERA transaction reference</span><input className="text-input" value={transactionId} onChange={(event) => setTransactionId(event.target.value)} /></label>
            <label className="filter-control"><span>Amount · minor units</span><input className="text-input" type="number" min="1" step="1" value={amount} onChange={(event) => setAmount(event.target.value)} /></label>
            <label className="filter-control"><span>Currency</span><select className="text-input" value={currency} onChange={(event) => setCurrency(event.target.value)}>{["USD", "NGN", "GHS", "KES", "UGX", "ZAR"].map((item) => <option key={item}>{item}</option>)}</select></label>
          </div>
          <label className="filter-control"><span>Reason</span><select className="text-input" value={reason} onChange={(event) => setReason(event.target.value as (typeof reasons)[number])}>{reasons.map((item) => <option key={item} value={item}>{item.replaceAll("_", " ")}</option>)}</select></label>
          {inputError && <div className="notice notice-error" role="alert">{inputError}</div>}
          <div className="form-actions"><button className="button button-primary" type="submit" disabled={createMutation.isPending}>{createMutation.isPending ? "Recording…" : "Record dispute"}</button></div>
        </form>
      )}
      <section className="data-card">
        <div className="data-card-heading"><div><h2>Chargeback records</h2><p>Most recent merchant-owned dispute records.</p></div><span className="count-badge">{disputesQuery.data?.length ?? 0} records</span></div>
        {disputesQuery.isPending && <div className="table-state">Loading disputes…</div>}
        {disputesQuery.isError && <div className="table-state table-error" role="alert">{disputesQuery.error.message}</div>}
        {disputesQuery.data && disputesQuery.data.length === 0 && <div className="table-state">No dispute records are available.</div>}
        {disputesQuery.data && disputesQuery.data.length > 0 && (
          <div className="responsive-table-wrap"><table className="data-table"><thead><tr><th>ERA reference</th><th>Status</th><th>Amount</th><th>Reason</th><th>Transaction</th><th>Created</th><th>Actions</th></tr></thead><tbody>
            {disputesQuery.data.map((chargeback) => (
              <tr key={chargeback.id}>
                <td><code>{chargeback.id}</code></td>
                <td><StatusBadge status={chargeback.status} /></td>
                <td><strong>{formatMinorUnits(chargeback.amountMinor)} {chargeback.currency}</strong><small>minor units</small></td>
                <td>{chargeback.reason.replaceAll("_", " ")}</td>
                <td><code>{chargeback.transactionId}</code></td>
                <td>{formatDate(chargeback.createdAt)}</td>
                <td>{chargeback.status === "pending" && canWrite
                  ? <button className="text-action" disabled={acceptMutation.isPending} onClick={() => {
                      if (window.confirm("Accept this chargeback? This records the dispute outcome before final resolution.")) acceptMutation.mutate(chargeback.id);
                    }}>Accept</button>
                  : "—"}</td>
              </tr>
            ))}
          </tbody></table></div>
        )}
      </section>
    </div>
  );
}

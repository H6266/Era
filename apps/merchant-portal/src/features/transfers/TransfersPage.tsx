import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeftRight, Plus } from "lucide-react";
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

export default function TransfersPage() {
  const session = usePortalSession();
  const membership = session.memberships.find((item) => item.merchantId === session.selectedMerchantId);
  const canWrite = session.scopes.includes("transfers:write");
  const [formOpen, setFormOpen] = useState(false);
  const [sourceAccount, setSourceAccount] = useState("");
  const [destinationAccount, setDestinationAccount] = useState("");
  const [amount, setAmount] = useState("");
  const [currency, setCurrency] = useState("USD");
  const [description, setDescription] = useState("");
  const [inputError, setInputError] = useState<string | null>(null);
  const queryClient = useQueryClient();
  const transfersQuery = useQuery({
    queryKey: ["transfers"],
    queryFn: () => portalApi.getTransfers()
  });
  const createMutation = useMutation({
    mutationFn: () => portalApi.createTransfer({
      idempotencyKey: crypto.randomUUID(),
      merchantId: session.selectedMerchantId,
      sourceAccount: sourceAccount.trim(),
      destinationAccount: destinationAccount.trim(),
      amount: Number(amount),
      currency,
      description: description.trim() || undefined
    }, session.csrfToken),
    onSuccess: async () => {
      setFormOpen(false);
      setSourceAccount("");
      setDestinationAccount("");
      setAmount("");
      setDescription("");
      setInputError(null);
      await queryClient.invalidateQueries({ queryKey: ["transfers"] });
    }
  });

  return (
    <div className="page-wrap">
      <PageHeader
        eyebrow="WORKSPACE"
        title="Transfers"
        description="Create and monitor merchant-scoped transfer records."
        actions={canWrite ? <button className="button button-primary" onClick={() => setFormOpen((open) => !open)}><Plus size={16} /> Create transfer</button> : undefined}
      />
      <div className="notice notice-info refund-note">
        <div className="notice-icon"><ArrowLeftRight size={17} /></div>
        <div><strong>Authoritative transfer status only</strong><p>ERA creates and verifies transfer records; external payout confirmation must not be inferred from a pending or authorized status.</p></div>
      </div>
      {createMutation.isError && <div className="notice notice-error" role="alert">{createMutation.error.message}</div>}
      {formOpen && canWrite && (
        <form className="form-panel" onSubmit={(event) => {
          event.preventDefault();
          const minorAmount = Number(amount);
          if (!sourceAccount.trim() || !destinationAccount.trim()) {
            setInputError("Enter both a source account and destination account.");
            return;
          }
          if (!Number.isSafeInteger(minorAmount) || minorAmount <= 0) {
            setInputError("Enter a positive whole number of currency minor units.");
            return;
          }
          setInputError(null);
          createMutation.mutate();
        }}>
          <div className="form-panel-heading"><div><h2>New transfer</h2><p>Amounts are integer minor units and mutations require an idempotency key.</p></div></div>
          <div className="refund-policy-grid">
            <label className="filter-control"><span>Source account</span><input className="text-input" value={sourceAccount} onChange={(event) => setSourceAccount(event.target.value)} /></label>
            <label className="filter-control"><span>Destination account</span><input className="text-input" value={destinationAccount} onChange={(event) => setDestinationAccount(event.target.value)} /></label>
            <label className="filter-control"><span>Amount · minor units</span><input className="text-input" type="number" min="1" step="1" value={amount} onChange={(event) => setAmount(event.target.value)} /></label>
          </div>
          <div className="refund-policy-grid">
            <label className="filter-control"><span>Currency</span><select className="text-input" value={currency} onChange={(event) => setCurrency(event.target.value)}>{["USD", "NGN", "GHS", "KES", "UGX", "ZAR"].map((item) => <option key={item}>{item}</option>)}</select></label>
            <label className="filter-control"><span>Description</span><input className="text-input" value={description} onChange={(event) => setDescription(event.target.value)} /></label>
          </div>
          {inputError && <div className="notice notice-error" role="alert">{inputError}</div>}
          <div className="form-actions"><span>{membership?.merchantName ?? "Selected merchant"} · {currency}</span><button className="button button-primary" type="submit" disabled={createMutation.isPending}>{createMutation.isPending ? "Creating…" : "Create transfer"}</button></div>
        </form>
      )}
      <section className="data-card">
        <div className="data-card-heading"><div><h2>Transfer records</h2><p>Most recent merchant-owned transfers.</p></div><span className="count-badge">{transfersQuery.data?.length ?? 0} records</span></div>
        {transfersQuery.isPending && <div className="table-state">Loading transfers…</div>}
        {transfersQuery.isError && <div className="table-state table-error" role="alert">{transfersQuery.error.message}</div>}
        {transfersQuery.data && transfersQuery.data.length === 0 && <div className="table-state">No transfer records are available.</div>}
        {transfersQuery.data && transfersQuery.data.length > 0 && (
          <div className="responsive-table-wrap"><table className="data-table"><thead><tr><th>Reference</th><th>Status</th><th>Amount</th><th>Route</th><th>Created</th></tr></thead><tbody>
            {transfersQuery.data.map((transfer) => (
              <tr key={transfer.id}>
                <td><code>{transfer.id}</code></td>
                <td><StatusBadge status={transfer.status} /></td>
                <td><strong>{formatMinorUnits(transfer.amountMinor)} {transfer.currency}</strong><small>minor units</small></td>
                <td><strong>{transfer.destinationAccount}</strong><small>{transfer.sourceAccount}</small></td>
                <td>{formatDate(transfer.createdAt)}</td>
              </tr>
            ))}
          </tbody></table></div>
        )}
      </section>
    </div>
  );
}

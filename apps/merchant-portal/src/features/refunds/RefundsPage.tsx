import { useQuery } from "@tanstack/react-query";
import { ArrowDownLeft } from "lucide-react";
import { Link } from "react-router-dom";
import { useState } from "react";
import { portalApi } from "../../api";
import { formatMinorUnits } from "../transactions/TransactionsPage";

function formatDate(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? "Unavailable"
    : new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(date);
}

export default function RefundsPage() {
  const [page, setPage] = useState(1);
  const refundsQuery = useQuery({
    queryKey: ["refunds", page],
    queryFn: () => portalApi.getRefunds(page, 25)
  });
  const refunds = refundsQuery.data?.refunds;
  const pagination = refundsQuery.data?.pagination;

  return (
    <div className="page-wrap">
      <div className="eyebrow">WORKSPACE</div>
      <div className="feature-heading"><div><h1>Refunds</h1><p className="page-subtitle">Ledger-backed totals by refunded payment.</p></div></div>
      <div className="notice notice-info refund-note"><div className="notice-icon"><ArrowDownLeft size={17} /></div><div><strong>Refund outcomes are tracked per request</strong><p>Completed requests are ledger-backed. Requests with uncertain provider outcomes remain reserved and must be verified before another refund is submitted.</p></div></div>
      <section className="data-card">
        <div className="data-card-heading"><div><h2>Refunded payments</h2><p>Total refunded amount aggregated from merchant ledger entries.</p></div><span className="count-badge">{pagination?.total ?? 0} payments</span></div>
        {refundsQuery.isPending && <div className="table-state">Loading ledger-backed refunds…</div>}
        {refundsQuery.isError && <div className="table-state table-error" role="alert">{refundsQuery.error.message}</div>}
        {refunds && refunds.length === 0 && <div className="table-state">No refund requests are recorded for this merchant.</div>}
        {refunds && refunds.length > 0 && (
          <div className="responsive-table-wrap">
            <table className="data-table">
              <thead><tr><th>Transaction</th><th>Outcome</th><th>Amount</th><th>Provider reference</th><th>Requested</th></tr></thead>
              <tbody>{refunds.map((refund) => (
                <tr key={refund.id}>
                  <td><Link className="transaction-reference" to={`/transactions/${encodeURIComponent(refund.transactionId)}`}>{refund.transactionId}</Link></td>
                  <td><span className={`status-pill status-${refund.status}`}>{refund.status}</span>{refund.source === "ledger_aggregate" && <small>Legacy ledger aggregate</small>}</td>
                  <td><strong>{formatMinorUnits(refund.amountMinor)} {refund.currency}</strong><small>minor units</small></td>
                  <td><code>{refund.providerReference ?? "Not recorded"}</code></td>
                  <td>{formatDate(refund.createdAt)}{refund.lastError && <small>{refund.lastError}</small>}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        )}
        {pagination && pagination.totalPages > 1 && <div className="pagination-bar"><span>Page {pagination.page} of {pagination.totalPages} · {pagination.total} refund requests</span><div><button className="button button-secondary" disabled={pagination.page <= 1 || refundsQuery.isFetching} onClick={() => setPage((current) => current - 1)}>Previous</button><button className="button button-secondary" disabled={pagination.page >= pagination.totalPages || refundsQuery.isFetching} onClick={() => setPage((current) => current + 1)}>Next</button></div></div>}
      </section>
      <div className="page-note">Unknown outcomes are intentionally not retried. Review the transaction and provider status before taking further action.</div>
    </div>
  );
}

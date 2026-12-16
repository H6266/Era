import { useQuery } from "@tanstack/react-query";
import { Activity, ArrowLeft, CalendarClock, ExternalLink } from "lucide-react";
import { Link, useParams } from "react-router-dom";
import { portalApi } from "../../api";
import { formatMinorUnits } from "../transactions/TransactionsPage";

function formatDate(value: string | undefined): string {
  if (!value) return "Not recorded";
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? "Unavailable"
    : new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(date);
}

function formatBatchType(value: string): string {
  return value.replaceAll("_", " ").toUpperCase();
}

export default function SettlementsPage() {
  const { id } = useParams();
  const listQuery = useQuery({
    queryKey: ["settlements"],
    queryFn: () => portalApi.getSettlements(),
    enabled: !id
  });
  const detailQuery = useQuery({
    queryKey: ["settlement", id],
    queryFn: () => portalApi.getSettlement(id!),
    enabled: Boolean(id)
  });

  if (id) {
    const settlement = detailQuery.data;
    return (
      <div className="page-wrap">
        <Link to="/settlements" className="back-link"><ArrowLeft size={15} /> Back to settlements</Link>
        <div className="eyebrow">FINANCIAL RECORD</div>
        <div className="feature-heading">
          <div><h1>Settlement batch</h1><p className="page-subtitle"><code>{id}</code></p></div>
          {settlement && <span className={`status-pill status-${settlement.status}`}>{settlement.status}</span>}
        </div>
        {detailQuery.isPending && <div className="table-state">Loading settlement record…</div>}
        {detailQuery.isError && <div className="notice notice-error" role="alert">{detailQuery.error.message}</div>}
        {settlement && (
          <>
            <section className="data-card transaction-summary-card">
              <div className="transaction-total"><span>Recorded batch amount</span><strong>{formatMinorUnits(settlement.totalAmountMinor)} <small>{settlement.currency} · minor units</small></strong></div>
              <div className="transaction-meta-grid">
                <div><span>Transaction count</span><strong>{settlement.transactionCount}</strong></div>
                <div><span>Schedule</span><strong>{formatBatchType(settlement.settlementType)}</strong></div>
                <div><span>Scheduled for</span><strong>{formatDate(settlement.scheduleAt)}</strong></div>
                <div><span>Created</span><strong>{formatDate(settlement.createdAt)}</strong></div>
                <div><span>ERA batch status</span><strong>{settlement.status}</strong></div>
                <div><span>Recorded paid time</span><strong>{formatDate(settlement.paidAt)}</strong></div>
              </div>
            </section>
            <div className="notice notice-info detail-history-note">
              <div className="notice-icon"><ExternalLink size={17} /></div>
              <div><strong>Batch status is not payout confirmation</strong><p>This record reports ERA’s settlement-batch state. ERA does not expose verified external payout confirmation or settlement line items in this view.</p></div>
            </div>
          </>
        )}
      </div>
    );
  }

  return (
    <div className="page-wrap">
      <div className="eyebrow">WORKSPACE</div>
      <div className="feature-heading"><div><h1>Settlements</h1><p className="page-subtitle">Merchant-scoped settlement batches recorded by ERA.</p></div></div>
      <div className="notice notice-info refund-note">
        <div className="notice-icon"><CalendarClock size={17} /></div>
        <div><strong>Settlement records are not payout receipts</strong><p>ERA currently provides batch status and totals, not verified external bank or Mobile Money payout confirmation.</p></div>
      </div>
      <section className="data-card">
        <div className="data-card-heading"><div><h2>Recent settlement batches</h2><p>Most recent batches returned by ERA.</p></div><span className="count-badge">{listQuery.data?.length ?? 0} batches</span></div>
        {listQuery.isPending && <div className="table-state">Loading settlement batches…</div>}
        {listQuery.isError && <div className="table-state table-error" role="alert">{listQuery.error.message}</div>}
        {listQuery.data && listQuery.data.length === 0 && <div className="empty-feature"><div className="empty-icon"><Activity size={20} /></div><strong>No settlement batches are recorded</strong><p>Settlement records will appear here when generated for your merchant account.</p></div>}
        {listQuery.data && listQuery.data.length > 0 && (
          <div className="responsive-table-wrap">
            <table className="data-table">
              <thead><tr><th>Settlement batch</th><th>Status</th><th>Amount</th><th>Transactions</th><th>Schedule</th><th>Created</th></tr></thead>
              <tbody>{listQuery.data.map((settlement) => (
                <tr key={settlement.id}>
                  <td><Link className="transaction-reference" to={`/settlements/${encodeURIComponent(settlement.id)}`}>{settlement.id}</Link><small>{formatBatchType(settlement.settlementType)}</small></td>
                  <td><span className={`status-pill status-${settlement.status}`}>{settlement.status}</span></td>
                  <td><strong>{formatMinorUnits(settlement.totalAmountMinor)} {settlement.currency}</strong><small>minor units</small></td>
                  <td>{settlement.transactionCount}</td>
                  <td>{formatDate(settlement.scheduleAt)}</td>
                  <td>{formatDate(settlement.createdAt)}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}

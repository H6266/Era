import { useQuery } from "@tanstack/react-query";
import { Search } from "lucide-react";
import { useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { portalApi, type TransactionListFilters, type TransactionStatus } from "../../api";

const statuses: TransactionStatus[] = [
  "pending", "authorized", "captured", "settled", "failed",
  "refunded", "partially_refunded", "chargebacked", "cancelled"
];

export function formatMinorUnits(value: string): string {
  if (!/^-?\d+$/.test(value)) return "Unavailable";
  return BigInt(value).toLocaleString();
}

function formatDate(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? "Unavailable"
    : new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(date);
}

export default function TransactionsPage() {
  const [filters, setFilters] = useState<TransactionListFilters>({ page: 1, limit: 25 });
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState("");
  const [currency, setCurrency] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [minAmount, setMinAmount] = useState("");
  const [maxAmount, setMaxAmount] = useState("");
  const transactionsQuery = useQuery({
    queryKey: ["transactions", filters],
    queryFn: () => portalApi.getTransactions(filters)
  });

  function applyFilters(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFilters({
      page: 1,
      limit: 25,
      ...(search.trim() ? { search: search.trim() } : {}),
      ...(status ? { status: status as TransactionStatus } : {}),
      ...(currency ? { currency } : {}),
      ...(from ? { from: new Date(`${from}T00:00:00.000Z`).toISOString() } : {}),
      ...(to ? { to: new Date(`${to}T23:59:59.999Z`).toISOString() } : {}),
      ...(minAmount ? { minAmount: Number(minAmount) } : {}),
      ...(maxAmount ? { maxAmount: Number(maxAmount) } : {})
    });
  }

  const pagination = transactionsQuery.data?.pagination;

  return (
    <div className="page-wrap">
      <div className="eyebrow">WORKSPACE</div>
      <div className="feature-heading">
        <div><h1>Transactions</h1><p className="page-subtitle">Search and inspect merchant-owned payment records.</p></div>
      </div>
      <form className="filter-panel" onSubmit={applyFilters}>
        <label className="filter-search">
          <Search size={16} />
          <input aria-label="Search transactions" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Reference, customer, or description" maxLength={100} />
        </label>
        <label className="filter-control"><span>Status</span><select aria-label="Filter by status" value={status} onChange={(event) => setStatus(event.target.value)}><option value="">All statuses</option>{statuses.map((item) => <option key={item} value={item}>{item.replaceAll("_", " ")}</option>)}</select></label>
        <label className="filter-control"><span>Currency</span><select aria-label="Filter by currency" value={currency} onChange={(event) => setCurrency(event.target.value)}><option value="">All currencies</option>{["USD", "NGN", "GHS", "KES", "UGX", "ZAR"].map((item) => <option key={item}>{item}</option>)}</select></label>
        <label className="filter-control filter-date"><span>From</span><input aria-label="From date" type="date" value={from} onChange={(event) => setFrom(event.target.value)} /></label>
        <label className="filter-control filter-date"><span>To</span><input aria-label="To date" type="date" value={to} onChange={(event) => setTo(event.target.value)} /></label>
        <label className="filter-control"><span>Min amount · minor units</span><input aria-label="Minimum amount in minor units" className="filter-numeric" type="number" min="0" step="1" value={minAmount} onChange={(event) => setMinAmount(event.target.value)} /></label>
        <label className="filter-control"><span>Max amount · minor units</span><input aria-label="Maximum amount in minor units" className="filter-numeric" type="number" min="0" step="1" value={maxAmount} onChange={(event) => setMaxAmount(event.target.value)} /></label>
        <button className="button button-primary filter-submit" type="submit">Apply filters</button>
      </form>

      <section className="data-card">
        <div className="data-card-heading"><div><h2>Payment records</h2><p>Amounts are shown in the currency’s minor units as stored by ERA.</p></div><span className="count-badge">{pagination?.total ?? 0} records</span></div>
        {transactionsQuery.isPending && <div className="table-state">Loading transactions…</div>}
        {transactionsQuery.isError && <div className="table-state table-error" role="alert">{transactionsQuery.error.message}</div>}
        {transactionsQuery.data && transactionsQuery.data.transactions.length === 0 && <div className="table-state">No transactions match these filters.</div>}
        {transactionsQuery.data && transactionsQuery.data.transactions.length > 0 && (
          <div className="responsive-table-wrap">
            <table className="data-table transaction-table">
              <thead><tr><th>ERA reference</th><th>Status</th><th>Amount</th><th>Method / provider</th><th>Created</th></tr></thead>
              <tbody>{transactionsQuery.data.transactions.map((transaction) => (
                <tr key={transaction.id}>
                  <td><Link className="transaction-reference" to={`/transactions/${encodeURIComponent(transaction.id)}`}>{transaction.id}</Link><small>{transaction.providerReference ? `Provider ref: ${transaction.providerReference}` : "Provider reference unavailable"}</small></td>
                  <td><span className={`status-pill status-${transaction.status}`}>{transaction.status.replaceAll("_", " ")}</span></td>
                  <td><strong>{formatMinorUnits(transaction.amountMinor)} {transaction.currency}</strong><small>minor units</small></td>
                  <td><span className="method-name">{transaction.paymentMethod.replaceAll("_", " ")}</span><small>{transaction.provider}</small></td>
                  <td>{formatDate(transaction.createdAt)}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        )}
        {pagination && pagination.totalPages > 1 && (
          <div className="pagination-bar">
            <span>Page {pagination.page} of {pagination.totalPages} · {pagination.total} records</span>
            <div>
              <button className="button button-secondary" disabled={pagination.page <= 1 || transactionsQuery.isFetching} onClick={() => setFilters((current) => ({ ...current, page: pagination.page - 1 }))}>Previous</button>
              <button className="button button-secondary" disabled={pagination.page >= pagination.totalPages || transactionsQuery.isFetching} onClick={() => setFilters((current) => ({ ...current, page: pagination.page + 1 }))}>Next</button>
            </div>
          </div>
        )}
      </section>
      <div className="page-note">Transaction activity history and fee breakdowns are not yet available through the ERA API.</div>
    </div>
  );
}

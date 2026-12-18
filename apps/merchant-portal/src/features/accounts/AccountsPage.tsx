import { useQuery } from "@tanstack/react-query";
import { Landmark, ReceiptText, Send, ShieldCheck } from "lucide-react";
import { Link } from "react-router-dom";
import { portalApi } from "../../api";
import { formatMinorUnits } from "../../format";
import { PageHeader } from "../../components/ui/PageHeader";

export default function AccountsPage() {
  const summaryQuery = useQuery({
    queryKey: ["merchant-summary"],
    queryFn: portalApi.getMerchantSummary,
  });

  return (
    <div className="page-wrap">
      <PageHeader
        eyebrow="ACCOUNTS"
        title="Business accounts"
        description="Currency activity recorded for this merchant. ERA does not expose external bank account balances here."
      />

      <div className="notice notice-info accounts-balance-notice" role="status">
        <div className="notice-icon"><ShieldCheck size={17} /></div>
        <div>
          <strong>Account balances are unavailable</strong>
          <p>ERA needs an authoritative balance and statement service before available, pending, reserved, or payout balances can be displayed safely.</p>
        </div>
      </div>

      {summaryQuery.isPending && <div className="table-state" role="status">Loading currency activity…</div>}
      {summaryQuery.isError && <div className="table-state table-error" role="alert">{summaryQuery.error.message}</div>}
      {summaryQuery.data && summaryQuery.data.length === 0 && (
        <section className="accounts-empty">
          <span className="empty-icon"><Landmark size={20} /></span>
          <strong>No currency activity is recorded</strong>
          <p>Currency views will appear when authorized ledger activity is available.</p>
        </section>
      )}
      {summaryQuery.data && summaryQuery.data.length > 0 && (
        <section className="accounts-currency-grid" aria-label="Currency activity">
          {summaryQuery.data.map((currency) => (
            <article className="accounts-currency-card" key={currency.currency}>
              <header>
                <div className="accounts-currency-mark" aria-hidden="true">{currency.currency.slice(0, 2)}</div>
                <div><h2>{currency.currency}</h2><p>Ledger activity</p></div>
              </header>
              <dl>
                <div><dt>Captured gross</dt><dd>{formatMinorUnits(currency.capturedGrossMinor)} <small>{currency.currency}</small></dd></div>
                <div><dt>Refunded</dt><dd>{formatMinorUnits(currency.refundedMinor)} <small>{currency.currency}</small></dd></div>
                <div><dt>Pending amount</dt><dd>{formatMinorUnits(currency.pendingAmountMinor)} <small>{currency.currency}</small></dd></div>
              </dl>
              <div className="accounts-currency-actions">
                <Link to="/transactions" className="text-link">View transactions <span>→</span></Link>
                <Link to="/settlements" className="text-link">View settlement records <span>→</span></Link>
              </div>
            </article>
          ))}
        </section>
      )}

      <section className="accounts-capabilities" aria-label="Unavailable account capabilities">
        <article>
          <span className="accounts-capability-icon"><ReceiptText size={18} /></span>
          <div><h2>Statements</h2><p>Account statements require an authorized statement and document service.</p></div>
          <span className="accounts-status">Not available</span>
        </article>
        <article>
          <span className="accounts-capability-icon"><Send size={18} /></span>
          <div><h2>Internal transfers</h2><p>Account-to-account transfers require an account and balance service.</p></div>
          <span className="accounts-status">Not available</span>
        </article>
      </section>
    </div>
  );
}

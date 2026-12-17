import { useQuery } from "@tanstack/react-query";
import {
  Activity,
  ArrowDownLeft,
  ArrowLeftRight,
  BookOpenText,
  ChevronDown,
  CircleHelp,
  Code2,
  CreditCard,
  KeyRound,
  LayoutDashboard,
  LogOut,
  Menu,
  Settings,
  ShieldCheck,
  type LucideIcon,
  Webhook,
  X
} from "lucide-react";
import { useState, type ReactNode } from "react";
import {
  Link,
  NavLink,
  Navigate,
  Outlet,
  Route,
  Routes,
  useLocation,
  useNavigate
} from "react-router-dom";
import { ApiError, portalApi, type ApiScope } from "./api";
import ApiKeysPage from "./features/api-keys/ApiKeysPage";
import RefundsPage from "./features/refunds/RefundsPage";
import SettlementsPage from "./features/settlements/SettlementsPage";
import RefundSettingsPage from "./features/settings/RefundSettingsPage";
import TransfersPage from "./features/transfers/TransfersPage";
import DisputesPage from "./features/disputes/DisputesPage";
import TransactionDetailsPage from "./features/transactions/TransactionDetailsPage";
import TransactionsPage from "./features/transactions/TransactionsPage";
import WebhooksPage from "./features/webhooks/WebhooksPage";
import { SessionContext, usePortalSession } from "./session-context";
import { formatMinorUnits } from "./features/transactions/TransactionsPage";

function App() {
  const sessionQuery = useQuery({
    queryKey: ["portal-session"],
    queryFn: portalApi.getSession,
    retry: false
  });

  if (sessionQuery.isPending) {
    return (
      <main className="loading-screen" aria-label="Loading ERA Portal">
        <div className="loading-mark">E</div>
        <span className="loading-indicator" />
      </main>
    );
  }

  function DeveloperPage() {
    const developerSession = usePortalSession();
    return (
      <div className="page-wrap">
        <div className="eyebrow">DEVELOP</div>
        <h1>Developer tools</h1>
        <p className="page-subtitle">Manage the credentials and event destinations used by your integration.</p>
        <div className="developer-grid">
          {developerSession.scopes.includes("api_keys:read") && <Link className="developer-card" to="/api-keys">
            <span className="developer-card-icon"><KeyRound size={19} /></span>
            <strong>API keys</strong>
            <p>Create, rotate, and revoke scoped credentials. New secrets are shown once.</p>
            <span className="developer-card-link">Manage API keys <span>→</span></span>
          </Link>}
          {developerSession.scopes.includes("webhooks:read") && <Link className="developer-card" to="/webhooks">
            <span className="developer-card-icon"><Webhook size={19} /></span>
            <strong>Webhooks</strong>
            <p>Configure event endpoints, review delivery attempts, and replay eligible failures.</p>
            <span className="developer-card-link">Manage webhooks <span>→</span></span>
          </Link>}
          <div className="developer-card developer-card-muted">
            <span className="developer-card-icon"><BookOpenText size={19} /></span>
            <strong>API reference</strong>
            <p>Documentation will be linked here when the portal deployment serves the current API contract.</p>
            <span className="developer-card-status">Not connected</span>
          </div>
        </div>
      </div>
    );
  }

  if (sessionQuery.isError) {
    if (sessionQuery.error instanceof ApiError && sessionQuery.error.status === 401) {
      return (
        <Routes>
          <Route path="/login" element={<LoginPage />} />
          <Route path="*" element={<Navigate to="/login" replace />} />
        </Routes>
      );
    }
    return <ErrorScreen message={sessionQuery.error.message} />;
  }

  return (
    <SessionContext.Provider value={sessionQuery.data}>
      <Routes>
        <Route element={<PortalLayout />}>
          <Route index element={<OverviewPage />} />
          <Route path="/transactions" element={<ScopeRequired scope="payments:read"><TransactionsPage /></ScopeRequired>} />
          <Route path="/transactions/:id" element={<ScopeRequired scope="payments:read"><TransactionDetailsPage /></ScopeRequired>} />
          <Route path="/refunds" element={<ScopeRequired scope="refunds:read"><RefundsPage /></ScopeRequired>} />
          <Route path="/transfers" element={<ScopeRequired scope="transfers:read"><TransfersPage /></ScopeRequired>} />
          <Route path="/settlements" element={<ScopeRequired scope="settlements:read"><SettlementsPage /></ScopeRequired>} />
          <Route path="/settlements/:id" element={<ScopeRequired scope="settlements:read"><SettlementsPage /></ScopeRequired>} />
          <Route path="/reconciliation" element={<UnavailablePage title="Reconciliation" />} />
          <Route path="/disputes" element={<ScopeRequired scope="chargebacks:write"><DisputesPage /></ScopeRequired>} />
          <Route path="/api-keys" element={<ScopeRequired scope="api_keys:read"><ApiKeysPage /></ScopeRequired>} />
          <Route path="/webhooks" element={<ScopeRequired scope="webhooks:read"><WebhooksPage /></ScopeRequired>} />
          <Route path="/developer" element={<ScopeRequired anyOf={["api_keys:read", "webhooks:read"]}><DeveloperPage /></ScopeRequired>} />
          <Route path="/settings" element={<ScopeRequired anyOf={["policies:read", "policies:write"]}><RefundSettingsPage /></ScopeRequired>} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Route>
      </Routes>
    </SessionContext.Provider>
  );
}

function LoginPage() {
  const authStatus = useQuery({
    queryKey: ["portal-auth-status"],
    queryFn: portalApi.getAuthStatus,
    retry: false
  });
  const signInError = new URLSearchParams(window.location.search).get("error");
  const signInMessages: Record<string, string> = {
    sign_in_failed: "Sign-in could not be completed. Please try again.",
    sign_in_expired: "Your sign-in request expired. Please start again.",
    verified_email_required: "Your identity provider must return a verified email address.",
    access_not_provisioned: "Your verified account does not have an active ERA merchant membership."
  };

  return (
    <main className="login-page">
      <div className="login-card">
        <div className="brand-lockup">
          <div className="brand-mark">E</div>
          <span>ERA</span>
        </div>
        <div className="login-eyebrow">MERCHANT PORTAL</div>
        <h1>Your business,<br />in clear view.</h1>
        <p>Sign in securely to manage payments, developer tools, and your ERA account.</p>
        {signInError && (
          <div className="notice notice-error" role="alert">
            {signInMessages[signInError] ?? "Sign-in could not be completed."}
          </div>
        )}
        {authStatus.isError && (
          <div className="notice notice-error" role="alert">
            Secure sign-in status could not be verified. Please try again later.
          </div>
        )}
        {authStatus.data?.configured === false && (
          <div className="notice notice-error" role="status">
            Secure sign-in is not configured. Contact your ERA administrator.
          </div>
        )}
        <button
          className="button button-primary login-button"
          disabled={authStatus.isPending || authStatus.isError || !authStatus.data?.configured}
          onClick={() => portalApi.startLogin()}
        >
          {authStatus.isPending ? "Checking secure sign-in…" : "Continue with secure sign-in"}
          <ShieldCheck size={17} />
        </button>
        <div className="login-footnote">
          <ShieldCheck size={15} />
          Protected by your organisation's identity provider
        </div>
      </div>
      <div className="login-aside">
        <div className="aside-glow" />
        <div className="aside-content">
          <div className="aside-kicker"><span /> PAYMENT INFRASTRUCTURE</div>
          <h2>Built for the<br />business you’re<br /><em>building.</em></h2>
          <p>One reliable place to see what’s moving, what’s settled, and what needs your attention.</p>
          <div className="aside-rail">
            <span>Payments</span><i /><span>Visibility</span><i /><span>Control</span>
          </div>
        </div>
        <div className="aside-footer">© ERA · FINANCIAL INFRASTRUCTURE</div>
      </div>
    </main>
  );
}

const primaryNavigation: Array<{ label: string; to: string; icon: LucideIcon; scope: ApiScope }> = [
  { label: "Overview", to: "/", icon: LayoutDashboard, scope: "payments:read" },
  { label: "Transactions", to: "/transactions", icon: CreditCard, scope: "payments:read" },
  { label: "Refunds", to: "/refunds", icon: ArrowDownLeft, scope: "refunds:read" },
  { label: "Transfers", to: "/transfers", icon: ArrowLeftRight, scope: "transfers:read" },
  { label: "Settlements", to: "/settlements", icon: Activity, scope: "settlements:read" },
  { label: "Reconciliation", to: "/reconciliation", icon: ShieldCheck, scope: "reconciliation:read" },
  { label: "Disputes", to: "/disputes", icon: CircleHelp, scope: "chargebacks:write" }
];

function PortalLayout() {
  const session = usePortalSession();
  const [mobileOpen, setMobileOpen] = useState(false);
  const [merchantMenuOpen, setMerchantMenuOpen] = useState(false);
  const [logoutError, setLogoutError] = useState<string | null>(null);
  const [merchantSwitchError, setMerchantSwitchError] = useState<string | null>(null);
  const navigate = useNavigate();
  const location = useLocation();
  const merchant = session.memberships.find((item) => item.merchantId === session.selectedMerchantId);
  const canReadApiKeys = session.scopes.includes("api_keys:read");
  const canReadWebhooks = session.scopes.includes("webhooks:read");
  const canReadPolicies = session.scopes.includes("policies:read") || session.scopes.includes("policies:write");
  const currentPage = [
    ...primaryNavigation,
    { label: "Webhooks", to: "/webhooks" },
    { label: "API keys", to: "/api-keys" },
    { label: "Developer tools", to: "/developer" },
    { label: "Settings", to: "/settings" }
  ].find((item) => item.to === location.pathname)?.label ?? "Workspace";

  async function handleLogout() {
    try {
      await portalApi.logout(session.csrfToken);
      navigate("/login", { replace: true });
      window.location.reload();
    } catch (error) {
      setLogoutError(error instanceof Error ? error.message : "Sign-out failed");
    }
  }

  return (
    <div className="portal-shell">
      {mobileOpen && <button className="mobile-backdrop" aria-label="Close navigation" onClick={() => setMobileOpen(false)} />}
      <aside className={`sidebar ${mobileOpen ? "sidebar-open" : ""}`}>
        <div className="sidebar-brand">
          <div className="brand-mark">E</div>
          <span>ERA</span>
          <span className="brand-label">MERCHANT</span>
          <button className="mobile-close" aria-label="Close navigation" onClick={() => setMobileOpen(false)}><X size={18} /></button>
        </div>
        <div className="merchant-switcher-wrap">
          <button className="merchant-switcher" onClick={() => setMerchantMenuOpen((open) => !open)} aria-expanded={merchantMenuOpen}>
            <span className="merchant-avatar">{merchant?.merchantName.slice(0, 1).toUpperCase() ?? "M"}</span>
            <span className="merchant-switcher-text">
              <strong>{merchant?.merchantName ?? "Your business"}</strong>
              <small>Merchant account</small>
            </span>
            <ChevronDown size={16} />
          </button>
          {merchantMenuOpen && session.memberships.length > 1 && (
            <div className="merchant-menu">
              {session.memberships.map((membership) => (
                <button
                  key={membership.merchantId}
                  onClick={async () => {
                    try {
                      await portalApi.selectMerchant(membership.merchantId, session.csrfToken);
                      window.location.reload();
                    } catch (error) {
                      setMerchantSwitchError(error instanceof Error ? error.message : "Merchant selection failed");
                    }
                  }}
                >
                  {membership.merchantName}
                </button>
              ))}
            </div>
          )}
        </div>
        <nav className="main-nav" aria-label="Main navigation">
          <div className="nav-section-label">WORKSPACE</div>
          {primaryNavigation.filter((item) => session.scopes.includes(item.scope)).map(({ label, to, icon: Icon }) => (
            <NavLink key={to} to={to} end={to === "/"} className={({ isActive }) => `nav-link ${isActive ? "nav-link-active" : ""}`} onClick={() => setMobileOpen(false)}>
              <Icon size={17} strokeWidth={1.8} /><span>{label}</span>
            </NavLink>
          ))}
          {(canReadApiKeys || canReadWebhooks) && <div className="nav-section-label nav-section-spaced">DEVELOP</div>}
          {canReadWebhooks && <NavLink to="/webhooks" className={({ isActive }) => `nav-link ${isActive ? "nav-link-active" : ""}`} onClick={() => setMobileOpen(false)}>
            <Webhook size={17} strokeWidth={1.8} /><span>Webhooks</span>
          </NavLink>}
          {(canReadApiKeys || canReadWebhooks) && <NavLink to="/developer" className={({ isActive }) => `nav-link ${isActive ? "nav-link-active" : ""}`} onClick={() => setMobileOpen(false)}>
            <Code2 size={17} strokeWidth={1.8} /><span>Developer tools</span>
          </NavLink>}
          {canReadApiKeys && <NavLink to="/api-keys" className={({ isActive }) => `nav-link ${isActive ? "nav-link-active" : ""}`} onClick={() => setMobileOpen(false)}>
            <KeyRound size={17} strokeWidth={1.8} /><span>API keys</span>
          </NavLink>}
        </nav>
        <div className="sidebar-bottom">
          {canReadPolicies && <NavLink to="/settings" className={({ isActive }) => `nav-link ${isActive ? "nav-link-active" : ""}`} onClick={() => setMobileOpen(false)}>
            <Settings size={17} strokeWidth={1.8} /><span>Settings</span>
          </NavLink>}
          <div className="sidebar-divider" />
          <div className="profile-row">
            <div className="profile-avatar">{session.user.displayName.slice(0, 1).toUpperCase()}</div>
            <div className="profile-info"><strong>{session.user.displayName}</strong><small>{session.user.email}</small></div>
            <button className="icon-button" title="Sign out" aria-label="Sign out" onClick={() => void handleLogout()}><LogOut size={16} /></button>
          </div>
        </div>
      </aside>
      <main className="main-area">
        <header className="topbar">
          <button className="mobile-menu" aria-label="Open navigation" onClick={() => setMobileOpen(true)}><Menu size={20} /></button>
          <div className="breadcrumb"><span>Merchant Portal</span><span className="breadcrumb-separator">/</span><strong>{currentPage}</strong></div>
          <div className="topbar-right">
            <span className={`environment-badge environment-${session.environment}`}>
              {session.environment !== "unknown" && <span />}
              {session.environment === "unknown" ? "ENVIRONMENT NOT SET" : session.environment.toUpperCase()}
            </span>
            <div className="topbar-avatar">{session.user.displayName.slice(0, 1).toUpperCase()}</div>
          </div>
        </header>
        <div className="page-content">
          {logoutError && <div className="notice notice-error page-alert" role="alert">{logoutError}</div>}
          {merchantSwitchError && <div className="notice notice-error page-alert" role="alert">{merchantSwitchError}</div>}
          <Outlet />
        </div>
      </main>
    </div>
  );
}

function ScopeRequired({
  scope,
  anyOf,
  children
}: {
  scope?: ApiScope;
  anyOf?: ApiScope[];
  children: ReactNode;
}) {
  const session = usePortalSession();
  const permitted = scope
    ? session.scopes.includes(scope)
    : anyOf?.some((requiredScope) => session.scopes.includes(requiredScope)) ?? false;
  if (!permitted) {
    return (
      <div className="page-wrap">
        <div className="eyebrow">ACCESS CONTROL</div>
        <h1>Access not available</h1>
        <div className="notice notice-info" role="status">
          <div className="notice-icon"><ShieldCheck size={17} /></div>
          <div><strong>Your merchant role does not grant this view</strong><p>Ask a merchant administrator to review your access. ERA still enforces permissions for every API request.</p></div>
        </div>
      </div>
    );
  }
  return <>{children}</>;
}

function OverviewPage() {
  const session = usePortalSession();
  const merchant = session.memberships.find((item) => item.merchantId === session.selectedMerchantId);
  const summaryQuery = useQuery({
    queryKey: ["merchant-summary"],
    queryFn: portalApi.getMerchantSummary
  });
  const recentTransactionsQuery = useQuery({
    queryKey: ["transactions", { limit: 5, page: 1 }],
    queryFn: () => portalApi.getTransactions({ limit: 5, page: 1 })
  });

  return (
    <div className="page-wrap">
      <div className="page-heading-row">
        <div>
          <div className="eyebrow">OVERVIEW</div>
          <h1>Good to see you, {session.user.displayName.split(" ")[0]}.</h1>
          <p className="page-subtitle">A clear view of activity for {merchant?.merchantName ?? "your business"}.</p>
        </div>
        <div className="date-filter">Financial summary unavailable</div>
      </div>
      <section className="welcome-panel">
        <div className="welcome-copy">
          <div className="welcome-overline"><span /> ERA MERCHANT WORKSPACE</div>
          <h2>Your payment operations,<br /><span>in one place.</span></h2>
          <p>Connect your business to ERA’s payment infrastructure and manage your integration from here.</p>
          <Link className="button button-dark" to="/developer">Explore developer tools <Code2 size={16} /></Link>
        </div>
        <div className="welcome-visual" aria-hidden="true">
          <div className="visual-ring visual-ring-outer" />
          <div className="visual-ring visual-ring-inner" />
          <div className="visual-core"><div className="visual-e">E</div><span>ERA</span></div>
          <div className="visual-node node-top" />
          <div className="visual-node node-right" />
          <div className="visual-node node-bottom" />
          <div className="visual-node node-left" />
          <div className="visual-orbit orbit-one" />
          <div className="visual-orbit orbit-two" />
        </div>
      </section>
      <div className="section-heading">
        <div><h2>Business activity</h2><p>Ledger-backed capture and transaction data from ERA.</p></div>
      </div>
      {summaryQuery.isPending && <div className="table-state" role="status">Loading financial summary…</div>}
      {summaryQuery.isError && <div className="notice notice-error" role="alert">{summaryQuery.error.message}</div>}
      {summaryQuery.data?.length === 0 && <div className="notice notice-info" role="status"><div className="notice-icon"><Activity size={17} /></div><div><strong>No transaction summary yet</strong><p>ERA has no ledger-backed merchant activity to summarize.</p></div></div>}
      {summaryQuery.data && summaryQuery.data.length > 0 && (
        <div className="currency-summary-list">
          {summaryQuery.data.map((currency) => (
            <section className="currency-summary-card" key={currency.currency}>
              <div className="currency-summary-heading"><span className="currency-code">{currency.currency}</span><span>{currency.transactionCount} transactions · {currency.capturedCount} captured</span></div>
              <div className="currency-summary-grid">
                <div><small>Captured gross · minor units</small><strong>{formatMinorUnits(currency.capturedGrossMinor)} {currency.currency}</strong></div>
                <div><small>Refunded · minor units</small><strong>{formatMinorUnits(currency.refundedMinor)} {currency.currency}</strong></div>
                <div><small>Captured less refunds · minor units</small><strong>{formatMinorUnits(currency.netCapturedMinor)} {currency.currency}</strong></div>
                <div><small>Pending value · minor units</small><strong>{formatMinorUnits(currency.pendingAmountMinor)} {currency.currency}</strong><span>{currency.pendingCount} pending / authorized</span></div>
              </div>
            </section>
          ))}
        </div>
      )}
      <div className="notice notice-info summary-balance-note" role="status"><div className="notice-icon"><ShieldCheck size={17} /></div><div><strong>Balances are not displayed</strong><p>ERA does not yet expose an authoritative available/pending balance endpoint. Settlement status is not a confirmed external payout.</p></div></div>
      <section className="overview-lower">
        <div className="activity-card">
          <div className="card-heading"><div><h3>Recent activity</h3><p>Latest merchant events</p></div><Link to="/transactions" className="text-link">View transactions <span>→</span></Link></div>
          {recentTransactionsQuery.isPending && <div className="empty-activity"><span className="loading-indicator" /></div>}
          {recentTransactionsQuery.isError && <div className="table-state table-error" role="alert">{recentTransactionsQuery.error.message}</div>}
          {recentTransactionsQuery.data?.transactions.length === 0 && <div className="empty-activity"><div className="empty-icon"><Activity size={20} /></div><strong>No recent transactions</strong><p>New payment records will appear here when available.</p></div>}
          {recentTransactionsQuery.data && recentTransactionsQuery.data.transactions.length > 0 && (
            <div className="recent-list">
              {recentTransactionsQuery.data.transactions.map((transaction) => (
                <Link key={transaction.id} to={`/transactions/${encodeURIComponent(transaction.id)}`} className="recent-item">
                  <span className="recent-item-icon"><CreditCard size={15} /></span>
                  <span className="recent-item-description"><strong>{transaction.description || transaction.id}</strong><small>{transaction.paymentMethod.replaceAll("_", " ")} · {formatDate(transaction.createdAt)}</small></span>
                  <span className="recent-item-value"><strong>{formatMinorUnits(transaction.amountMinor)} {transaction.currency}</strong><small>{transaction.status.replaceAll("_", " ")}</small></span>
                </Link>
              ))}
            </div>
          )}
        </div>
        <div className="quick-card">
          <h3>Get started</h3><p>Move your integration forward.</p>
          <Link to="/developer" className="quick-link"><span className="quick-link-icon"><Code2 size={17} /></span><span><strong>Set up your integration</strong><small>API keys and webhooks</small></span><span className="quick-arrow">↗</span></Link>
          <Link to="/webhooks" className="quick-link"><span className="quick-link-icon"><Webhook size={17} /></span><span><strong>Configure webhooks</strong><small>Receive event notifications</small></span><span className="quick-arrow">↗</span></Link>
        </div>
      </section>
      <footer className="page-footer"><span>ERA MERCHANT PORTAL</span><span>Financial data is shown only when returned by verified ERA services.</span></footer>
    </div>
  );
}

function formatDate(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? "Unavailable"
    : new Intl.DateTimeFormat(undefined, { dateStyle: "medium" }).format(date);
}

function UnavailablePage({ title }: { title: string }) {
  return (
    <div className="page-wrap">
      <div className="eyebrow">WORKSPACE</div>
      <h1>{title}</h1>
      <p className="page-subtitle">This workspace is not available until the supporting ERA API workflow is ready.</p>
      <div className="notice notice-info" role="status">
        <div className="notice-icon"><Activity size={17} /></div>
        <div><strong>Connected data is required</strong><p>This page will only be enabled when ERA can provide and authorize the underlying data. No demonstration or estimated financial data is shown.</p></div>
      </div>
    </div>
  );
}

function ErrorScreen({ message }: { message: string }) {
  return (
    <main className="error-screen">
      <div className="brand-mark">E</div>
      <h1>ERA is having trouble connecting</h1>
      <p>{message}</p>
      <button className="button button-primary" onClick={() => window.location.reload()}>Try again</button>
    </main>
  );
}

export default App;

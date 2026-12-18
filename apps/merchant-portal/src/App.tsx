import { useQuery } from "@tanstack/react-query";
import {
  BookOpenText,
  Code2,
  CreditCard,
  KeyRound,
  ShieldCheck,
  Activity,
  Webhook
} from "lucide-react";
import { lazy, Suspense, useState, type ReactNode } from "react";
import {
  Link,
  Navigate,
  Route,
  Routes,
  useLocation,
} from "react-router-dom";
import { ApiError, portalApi, type ApiScope, type PortalAuthProvider } from "./api";
import { SessionContext, usePortalSession } from "./session-context";
import { formatMinorUnits } from "./format";
import AppLayout from "./components/layout/AppLayout";
import DemoPortal from "./DemoPortal";
import AdminDemoPortal from "./AdminDemoPortal";
import PlatformAdminConsole from "./PlatformAdminConsole";
import { Card, CardHeader } from "./components/ui/Card";
import { PageHeader } from "./components/ui/PageHeader";
import { StatusBadge } from "./components/ui/StatusBadge";

const ApiKeysPage = lazy(() => import("./features/api-keys/ApiKeysPage"));
const RefundsPage = lazy(() => import("./features/refunds/RefundsPage"));
const SettlementsPage = lazy(() => import("./features/settlements/SettlementsPage"));
const RefundSettingsPage = lazy(() => import("./features/settings/RefundSettingsPage"));
const SecurityActivityPage = lazy(() => import("./features/settings/SecurityActivityPage"));
const TransfersPage = lazy(() => import("./features/transfers/TransfersPage"));
const DisputesPage = lazy(() => import("./features/disputes/DisputesPage"));
const ReconciliationPage = lazy(() => import("./features/reconciliation/ReconciliationPage"));
const TransactionDetailsPage = lazy(() => import("./features/transactions/TransactionDetailsPage"));
const TransactionsPage = lazy(() => import("./features/transactions/TransactionsPage"));
const WebhooksPage = lazy(() => import("./features/webhooks/WebhooksPage"));

function FeatureLoading() {
  return (
    <div className="era-state" role="status" aria-live="polite">
      <span className="era-loading-spinner" aria-hidden="true" />
      <strong>Loading ERA workspace</strong>
    </div>
  );
}

function App() {
  const location = useLocation();
  const isAdminPath = location.pathname === "/admin" || location.pathname.startsWith("/admin/");
  const isDemoPath = location.pathname === "/demo" || location.pathname.startsWith("/demo/");
  const isAdminDemoPath = location.pathname === "/admin-demo" || location.pathname.startsWith("/admin-demo/");
  const sessionQuery = useQuery({
    queryKey: ["portal-session"],
    queryFn: portalApi.getSession,
    retry: false,
    enabled: !isDemoPath && !isAdminPath && !isAdminDemoPath,
  });

  if (isAdminPath) return <PlatformAdminConsole />;
  if (isAdminDemoPath) {
    return import.meta.env.DEV ? <AdminDemoPortal /> : <Navigate to="/login" replace />;
  }
  if (isDemoPath) {
    return import.meta.env.DEV ? <DemoPortal /> : <Navigate to="/login" replace />;
  }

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
        <PageHeader eyebrow="DEVELOP" title="Developer tools" description="Manage the credentials and event destinations used by your integration." />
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
          <a className="developer-card" href="https://github.com/H6266/Era/blob/main/docs/openapi.yaml" target="_blank" rel="noreferrer">
            <span className="developer-card-icon"><BookOpenText size={19} /></span>
            <strong>API reference</strong>
            <p>Browse ERA’s OpenAPI contract, including routes, request formats, and response schemas.</p>
            <span className="developer-card-link">View API contract <span>↗</span></span>
          </a>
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
      <Suspense fallback={<FeatureLoading />}>
        <Routes>
          <Route element={<AppLayout />}>
            <Route index element={<OverviewPage />} />
            <Route path="/transactions" element={<ScopeRequired scope="payments:read"><TransactionsPage /></ScopeRequired>} />
            <Route path="/transactions/:id" element={<ScopeRequired scope="payments:read"><TransactionDetailsPage /></ScopeRequired>} />
            <Route path="/refunds" element={<ScopeRequired scope="refunds:read"><RefundsPage /></ScopeRequired>} />
            <Route path="/transfers" element={<ScopeRequired scope="transfers:read"><TransfersPage /></ScopeRequired>} />
            <Route path="/settlements" element={<ScopeRequired scope="settlements:read"><SettlementsPage /></ScopeRequired>} />
            <Route path="/settlements/:id" element={<ScopeRequired scope="settlements:read"><SettlementsPage /></ScopeRequired>} />
            <Route path="/reconciliation" element={<ScopeRequired scope="reconciliation:read"><ReconciliationPage /></ScopeRequired>} />
            <Route path="/disputes" element={<ScopeRequired scope="chargebacks:write"><DisputesPage /></ScopeRequired>} />
            <Route path="/api-keys" element={<ScopeRequired scope="api_keys:read"><ApiKeysPage /></ScopeRequired>} />
            <Route path="/webhooks" element={<ScopeRequired scope="webhooks:read"><WebhooksPage /></ScopeRequired>} />
            <Route path="/developer" element={<ScopeRequired anyOf={["api_keys:read", "webhooks:read"]}><DeveloperPage /></ScopeRequired>} />
            <Route path="/settings" element={<ScopeRequired anyOf={["policies:read", "policies:write"]}><RefundSettingsPage /></ScopeRequired>} />
            <Route path="/security" element={<SecurityActivityPage />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Route>
        </Routes>
      </Suspense>
    </SessionContext.Provider>
  );
}

function LoginPage() {
  const [intent, setIntent] = useState<"login" | "signup">("login");
  const authStatus = useQuery({
    queryKey: ["portal-auth-status"],
    queryFn: portalApi.getAuthStatus,
    retry: false
  });
  const signInError = new URLSearchParams(window.location.search).get("error");
  const signInStatus = new URLSearchParams(window.location.search).get("status");
  const signInMessages: Record<string, string> = {
    sign_in_failed: "Sign-in could not be completed. Please try again.",
    sign_in_expired: "Your sign-in request expired. Please start again.",
    verified_email_required: "Your identity provider must return a verified email address.",
    access_not_provisioned: "This verified email does not have approved merchant access yet. If you have requested access, wait for an ERA administrator to review it.",
    provider_unavailable: "ERA could not reach the configured sign-in provider. Check your connection or try again shortly.",
    authentication_not_configured: "Secure sign-in is not configured for this ERA environment. Contact an ERA administrator."
  };
  const providers: Array<{ provider: PortalAuthProvider; label: string }> = [
    { provider: "google", label: "Google (Gmail)" },
    { provider: "apple", label: "Apple" }
  ];
  const configuredProviders = providers.filter(({ provider }) =>
    authStatus.data?.providers[provider] === true
  );
  const customProviderConfigured = authStatus.data?.providers.custom === true;
  const missingSessionConfiguration = authStatus.data?.missingConfiguration?.session ?? [];
  const missingCustomProviderConfiguration =
    authStatus.data?.missingConfiguration?.providers?.custom ?? [];
  const authConfigurationMissing = [
    ...missingSessionConfiguration,
    ...missingCustomProviderConfiguration,
  ];

  return (
    <main className="login-page">
      <div className="login-card">
        <div className="brand-lockup">
          <div className="brand-mark">E</div>
          <span>ERA</span>
        </div>
        <div className="login-eyebrow">MERCHANT PORTAL</div>
        <div className="login-journey" role="group" aria-label="Choose an account action">
          <button
            type="button"
            className={intent === "login" ? "login-journey-active" : ""}
            aria-pressed={intent === "login"}
            onClick={() => setIntent("login")}
          >
            Sign in
          </button>
          <button
            type="button"
            className={intent === "signup" ? "login-journey-active" : ""}
            aria-pressed={intent === "signup"}
            onClick={() => setIntent("signup")}
          >
            Request access
          </button>
        </div>
        <h1 aria-label={intent === "signup" ? "Request access to ERA" : "Welcome back to ERA"}>
          {intent === "signup" ? <>Request access<br />to ERA.</> : <>Welcome back<br />to ERA.</>}
        </h1>
        <p>{intent === "signup"
          ? "Verify your email with an approved sign-in method. An administrator must approve your merchant access before you can enter the portal."
          : "Continue securely with your organisation’s identity provider to open your merchant workspace."}</p>
        {signInError && (
          <div className="notice notice-error" role="alert">
            {signInMessages[signInError] ?? "Sign-in could not be completed."}
          </div>
        )}
        {signInStatus === "access_request_submitted" && (
          <div className="notice notice-success" role="status">
            Your access request was recorded. An ERA administrator must approve your merchant membership before you can sign in.
          </div>
        )}
        {authStatus.isPending && (
          <div className="login-status" role="status">
            <span className="loading-indicator" aria-hidden="true" />
            Checking secure sign-in options…
          </div>
        )}
        {authStatus.isError && (
          <div className="notice notice-error login-status-error" role="alert">
            <div>
              <strong>Sign-in options could not be checked.</strong>
              <p>ERA could not confirm whether authentication is available. Try checking again.</p>
              <button className="login-retry" type="button" onClick={() => void authStatus.refetch()}>
                Check again
              </button>
            </div>
          </div>
        )}
        <div className="login-provider-list">
          {configuredProviders.map(({ provider, label }) => {
            return (
              <button
                key={provider}
                className="button button-secondary login-provider-button"
                onClick={() => portalApi.startLogin(provider, intent)}
              >
                {intent === "signup" ? "Request access with" : "Continue with"} {label}
              </button>
            );
          })}
          {customProviderConfigured && (
            <button
              className="button button-primary login-button"
              onClick={() => portalApi.startLogin("custom", intent)}
            >
              {intent === "signup" ? "Continue to request access" : "Continue with secure sign-in"}
              <ShieldCheck size={17} />
            </button>
          )}
          {authStatus.data?.configured && customProviderConfigured && (
            <p className="login-provider-help">
              Google, Apple, and other sign-in options configured by your organisation appear on the secure sign-in page.
            </p>
          )}
        </div>
        {import.meta.env.DEV && (
          <div className="demo-preview-offer">
            <p>Preview either workspace with fictional data. Nothing is sent to ERA.</p>
            <div className="demo-preview-links">
              <Link className="button button-secondary" to="/demo">Open user demo</Link>
              <Link className="button button-secondary" to="/admin-demo">Open admin demo</Link>
            </div>
          </div>
        )}
        {authStatus.data?.configured === false && !authStatus.isPending && !authStatus.isError && (
          <div className="notice notice-info login-unavailable" role="status">
            <ShieldCheck size={17} aria-hidden="true" />
            <div>
              <strong>Secure sign-in is not available yet.</strong>
              <p>An ERA administrator must configure a verified identity provider and session settings. Access requests remain unavailable until then.</p>
              <details>
                <summary>Configuration details for an administrator</summary>
                <ul>
                  {missingSessionConfiguration.map((name) => <li key={name}>{name} is missing.</li>)}
                  {authConfigurationMissing.length > missingSessionConfiguration.length && (
                    <li>For Auth0 OIDC, configure: {missingCustomProviderConfiguration.join(", ")}.</li>
                  )}
                  {authStatus.data.invalidConfiguration.map((name) => <li key={name}>Check the {name} configuration.</li>)}
                </ul>
              </details>
              <button className="login-retry" type="button" onClick={() => void authStatus.refetch()}>
                Check again
              </button>
            </div>
          </div>
        )}
        {authStatus.data?.configured && configuredProviders.length === 0 && !customProviderConfigured && (
          <div className="notice notice-info login-unavailable" role="status">
            <ShieldCheck size={17} aria-hidden="true" />
            <div>
              <strong>No sign-in method is available.</strong>
              <p>Contact an ERA administrator to configure an identity provider.</p>
              <button className="login-retry" type="button" onClick={() => void authStatus.refetch()}>
                Check again
              </button>
            </div>
          </div>
        )}
        {intent === "signup" && authStatus.data?.configured && (
          <p className="login-approval-note">
            Requesting access does not create an account or grant access to merchant information. Approval is required.
          </p>
        )}
        <div className="login-footnote">
          <ShieldCheck size={15} />
          ERA verifies merchant membership after identity verification
        </div>
        <Link className="staff-console-link" to="/admin">ERA staff? Open the platform admin console</Link>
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
      <PageHeader
        eyebrow="OVERVIEW"
        title={`Good to see you, ${session.user.displayName.split(" ")[0]}.`}
        description={`A clear view of activity for ${merchant?.merchantName ?? "your business"}.`}
        actions={<span className="era-meta-control">Live data from ERA</span>}
      />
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
            <Card className="currency-summary-card" key={currency.currency}>
              <CardHeader
                title={`${currency.currency} activity`}
                description={`${currency.transactionCount} transactions · ${currency.capturedCount} captured`}
              />
              <div className="currency-summary-counts">
                <div><small>Transactions</small><strong>{currency.transactionCount}</strong></div>
                <div><small>Pending / authorized</small><strong>{currency.pendingCount}</strong></div>
                <div><small>Captured</small><strong>{currency.capturedCount}</strong></div>
                <div><small>Failed</small><strong>{currency.failedCount}</strong></div>
              </div>
              <div className="currency-summary-grid">
                <div><small>Captured gross · minor units</small><strong>{formatMinorUnits(currency.capturedGrossMinor)} {currency.currency}</strong></div>
                <div><small>Refunded · minor units</small><strong>{formatMinorUnits(currency.refundedMinor)} {currency.currency}</strong></div>
                <div><small>Captured less refunds · minor units</small><strong>{formatMinorUnits(currency.netCapturedMinor)} {currency.currency}</strong></div>
                <div><small>Pending value · minor units</small><strong>{formatMinorUnits(currency.pendingAmountMinor)} {currency.currency}</strong></div>
              </div>
            </Card>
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
                  <span className="recent-item-value"><strong>{formatMinorUnits(transaction.amountMinor)} {transaction.currency}</strong><StatusBadge status={transaction.status} /></span>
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

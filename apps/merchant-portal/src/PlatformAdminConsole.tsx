import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent, type ReactNode } from "react";
import { Link } from "react-router-dom";
import {
  Activity,
  Building2,
  ClipboardCheck,
  FileClock,
  KeyRound,
  LogOut,
  ShieldCheck,
  Users,
} from "lucide-react";
import {
  platformAdminApi,
  PlatformAdminApiError,
  type AdminAccessRequest,
  type AdminAuthStatus,
  type AdminMembership,
  type AdminRole,
  type AdminSession,
} from "./platform-admin-api";

type AdminView = "overview" | "requests" | "memberships" | "merchants" | "audit";
const roles: AdminRole[] = ["owner", "admin", "developer", "finance", "viewer"];

function Loading({ label }: { label: string }) {
  return <div className="admin-loading" role="status">{label}</div>;
}

function ErrorNotice({ error }: { error: unknown }) {
  const message = error instanceof Error ? error.message : "The request failed.";
  return <div className="admin-error" role="alert">{message}</div>;
}

function AdminLogin({ status }: { status: AdminAuthStatus }) {
  const error = new URLSearchParams(window.location.search).get("error");
  const errorMessage: Record<string, string> = {
    access_denied: "This verified identity is not on the ERA staff allowlist.",
    mfa_required: "Your sign-in did not confirm MFA. Ask an administrator to check the Auth0 staff MFA policy.",
    provider_unavailable: "ERA could not reach the configured staff identity provider.",
    verified_email_required: "The staff identity provider must return a verified email.",
    sign_in_expired: "The staff sign-in request expired. Start again.",
    admin_auth_not_configured: "Staff sign-in is not configured for this environment.",
  };

  return (
    <main className="admin-login-page">
      <section className="admin-login-card">
        <div className="admin-brand"><span className="brand-mark">E</span><strong>ERA</strong><small>PLATFORM ADMIN</small></div>
        <div className="admin-eyebrow">STAFF CONSOLE</div>
        <h1>Administrator sign in</h1>
        <p>This separate console is restricted to allowlisted ERA staff and requires MFA.</p>
        {error && <div className="admin-error" role="alert">{errorMessage[error] ?? "Administrator sign-in could not be completed."}</div>}
        {!status.configured ? (
          <div className="admin-config-notice" role="status">
            <strong>Staff sign-in is not ready.</strong>
            <p>Configure a dedicated OIDC application, MFA, and the server-side staff allowlist.</p>
            <details>
              <summary>Missing or invalid configuration</summary>
              <ul>
                {status.missingConfiguration.map((name) => <li key={name}>{name}</li>)}
                {status.invalidConfiguration.map((name) => <li key={name}>{name} needs attention</li>)}
              </ul>
            </details>
          </div>
        ) : (
          <button className="admin-primary-button" type="button" onClick={platformAdminApi.startLogin}>
            Continue with staff identity provider <ShieldCheck size={17} />
          </button>
        )}
        <Link className="admin-back-link" to="/login">Return to Merchant Portal</Link>
        <small className="admin-login-footnote">Merchant roles do not grant platform administrator access.</small>
      </section>
    </main>
  );
}

function AdminSummary({ session }: { session: AdminSession }) {
  const query = useQuery({
    queryKey: ["platform-admin-dashboard"],
    queryFn: platformAdminApi.getDashboard,
  });
  if (query.isPending) return <Loading label="Loading platform summary…" />;
  if (query.isError) return <ErrorNotice error={query.error} />;
  const dashboard = query.data;
  const countFor = (rows: Array<{ status: string; count: number }>, status: string) =>
    rows.find((row) => row.status === status)?.count ?? 0;
  const providerSummary = Array.isArray(dashboard.providers)
    ? dashboard.providers.map((provider, index) => {
        if (typeof provider !== "object" || provider === null) return `Provider ${index + 1}`;
        const values = Object.values(provider as Record<string, unknown>)
          .filter((value) => typeof value === "string" || typeof value === "number" || typeof value === "boolean");
        return values.map(String).join(" · ") || `Provider ${index + 1}`;
      })
    : [];

  return (
    <div className="admin-content">
      <div className="admin-page-heading"><div><div className="admin-eyebrow">PLATFORM OVERVIEW</div><h1>System summary</h1><p>Platform-wide operations and credential ownership; secrets and customer details are never shown.</p></div></div>
      <div className="admin-metric-grid">
        <Metric label="Active merchants" value={countFor(dashboard.merchants, "active")} />
        <Metric label="Suspended merchants" value={countFor(dashboard.merchants, "suspended")} />
        <Metric label="Active memberships" value={dashboard.memberships.active} />
        <Metric label="Pending access requests" value={countFor(dashboard.accessRequests, "pending")} />
      </div>
      <div className="admin-metric-grid admin-credential-metrics">
        <Metric label="Active API keys" value={dashboard.apiKeys.counts.active} />
        <Metric label="Revoked API keys" value={dashboard.apiKeys.counts.revoked} />
        <Metric label="Expired API keys" value={dashboard.apiKeys.counts.expired} />
      </div>
      <Panel title="Active API keys by creator" description="Counts are grouped by merchant and verified portal user. Legacy or automation-created keys may have no user attribution. Secret values are never displayed.">
        {dashboard.apiKeys.byCreator.length ? (
          <div className="admin-table-scroll"><table className="admin-table">
            <thead><tr><th>Merchant</th><th>Created by</th><th>Active keys</th></tr></thead>
            <tbody>{dashboard.apiKeys.byCreator.map((row) => (
              <tr key={`${row.merchant_id}-${row.creator_email}`}>
                <td>{row.merchant_name}</td><td>{row.creator_email}</td><td>{row.active_count}</td>
              </tr>
            ))}</tbody>
          </table></div>
        ) : <p className="admin-empty">There are no active API keys.</p>}
      </Panel>
      <Panel title="Transaction aggregates" description="Synthetic or real totals depend on the environment. This view does not expose individual transactions.">
        <div className="admin-table-scroll"><table className="admin-table">
          <thead><tr><th>Currency</th><th>Transactions</th><th>Total minor units</th></tr></thead>
          <tbody>{dashboard.transactionSummary.map((row) => (
            <tr key={row.currency}><td>{row.currency}</td><td>{row.transaction_count}</td><td>{row.total_amount_minor}</td></tr>
          ))}</tbody>
        </table></div>
      </Panel>
      <Panel title="Provider health" description="Read-only provider routing health. Configuration changes are intentionally not available here.">
        {providerSummary.length ? <ul className="admin-provider-list">{providerSummary.map((item, index) => <li key={`${item}-${index}`}>{item}</li>)}</ul> : <p className="admin-empty">No provider health data is available.</p>}
      </Panel>
      <p className="admin-safe-note">Signed in as {session.user.email}. All administrator mutations are audited.</p>
    </div>
  );
}

function Metric({ label, value }: { label: string; value: number }) {
  return <article className="admin-metric"><span>{label}</span><strong>{value.toLocaleString()}</strong></article>;
}

function Panel({ title, description, children }: { title: string; description: string; children: ReactNode }) {
  return <section className="admin-panel"><header><div><h2>{title}</h2><p>{description}</p></div></header>{children}</section>;
}

function AccessRequests({ session }: { session: AdminSession }) {
  const client = useQueryClient();
  const requests = useQuery({ queryKey: ["platform-admin-requests"], queryFn: platformAdminApi.getAccessRequests });
  const merchants = useQuery({ queryKey: ["platform-admin-merchants"], queryFn: platformAdminApi.getMerchants });
  const [assignments, setAssignments] = useState<Record<string, { merchantId: string; role: AdminRole }>>({});
  const [message, setMessage] = useState<string | null>(null);
  const mutation = useMutation({
    mutationFn: ({ request, decision }: { request: AdminAccessRequest; decision: "approve" | "reject" }) =>
      platformAdminApi.decideAccessRequest(
        request.id,
        decision,
        session.csrfToken,
        decision === "approve" ? assignments[request.id] : undefined
      ),
    onSuccess: async (_result, variables) => {
      setMessage(`Access request ${variables.decision === "approve" ? "approved" : "rejected"}.`);
      await Promise.all([
        client.invalidateQueries({ queryKey: ["platform-admin-requests"] }),
        client.invalidateQueries({ queryKey: ["platform-admin-memberships"] }),
        client.invalidateQueries({ queryKey: ["platform-admin-dashboard"] }),
        client.invalidateQueries({ queryKey: ["platform-admin-audit"] }),
      ]);
    },
  });
  if (requests.isPending || merchants.isPending) return <Loading label="Loading access requests…" />;
  if (requests.isError) return <ErrorNotice error={requests.error} />;
  if (merchants.isError) return <ErrorNotice error={merchants.error} />;
  const pending = requests.data.requests.filter((item) => item.status === "pending");

  return (
    <div className="admin-content">
      <div className="admin-page-heading"><div><div className="admin-eyebrow">ACCESS CONTROL</div><h1>Access requests</h1><p>Approve only verified sign-up requests; approval creates an explicit merchant membership.</p></div></div>
      {message && <div className="admin-success" role="status">{message}</div>}
      {mutation.isError && <ErrorNotice error={mutation.error} />}
      {pending.length === 0 ? <p className="admin-empty">There are no pending access requests.</p> : pending.map((request) => {
        const assignment = assignments[request.id] ?? {
          merchantId: merchants.data[0]?.id ?? "",
          role: "viewer" as AdminRole,
        };
        return (
          <article className="admin-request-card" key={request.id}>
            <div className="admin-request-person"><strong>{request.display_name}</strong><span>{request.email}</span><small>{request.provider} · requested {new Date(request.created_at).toLocaleString()}</small></div>
            <label>Merchant<select value={assignment.merchantId} onChange={(event) => setAssignments((current) => ({ ...current, [request.id]: { ...assignment, merchantId: event.target.value } }))}>
              {merchants.data.filter((merchant) => merchant.status === "active").map((merchant) => <option key={merchant.id} value={merchant.id}>{merchant.name} ({merchant.id})</option>)}
            </select></label>
            <label>Role<select value={assignment.role} onChange={(event) => setAssignments((current) => ({ ...current, [request.id]: { ...assignment, role: event.target.value as AdminRole } }))}>
              {roles.map((role) => <option key={role} value={role}>{role}</option>)}
            </select></label>
            <div className="admin-row-actions">
              <button type="button" className="admin-primary-button" disabled={!assignment.merchantId || mutation.isPending} onClick={() => mutation.mutate({ request, decision: "approve" })}>Approve and provision</button>
              <button type="button" className="admin-secondary-button" disabled={mutation.isPending} onClick={() => mutation.mutate({ request, decision: "reject" })}>Reject</button>
            </div>
          </article>
        );
      })}
    </div>
  );
}

function Memberships({ session }: { session: AdminSession }) {
  const client = useQueryClient();
  const query = useQuery({ queryKey: ["platform-admin-memberships"], queryFn: platformAdminApi.getMemberships });
  const merchants = useQuery({ queryKey: ["platform-admin-merchants"], queryFn: platformAdminApi.getMerchants });
  const [merchantId, setMerchantId] = useState("");
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<AdminRole>("viewer");
  const [verified, setVerified] = useState(false);
  const [drafts, setDrafts] = useState<Record<string, { role: AdminRole; status: "active" | "suspended" }>>({});
  const [message, setMessage] = useState<string | null>(null);
  const create = useMutation({
    mutationFn: () => platformAdminApi.createMembership({
      merchantId,
      email,
      role,
      verifiedEmailConfirmed: true,
    }, session.csrfToken),
    onSuccess: async () => {
      setEmail("");
      setVerified(false);
      setMessage("Membership provisioned. The user must sign in with a verified identity.");
      await Promise.all([
        client.invalidateQueries({ queryKey: ["platform-admin-memberships"] }),
        client.invalidateQueries({ queryKey: ["platform-admin-dashboard"] }),
        client.invalidateQueries({ queryKey: ["platform-admin-audit"] }),
      ]);
    },
  });
  const update = useMutation({
    mutationFn: ({ id, values }: { id: string; values: { role: AdminRole; status: "active" | "suspended" } }) =>
      platformAdminApi.updateMembership(id, values, session.csrfToken),
    onSuccess: async () => {
      setMessage("Membership updated.");
      await Promise.all([
        client.invalidateQueries({ queryKey: ["platform-admin-memberships"] }),
        client.invalidateQueries({ queryKey: ["platform-admin-dashboard"] }),
        client.invalidateQueries({ queryKey: ["platform-admin-audit"] }),
      ]);
    },
  });
  if (query.isPending || merchants.isPending) return <Loading label="Loading memberships…" />;
  if (query.isError) return <ErrorNotice error={query.error} />;
  if (merchants.isError) return <ErrorNotice error={merchants.error} />;

  function submit(event: FormEvent) {
    event.preventDefault();
    create.mutate();
  }
  function draftFor(item: AdminMembership) {
    return drafts[item.id] ?? { role: item.role, status: item.status };
  }
  function setDraft(item: AdminMembership, next: { role: AdminRole; status: "active" | "suspended" }) {
    setDrafts((current) => ({ ...current, [item.id]: next }));
  }

  return (
    <div className="admin-content">
      <div className="admin-page-heading"><div><div className="admin-eyebrow">ACCESS CONTROL</div><h1>Merchant memberships</h1><p>Assign the least privilege needed. Merchant access never grants platform operations scopes.</p></div></div>
      {message && <div className="admin-success" role="status">{message}</div>}
      {(create.isError || update.isError) && <ErrorNotice error={create.error ?? update.error} />}
      <Panel title="Provision membership" description="The email must be verified by the identity provider before access is used.">
        <form className="admin-provision-form" onSubmit={submit}>
          <label>Email<input type="email" required maxLength={320} value={email} onChange={(event) => setEmail(event.target.value)} /></label>
          <label>Merchant<select required value={merchantId} onChange={(event) => setMerchantId(event.target.value)}>
            <option value="">Select an active merchant</option>
            {merchants.data.filter((merchant) => merchant.status === "active").map((merchant) => <option key={merchant.id} value={merchant.id}>{merchant.name} ({merchant.id})</option>)}
          </select></label>
          <label>Role<select value={role} onChange={(event) => setRole(event.target.value as AdminRole)}>{roles.map((item) => <option key={item} value={item}>{item}</option>)}</select></label>
          <label className="admin-confirm-check"><input type="checkbox" checked={verified} onChange={(event) => setVerified(event.target.checked)} />I confirm this email has been verified by the identity provider.</label>
          <button className="admin-primary-button" type="submit" disabled={!merchantId || !verified || create.isPending}>Provision membership</button>
        </form>
      </Panel>
      <Panel title="Existing memberships" description="Changes take effect immediately and are written to the administrator audit log.">
        <div className="admin-table-scroll"><table className="admin-table">
          <thead><tr><th>Email</th><th>Merchant</th><th>Role</th><th>Status</th><th>Action</th></tr></thead>
          <tbody>{query.data.map((item) => {
            const draft = draftFor(item);
            return <tr key={item.id}>
              <td>{item.email}</td><td>{item.merchant_name ?? item.merchant_id}</td>
              <td><select aria-label={`Role for ${item.email}`} value={draft.role} onChange={(event) => setDraft(item, { ...draft, role: event.target.value as AdminRole })}>{roles.map((value) => <option key={value} value={value}>{value}</option>)}</select></td>
              <td><select aria-label={`Status for ${item.email}`} value={draft.status} onChange={(event) => setDraft(item, { ...draft, status: event.target.value as "active" | "suspended" })}><option value="active">active</option><option value="suspended">suspended</option></select></td>
              <td><button className="admin-secondary-button" type="button" disabled={update.isPending || (draft.role === item.role && draft.status === item.status)} onClick={() => update.mutate({ id: item.id, values: draft })}>Save</button></td>
            </tr>;
          })}</tbody>
        </table></div>
      </Panel>
    </div>
  );
}

function Merchants({ session }: { session: AdminSession }) {
  const client = useQueryClient();
  const query = useQuery({ queryKey: ["platform-admin-merchants"], queryFn: platformAdminApi.getMerchants });
  const mutation = useMutation({
    mutationFn: ({ id, status }: { id: string; status: "active" | "suspended" }) =>
      platformAdminApi.updateMerchant(id, status, session.csrfToken),
    onSuccess: async (_result, variables) => {
      await Promise.all([
        client.invalidateQueries({ queryKey: ["platform-admin-merchants"] }),
        client.invalidateQueries({ queryKey: ["platform-admin-dashboard"] }),
        client.invalidateQueries({ queryKey: ["platform-admin-audit"] }),
      ]);
      setMessage(`Merchant ${variables.status === "active" ? "reactivated" : "suspended"}.`);
    },
  });
  const [message, setMessage] = useState<string | null>(null);
  if (query.isPending) return <Loading label="Loading merchants…" />;
  if (query.isError) return <ErrorNotice error={query.error} />;

  return (
    <div className="admin-content">
      <div className="admin-page-heading"><div><div className="admin-eyebrow">PLATFORM CONTROL</div><h1>Merchant organizations</h1><p>Suspending an organization blocks its members from merchant workspaces.</p></div></div>
      {message && <div className="admin-success" role="status">{message}</div>}
      {mutation.isError && <ErrorNotice error={mutation.error} />}
      <Panel title="Organizations" description="Closed organizations cannot be reactivated from this console.">
        <div className="admin-table-scroll"><table className="admin-table">
          <thead><tr><th>Name</th><th>ID</th><th>Status</th><th>Created</th><th>Action</th></tr></thead>
          <tbody>{query.data.map((merchant) => (
            <tr key={merchant.id}>
              <td>{merchant.name}</td><td>{merchant.id}</td><td>{merchant.status}</td><td>{new Date(merchant.created_at).toLocaleDateString()}</td>
              <td>{merchant.status !== "closed" && <button className="admin-secondary-button" type="button" disabled={mutation.isPending} onClick={() => {
                const next = merchant.status === "active" ? "suspended" : "active";
                if (window.confirm(`${next === "suspended" ? "Suspend" : "Reactivate"} ${merchant.name}?`)) {
                  mutation.mutate({ id: merchant.id, status: next });
                }
              }}>{merchant.status === "active" ? "Suspend" : "Reactivate"}</button>}</td>
            </tr>
          ))}</tbody>
        </table></div>
      </Panel>
    </div>
  );
}

function AuditLog() {
  const query = useQuery({ queryKey: ["platform-admin-audit"], queryFn: platformAdminApi.getAudit });
  if (query.isPending) return <Loading label="Loading audit events…" />;
  if (query.isError) return <ErrorNotice error={query.error} />;
  return (
    <div className="admin-content">
      <div className="admin-page-heading"><div><div className="admin-eyebrow">ACCOUNTABILITY</div><h1>Administrator audit log</h1><p>Recent platform administrator sign-ins and mutations.</p></div></div>
      <Panel title="Recent events" description="Each mutation records the actor, target, request ID, and change details.">
        <div className="admin-table-scroll"><table className="admin-table">
          <thead><tr><th>Time</th><th>Administrator</th><th>Action</th><th>Target</th><th>Request ID</th></tr></thead>
          <tbody>{query.data.map((event) => (
            <tr key={event.id}><td>{new Date(event.created_at).toLocaleString()}</td><td>{event.actor_email ?? "Unverified identity"}</td><td>{event.action}</td><td>{event.target_type} · {event.target_id}</td><td>{event.request_id}</td></tr>
          ))}</tbody>
        </table></div>
      </Panel>
    </div>
  );
}

function PlatformAdminDashboard({ session }: { session: AdminSession }) {
  const [view, setView] = useState<AdminView>("overview");
  const [logoutError, setLogoutError] = useState<string | null>(null);
  const logout = useMutation({
    mutationFn: () => platformAdminApi.logout(session.csrfToken),
    onSuccess: () => window.location.assign("/admin/login"),
    onError: (error) => setLogoutError(error instanceof Error ? error.message : "Sign-out failed"),
  });
  const navigation: Array<{ id: AdminView; label: string; icon: typeof Activity }> = [
    { id: "overview", label: "System overview", icon: Activity },
    { id: "requests", label: "Access requests", icon: ClipboardCheck },
    { id: "memberships", label: "Memberships", icon: Users },
    { id: "merchants", label: "Merchants", icon: Building2 },
    { id: "audit", label: "Audit log", icon: FileClock },
  ];
  const title = navigation.find((item) => item.id === view)?.label ?? "Admin";

  return (
    <div className="admin-shell">
      <aside className="admin-sidebar" aria-label="ERA platform administrator">
        <div className="admin-brand"><span className="brand-mark">E</span><strong>ERA</strong><small>PLATFORM</small></div>
        <div className="admin-sidebar-caption">ADMIN CONSOLE</div>
        <nav className="admin-nav" aria-label="Administrator navigation">
          {navigation.map(({ id, label, icon: Icon }) => (
            <button type="button" key={id} className={view === id ? "admin-nav-item admin-nav-active" : "admin-nav-item"} onClick={() => setView(id)}>
              <Icon size={16} aria-hidden="true" /><span>{label}</span>
            </button>
          ))}
        </nav>
        <div className="admin-sidebar-account">
          <div><strong>{session.user.displayName}</strong><small>{session.user.email}</small></div>
          <button type="button" aria-label="Sign out of admin console" title="Sign out" disabled={logout.isPending} onClick={() => logout.mutate()}><LogOut size={16} /></button>
        </div>
      </aside>
      <main className="admin-main">
        <header className="admin-topbar"><div><span>ERA Platform</span><b>/</b><strong>{title}</strong></div><span className="admin-topbar-badge"><ShieldCheck size={14} /> STAFF ADMIN</span></header>
        {logoutError && <div className="admin-error" role="alert">{logoutError}</div>}
        {view === "overview" && <AdminSummary session={session} />}
        {view === "requests" && <AccessRequests session={session} />}
        {view === "memberships" && <Memberships session={session} />}
        {view === "merchants" && <Merchants session={session} />}
        {view === "audit" && <AuditLog />}
        <footer className="admin-footer"><KeyRound size={14} /> Provider and routing changes are read-only in this release.</footer>
      </main>
    </div>
  );
}

export default function PlatformAdminConsole() {
  const statusQuery = useQuery({
    queryKey: ["platform-admin-status"],
    queryFn: platformAdminApi.getStatus,
    retry: false,
  });
  const sessionQuery = useQuery({
    queryKey: ["platform-admin-session"],
    queryFn: platformAdminApi.getSession,
    enabled: statusQuery.data?.configured === true,
    retry: false,
  });

  if (statusQuery.isPending) return <Loading label="Loading ERA staff console…" />;
  if (statusQuery.isError) return <ErrorNotice error={statusQuery.error} />;
  if (!statusQuery.data.configured) return <AdminLogin status={statusQuery.data} />;
  if (sessionQuery.isPending) return <Loading label="Verifying staff session…" />;
  if (sessionQuery.isError) {
    if (sessionQuery.error instanceof PlatformAdminApiError && sessionQuery.error.status === 401) {
      return <AdminLogin status={statusQuery.data} />;
    }
    return <ErrorNotice error={sessionQuery.error} />;
  }
  return <PlatformAdminDashboard session={sessionQuery.data} />;
}

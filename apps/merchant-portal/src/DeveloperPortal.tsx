import { Activity, ArrowLeft, BookOpen, Braces, KeyRound, RotateCcw, ShieldCheck, Webhook } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { usePortalSession } from "./session-context";

export default function DeveloperPortal() {
  const session = usePortalSession();
  const canReadKeys = session.scopes.includes("api_keys:read");
  const canReadWebhooks = session.scopes.includes("webhooks:read");
  const readinessQuery = useQuery({ queryKey: ["developer-readiness"], queryFn: async () => {
    const response = await fetch("/ready", { credentials: "include" });
    const readiness = await response.json() as {
      status: "ready" | "not_ready";
      service: string;
      checks: Record<string, string>;
    };
    if (!response.ok && readiness.status !== "not_ready") {
      throw new Error(`ERA readiness returned ${response.status}`);
    }
    return readiness;
  }, retry: false });
  const environmentLabel = session.environment === "unknown"
    ? "Not configured"
    : session.environment === "sandbox"
      ? "Sandbox"
      : "Live";

  return (
    <div className="developer-shell">
      <aside className="developer-sidebar">
        <Link className="developer-brand" to="/">
          <span className="brand-mark">E</span><strong>ERA</strong><small>DEVELOPERS</small>
        </Link>
        <nav aria-label="Developer navigation">
          <Link className="developer-nav-active" to="/developers"><Activity size={16} /> Overview</Link>
          {canReadKeys && <Link to="/api-keys"><KeyRound size={16} /> API keys</Link>}
          {canReadWebhooks && <Link to="/webhooks"><Webhook size={16} /> Webhooks</Link>}
          <a href="https://github.com/H6266/Era/blob/main/docs/openapi.yaml" target="_blank" rel="noreferrer"><BookOpen size={16} /> API reference</a>
          <Link to="/checkout/demo"><Braces size={16} /> Checkout preview</Link>
        </nav>
        <Link className="developer-business-link" to="/"><ArrowLeft size={15} /> Back to ERA Business</Link>
      </aside>
      <main className="developer-main">
        <header className="developer-topbar"><div><span>Developer workspace</span><strong>{environmentLabel}</strong></div><span className="developer-session">{session.user.email}</span></header>
        <div className="developer-content">
          <div className="developer-heading"><div><span>INTEGRATION CONTROL</span><h1>Developer overview</h1><p>Manage the integration surface for the selected merchant.</p></div><Link className="developer-api-button" to="/api-keys"><KeyRound size={15} /> Manage API keys</Link></div>
          <section className="developer-metrics">
            <article><span>Environment</span><strong>{environmentLabel}</strong><small>Merchant session</small></article>
            <article><span>API keys</span><strong>{canReadKeys ? "Available" : "Restricted"}</strong><small>Scoped access</small></article>
            <article><span>Webhooks</span><strong>{canReadWebhooks ? "Available" : "Restricted"}</strong><small>Event delivery</small></article>
            <article><span>ERA service</span><strong>{readinessQuery.isPending ? "Checking" : readinessQuery.isError ? "Unavailable" : readinessQuery.data?.status === "ready" ? "Ready" : "Not ready"}</strong><small>{readinessQuery.data
              ? Object.entries(readinessQuery.data.checks).map(([name, status]) => `${name}: ${status}`).join(" · ") || "No dependency checks returned"
              : "API dependency readiness"}</small></article>
          </section>
          <section className="developer-panels">
            <article><div className="developer-panel-icon"><Braces size={18} /></div><div><h2>API reference</h2><p>Browse the OpenAPI contract and endpoint schemas.</p></div><a href="https://github.com/H6266/Era/blob/main/docs/openapi.yaml" target="_blank" rel="noreferrer">Open reference</a></article>
            {canReadKeys && <article><div className="developer-panel-icon"><KeyRound size={18} /></div><div><h2>API keys</h2><p>Create, rotate, and revoke scoped merchant credentials.</p></div><Link to="/api-keys">Manage keys</Link></article>}
            {canReadWebhooks && <article><div className="developer-panel-icon"><Webhook size={18} /></div><div><h2>Webhook delivery</h2><p>Configure endpoints and inspect delivery attempts.</p></div><Link to="/webhooks">Open webhooks</Link></article>}
            <article><div className="developer-panel-icon"><ShieldCheck size={18} /></div><div><h2>Security model</h2><p>Merchant API keys require scopes; mutations require CSRF or idempotency where supported.</p></div><Link to="/security">Security activity</Link></article>
          </section>
          <div className="developer-note"><RotateCcw size={14} /> Live environment behavior is determined by backend configuration and merchant permissions.</div>
        </div>
      </main>
    </div>
  );
}

import { useState } from "react";
import { Activity, ArrowLeft, Building2, ClipboardCheck, FileClock, RotateCcw, ShieldCheck, Users } from "lucide-react";
import { Link } from "react-router-dom";
import {
  decideSignupDemoRequest,
  resetSignupDemoRequests,
  useSignupDemoRequests,
} from "./signup-demo-state";

type AdminDemoView = "overview" | "requests" | "memberships" | "merchants" | "audit";
type RequestStatus = "pending" | "approved" | "rejected";
type MemberStatus = "active" | "suspended";

const initialRequests = [
  { id: "req_demo_001", name: "Jordan Lee", email: "jordan@example.test", merchant: "Northstar Goods", status: "pending" as RequestStatus },
  { id: "req_demo_002", name: "Sam Rivera", email: "sam@example.test", merchant: "Fieldnote Studio", status: "pending" as RequestStatus },
];
const initialMemberships = [
  { id: "mem_demo_001", name: "Avery Chen", email: "avery@example.test", merchant: "Northstar Goods", role: "owner", status: "active" as MemberStatus },
  { id: "mem_demo_002", name: "Taylor Morgan", email: "taylor@example.test", merchant: "Fieldnote Studio", role: "finance", status: "active" as MemberStatus },
];
const initialMerchants = [
  { id: "mer_demo_001", name: "Northstar Goods", environment: "Sandbox", status: "active" as MemberStatus },
  { id: "mer_demo_002", name: "Fieldnote Studio", environment: "Sandbox", status: "active" as MemberStatus },
  { id: "mer_demo_003", name: "Juniper Supply", environment: "Production", status: "suspended" as MemberStatus },
];
const viewItems: Array<{ id: AdminDemoView; label: string; icon: typeof Activity }> = [
  { id: "overview", label: "Overview", icon: Activity },
  { id: "requests", label: "Access requests", icon: ClipboardCheck },
  { id: "memberships", label: "Memberships", icon: Users },
  { id: "merchants", label: "Merchants", icon: Building2 },
  { id: "audit", label: "Audit log", icon: FileClock },
];

export default function AdminDemoPortal() {
  const [view, setView] = useState<AdminDemoView>("overview");
  const [sampleRequests, setSampleRequests] = useState(initialRequests);
  const signupRequests = useSignupDemoRequests();
  const [memberships, setMemberships] = useState(initialMemberships);
  const [merchants, setMerchants] = useState(initialMerchants);
  const [audit, setAudit] = useState(["Demo workspace opened · No staff session", "Sample merchant records loaded"]);
  const requests = [...sampleRequests, ...signupRequests];
  const allMemberships = [
    ...memberships.map((membership) => ({ ...membership, fromSignupDemo: false })),
    ...signupRequests
      .filter((request) => request.status === "approved")
      .map((request) => ({
        id: `mem_${request.id}`,
        name: request.name,
        email: request.email,
        merchant: request.merchant,
        role: request.role ?? "viewer",
        status: "active" as MemberStatus,
        fromSignupDemo: true,
      })),
  ];
  const pendingRequests = requests.filter((request) => request.status === "pending").length;
  const activeMemberships = allMemberships.filter((membership) => membership.status === "active").length;
  const activeMerchants = merchants.filter((merchant) => merchant.status === "active").length;

  function recordAction(message: string) {
    setAudit((current) => [`${message} · Just now`, ...current]);
  }

  function decideRequest(id: string, decision: Exclude<RequestStatus, "pending">) {
    const request = requests.find((item) => item.id === id);
    if (!request) return;
    const sharedRequest = signupRequests.find((item) => item.id === id);
    if (sharedRequest) {
      if (!decideSignupDemoRequest(id, decision)) return;
    } else {
      setSampleRequests((current) => current.map((item) => item.id === id ? { ...item, status: decision } : item));
    }
    if (decision === "approved" && !sharedRequest) {
      setMemberships((current) => [...current, {
        id: `mem_demo_${String(current.length + 1).padStart(3, "0")}`,
        name: request.name,
        email: request.email,
        merchant: request.merchant,
        role: "viewer",
        status: "active",
      }]);
    }
    recordAction(`${decision === "approved" ? "Approved" : "Rejected"} ${request.email}'s access request`);
  }

  function toggleMembership(id: string) {
    const member = memberships.find((item) => item.id === id);
    if (!member) return;
    const status = member.status === "active" ? "suspended" : "active";
    setMemberships((current) => current.map((item) => item.id === id ? { ...item, status } : item));
    recordAction(`${status === "active" ? "Restored" : "Suspended"} ${member.email}'s membership`);
  }

  function toggleMerchant(id: string) {
    const merchant = merchants.find((item) => item.id === id);
    if (!merchant) return;
    const status = merchant.status === "active" ? "suspended" : "active";
    setMerchants((current) => current.map((item) => item.id === id ? { ...item, status } : item));
    recordAction(`${status === "active" ? "Activated" : "Suspended"} ${merchant.name}`);
  }

  function resetDemo() {
    setSampleRequests(initialRequests);
    setMemberships(initialMemberships);
    setMerchants(initialMerchants);
    setAudit(["Demo workspace opened · No staff session", "Sample merchant records loaded"]);
    resetSignupDemoRequests();
    setView("overview");
  }

  return (
    <div className="admin-shell">
      <aside className="admin-sidebar" aria-label="Admin demo navigation">
        <div className="admin-brand"><span className="brand-mark">E</span><strong>ERA</strong><small>ADMIN DEMO</small></div>
        <div className="admin-sidebar-caption">PLATFORM OPERATIONS</div>
        <nav className="admin-nav" aria-label="Admin demo pages">
          {viewItems.map(({ id, label, icon: Icon }) => (
            <button key={id} type="button" className={view === id ? "admin-nav-item admin-nav-active" : "admin-nav-item"} aria-current={view === id ? "page" : undefined} onClick={() => setView(id)}>
              <Icon size={16} aria-hidden="true" />{label}
            </button>
          ))}
        </nav>
        <div className="admin-sidebar-account"><ShieldCheck size={17} aria-hidden="true" /><div><strong>Fictional staff user</strong><small>Interactive demo</small></div></div>
      </aside>

      <main className="admin-main">
        <div className="admin-topbar">
          <div><span>ERA</span><b>/</b><strong>Platform admin demo</strong></div>
          <Link className="admin-back-link" to="/demo/signup">Open user signup progress</Link>
        </div>
        <div className="admin-content">
          <div className="admin-page-heading">
            <div><div className="admin-eyebrow">FICTIONAL DATA · NO STAFF SESSION</div><h1>{viewItems.find((item) => item.id === view)?.label}</h1><p>Explore platform administration with safe sample records. Actions stay in this browser session.</p></div>
            <button type="button" className="admin-secondary-button" onClick={resetDemo}><RotateCcw size={14} aria-hidden="true" />Reset demo</button>
          </div>
          <div className="admin-success" role="status"><ShieldCheck size={15} aria-hidden="true" /> Demo only. No action here reaches ERA services or changes live access.</div>

          {view === "overview" && <>
            <div className="admin-metric-grid">
              <Metric label="Active merchants" value={activeMerchants} />
              <Metric label="Active memberships" value={activeMemberships} />
              <Metric label="Pending access requests" value={pendingRequests} />
              <Metric label="Recent audit events" value={audit.length} />
            </div>
            <Panel title="Needs attention" description="Pending access requests are fictional examples you can approve or reject.">
              {pendingRequests ? <div className="admin-table-scroll"><table className="admin-table"><thead><tr><th>Applicant</th><th>Merchant</th><th>Status</th></tr></thead><tbody>{requests.filter((request) => request.status === "pending").map((request) => <tr key={request.id}><td>{request.name} · {request.email}</td><td>{request.merchant}</td><td>{request.status}</td></tr>)}</tbody></table></div> : <p className="admin-empty">No pending requests remain.</p>}
            </Panel>
          </>}

          {view === "requests" && <Panel title="Merchant access requests" description="User-submitted demo requests appear here immediately. Decisions update the user's progress screen in this browser. Approval is simulated and grants no real access.">
            <div className="admin-table-scroll"><table className="admin-table"><thead><tr><th>Applicant</th><th>Requested merchant</th><th>Status</th><th>Source</th><th>Demo actions</th></tr></thead><tbody>{requests.map((request) => <tr key={request.id}><td>{request.name}<br />{request.email}</td><td>{request.merchant}</td><td>{request.status}</td><td>{signupRequests.some((item) => item.id === request.id) ? "User signup demo" : "Sample request"}</td><td><div className="admin-row-actions"><button className="admin-primary-button" type="button" disabled={request.status !== "pending"} onClick={() => decideRequest(request.id, "approved")}>Approve</button><button className="admin-secondary-button" type="button" disabled={request.status !== "pending"} onClick={() => decideRequest(request.id, "rejected")}>Reject</button></div></td></tr>)}</tbody></table></div>
          </Panel>}

          {view === "memberships" && <Panel title="Merchant memberships" description="Membership changes are simulated and recorded in the sample audit log. Approved signup-demo requests appear here as viewer memberships.">
            <div className="admin-table-scroll"><table className="admin-table"><thead><tr><th>User</th><th>Merchant</th><th>Role</th><th>Status</th><th>Demo action</th></tr></thead><tbody>{allMemberships.map((member) => <tr key={member.id}><td>{member.name}<br />{member.email}</td><td>{member.merchant}</td><td>{member.role}</td><td>{member.status}</td><td>{member.fromSignupDemo ? "Created by signup demo" : <button className="admin-secondary-button" type="button" onClick={() => toggleMembership(member.id)}>{member.status === "active" ? "Suspend" : "Restore"}</button>}</td></tr>)}</tbody></table></div>
          </Panel>}

          {view === "merchants" && <Panel title="Merchant accounts" description="Toggle a fictional merchant's status to preview an administrative workflow.">
            <div className="admin-table-scroll"><table className="admin-table"><thead><tr><th>Merchant</th><th>Environment</th><th>Status</th><th>Demo action</th></tr></thead><tbody>{merchants.map((merchant) => <tr key={merchant.id}><td>{merchant.name}</td><td>{merchant.environment}</td><td>{merchant.status}</td><td><button className="admin-secondary-button" type="button" onClick={() => toggleMerchant(merchant.id)}>{merchant.status === "active" ? "Suspend" : "Activate"}</button></td></tr>)}</tbody></table></div>
          </Panel>}

          {view === "audit" && <Panel title="Recent audit events" description="Actions taken in this demo are shown here; no production audit log is read or written.">
            <ul className="admin-provider-list">{audit.map((event, index) => <li key={`${event}-${index}`}>{event}</li>)}</ul>
          </Panel>}
        </div>
        <footer className="admin-footer"><ArrowLeft size={14} /><Link to="/login">Back to sign in</Link><span>·</span><span>All records are fictional and reset when this page reloads.</span></footer>
      </main>
    </div>
  );
}

function Metric({ label, value }: { label: string; value: number }) {
  return <article className="admin-metric"><span>{label}</span><strong>{value.toLocaleString()}</strong></article>;
}

function Panel({ title, description, children }: { title: string; description: string; children: React.ReactNode }) {
  return <section className="admin-panel"><header><div><h2>{title}</h2><p>{description}</p></div></header>{children}</section>;
}

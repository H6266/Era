import { useMemo, useState, type FormEvent } from "react";
import { ArrowLeft, CheckCircle2, Code2, LayoutDashboard, RotateCcw, ShieldCheck } from "lucide-react";
import { Link, useLocation } from "react-router-dom";
import { submitSignupDemoRequest, useSignupDemoRequests } from "./signup-demo-state";

type DemoTableData = { columns: string[]; rows: string[][] };

const demoPages = [
  { path: "", label: "Overview" },
  { path: "signup", label: "Request access" },
  { path: "transactions", label: "Transactions" },
  { path: "refunds", label: "Refunds" },
  { path: "transfers", label: "Transfers" },
  { path: "settlements", label: "Settlements" },
  { path: "reconciliation", label: "Reconciliation" },
  { path: "disputes", label: "Disputes" },
  { path: "developer", label: "Developer tools" },
  { path: "api-keys", label: "API keys" },
  { path: "webhooks", label: "Webhooks" },
  { path: "settings", label: "Settings" },
  { path: "security", label: "Sign-in activity" },
];

const initialDemoData: Record<string, DemoTableData> = {
  transactions: {
    columns: ["Reference", "Amount", "Status", "Date"],
    rows: [
      ["txn_demo_001", "USD 124.00", "Captured", "Today"],
      ["txn_demo_002", "USD 58.50", "Pending", "Yesterday"],
      ["txn_demo_003", "USD 210.00", "Failed", "Yesterday"],
    ],
  },
  refunds: {
    columns: ["Reference", "Amount", "Status", "Date"],
    rows: [
      ["ref_demo_001", "USD 24.00", "Completed", "Today"],
      ["ref_demo_002", "USD 12.50", "Processing", "Yesterday"],
    ],
  },
  transfers: {
    columns: ["Reference", "Amount", "Status", "Destination"],
    rows: [
      ["trf_demo_001", "USD 300.00", "Completed", "Demo account"],
      ["trf_demo_002", "USD 85.00", "Pending", "Demo account"],
    ],
  },
  settlements: {
    columns: ["Batch", "Currency", "Amount", "Status"],
    rows: [
      ["set_demo_001", "USD", "USD 1,840.00", "Settled"],
      ["set_demo_002", "USD", "USD 620.00", "Open"],
    ],
  },
  reconciliation: {
    columns: ["Transaction", "Expected", "ERA record", "Result"],
    rows: [
      ["txn_demo_001", "Captured · USD 124.00", "Captured · USD 124.00", "Matched"],
      ["txn_demo_002", "Captured · USD 58.50", "Pending · USD 58.50", "Review"],
    ],
  },
  disputes: {
    columns: ["Case", "Amount", "Reason", "Status"],
    rows: [
      ["cb_demo_001", "USD 75.00", "Product not received", "Needs review"],
      ["cb_demo_002", "USD 32.00", "Duplicate", "Submitted"],
    ],
  },
  "api-keys": {
    columns: ["Key name", "Prefix", "Scopes", "Status"],
    rows: [["Demo integration", "sk_demo_••••", "payments:read", "Example only"]],
  },
  webhooks: {
    columns: ["Endpoint", "Event", "Result", "Date"],
    rows: [
      ["https://example.invalid/hooks", "payment.captured", "Delivered", "Today"],
      ["https://example.invalid/hooks", "refund.completed", "Failed", "Yesterday"],
    ],
  },
  settings: {
    columns: ["Policy", "Value", "Mode"],
    rows: [
      ["Partial refunds", "Allowed", "Example only"],
      ["Refund window", "30 days", "Example only"],
    ],
  },
  security: {
    columns: ["Event", "Provider", "Outcome", "Date"],
    rows: [["Successful sign-in", "Example OIDC", "Success", "Today"]],
  },
};

const demoActions: Record<string, { column: number; target: string; label: string; from: string[] }> = {
  transactions: { column: 2, target: "Captured", label: "Capture", from: ["Pending"] },
  refunds: { column: 2, target: "Completed", label: "Complete refund", from: ["Processing"] },
  transfers: { column: 2, target: "Completed", label: "Complete transfer", from: ["Pending"] },
  settlements: { column: 3, target: "Settled", label: "Settle batch", from: ["Open"] },
  reconciliation: { column: 3, target: "Matched", label: "Mark matched", from: ["Review"] },
  disputes: { column: 3, target: "Submitted", label: "Submit response", from: ["Needs review"] },
  "api-keys": { column: 3, target: "Revoked", label: "Revoke demo key", from: ["Example only", "Active in demo"] },
  webhooks: { column: 2, target: "Delivered", label: "Retry delivery", from: ["Failed", "Pending"] },
};

function copyDemoData(): Record<string, DemoTableData> {
  return Object.fromEntries(
    Object.entries(initialDemoData).map(([page, data]) => [
      page,
      { columns: [...data.columns], rows: data.rows.map((row) => [...row]) },
    ]),
  );
}

function makeSampleRow(page: string, count: number): string[] | undefined {
  const suffix = String(count).padStart(3, "0");
  switch (page) {
    case "transactions":
      return [`txn_demo_${suffix}`, "USD 42.00", "Pending", "Just now"];
    case "refunds":
      return [`ref_demo_${suffix}`, "USD 18.00", "Processing", "Just now"];
    case "transfers":
      return [`trf_demo_${suffix}`, "USD 65.00", "Pending", "Demo account"];
    case "settlements":
      return [`set_demo_${suffix}`, "USD", "USD 240.00", "Open"];
    case "reconciliation":
      return [`txn_demo_${suffix}`, "Captured · USD 42.00", "Pending · USD 42.00", "Review"];
    case "disputes":
      return [`cb_demo_${suffix}`, "USD 42.00", "Product not received", "Needs review"];
    case "api-keys":
      return [`Demo integration ${count - 1}`, "sk_demo_••••", "payments:read", "Active in demo"];
    case "webhooks":
      return ["https://example.invalid/hooks", "payment.authorized", "Pending", "Just now"];
    default:
      return undefined;
  }
}

function DemoTable({
  page,
  data,
  onAddSample,
  onAction,
}: {
  page: string;
  data: DemoTableData;
  onAddSample: () => void;
  onAction: (rowId: string) => void;
}) {
  const [search, setSearch] = useState("");
  const filteredRows = useMemo(
    () => data.rows.filter((row) => row.some((cell) => cell.toLowerCase().includes(search.toLowerCase()))),
    [data.rows, search],
  );
  const action = demoActions[page];
  const hasAction = Boolean(action || page === "settings");

  return (
    <>
      <div className="demo-table-controls">
        <label>
          <span className="sr-only">Search sample data</span>
          <input
            type="search"
            aria-label="Search sample data"
            placeholder="Search sample data"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
        </label>
        {makeSampleRow(page, data.rows.length + 1) !== undefined && (
          <button type="button" className="button button-secondary" onClick={onAddSample}>
            Add sample {page === "api-keys" ? "key" : page === "webhooks" ? "delivery" : page === "transactions" ? "transaction" : page === "refunds" ? "refund" : page === "transfers" ? "transfer" : page === "settlements" ? "batch" : page === "reconciliation" ? "record" : "case"}
          </button>
        )}
      </div>
      <div className="demo-table-scroll">
        <table className="demo-table">
          <thead>
            <tr>
              {data.columns.map((column) => <th key={column}>{column}</th>)}
              {hasAction && <th>Demo action</th>}
            </tr>
          </thead>
          <tbody>
            {filteredRows.map((row, rowIndex) => {
              const isComplete = action ? row[action.column] === action.target : false;
              const canApply = action ? action.from.includes(row[action.column]) : true;
              return (
                <tr key={`${rowIndex}-${row[0]}`}>
                  {row.map((cell, index) => <td key={`${rowIndex}-${index}-${cell}`}>{cell}</td>)}
                  {hasAction && (
                    <td>
                      <button
                        type="button"
                        className="demo-row-action"
                        aria-label={page === "settings" ? `Toggle demo policy ${row[0]}` : `Mark ${row[0]} as ${action?.target.toLowerCase()}`}
                        disabled={!canApply || isComplete}
                        onClick={() => onAction(row[0])}
                      >
                        {page === "settings" ? "Toggle policy" : isComplete ? "Done" : action?.label}
                      </button>
                    </td>
                  )}
                </tr>
              );
            })}
            {filteredRows.length === 0 && (
              <tr><td colSpan={data.columns.length + (hasAction ? 1 : 0)}>No sample records match this search.</td></tr>
            )}
          </tbody>
        </table>
      </div>
    </>
  );
}

function SignupProgressDemo() {
  const requests = useSignupDemoRequests();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [merchant, setMerchant] = useState("Northstar Goods");
  const [selectedRequestId, setSelectedRequestId] = useState(
    () => requests[requests.length - 1]?.id ?? "",
  );
  const [error, setError] = useState("");
  const selectedRequest = requests.find((request) => request.id === selectedRequestId);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    try {
      const request = submitSignupDemoRequest({ name: name.trim(), email: email.trim(), merchant });
      setSelectedRequestId(request.id);
    } catch (submitError) {
      setError(submitError instanceof Error ? submitError.message : "Could not save this demo request.");
    }
  }

  return (
    <div className="signup-demo-grid">
      <section className="demo-data-card signup-demo-form-card">
        <div className="demo-data-heading">
          <div><h2>Request merchant access</h2><p>Enter fictional details to preview the user journey.</p></div>
        </div>
        <form className="signup-demo-form" onSubmit={submit}>
          <label>Your name<input required maxLength={100} value={name} onChange={(event) => setName(event.target.value)} /></label>
          <label>Email address<input required type="email" aria-describedby="signup-demo-email-help" placeholder="you@example.test" maxLength={254} value={email} onChange={(event) => setEmail(event.target.value)} /></label>
          <small id="signup-demo-email-help" className="signup-demo-help">Use a fictional @example.test address; this form is never sent anywhere.</small>
          <label>Merchant workspace<select value={merchant} onChange={(event) => setMerchant(event.target.value)}>
            <option>Northstar Goods</option>
            <option>Fieldnote Studio</option>
          </select></label>
          <button type="submit" className="button button-primary">Submit demo access request</button>
        </form>
        {error && <p className="demo-action-notice" role="alert">{error}</p>}
      </section>

      <section className="demo-data-card signup-progress-card" aria-label="Access request progress">
        <div className="demo-data-heading">
          <div><h2>Your request progress</h2><p>Requests remain pending until the admin demo records a decision.</p></div>
        </div>
        {requests.length > 1 && (
          <label className="signup-request-picker">Choose a request
            <select value={selectedRequestId} onChange={(event) => setSelectedRequestId(event.target.value)}>
              {requests.map((request) => <option key={request.id} value={request.id}>{request.email} · {request.status}</option>)}
            </select>
          </label>
        )}
        {selectedRequest ? (
          <>
            <div className="signup-request-summary">
              <span>Request reference</span><strong>{selectedRequest.id}</strong>
              <span>Workspace</span><strong>{selectedRequest.merchant}</strong>
              <span>Submitted</span><strong>{new Date(selectedRequest.createdAt).toLocaleString()}</strong>
              <span>Current status</span><strong className={`signup-status signup-status-${selectedRequest.status}`}>{selectedRequest.status}</strong>
            </div>
            <ol className="signup-progress-steps" aria-label="Request milestones">
              <li className="signup-step-complete"><CheckCircle2 size={17} /> Request submitted</li>
              <li className={selectedRequest.status === "pending" ? "signup-step-current" : "signup-step-complete"}>
                <CheckCircle2 size={17} /> Administrator review
              </li>
              <li className={selectedRequest.status !== "pending" ? "signup-step-complete" : ""}>
                <CheckCircle2 size={17} /> Decision recorded
              </li>
            </ol>
            {selectedRequest.status === "pending" && <p className="signup-progress-message" role="status">Your fictional request is waiting for review. Switch to the admin demo to record its progress.</p>}
            {selectedRequest.status === "approved" && <p className="signup-progress-message" role="status">The admin demo approved this request and simulated a membership. This is not a real ERA account or access grant.</p>}
            {selectedRequest.status === "rejected" && <p className="signup-progress-message signup-progress-rejected" role="status">The admin demo rejected this request. No account or membership was created.</p>}
          </>
        ) : (
          <p className="signup-progress-empty">Submit a demo request to see its current status and review milestones here.</p>
        )}
        <Link className="button button-secondary signup-admin-link" to="/admin-demo">Open the admin demo to review requests</Link>
      </section>
    </div>
  );
}

export default function DemoPortal() {
  const location = useLocation();
  const activePath = location.pathname.replace(/^\/demo\/?/, "");
  const page = demoPages.find((item) => item.path === activePath) ?? demoPages[0];
  const isOverview = page.path === "";
  const [demoData, setDemoData] = useState(copyDemoData);
  const [notice, setNotice] = useState("");
  const data = demoData[page.path];

  function addSampleRow() {
    const currentData = demoData[page.path];
    if (!currentData) return;
    const nextRow = makeSampleRow(page.path, currentData.rows.length + 1);
    if (!nextRow) return;
    setDemoData((current) => ({
      ...current,
      [page.path]: { ...currentData, rows: [...currentData.rows, nextRow] },
    }));
    setNotice(`Added fictional ${page.label.toLowerCase()} data.`);
  }

  function applyAction(rowId: string) {
    const action = demoActions[page.path];
    if (page.path === "settings") {
      setDemoData((current) => {
        const currentData = current[page.path];
        if (!currentData) return current;
        return {
          ...current,
          [page.path]: {
            ...currentData,
            rows: currentData.rows.map((row) =>
              row[0] === rowId
                ? row.map((cell, index) => index === 1
                  ? cell === "Allowed" ? "Blocked" : cell === "Blocked" ? "Allowed" : cell === "30 days" ? "7 days" : "30 days"
                  : cell)
                : row,
            ),
          },
        };
      });
      setNotice(`Demo policy changed for ${rowId}. No live ERA settings changed.`);
      return;
    }
    if (!action) return;
    setDemoData((current) => {
      const currentData = current[page.path];
      if (!currentData) return current;
      return {
        ...current,
        [page.path]: {
          ...currentData,
          rows: currentData.rows.map((row) =>
            row[0] === rowId && action.from.includes(row[action.column])
              ? row.map((cell, index) => index === action.column ? action.target : cell)
              : row,
          ),
        },
      };
    });
    setNotice(`${action.label} simulated for ${rowId}. No live ERA data changed.`);
  }

  function resetDemo() {
    setDemoData(copyDemoData());
    setNotice("Demo data reset to its original examples.");
  }

  return (
    <div className="demo-shell">
      <aside className="demo-sidebar" aria-label="Demo portal navigation">
        <div className="demo-brand"><span className="brand-mark">E</span><strong>ERA</strong><small>DEMO</small></div>
        <nav className="demo-nav" aria-label="Demo pages">
          {demoPages.map((item) => {
            const to = item.path ? `/demo/${item.path}` : "/demo";
            const active = item.path === activePath;
            return (
              <Link key={item.path} to={to} className={active ? "demo-nav-link demo-nav-link-active" : "demo-nav-link"}>
                {item.path === "" ? <LayoutDashboard size={16} aria-hidden="true" /> : <Code2 size={16} aria-hidden="true" />}
                <span>{item.label}</span>
              </Link>
            );
          })}
        </nav>
        <Link className="demo-back-link" to="/login"><ArrowLeft size={15} /> Back to sign in</Link>
      </aside>

      <main className="demo-main">
        <div className="demo-safety-banner" role="status">
          <ShieldCheck size={18} aria-hidden="true" />
          <div>
            <strong>INTERACTIVE DEMO · NOT SIGNED IN</strong>
            <span>Fictional data only. Actions are simulated in this page and never call ERA APIs.</span>
          </div>
        </div>
        <header className="demo-header">
          <div>
            <div className="demo-eyebrow">LOCAL DEMO WORKSPACE</div>
            <h1>{isOverview ? "Demo portal" : page.label}</h1>
            <p>{isOverview
              ? "Explore the merchant portal and try simulated actions with synthetic data."
              : `Explore ${page.label.toLowerCase()} using fictional records and safe, local simulations.`}</p>
          </div>
          <button type="button" className="button button-secondary demo-reset" onClick={resetDemo}>
            <RotateCcw size={15} aria-hidden="true" /> Reset demo
          </button>
        </header>
        {page.path === "signup" ? <SignupProgressDemo /> : isOverview && (
          <section className="demo-metrics" aria-label="Synthetic sample metrics">
            <article><span>Sample transactions</span><strong>128</strong><small>Fictional data</small></article>
            <article><span>Sample captured volume</span><strong>USD 12,450</strong><small>Fictional data</small></article>
            <article><span>Sample pending items</span><strong>3</strong><small>Fictional data</small></article>
          </section>
        )}
        {page.path !== "signup" && <>
          {notice && <p className="demo-action-notice" role="status">{notice}</p>}
          <section className="demo-data-card">
            <div className="demo-data-heading">
              <div><h2>{isOverview ? "Explore portal features" : `${page.label} demo`}</h2><p>Actions update only this in-memory demo. Reloading resets changes.</p></div>
            </div>
            {data
              ? <DemoTable key={page.path} page={page.path} data={data} onAddSample={addSampleRow} onAction={applyAction} />
              : <div className="demo-feature-links">
                <Link to="/demo/api-keys">API key demo</Link>
                <Link to="/demo/webhooks">Webhook demo</Link>
                <Link to="/demo/transactions">Transaction demo</Link>
                <Link to="/demo/signup">Signup progress demo</Link>
              </div>}
          </section>
        </>}
        <p className="demo-readonly-note">This sandbox cannot access financial information, authenticate you, or change live ERA settings. Signup and approval steps are simulated only.</p>
      </main>
    </div>
  );
}

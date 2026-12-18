import {
  ArrowLeftRight,
  ChartNoAxesCombined,
  ChevronDown,
  Code2,
  Coins,
  CreditCard,
  Fingerprint,
  GitCompareArrows,
  KeyRound,
  LayoutDashboard,
  Landmark,
  LogOut,
  Menu,
  Settings,
  ShieldAlert,
  Webhook,
  ReceiptText,
  Receipt,
  Users,
  Undo2,
  Globe2,
  BriefcaseBusiness,
  PlugZap,
  Headphones,
  Banknote,
  TerminalSquare,
  X,
  type LucideIcon
} from "lucide-react";
import { useState, type ReactNode } from "react";
import { NavLink, Outlet, useLocation, useNavigate } from "react-router-dom";
import { portalApi, type ApiScope } from "../../api";
import { usePortalSession } from "../../session-context";

export type NavigationItem = {
  label: string;
  to: string;
  icon: LucideIcon;
  scope: ApiScope;
};

export const primaryNavigation: NavigationItem[] = [
  { label: "Home", to: "/", icon: LayoutDashboard, scope: "payments:read" },
  { label: "Accounts", to: "/accounts", icon: Landmark, scope: "payments:read" },
  { label: "Transactions", to: "/transactions", icon: Receipt, scope: "payments:read" },
  { label: "Accept payments", to: "/accept-payments", icon: CreditCard, scope: "payments:read" },
  { label: "Refunds", to: "/refunds", icon: Undo2, scope: "refunds:read" },
];

export const moneyMovementNavigation: NavigationItem[] = [
  { label: "Send money", to: "/send-money", icon: Banknote, scope: "transfers:write" },
  { label: "Transfers", to: "/transfers", icon: ArrowLeftRight, scope: "transfers:read" },
  { label: "Invoices", to: "/invoices", icon: ReceiptText, scope: "payments:read" },
  { label: "International", to: "/international", icon: Globe2, scope: "payments:read" },
  { label: "Settlements", to: "/settlements", icon: Coins, scope: "settlements:read" },
];

export const operationsNavigation: NavigationItem[] = [
  { label: "Customers", to: "/customers", icon: Users, scope: "payments:read" },
  { label: "Reconciliation", to: "/reconciliation", icon: GitCompareArrows, scope: "reconciliation:read" },
  { label: "Disputes", to: "/disputes", icon: ShieldAlert, scope: "chargebacks:write" },
  { label: "Financial intelligence", to: "/financial-intelligence", icon: ChartNoAxesCombined, scope: "payments:read" },
  { label: "Team & business", to: "/team", icon: BriefcaseBusiness, scope: "payments:read" },
  { label: "Integrations", to: "/integrations", icon: PlugZap, scope: "payments:read" },
  { label: "Help & support", to: "/support", icon: Headphones, scope: "payments:read" },
];

export default function AppLayout(): ReactNode {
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
    ...moneyMovementNavigation,
    ...operationsNavigation,
    { label: "Webhooks", to: "/webhooks", icon: Webhook, scope: "webhooks:read" as ApiScope },
    { label: "API keys", to: "/api-keys", icon: KeyRound, scope: "api_keys:read" as ApiScope },
    { label: "Developer tools", to: "/developer", icon: TerminalSquare, scope: "api_keys:read" as ApiScope },
    { label: "Settings", to: "/settings", icon: Settings, scope: "policies:read" as ApiScope },
    { label: "Sign-in activity", to: "/security", icon: Fingerprint, scope: "payments:read" as ApiScope }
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
      {mobileOpen && (
        <button
          className="mobile-backdrop"
          aria-label="Close navigation"
          onClick={() => setMobileOpen(false)}
        />
      )}
      <aside className={`sidebar ${mobileOpen ? "sidebar-open" : ""}`} aria-label="ERA Merchant Portal">
        <div className="sidebar-brand">
          <div className="brand-mark" aria-hidden="true">E</div>
          <span>ERA</span>
          <span className="brand-label">BUSINESS</span>
          <button className="mobile-close" aria-label="Close navigation" onClick={() => setMobileOpen(false)}>
            <X size={18} />
          </button>
        </div>
        <div className="merchant-switcher-wrap">
          <button
            className="merchant-switcher"
            onClick={() => setMerchantMenuOpen((open) => !open)}
            disabled={session.memberships.length < 2}
            aria-expanded={session.memberships.length > 1 ? merchantMenuOpen : undefined}
            aria-haspopup={session.memberships.length > 1 ? "menu" : undefined}
          >
            <span className="merchant-avatar" aria-hidden="true">{merchant?.merchantName.slice(0, 1).toUpperCase() ?? "M"}</span>
            <span className="merchant-switcher-text">
              <strong>{merchant?.merchantName ?? "Your business"}</strong>
              <small>Merchant account</small>
            </span>
            <ChevronDown size={16} aria-hidden="true" />
          </button>
          {merchantMenuOpen && session.memberships.length > 1 && (
            <div className="merchant-menu" role="menu">
              {session.memberships.map((membership) => (
                <button
                  key={membership.merchantId}
                  role="menuitem"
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
          <div className="nav-section-label">BUSINESS</div>
          {primaryNavigation.filter((item) => session.scopes.includes(item.scope)).map(({ label, to, icon: Icon }) => (
            <NavLink
              key={to}
              to={to}
              end={to === "/"}
              className={({ isActive }) => `nav-link ${isActive ? "nav-link-active" : ""}`}
              onClick={() => setMobileOpen(false)}
            >
              <Icon size={17} strokeWidth={1.8} aria-hidden="true" />
              <span>{label}</span>
            </NavLink>
          ))}
          {moneyMovementNavigation.some((item) => session.scopes.includes(item.scope)) && <div className="nav-section-label nav-section-spaced">MONEY MOVEMENT</div>}
          {moneyMovementNavigation.filter((item) => session.scopes.includes(item.scope)).map(({ label, to, icon: Icon }) => (
            <NavLink key={to} to={to} className={({ isActive }) => `nav-link ${isActive ? "nav-link-active" : ""}`} onClick={() => setMobileOpen(false)}>
              <Icon size={17} strokeWidth={1.8} aria-hidden="true" /><span>{label}</span>
            </NavLink>
          ))}
          {operationsNavigation.some((item) => session.scopes.includes(item.scope)) && <div className="nav-section-label nav-section-spaced">OPERATIONS</div>}
          {operationsNavigation.filter((item) => session.scopes.includes(item.scope)).map(({ label, to, icon: Icon }) => (
            <NavLink key={to} to={to} className={({ isActive }) => `nav-link ${isActive ? "nav-link-active" : ""}`} onClick={() => setMobileOpen(false)}>
              <Icon size={17} strokeWidth={1.8} aria-hidden="true" /><span>{label}</span>
            </NavLink>
          ))}
          {(canReadApiKeys || canReadWebhooks) && <div className="nav-section-label nav-section-spaced">DEVELOPERS</div>}
          {canReadWebhooks && (
            <NavLink to="/webhooks" className={({ isActive }) => `nav-link ${isActive ? "nav-link-active" : ""}`} onClick={() => setMobileOpen(false)}>
              <Webhook size={17} strokeWidth={1.8} aria-hidden="true" /><span>Webhooks</span>
            </NavLink>
          )}
          {(canReadApiKeys || canReadWebhooks) && (
            <>
              <NavLink to="/developers" className={({ isActive }) => `nav-link ${isActive ? "nav-link-active" : ""}`} onClick={() => setMobileOpen(false)}>
                <Code2 size={17} strokeWidth={1.8} aria-hidden="true" /><span>ERA Developers</span>
              </NavLink>
              <NavLink to="/developer" className={({ isActive }) => `nav-link ${isActive ? "nav-link-active" : ""}`} onClick={() => setMobileOpen(false)}>
                <KeyRound size={17} strokeWidth={1.8} aria-hidden="true" /><span>Developer tools</span>
              </NavLink>
            </>
          )}
          {canReadApiKeys && (
            <NavLink to="/api-keys" className={({ isActive }) => `nav-link ${isActive ? "nav-link-active" : ""}`} onClick={() => setMobileOpen(false)}>
              <KeyRound size={17} strokeWidth={1.8} aria-hidden="true" /><span>API keys</span>
            </NavLink>
          )}
        </nav>
        <div className="sidebar-bottom">
          <div className="nav-section-label">ACCOUNT</div>
          <NavLink to="/security" className={({ isActive }) => `nav-link ${isActive ? "nav-link-active" : ""}`} onClick={() => setMobileOpen(false)}>
            <Fingerprint size={17} strokeWidth={1.8} aria-hidden="true" /><span>Sign-in activity</span>
          </NavLink>
          {canReadPolicies && (
            <>
              <NavLink to="/settings" className={({ isActive }) => `nav-link ${isActive ? "nav-link-active" : ""}`} onClick={() => setMobileOpen(false)}>
                <Settings size={17} strokeWidth={1.8} aria-hidden="true" /><span>Settings</span>
              </NavLink>
            </>
          )}
          <div className="sidebar-divider" />
          <div className="profile-row">
            <div className="profile-avatar" aria-hidden="true">{session.user.displayName.slice(0, 1).toUpperCase()}</div>
            <div className="profile-info"><strong>{session.user.displayName}</strong><small>{session.user.email}</small></div>
            <button className="icon-button" title="Sign out" aria-label="Sign out" onClick={() => void handleLogout()}>
              <LogOut size={16} />
            </button>
          </div>
        </div>
      </aside>
      <main className="main-area">
        <header className="topbar">
          <button className="mobile-menu" aria-label="Open navigation" onClick={() => setMobileOpen(true)}>
            <Menu size={20} />
          </button>
          <nav className="breadcrumb" aria-label="Breadcrumb">
            <span>ERA Business</span>
            <span className="breadcrumb-separator" aria-hidden="true">/</span>
            <strong>{currentPage}</strong>
          </nav>
          <div className="topbar-right">
            <span className={`environment-badge environment-${session.environment}`}>
              {session.environment !== "unknown" && <span aria-hidden="true" />}
              {session.environment === "unknown" ? "ENVIRONMENT NOT SET" : session.environment.toUpperCase()}
            </span>
            <div className="topbar-avatar" aria-label={session.user.displayName}>
              {session.user.displayName.slice(0, 1).toUpperCase()}
            </div>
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

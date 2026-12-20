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
  iconColor: string;
  iconBg: string;
};

const iconTheme: Record<string, { color: string; bg: string }> = {
  home: { color: "#15803d", bg: "#e7f5ee" },
  accounts: { color: "#166534", bg: "#ecfdf5" },
  transactions: { color: "#0d9488", bg: "#ccfbf1" },
  "accept-payments": { color: "#15803d", bg: "#e7f5ee" },
  refunds: { color: "#d97706", bg: "#fffbeb" },
  "send-money": { color: "#2563eb", bg: "#eff6ff" },
  transfers: { color: "#2563eb", bg: "#eff6ff" },
  invoices: { color: "#7c3aed", bg: "#f5f3ff" },
  international: { color: "#0891b2", bg: "#ecfeff" },
  settlements: { color: "#7c3aed", bg: "#f5f3ff" },
  customers: { color: "#0891b2", bg: "#ecfeff" },
  reconciliation: { color: "#4f46e5", bg: "#eef2ff" },
  disputes: { color: "#dc2626", bg: "#fef2f2" },
  "financial-intelligence": { color: "#be185d", bg: "#fce7f3" },
  "team-business": { color: "#1d4ed8", bg: "#dbeafe" },
  integrations: { color: "#0ea5e9", bg: "#cffafe" },
  "help-support": { color: "#0891b2", bg: "#ecfeff" },
  webhooks: { color: "#0891b2", bg: "#ecfeff" },
  "api-keys": { color: "#ca8a04", bg: "#fefce8" },
  "developer-tools": { color: "#7c3aed", bg: "#f5f3ff" },
  settings: { color: "#475569", bg: "#f1f5f9" },
  "sign-in-activity": { color: "#db2777", bg: "#fce7f3" },
  demo: { color: "#ea580c", bg: "#ffedd5" },
  "request-access": { color: "#be123c", bg: "#fdf2f8" },
};

function NavIcon({ icon: Icon, isActive, color, bg }: { icon: LucideIcon; isActive: boolean; color: string; bg: string }) {
  return (
    <div
      className={`nav-icon-badge ${isActive ? "nav-icon-active" : ""}`}
      style={{ color, backgroundColor: bg }}
      aria-hidden="true"
    >
      <Icon size={15} strokeWidth={2} />
    </div>
  );
}

export const primaryNavigation: NavigationItem[] = [
  { label: "Home", to: "/", icon: LayoutDashboard, scope: "payments:read", iconColor: "#15803d", iconBg: "#e7f5ee" },
  { label: "Accounts", to: "/accounts", icon: Landmark, scope: "payments:read", iconColor: "#166534", iconBg: "#ecfdf5" },
  { label: "Transactions", to: "/transactions", icon: Receipt, scope: "payments:read", iconColor: "#0d9488", iconBg: "#ccfbf1" },
  { label: "Accept payments", to: "/accept-payments", icon: CreditCard, scope: "payments:read", iconColor: "#15803d", iconBg: "#e7f5ee" },
  { label: "Refunds", to: "/refunds", icon: Undo2, scope: "refunds:read", iconColor: "#d97706", iconBg: "#fffbeb" },
];

export const moneyMovementNavigation: NavigationItem[] = [
  { label: "Send money", to: "/send-money", icon: Banknote, scope: "transfers:write", iconColor: "#2563eb", iconBg: "#eff6ff" },
  { label: "Transfers", to: "/transfers", icon: ArrowLeftRight, scope: "transfers:read", iconColor: "#2563eb", iconBg: "#eff6ff" },
  { label: "Invoices", to: "/invoices", icon: ReceiptText, scope: "payments:read", iconColor: "#7c3aed", iconBg: "#f5f3ff" },
  { label: "International", to: "/international", icon: Globe2, scope: "payments:read", iconColor: "#0891b2", iconBg: "#ecfeff" },
  { label: "Settlements", to: "/settlements", icon: Coins, scope: "settlements:read", iconColor: "#7c3aed", iconBg: "#f5f3ff" },
];

export const operationsNavigation: NavigationItem[] = [
  { label: "Customers", to: "/customers", icon: Users, scope: "payments:read", iconColor: "#0891b2", iconBg: "#ecfeff" },
  { label: "Reconciliation", to: "/reconciliation", icon: GitCompareArrows, scope: "reconciliation:read", iconColor: "#4f46e5", iconBg: "#eef2ff" },
  { label: "Disputes", to: "/disputes", icon: ShieldAlert, scope: "chargebacks:write", iconColor: "#dc2626", iconBg: "#fef2f2" },
  { label: "Financial intelligence", to: "/financial-intelligence", icon: ChartNoAxesCombined, scope: "payments:read", iconColor: "#be185d", iconBg: "#fce7f3" },
  { label: "Team & business", to: "/team", icon: BriefcaseBusiness, scope: "payments:read", iconColor: "#1d4ed8", iconBg: "#dbeafe" },
  { label: "Integrations", to: "/integrations", icon: PlugZap, scope: "payments:read", iconColor: "#0ea5e9", iconBg: "#cffafe" },
  { label: "Help & support", to: "/support", icon: Headphones, scope: "payments:read", iconColor: "#0891b2", iconBg: "#ecfeff" },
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
    { label: "Webhooks", to: "/webhooks", icon: Webhook, scope: "webhooks:read" as ApiScope, iconColor: "#0891b2", iconBg: "#ecfeff" },
    { label: "API keys", to: "/api-keys", icon: KeyRound, scope: "api_keys:read" as ApiScope, iconColor: "#ca8a04", iconBg: "#fefce8" },
    { label: "Developer tools", to: "/developer", icon: TerminalSquare, scope: "api_keys:read" as ApiScope, iconColor: "#7c3aed", iconBg: "#f5f3ff" },
    { label: "Settings", to: "/settings", icon: Settings, scope: "policies:read" as ApiScope, iconColor: "#475569", iconBg: "#f1f5f9" },
    { label: "Sign-in activity", to: "/security", icon: Fingerprint, scope: "payments:read" as ApiScope, iconColor: "#db2777", iconBg: "#fce7f3" },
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

  function renderNavItem(item: NavigationItem) {
    const theme = iconTheme[item.to === "/" ? "home" : item.to.replace(/^\//, "").replace(/\//g, "-")] ?? { color: item.iconColor, bg: item.iconBg };
    const isActive = location.pathname === item.to || (item.to === "/" && location.pathname === "/");
    return (
      <NavLink
        key={item.to}
        to={item.to}
        end={item.to === "/"}
        className={({ isActive: active }) => `nav-link ${active ? "nav-link-active" : ""}`}
        onClick={() => setMobileOpen(false)}
      >
        <NavIcon icon={item.icon} isActive={isActive} color={theme.color} bg={theme.bg} />
        <span>{item.label}</span>
      </NavLink>
    );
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
          {primaryNavigation.filter((item) => session.scopes.includes(item.scope)).map(renderNavItem)}
          {moneyMovementNavigation.some((item) => session.scopes.includes(item.scope)) && <div className="nav-section-label nav-section-spaced">MONEY MOVEMENT</div>}
          {moneyMovementNavigation.filter((item) => session.scopes.includes(item.scope)).map(renderNavItem)}
          {operationsNavigation.some((item) => session.scopes.includes(item.scope)) && <div className="nav-section-label nav-section-spaced">OPERATIONS</div>}
          {operationsNavigation.filter((item) => session.scopes.includes(item.scope)).map(renderNavItem)}
          {(canReadApiKeys || canReadWebhooks) && <div className="nav-section-label nav-section-spaced">DEVELOPERS</div>}
          {canReadWebhooks && renderNavItem({ label: "Webhooks", to: "/webhooks", icon: Webhook, scope: "webhooks:read" as ApiScope, iconColor: "#0891b2", iconBg: "#ecfeff" })}
          {(canReadApiKeys || canReadWebhooks) && (
            <>
              <NavLink to="/developers" className={({ isActive }) => `nav-link ${isActive ? "nav-link-active" : ""}`} onClick={() => setMobileOpen(false)}>
                <NavIcon icon={Code2} isActive={location.pathname === "/developers"} color="#7c3aed" bg="#f5f3ff" />
                <span>ERA Developers</span>
              </NavLink>
              <NavLink to="/developer" className={({ isActive }) => `nav-link ${isActive ? "nav-link-active" : ""}`} onClick={() => setMobileOpen(false)}>
                <NavIcon icon={KeyRound} isActive={location.pathname === "/developer"} color="#7c3aed" bg="#f5f3ff" />
                <span>Developer tools</span>
              </NavLink>
            </>
          )}
          {canReadApiKeys && (
            <NavLink to="/api-keys" className={({ isActive }) => `nav-link ${isActive ? "nav-link-active" : ""}`} onClick={() => setMobileOpen(false)}>
              <NavIcon icon={KeyRound} isActive={location.pathname === "/api-keys"} color="#ca8a04" bg="#fefce8" />
              <span>API keys</span>
            </NavLink>
          )}
        </nav>
        <div className="sidebar-bottom">
          <div className="nav-section-label">ACCOUNT</div>
          <NavLink to="/security" className={({ isActive }) => `nav-link ${isActive ? "nav-link-active" : ""}`} onClick={() => setMobileOpen(false)}>
            <NavIcon icon={Fingerprint} isActive={location.pathname === "/security"} color="#db2777" bg="#fce7f3" />
            <span>Sign-in activity</span>
          </NavLink>
          {canReadPolicies && (
            <>
              <NavLink to="/settings" className={({ isActive }) => `nav-link ${isActive ? "nav-link-active" : ""}`} onClick={() => setMobileOpen(false)}>
                <NavIcon icon={Settings} isActive={location.pathname === "/settings"} color="#475569" bg="#f1f5f9" />
                <span>Settings</span>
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

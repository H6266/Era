export type AdminRole = "owner" | "admin" | "developer" | "finance" | "viewer";
export type AdminMembershipStatus = "active" | "suspended";

export interface AdminAuthStatus {
  configured: boolean;
  missingConfiguration: string[];
  invalidConfiguration: string[];
  mfaRequired: true;
}

export interface AdminSession {
  user: { email: string; displayName: string };
  csrfToken: string;
}

export interface AdminMerchant {
  id: string;
  name: string;
  status: "active" | "suspended" | "closed";
  created_at: string;
  updated_at: string;
}

export interface AdminMembership {
  id: string;
  merchant_id: string;
  merchant_name?: string;
  user_id?: string | null;
  email: string;
  role: AdminRole;
  status: AdminMembershipStatus;
  created_at: string;
}

export interface AdminAccessRequest {
  id: string;
  email: string;
  display_name: string;
  provider: string;
  status: "pending" | "approved" | "rejected";
  created_at: string;
  updated_at: string;
}

export interface AdminAuditEvent {
  id: string;
  actor_email: string | null;
  action: string;
  target_type: string;
  target_id: string;
  details: Record<string, unknown>;
  request_id: string;
  created_at: string;
}

export interface AdminDashboardData {
  merchants: Array<{ status: string; count: number }>;
  memberships: { active: number; suspended: number };
  accessRequests: Array<{ status: string; count: number }>;
  transactionSummary: Array<{ currency: string; transaction_count: number; total_amount_minor: string }>;
  apiKeys: {
    counts: { active: number; revoked: number; expired: number };
    byCreator: Array<{
      merchant_id: string;
      merchant_name: string;
      creator_email: string;
      active_count: number;
    }>;
  };
  providers: unknown;
}

export class PlatformAdminApiError extends Error {
  constructor(message: string, readonly status: number, readonly code: string | null) {
    super(message);
    this.name = "PlatformAdminApiError";
  }
}

async function request<T>(path: string, options: RequestInit = {}, csrfToken?: string): Promise<T> {
  const headers = new Headers(options.headers);
  if (options.body !== undefined) headers.set("Content-Type", "application/json");
  if (csrfToken) headers.set("X-CSRF-Token", csrfToken);
  const response = await fetch(path, { ...options, headers, credentials: "include" });
  if (!response.ok) {
    let message = `Request failed (${response.status})`;
    let code: string | null = null;
    try {
      const body = await response.json() as { error?: string; message?: string };
      message = body.message ?? body.error ?? message;
      code = body.error ?? null;
    } catch {
      // The status code is sufficient when the response has no JSON body.
    }
    throw new PlatformAdminApiError(message, response.status, code);
  }
  if (response.status === 204) return undefined as T;
  return await response.json() as T;
}

export const platformAdminApi = {
  getStatus: () => request<AdminAuthStatus>("/admin/auth/status"),
  getSession: () => request<AdminSession>("/admin/auth/session"),
  startLogin: () => window.location.assign("/admin/auth/oidc/start"),
  logout: (csrfToken: string) =>
    request<void>("/admin/auth/logout", { method: "POST" }, csrfToken),
  getDashboard: () => request<AdminDashboardData>("/admin/api/dashboard"),
  getAccessRequests: () =>
    request<{ requests: AdminAccessRequest[] }>("/admin/api/access-requests"),
  decideAccessRequest: (
    id: string,
    decision: "approve" | "reject",
    csrfToken: string,
    assignment?: { merchantId: string; role: AdminRole }
  ) =>
    request<{ status: "approved" | "rejected" }>(
      `/admin/api/access-requests/${encodeURIComponent(id)}/decision`,
      {
        method: "POST",
        body: JSON.stringify(
          decision === "approve" ? { decision, ...assignment } : { decision }
        ),
      },
      csrfToken
    ),
  getMerchants: async () =>
    (await request<{ merchants: AdminMerchant[] }>("/admin/api/merchants")).merchants,
  updateMerchant: (id: string, status: "active" | "suspended", csrfToken: string) =>
    request<{ merchant: AdminMerchant }>(
      `/admin/api/merchants/${encodeURIComponent(id)}`,
      { method: "PATCH", body: JSON.stringify({ status }) },
      csrfToken
    ),
  getMemberships: async () =>
    (await request<{ memberships: AdminMembership[] }>("/admin/api/memberships")).memberships,
  createMembership: (
    body: { merchantId: string; email: string; role: AdminRole; verifiedEmailConfirmed: true },
    csrfToken: string
  ) =>
    request<{ membership: AdminMembership }>(
      "/admin/api/memberships",
      { method: "POST", body: JSON.stringify(body) },
      csrfToken
    ),
  updateMembership: (
    id: string,
    body: { role: AdminRole; status: AdminMembershipStatus },
    csrfToken: string
  ) =>
    request<{ membership: AdminMembership }>(
      `/admin/api/memberships/${encodeURIComponent(id)}`,
      { method: "PATCH", body: JSON.stringify(body) },
      csrfToken
    ),
  getAudit: async () =>
    (await request<{ events: AdminAuditEvent[] }>("/admin/api/audit")).events,
};

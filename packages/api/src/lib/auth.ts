import { type Request, type Response, type NextFunction } from "express";
import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { Pool, type PoolClient } from "pg";
import { z } from "zod";
import {
  API_SCOPES,
  type ApiScope,
  PORTAL_ROLE_SCOPES,
  PortalRoleSchema,
  type PortalRole,
} from "./schemas.js";
import { checkApiKeyRotation } from "./security.js";

export {
  API_SCOPES,
  type ApiScope,
  PORTAL_ROLE_SCOPES,
  PortalRoleSchema,
  type PortalRole,
};

export interface AuthContext {
  merchantId: string;
  apiKeyId?: string;
  userId?: string;
  sessionId?: string;
  sessionToken?: string;
  sessionCreatedAt?: Date;
  authProvider?: "google" | "apple" | "microsoft" | "custom" | "password";
  portalUser?: {
    email: string;
    displayName: string;
  };
  authType: "api_key" | "portal_session";
  scopes: ApiScope[];
}

export interface PortalSettings {
  portalOrigin: string;
  sessionSecret: string;
}

export type OidcProvider = "google" | "apple" | "microsoft" | "custom" | "password";
export type OidcIntent = "login" | "signup";

export const PORTAL_SESSION_COOKIE = "era_portal_session";
export const PORTAL_SESSION_DURATION_SECONDS = 8 * 60 * 60;
export const PORTAL_ONBOARDING_SESSION_COOKIE = "era_portal_onboarding_session";
export const PORTAL_ONBOARDING_SESSION_DURATION_SECONDS = 2 * 60 * 60;
export const PORTAL_MFA_CHALLENGE_COOKIE = "era_portal_mfa_challenge";

export interface PortalOnboardingSession {
  userId: string;
  email: string;
  displayName: string;
  sessionToken: string;
}

export async function createPortalOnboardingSession(
  authPool: Pool,
  userId: string,
  res: Response
): Promise<string> {
  const settings = getPortalSettings();
  if (!settings) throw new Error("Portal session not configured");

  const sessionToken = randomBytes(32).toString("base64url");
  const client = await authPool.connect();
  try {
    await client.query("BEGIN");
    await client.query(`SELECT id FROM portal_users WHERE id = $1 FOR UPDATE`, [userId]);
    await client.query(`DELETE FROM portal_onboarding_sessions WHERE user_id = $1`, [userId]);
    await client.query(
      `INSERT INTO portal_onboarding_sessions (id, token_hash, user_id, expires_at)
       VALUES ($1, $2, $3, NOW() + INTERVAL '2 hours')`,
      [randomUUID(), hashApiKey(sessionToken), userId]
    );
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
  setAuthCookie(
    res,
    PORTAL_ONBOARDING_SESSION_COOKIE,
    sessionToken,
    PORTAL_ONBOARDING_SESSION_DURATION_SECONDS
  );
  return sessionToken;
}

export async function authenticatePortalOnboardingSession(
  req: Request,
  authPool: Pool
): Promise<PortalOnboardingSession | null> {
  const settings = getPortalSettings();
  const token = getCookieValue(req, PORTAL_ONBOARDING_SESSION_COOKIE);
  if (!settings || !token || !/^[A-Za-z0-9_-]{40,}$/.test(token)) return null;

  const result = await authPool.query(
    `SELECT s.user_id, u.email, u.display_name
     FROM portal_onboarding_sessions s
     JOIN portal_users u ON u.id = s.user_id AND u.status = 'active'
     JOIN portal_user_credentials c
       ON c.email = u.email AND c.email_verified = TRUE AND c.status = 'active'
     WHERE s.token_hash = $1 AND s.expires_at > NOW()
       AND NOT EXISTS (
         SELECT 1
         FROM merchant_portal_memberships mp
         JOIN merchants m ON m.id = mp.merchant_id AND m.status = 'active'
         WHERE mp.user_id = u.id AND mp.status = 'active'
       )`,
    [hashApiKey(token)]
  );
  const row = result.rows[0];
  if (!row) return null;
  return {
    userId: row.user_id,
    email: row.email,
    displayName: row.display_name,
    sessionToken: token,
  };
}

export function getPortalSettings(): PortalSettings | null {
  const sessionSecret = process.env.ERA_SESSION_SECRET;
  const portalOrigin = process.env.ERA_PORTAL_ORIGIN;
  if (!sessionSecret && !portalOrigin) return null;
  if (!sessionSecret || !portalOrigin) {
    throw new Error("ERA_SESSION_SECRET and ERA_PORTAL_ORIGIN must be configured together");
  }

  const portalOriginUrl = new URL(portalOrigin);
  const allowLocalHttp = process.env.NODE_ENV !== "production" &&
    ["localhost", "127.0.0.1", "::1"].includes(portalOriginUrl.hostname);
  if (
    (portalOriginUrl.protocol !== "https:" && !allowLocalHttp) ||
    portalOriginUrl.username ||
    portalOriginUrl.password ||
    portalOriginUrl.pathname !== "/" ||
    portalOriginUrl.search ||
    portalOriginUrl.hash ||
    Buffer.byteLength(sessionSecret) < 32
  ) {
    throw new Error("Invalid secure portal authentication configuration");
  }
  return {
    portalOrigin: portalOriginUrl.origin,
    sessionSecret,
  };
}

export function hashApiKey(apiKey: string): string {
  return createHash("sha256").update(apiKey).digest("hex");
}

export function portalAuthEmailHash(email: string | undefined, sessionSecret: string): string | null {
  if (!email) return null;
  return createHmac("sha256", sessionSecret).update(email.trim().toLowerCase()).digest("hex");
}

export function portalCsrfToken(sessionToken: string, sessionSecret: string): string {
  return createHmac("sha256", sessionSecret).update(sessionToken).digest("base64url");
}

export function validPortalCsrf(
  req: Pick<Request, "headers">,
  sessionToken: string,
  settings: PortalSettings
): boolean {
  const supplied = req.headers["x-csrf-token"];
  const origin = req.headers.origin;
  if (typeof supplied !== "string" || typeof origin !== "string") return false;
  if (origin !== settings.portalOrigin && !isDevelopmentProxyOrigin(req, origin, settings.portalOrigin)) {
    return false;
  }
  const expected = Buffer.from(portalCsrfToken(sessionToken, settings.sessionSecret));
  const actual = Buffer.from(supplied);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

function isDevelopmentProxyOrigin(
  req: Pick<Request, "headers">,
  origin: string,
  portalOrigin: string
): boolean {
  if (process.env.NODE_ENV !== "development") return false;
  const { host } = req.headers;
  const forwardedHost = req.headers["x-forwarded-host"];
  const forwardedProto = req.headers["x-forwarded-proto"];
  if (
    typeof host !== "string" ||
    typeof forwardedHost !== "string" ||
    forwardedProto !== "https" ||
    origin !== `https://${host}`
  ) {
    return false;
  }

  try {
    const requestOrigin = new URL(origin);
    const forwardedOrigin = new URL(`https://${forwardedHost}`);
    return (
      ["localhost", "127.0.0.1", "::1"].includes(requestOrigin.hostname) &&
      forwardedOrigin.origin === portalOrigin &&
      forwardedOrigin.pathname === "/" &&
      !forwardedOrigin.search &&
      !forwardedOrigin.hash
    );
  } catch {
    return false;
  }
}

export function setAuthCookie(
  res: Response,
  name: string,
  value: string,
  maxAgeSeconds: number,
  sameSite: "lax" | "none" = "lax"
): void {
  res.cookie(name, value, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production" || sameSite === "none",
    sameSite,
    path: "/",
    maxAge: maxAgeSeconds * 1000,
  });
}

export function clearAuthCookie(res: Response, name: string, sameSite: "lax" | "none" = "lax"): void {
  res.clearCookie(name, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production" || sameSite === "none",
    sameSite,
    path: "/",
  });
}

export function getCookieValue(req: Request, name: string): string | undefined {
  const cookieHeader = req.headers.cookie;
  if (!cookieHeader) return undefined;
  for (const part of cookieHeader.split(";")) {
    const separator = part.indexOf("=");
    if (separator < 0 || part.slice(0, separator).trim() !== name) continue;
    return part.slice(separator + 1).trim();
  }
  return undefined;
}

export async function insertPortalAuthEvent(
  client: PoolClient,
  settings: PortalSettings,
  event: {
    userId?: string | null;
    email?: string;
    provider: OidcProvider;
    event:
      | "login_started"
      | "login_succeeded"
      | "login_denied"
      | "signup_requested"
      | "logout"
      | "identity_linked"
      | "identity_unlinked"
      | "mfa_enrolled"
      | "mfa_method_removed"
      | "recovery_codes_generated";
    outcome: "started" | "success" | "denied" | "pending";
    reasonCode?: string | null;
    requestId: string;
  }
): Promise<void> {
  await client.query(
    `INSERT INTO portal_auth_events
       (id, user_id, email_hash, provider, event, outcome, reason_code, request_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [
      randomUUID(),
      event.userId ?? null,
      portalAuthEmailHash(event.email, settings.sessionSecret),
      event.provider,
      event.event,
      event.outcome,
      event.reasonCode ?? null,
      event.requestId,
    ]
  );
}

export async function recordPortalAuthEvent(
  authPool: Pool,
  settings: PortalSettings,
  event: Parameters<typeof insertPortalAuthEvent>[2]
): Promise<void> {
  const client = await authPool.connect();
  try {
    await client.query("BEGIN");
    await insertPortalAuthEvent(client, settings, event);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export function getOidcStateCookie(provider: OidcProvider): string {
  return `era_oidc_state_${provider}`;
}

export async function authenticate(req: Request, authPool: Pool): Promise<AuthContext | null> {
  const apiKey = req.headers["x-api-key"] as string | undefined;
  if (!apiKey) return null;

  try {
    const keyHash = hashApiKey(apiKey);
    const result = await authPool.query(
      `SELECT ak.id, ak.merchant_id, ak.scopes, ak.max_age_days, ak.rotation_required, ak.created_at
       FROM api_keys ak
       JOIN merchants m ON m.id = ak.merchant_id
       WHERE ak.key_hash = $1
         AND ak.status = 'active'
         AND m.status = 'active'
         AND (ak.expires_at IS NULL OR ak.expires_at > NOW())
         AND (ak.max_age_days IS NULL OR ak.created_at + (COALESCE(ak.max_age_days, 0) * INTERVAL '1 day') > NOW())
         AND ak.rotation_required = FALSE`,
      [keyHash]
    );
    if (result.rows.length === 0) return null;
    const row = result.rows[0];
    await authPool.query(
      `UPDATE api_keys SET last_used_at = NOW() WHERE id = $1`,
      [row.id]
    );
    return {
      merchantId: row.merchant_id,
      apiKeyId: row.id,
      authType: "api_key",
      scopes: z.array(z.enum(API_SCOPES)).parse(row.scopes),
    };
  } catch (err) {
    if (process.env.NODE_ENV === "production") {
      throw err;
    }
  }

  if (
    process.env.NODE_ENV !== "production" &&
    process.env.ERA_ALLOW_SANDBOX_AUTH === "true"
  ) {
    if (apiKey === "sk_test_era_sandbox_key" || apiKey === process.env.ERA_BOOTSTRAP_API_KEY) {
      return {
        merchantId:
          (req.headers["x-merchant-id"] as string | undefined) ??
          process.env.ERA_BOOTSTRAP_MERCHANT_ID ??
          "merchant_sandbox_1",
        apiKeyId: "sandbox",
        authType: "api_key",
        scopes: [...API_SCOPES],
      };
    }
  }
  return null;
}

export async function authenticatePortalSession(
  req: Request,
  authPool: Pool
): Promise<AuthContext | null> {
  const settings = getPortalSettings();
  const token = getCookieValue(req, PORTAL_SESSION_COOKIE);
  if (!settings || !token || !/^[A-Za-z0-9_-]{40,}$/.test(token)) return null;

  const result = await authPool.query(
    `SELECT s.id AS session_id, s.user_id, s.selected_merchant_id, s.auth_provider,
            s.created_at AS session_created_at,
            u.email, u.display_name, mp.role
     FROM merchant_portal_sessions s
     JOIN portal_users u ON u.id = s.user_id AND u.status = 'active'
     JOIN merchant_portal_memberships mp
       ON mp.user_id = u.id
      AND mp.merchant_id = s.selected_merchant_id
      AND mp.status = 'active'
     JOIN merchants m ON m.id = mp.merchant_id AND m.status = 'active'
     WHERE s.token_hash = $1 AND s.expires_at > NOW()`,
    [hashApiKey(token)]
  );
  const row = result.rows[0];
  if (!row) return null;
  await authPool.query(
    `UPDATE merchant_portal_sessions
     SET last_seen_at = NOW()
     WHERE id = $1 AND last_seen_at < NOW() - INTERVAL '1 minute'`,
    [row.session_id]
  );
  const role = PortalRoleSchema.parse(row.role);
  const authProvider = row.auth_provider as OidcProvider;
  if (
    authProvider !== "google" &&
    authProvider !== "apple" &&
    authProvider !== "microsoft" &&
    authProvider !== "custom" &&
    authProvider !== "password"
  ) {
    throw new Error("Portal session contains an unsupported authentication provider");
  }
  return {
    merchantId: row.selected_merchant_id,
    userId: row.user_id,
    sessionId: row.session_id,
    sessionToken: token,
    sessionCreatedAt: row.session_created_at,
    authProvider,
    authType: "portal_session",
    scopes: PORTAL_ROLE_SCOPES[role],
    portalUser: {
      email: row.email,
      displayName: row.display_name,
    },
  };
}

export function getAuthContext(req: Request): AuthContext {
  const context = (req as Request & { auth?: AuthContext }).auth;
  if (!context) throw new Error("Authenticated request context missing");
  return context;
}

export function requireAuth(authPool: Pool) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const apiKey = req.headers["x-api-key"];
      const ctx = typeof apiKey === "string"
        ? await authenticate(req, authPool)
        : await authenticatePortalSession(req, authPool);
      if (!ctx) {
        res.status(401).json({ error: "unauthorized", message: "Missing or invalid authentication" });
        return;
      }
      if (ctx.authType === "portal_session") {
        const settings = getPortalSettings();
        if (
          !settings ||
          !ctx.sessionToken ||
          (!["GET", "HEAD", "OPTIONS"].includes(req.method) &&
            !validPortalCsrf(req, ctx.sessionToken, settings))
        ) {
          res.status(403).json({ error: "csrf_validation_failed" });
          return;
        }
      }
      (req as Request & { auth?: AuthContext }).auth = ctx;
      next();
    } catch (err) {
      next(err);
    }
  };
}

export function requireScope(scope: ApiScope) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const ctx = (req as Request & { auth?: AuthContext }).auth;
    if (!ctx?.scopes.includes(scope)) {
      res.status(403).json({ error: "forbidden", message: `Requires scope: ${scope}` });
      return;
    }
    next();
  };
}

export async function ensureBootstrapApiKey(authPool: Pool): Promise<void> {
  const apiKey = process.env.ERA_BOOTSTRAP_API_KEY;
  const merchantId = process.env.ERA_BOOTSTRAP_MERCHANT_ID ?? "merchant_sandbox_1";
  if (!apiKey) return;

  const keyHash = hashApiKey(apiKey);
  await authPool.query(
    `INSERT INTO merchants (id, name, status)
     VALUES ($1, $2, 'active')
     ON CONFLICT (id) DO UPDATE SET status = 'active', updated_at = NOW()`,
    [merchantId, `Merchant ${merchantId}`]
  );
  await authPool.query(
    `INSERT INTO api_keys (id, merchant_id, key_hash, key_prefix, name, status, scopes)
     VALUES ($1, $2, $3, $4, 'Bootstrap API key', 'active', $5)
     ON CONFLICT (key_hash) DO UPDATE SET
       merchant_id = EXCLUDED.merchant_id,
       status = 'active',
       scopes = EXCLUDED.scopes,
       expires_at = NULL,
       last_used_at = api_keys.last_used_at`,
    [randomUUID(), merchantId, keyHash, apiKey.slice(0, 12), API_SCOPES]
  );
}

export async function insertApiKeyAudit(
  client: PoolClient,
  merchantId: string,
  apiKeyId: string,
  actor: AuthContext,
  action: "created" | "rotated" | "revoked",
  correlationId: string
): Promise<void> {
  await client.query(
    `INSERT INTO api_key_audit_events
       (id, merchant_id, api_key_id, actor_api_key_id, actor_user_id, action, correlation_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [
      randomUUID(),
      merchantId,
      apiKeyId,
      actor.apiKeyId ?? null,
      actor.userId ?? null,
      action,
      correlationId,
    ]
  );
}

export function createApiKeyMaterial(): { value: string; hash: string; prefix: string } {
  const mode = process.env.NODE_ENV === "production" ? "live" : "test";
  const value = `era_${mode}_${randomBytes(32).toString("base64url")}`;
  return {
    value,
    hash: hashApiKey(value),
    prefix: value.slice(0, 12),
  };
}

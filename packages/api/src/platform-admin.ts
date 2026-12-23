import { Router, type Request, type Response, type NextFunction } from "express";
import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { z, ZodError } from "zod";
import {
  allowInsecureRequests,
  authorizationCodeGrant,
  buildAuthorizationUrl,
  calculatePKCECodeChallenge,
  discovery,
  randomNonce,
  randomPKCECodeVerifier,
  randomState,
  type Configuration as OidcConfiguration,
} from "openid-client";
import { type PoolClient } from "pg";
import { createDatabasePool } from "@era/engine";

type DatabasePool = ReturnType<typeof createDatabasePool>;

const SESSION_COOKIE = "era_platform_admin_session";
const STATE_COOKIE = "era_platform_admin_state";
const SESSION_SECONDS = 8 * 60 * 60;
const ADMIN_ROLE = z.enum(["owner", "admin", "developer", "finance", "viewer"]);
const MEMBERSHIP_STATUS = z.enum(["active", "suspended"]);
const MERCHANT_STATUS = z.enum(["active", "suspended"]);
const providerConfigurations = new Map<string, Promise<OidcConfiguration>>();

interface AdminConfiguration {
  origin: URL;
  issuer: URL;
  redirectUri: URL;
  clientId: string;
  clientSecret: string;
  sessionSecret: string;
  allowlist: Set<string>;
}

interface AdminSession {
  id: string;
  email: string;
  displayName: string;
  token: string;
  csrfToken: string;
}

interface RouterOptions {
  getProviderHealth: () => unknown;
  pool?: DatabasePool;
}

function requestId(req: Request): string {
  const id = (req as Request & { id?: unknown }).id;
  return typeof id === "string" ? id : randomUUID();
}

function hash(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function adminConfigurationStatus() {
  const required = [
    "ERA_ADMIN_OIDC_ISSUER",
    "ERA_ADMIN_OIDC_CLIENT_ID",
    "ERA_ADMIN_OIDC_CLIENT_SECRET",
    "ERA_ADMIN_OIDC_REDIRECT_URI",
    "ERA_ADMIN_ORIGIN",
    "ERA_ADMIN_SESSION_SECRET",
    "ERA_ADMIN_EMAIL_ALLOWLIST",
  ];
  const missingConfiguration = required.filter((name) => !process.env[name]?.trim());
  if (process.env.ERA_ADMIN_MFA_REQUIRED !== "true") {
    missingConfiguration.push("ERA_ADMIN_MFA_REQUIRED (must be true)");
  }
  const invalidConfiguration: string[] = [];

  if (missingConfiguration.length === 0) {
    try {
      const origin = new URL(process.env.ERA_ADMIN_ORIGIN!);
      const issuer = new URL(process.env.ERA_ADMIN_OIDC_ISSUER!);
      const redirectUri = new URL(process.env.ERA_ADMIN_OIDC_REDIRECT_URI!);
      const localHttpAllowed =
        process.env.NODE_ENV !== "production" &&
        ["localhost", "127.0.0.1", "::1"].includes(origin.hostname);
      const allowlist = process.env.ERA_ADMIN_EMAIL_ALLOWLIST!
        .split(",")
        .map((email) => email.trim().toLowerCase())
        .filter(Boolean);
      const validAllowlist = allowlist.length > 0 &&
        allowlist.every((email) => z.string().email().safeParse(email).success);

      if (
        (origin.protocol !== "https:" && !localHttpAllowed) ||
        origin.username ||
        origin.password ||
        origin.pathname !== "/" ||
        origin.search ||
        origin.hash
      ) invalidConfiguration.push("ERA_ADMIN_ORIGIN");
      if (
        (issuer.protocol !== "https:" &&
          !(localHttpAllowed && ["localhost", "127.0.0.1", "::1"].includes(issuer.hostname))) ||
        issuer.username ||
        issuer.password ||
        issuer.search ||
        issuer.hash
      ) invalidConfiguration.push("ERA_ADMIN_OIDC_ISSUER");
      if (
        redirectUri.origin !== origin.origin ||
        redirectUri.pathname !== "/admin/auth/oidc/callback" ||
        (redirectUri.protocol !== "https:" && !localHttpAllowed) ||
        redirectUri.username ||
        redirectUri.password ||
        redirectUri.search ||
        redirectUri.hash
      ) invalidConfiguration.push("ERA_ADMIN_OIDC_REDIRECT_URI");
      if (Buffer.byteLength(process.env.ERA_ADMIN_SESSION_SECRET!) < 32) {
        invalidConfiguration.push("ERA_ADMIN_SESSION_SECRET (must be at least 32 bytes)");
      }
      if (!validAllowlist) invalidConfiguration.push("ERA_ADMIN_EMAIL_ALLOWLIST");
    } catch {
      invalidConfiguration.push("admin OIDC URL configuration");
    }
  }

  return {
    configured: missingConfiguration.length === 0 && invalidConfiguration.length === 0,
    missingConfiguration,
    invalidConfiguration,
    mfaRequired: true,
  };
}

function getAdminConfiguration(): AdminConfiguration | null {
  const status = adminConfigurationStatus();
  if (!status.configured) return null;
  return {
    origin: new URL(process.env.ERA_ADMIN_ORIGIN!),
    issuer: new URL(process.env.ERA_ADMIN_OIDC_ISSUER!),
    redirectUri: new URL(process.env.ERA_ADMIN_OIDC_REDIRECT_URI!),
    clientId: process.env.ERA_ADMIN_OIDC_CLIENT_ID!,
    clientSecret: process.env.ERA_ADMIN_OIDC_CLIENT_SECRET!,
    sessionSecret: process.env.ERA_ADMIN_SESSION_SECRET!,
    allowlist: new Set(
      process.env.ERA_ADMIN_EMAIL_ALLOWLIST!.split(",").map((email) => email.trim().toLowerCase())
    ),
  };
}

async function getOidcConfiguration(config: AdminConfiguration): Promise<OidcConfiguration> {
  const key = `${config.issuer.href}\u0000${config.clientId}`;
  let promise = providerConfigurations.get(key);
  if (!promise) {
    promise = discovery(
      config.issuer,
      config.clientId,
      { client_secret: config.clientSecret },
      undefined,
      config.issuer.protocol === "https:"
        ? undefined
        : { execute: [allowInsecureRequests] }
    ).catch((error: unknown) => {
      providerConfigurations.delete(key);
      throw error;
    });
    providerConfigurations.set(key, promise);
  }
  return promise;
}

function cookieValue(req: Request, name: string): string | undefined {
  for (const part of (req.headers.cookie ?? "").split(";")) {
    const separator = part.indexOf("=");
    if (separator >= 0 && part.slice(0, separator).trim() === name) {
      return part.slice(separator + 1).trim();
    }
  }
  return undefined;
}

function csrfToken(token: string, secret: string): string {
  return createHmac("sha256", secret).update(token).digest("base64url");
}

function validCsrf(req: Request, session: AdminSession, config: AdminConfiguration): boolean {
  const supplied = req.headers["x-csrf-token"];
  if (typeof supplied !== "string" || req.headers.origin !== config.origin.origin) return false;
  const expected = Buffer.from(csrfToken(session.token, config.sessionSecret));
  const actual = Buffer.from(supplied);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

async function findSession(req: Request, config: AdminConfiguration, pool: DatabasePool): Promise<AdminSession | null> {
  const token = cookieValue(req, SESSION_COOKIE);
  if (!token || !/^[A-Za-z0-9_-]{40,}$/.test(token)) return null;
  const result = await pool.query(
    `UPDATE platform_admin_sessions
     SET last_seen_at = NOW()
     WHERE token_hash = $1 AND expires_at > NOW()
     RETURNING id, email, display_name`,
    [hash(token)]
  );
  const row = result.rows[0];
  if (!row) return null;
  const email = String(row.email).toLowerCase();
  if (!config.allowlist.has(email)) {
    await pool.query(`DELETE FROM platform_admin_sessions WHERE id = $1`, [row.id]);
    return null;
  }
  return {
    id: row.id,
    email,
    displayName: row.display_name,
    token,
    csrfToken: csrfToken(token, config.sessionSecret),
  };
}

async function addAudit(
  client: PoolClient,
  session: Pick<AdminSession, "email">,
  action: string,
  targetType: string,
  targetId: string,
  details: Record<string, unknown>,
  id: string
): Promise<void> {
  await client.query(
    `INSERT INTO platform_admin_audit_events
       (id, actor_email, action, target_type, target_id, details, request_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [randomUUID(), session.email, action, targetType, targetId, JSON.stringify(details), id]
  );
}

function asyncRoute(fn: (req: Request, res: Response) => Promise<unknown>) {
  return (req: Request, res: Response, next: NextFunction) => {
    Promise.resolve(fn(req, res)).catch(next);
  };
}

function secureCookieOptions(maxAge: number, path: string) {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax" as const,
    path,
    maxAge,
  };
}

export function createPlatformAdminRouter(options: RouterOptions): {
  router: ReturnType<typeof Router>;
  close: () => Promise<void>;
} {
  const router = Router();
  const ownsPool = !options.pool;
  const pool = options.pool ?? createDatabasePool();
  router.use((_req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    next();
  });

  router.get("/auth/status", (_req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.json(adminConfigurationStatus());
  });

  router.get("/auth/oidc/start", asyncRoute(async (_req, res) => {
    const config = getAdminConfiguration();
    if (!config) {
      res.status(503).json({ error: "admin_auth_not_configured" });
      return;
    }
    let oidc: OidcConfiguration;
    try {
      oidc = await getOidcConfiguration(config);
    } catch {
      res.redirect(303, "/admin/login?error=provider_unavailable");
      return;
    }
    const state = randomState();
    const nonce = randomNonce();
    const verifier = randomPKCECodeVerifier();
    const challenge = await calculatePKCECodeChallenge(verifier);
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(`DELETE FROM platform_admin_oidc_requests WHERE expires_at <= NOW()`);
      await client.query(
        `INSERT INTO platform_admin_oidc_requests
           (state_hash, nonce, pkce_verifier, expires_at)
         VALUES ($1, $2, $3, NOW() + INTERVAL '5 minutes')`,
        [hash(state), nonce, verifier]
      );
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
    res.cookie(STATE_COOKIE, state, secureCookieOptions(5 * 60 * 1000, "/admin/auth/oidc"));
    const authorizationUrl = buildAuthorizationUrl(oidc, {
      redirect_uri: config.redirectUri.href,
      response_type: "code",
      scope: "openid email profile",
      state,
      nonce,
      code_challenge: challenge,
      code_challenge_method: "S256",
      prompt: "login",
      max_age: "0",
    });
    res.redirect(302, authorizationUrl.href);
  }));

  router.get("/auth/oidc/callback", asyncRoute(async (req, res) => {
    const config = getAdminConfiguration();
    res.clearCookie(STATE_COOKIE, secureCookieOptions(0, "/admin/auth/oidc"));
    const fail = async (reason: string, email: string | null = null) => {
      if (config) {
        await pool.query(
          `INSERT INTO platform_admin_audit_events
             (id, actor_email, action, target_type, target_id, details, request_id)
           VALUES ($1, $2, 'admin_login_denied', 'staff_session', '', $3, $4)`,
          [randomUUID(), email, JSON.stringify({ reason }), requestId(req)]
        );
      }
      res.redirect(303, `/admin/login?error=${encodeURIComponent(reason)}`);
    };
    if (!config) {
      res.redirect(303, "/admin/login?error=admin_auth_not_configured");
      return;
    }
    const state = typeof req.query.state === "string" ? req.query.state : "";
    const stateCookie = cookieValue(req, STATE_COOKIE);
    const code = typeof req.query.code === "string" ? req.query.code : "";
    if (
      !state ||
      !stateCookie ||
      Buffer.byteLength(state) !== Buffer.byteLength(stateCookie) ||
      !timingSafeEqual(Buffer.from(state), Buffer.from(stateCookie))
    ) {
      await fail("invalid_state");
      return;
    }
    const stateResult = await pool.query(
      `DELETE FROM platform_admin_oidc_requests
       WHERE state_hash = $1 AND expires_at > NOW()
       RETURNING nonce, pkce_verifier`,
      [hash(state)]
    );
    const savedState = stateResult.rows[0];
    if (!savedState) {
      await fail("sign_in_expired");
      return;
    }
    if (req.query.error !== undefined) {
      await fail("sign_in_failed");
      return;
    }
    if (!code) {
      await fail("sign_in_failed");
      return;
    }
    const callbackUrl = new URL(config.redirectUri.href);
    for (const [name, value] of Object.entries(req.query)) {
      if (typeof value === "string") callbackUrl.searchParams.set(name, value);
    }
    let claims: ReturnType<Awaited<ReturnType<typeof authorizationCodeGrant>>["claims"]>;
    try {
      const oidc = await getOidcConfiguration(config);
      const tokens = await authorizationCodeGrant(oidc, callbackUrl, {
        expectedState: state,
        expectedNonce: savedState.nonce,
        pkceCodeVerifier: savedState.pkce_verifier,
      });
      claims = tokens.claims();
    } catch {
      await fail("sign_in_failed");
      return;
    }
    if (!claims) {
      await fail("sign_in_failed");
      return;
    }
    const email = typeof claims.email === "string" ? claims.email.trim().toLowerCase() : "";
    if (
      typeof claims.sub !== "string" ||
      claims.email_verified !== true ||
      !z.string().email().safeParse(email).success
    ) {
      await fail("verified_email_required");
      return;
    }
    if (!config.allowlist.has(email)) {
      await fail("access_denied", email);
      return;
    }
    const amr = Array.isArray(claims.amr) ? claims.amr : [];
    if (!amr.includes("mfa")) {
      await fail("mfa_required", email);
      return;
    }

    const displayName = typeof claims.name === "string" && claims.name.trim()
      ? claims.name.trim().slice(0, 200)
      : email.split("@")[0];
    const token = randomBytes(32).toString("base64url");
    const client = await pool.connect();
    let sessionId: string;
    try {
      await client.query("BEGIN");
      const inserted = await client.query(
        `INSERT INTO platform_admin_sessions
           (id, token_hash, email, display_name, expires_at)
         VALUES ($1, $2, $3, $4, NOW() + INTERVAL '8 hours')
         RETURNING id`,
        [randomUUID(), hash(token), email, displayName]
      );
      sessionId = inserted.rows[0].id;
      await addAudit(client, { email }, "admin_login_succeeded", "staff_session", sessionId, {}, requestId(req));
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
    res.cookie(SESSION_COOKIE, token, secureCookieOptions(SESSION_SECONDS * 1000, "/admin"));
    res.redirect(303, "/admin");
  }));

  const requireAdmin = (req: Request, res: Response, next: NextFunction) => {
    void (async () => {
      const config = getAdminConfiguration();
      if (!config) {
        res.status(503).json({ error: "admin_auth_not_configured" });
        return;
      }
      const session = await findSession(req, config, pool);
      if (!session) {
        res.status(401).json({ error: "admin_unauthorized" });
        return;
      }
      if (!["GET", "HEAD", "OPTIONS"].includes(req.method) && !validCsrf(req, session, config)) {
        res.status(403).json({ error: "csrf_validation_failed" });
        return;
      }
      (req as Request & { platformAdmin?: AdminSession }).platformAdmin = session;
      next();
    })().catch(next);
  };
  const currentAdmin = (req: Request): AdminSession => {
    const session = (req as Request & { platformAdmin?: AdminSession }).platformAdmin;
    if (!session) throw new Error("Platform admin request context missing");
    return session;
  };

  router.get("/auth/session", requireAdmin, (req, res) => {
    const session = currentAdmin(req);
    res.setHeader("Cache-Control", "no-store");
    res.json({
      user: { email: session.email, displayName: session.displayName },
      csrfToken: session.csrfToken,
    });
  });

  router.post("/auth/logout", requireAdmin, asyncRoute(async (req, res) => {
    const session = currentAdmin(req);
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(`DELETE FROM platform_admin_sessions WHERE id = $1`, [session.id]);
      await addAudit(client, session, "admin_logout", "staff_session", session.id, {}, requestId(req));
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
    res.clearCookie(SESSION_COOKIE, secureCookieOptions(0, "/admin"));
    res.status(204).send();
  }));

  router.get("/api/dashboard", requireAdmin, asyncRoute(async (_req, res) => {
    const [merchantCounts, membershipCounts, requestCounts, currencies, apiKeyCounts, apiKeysByCreator] = await Promise.all([
      pool.query(
        `SELECT status, COUNT(*)::INTEGER AS count FROM merchants GROUP BY status ORDER BY status`
      ),
      pool.query(
        `SELECT COUNT(*) FILTER (WHERE mp.status = 'active' AND m.status = 'active')::INTEGER AS active,
                COUNT(*) FILTER (WHERE mp.status = 'suspended' OR m.status = 'suspended')::INTEGER AS suspended
         FROM merchant_portal_memberships mp JOIN merchants m ON m.id = mp.merchant_id`
      ),
      pool.query(
        `SELECT status, COUNT(*)::INTEGER AS count FROM portal_signup_requests GROUP BY status ORDER BY status`
      ),
      pool.query(
        `SELECT currency, COUNT(*)::INTEGER AS transaction_count,
                COALESCE(SUM(amount), 0)::TEXT AS total_amount_minor
         FROM transactions GROUP BY currency ORDER BY currency`
      ),
      pool.query(
        `SELECT
           COUNT(*) FILTER (
             WHERE status = 'active' AND (expires_at IS NULL OR expires_at > NOW())
           )::INTEGER AS active,
           COUNT(*) FILTER (WHERE status = 'revoked')::INTEGER AS revoked,
           COUNT(*) FILTER (
             WHERE status = 'expired' OR (status = 'active' AND expires_at <= NOW())
           )::INTEGER AS expired
         FROM api_keys`
      ),
      pool.query(
        `WITH active_keys AS (
           SELECT ak.id, ak.merchant_id,
                  (
                    SELECT audit.actor_user_id
                    FROM api_key_audit_events audit
                    WHERE audit.api_key_id = ak.id AND audit.action = 'created'
                      AND audit.actor_user_id IS NOT NULL
                    ORDER BY audit.created_at ASC
                    LIMIT 1
                  ) AS creator_user_id
           FROM api_keys ak
           WHERE ak.status = 'active' AND (ak.expires_at IS NULL OR ak.expires_at > NOW())
         )
         SELECT m.id AS merchant_id, m.name AS merchant_name,
                COALESCE(pu.email, 'API key / system') AS creator_email,
                COUNT(*)::INTEGER AS active_count
         FROM active_keys ak
         JOIN merchants m ON m.id = ak.merchant_id
         LEFT JOIN portal_users pu ON pu.id = ak.creator_user_id
         GROUP BY m.id, m.name, pu.email
         ORDER BY active_count DESC, m.name ASC, creator_email ASC`
      ),
    ]);
    res.json({
      merchants: merchantCounts.rows,
      memberships: membershipCounts.rows[0],
      accessRequests: requestCounts.rows,
      transactionSummary: currencies.rows,
      apiKeys: {
        counts: apiKeyCounts.rows[0],
        byCreator: apiKeysByCreator.rows,
      },
      providers: options.getProviderHealth(),
    });
  }));

  router.get("/api/access-requests", requireAdmin, asyncRoute(async (_req, res) => {
    const result = await pool.query(
      `SELECT id, email, display_name, provider, status, created_at, updated_at
       FROM portal_signup_requests
       ORDER BY CASE status WHEN 'pending' THEN 0 ELSE 1 END, created_at DESC
       LIMIT 200`
    );
    res.json({ requests: result.rows });
  }));

  const decisionSchema = z.discriminatedUnion("decision", [
    z.object({
      decision: z.literal("approve"),
      merchantId: z.string().trim().min(1).max(200),
      role: ADMIN_ROLE,
    }).strict(),
    z.object({ decision: z.literal("reject") }).strict(),
  ]);
  router.post("/api/access-requests/:id/decision", requireAdmin, asyncRoute(async (req, res) => {
    const parsedId = z.string().uuid().safeParse(req.params.id);
    const body = decisionSchema.safeParse(req.body);
    if (!parsedId.success || !body.success) {
      res.status(400).json({ error: "validation_error" });
      return;
    }
    const admin = currentAdmin(req);
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const requestResult = await client.query(
        `SELECT id, email, provider, status
         FROM portal_signup_requests WHERE id = $1 FOR UPDATE`,
        [parsedId.data]
      );
      const accessRequest = requestResult.rows[0];
      if (!accessRequest) {
        await client.query("ROLLBACK");
        res.status(404).json({ error: "access_request_not_found" });
        return;
      }
      if (accessRequest.status !== "pending") {
        await client.query("ROLLBACK");
        res.status(409).json({ error: "access_request_already_reviewed" });
        return;
      }
      if (body.data.decision === "approve") {
        const merchant = await client.query(
          `SELECT id FROM merchants WHERE id = $1 AND status = 'active' FOR SHARE`,
          [body.data.merchantId]
        );
        if (!merchant.rowCount) {
          await client.query("ROLLBACK");
          res.status(404).json({ error: "active_merchant_not_found" });
          return;
        }
        await client.query(
          `INSERT INTO merchant_portal_memberships
             (id, user_id, merchant_id, invited_email, role, status)
           VALUES ($1, NULL, $2, $3, $4, 'active')`,
          [randomUUID(), body.data.merchantId, accessRequest.email, body.data.role]
        );
      }
      await client.query(
        `UPDATE portal_signup_requests SET status = $2, updated_at = NOW() WHERE id = $1`,
        [parsedId.data, body.data.decision === "approve" ? "approved" : "rejected"]
      );
      await addAudit(
        client,
        admin,
        `access_request_${body.data.decision}`,
        "access_request",
        parsedId.data,
        body.data.decision === "approve"
          ? {
              email: accessRequest.email,
              provider: accessRequest.provider,
              merchantId: body.data.merchantId,
              role: body.data.role,
            }
          : { email: accessRequest.email, provider: accessRequest.provider },
        requestId(req)
      );
      await client.query("COMMIT");
      res.json({ status: body.data.decision === "approve" ? "approved" : "rejected" });
    } catch (error) {
      await client.query("ROLLBACK");
      if ((error as { code?: string }).code === "23505") {
        res.status(409).json({ error: "membership_already_exists" });
        return;
      }
      throw error;
    } finally {
      client.release();
    }
  }));

  router.get("/api/merchants", requireAdmin, asyncRoute(async (_req, res) => {
    const result = await pool.query(
      `SELECT id, name, status, created_at, updated_at
       FROM merchants ORDER BY created_at DESC, id LIMIT 200`
    );
    res.json({ merchants: result.rows });
  }));

  router.patch("/api/merchants/:id", requireAdmin, asyncRoute(async (req, res) => {
    const merchantId = z.string().trim().min(1).max(200).safeParse(req.params.id);
    const body = z.object({ status: MERCHANT_STATUS }).strict().safeParse(req.body);
    if (!merchantId.success || !body.success) {
      res.status(400).json({ error: "validation_error" });
      return;
    }
    const client = await pool.connect();
    const admin = currentAdmin(req);
    try {
      await client.query("BEGIN");
      const updated = await client.query(
        `UPDATE merchants
         SET status = $2, updated_at = NOW()
         WHERE id = $1 AND status <> 'closed'
         RETURNING id, name, status`,
        [merchantId.data, body.data.status]
      );
      if (!updated.rowCount) {
        await client.query("ROLLBACK");
        res.status(404).json({ error: "merchant_not_found_or_closed" });
        return;
      }
      let revokedSessions = 0;
      if (body.data.status === "suspended") {
        const revoked = await client.query(
          `DELETE FROM merchant_portal_sessions WHERE selected_merchant_id = $1`,
          [merchantId.data]
        );
        revokedSessions = revoked.rowCount ?? 0;
      }
      await addAudit(
        client,
        admin,
        `merchant_${body.data.status === "active" ? "reactivated" : "suspended"}`,
        "merchant",
        merchantId.data,
        { status: body.data.status, revokedSessions },
        requestId(req)
      );
      await client.query("COMMIT");
      res.json({ merchant: updated.rows[0] });
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }));

  router.get("/api/memberships", requireAdmin, asyncRoute(async (_req, res) => {
    const result = await pool.query(
      `SELECT mp.id, mp.merchant_id, m.name AS merchant_name, mp.user_id,
              COALESCE(u.email, mp.invited_email) AS email,
              mp.role, mp.status, mp.created_at
       FROM merchant_portal_memberships mp
       JOIN merchants m ON m.id = mp.merchant_id
       LEFT JOIN portal_users u ON u.id = mp.user_id
       ORDER BY mp.created_at DESC, mp.id LIMIT 500`
    );
    res.json({ memberships: result.rows });
  }));

  router.post("/api/memberships", requireAdmin, asyncRoute(async (req, res) => {
    const body = z.object({
      merchantId: z.string().trim().min(1).max(200),
      email: z.string().trim().email().max(320),
      role: ADMIN_ROLE,
      verifiedEmailConfirmed: z.literal(true),
    }).strict().safeParse(req.body);
    if (!body.success) {
      res.status(400).json({ error: "validation_error" });
      return;
    }
    const admin = currentAdmin(req);
    const email = body.data.email.toLowerCase();
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const merchant = await client.query(
        `SELECT id FROM merchants WHERE id = $1 AND status = 'active' FOR SHARE`,
        [body.data.merchantId]
      );
      if (!merchant.rowCount) {
        await client.query("ROLLBACK");
        res.status(404).json({ error: "active_merchant_not_found" });
        return;
      }
      const result = await client.query(
        `INSERT INTO merchant_portal_memberships
           (id, user_id, merchant_id, invited_email, role, status)
         VALUES ($1, NULL, $2, $3, $4, 'active')
         RETURNING id, merchant_id, invited_email AS email, role, status, created_at`,
        [randomUUID(), body.data.merchantId, email, body.data.role]
      );
      await client.query(
        `UPDATE portal_signup_requests SET status = 'approved', updated_at = NOW()
         WHERE LOWER(email) = $1 AND status = 'pending'`,
        [email]
      );
      await addAudit(
        client,
        admin,
        "membership_provisioned",
        "membership",
        result.rows[0].id,
        {
          merchantId: body.data.merchantId,
          email,
          role: body.data.role,
          verifiedEmailConfirmed: true,
        },
        requestId(req)
      );
      await client.query("COMMIT");
      res.status(201).json({ membership: result.rows[0] });
    } catch (error) {
      await client.query("ROLLBACK");
      if ((error as { code?: string }).code === "23505") {
        res.status(409).json({ error: "membership_already_exists" });
        return;
      }
      throw error;
    } finally {
      client.release();
    }
  }));

  router.patch("/api/memberships/:id", requireAdmin, asyncRoute(async (req, res) => {
    const membershipId = z.string().uuid().safeParse(req.params.id);
    const body = z.object({
      role: ADMIN_ROLE.optional(),
      status: MEMBERSHIP_STATUS.optional(),
    }).strict().refine((value) => value.role !== undefined || value.status !== undefined).safeParse(req.body);
    if (!membershipId.success || !body.success) {
      res.status(400).json({ error: "validation_error" });
      return;
    }
    const admin = currentAdmin(req);
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const current = await client.query(
        `SELECT id, merchant_id, invited_email, role, status
         FROM merchant_portal_memberships WHERE id = $1 FOR UPDATE`,
        [membershipId.data]
      );
      const membership = current.rows[0];
      if (!membership) {
        await client.query("ROLLBACK");
        res.status(404).json({ error: "membership_not_found" });
        return;
      }
      const role = body.data.role ?? membership.role;
      const status = body.data.status ?? membership.status;
      if (
        membership.role === "owner" &&
        membership.status === "active" &&
        (role !== "owner" || status !== "active")
      ) {
        const ownerCount = await client.query(
          `SELECT COUNT(*)::INTEGER AS count
           FROM merchant_portal_memberships
           WHERE merchant_id = $1 AND role = 'owner' AND status = 'active'`,
          [membership.merchant_id]
        );
        if (ownerCount.rows[0].count <= 1) {
          await client.query("ROLLBACK");
          res.status(409).json({ error: "merchant_requires_active_owner" });
          return;
        }
      }
      const updated = await client.query(
        `UPDATE merchant_portal_memberships SET role = $2, status = $3 WHERE id = $1
         RETURNING id, merchant_id, invited_email AS email, role, status`,
        [membershipId.data, role, status]
      );
      let revokedSessions = 0;
      if (status === "suspended" && membership.user_id) {
        const revoked = await client.query(
          `DELETE FROM merchant_portal_sessions
           WHERE user_id = $1 AND selected_merchant_id = $2`,
          [membership.user_id, membership.merchant_id]
        );
        revokedSessions = revoked.rowCount ?? 0;
      }
      await addAudit(
        client,
        admin,
        "membership_updated",
        "membership",
        membershipId.data,
        {
          merchantId: membership.merchant_id,
          email: membership.invited_email,
          before: { role: membership.role, status: membership.status },
          after: { role, status },
          revokedSessions,
        },
        requestId(req)
      );
      await client.query("COMMIT");
      res.json({ membership: updated.rows[0] });
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }));

  router.get("/api/audit", requireAdmin, asyncRoute(async (_req, res) => {
    const result = await pool.query(
      `SELECT id, actor_email, action, target_type, target_id, details, request_id, created_at
       FROM platform_admin_audit_events ORDER BY created_at DESC LIMIT 200`
    );
    res.json({ events: result.rows });
  }));

  router.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (error instanceof ZodError) {
      res.status(400).json({ error: "validation_error" });
      return;
    }
    res.status(500).json({ error: "admin_operation_failed" });
  });

  return {
    router,
    close: () => ownsPool ? pool.end() : Promise.resolve(),
  };
}

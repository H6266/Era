/**
 * ERA API Server
 *
 * Root-level infrastructure routes (health, readiness, OIDC flows, portal session auth).
 * All versioned API routes are mounted under /v1 via routes/v1.ts.
 */

import express, { Request, Response, NextFunction } from "express";
import helmet from "helmet";
import cors from "cors";
import pinoHttp, { stdSerializers } from "pino-http";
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
import { Pool, type PoolClient } from "pg";
import { randomBytes, createHash, createHmac, timingSafeEqual, randomUUID } from "node:crypto";
import { z, ZodError } from "zod";
import {
  IdempotencyInProgressError,
  IdempotencyPayloadMismatchError,
  NoProviderAvailableError,
  ChargebackValidationError,
} from "@era/engine";
import { buildPlatform, type PlatformDeps } from "./lib/di.js";
import {
  authenticate,
  authenticatePortalSession,
  requireAuth,
  requireScope,
  getAuthContext,
  getPortalSettings,
  hashApiKey,
  portalAuthEmailHash,
  insertPortalAuthEvent,
  recordPortalAuthEvent,
  getOidcStateCookie,
  setAuthCookie,
  clearAuthCookie,
  validPortalCsrf,
  portalCsrfToken,
  PORTAL_SESSION_COOKIE,
  PORTAL_SESSION_DURATION_SECONDS,
  PORTAL_ONBOARDING_SESSION_COOKIE,
  PORTAL_MFA_CHALLENGE_COOKIE,
  authenticatePortalOnboardingSession,
  type AuthContext,
  type OidcProvider,
  type OidcIntent,
  type PortalSettings,
} from "./lib/auth.js";
import { hashOtpToken } from "./lib/auth-password.js";
import { apiError, apiResponse, type ErrorCode, type ApiMeta } from "./middleware/api-response.js";
import { router as v1Router, closeEngine as closeV1Engine } from "./routes/v1.js";
import { router as developerPlatformRouter, closeEngine as closeDevEngine } from "./routes/developer-platform.js";
import { router as missingModulesRouter, closeEngine as closeMissingModulesEngine } from "./routes/missing-modules.js";
import { router as walletsRouter } from "./routes/wallets.js";
import { router as securityRouter } from "./routes/security.js";
import { authRouter } from "./routes/auth.js";
import { businessRouter } from "./routes/business-onboarding.js";
import {
  initTracing,
  shutdownTracing,
  recordHttpRequest,
  metricsHandler,
  recordApiError,
} from "./lib/observability.js";
import { createPlatformAdminRouter } from "./platform-admin.js";

type OidcProviderLiteral = "google" | "apple" | "microsoft" | "custom";

const OIDC_PROVIDER_ENVIRONMENT_VARIABLES: Record<OidcProviderLiteral, readonly string[]> = {
  google: ["ERA_GOOGLE_CLIENT_ID", "ERA_GOOGLE_CLIENT_SECRET", "ERA_GOOGLE_REDIRECT_URI"],
  apple: ["ERA_APPLE_CLIENT_ID", "ERA_APPLE_CLIENT_SECRET", "ERA_APPLE_REDIRECT_URI"],
  microsoft: [
    "ERA_MICROSOFT_CLIENT_ID",
    "ERA_MICROSOFT_CLIENT_SECRET",
    "ERA_MICROSOFT_REDIRECT_URI",
    "ERA_MICROSOFT_TENANT_ID",
  ],
  custom: [
    "ERA_OIDC_ISSUER",
    "ERA_OIDC_CLIENT_ID",
    "ERA_OIDC_CLIENT_SECRET",
    "ERA_OIDC_REDIRECT_URI",
  ],
};

const oidcConfigurationPromises = new Map<string, Promise<OidcConfiguration>>();

const app = express();
app.use(helmet());
app.use(cors({ exposedHeaders: ["x-request-id"] }));
app.use(pinoHttp({
  serializers: {
    req: (req: Request) => {
      const serialized = stdSerializers.req(req);
      const requestPath = new URL(req.url ?? "/", "http://localhost").pathname;
      if (
        (requestPath.startsWith("/auth/oidc/") || requestPath.startsWith("/admin/auth/oidc/")) &&
        requestPath.endsWith("/callback")
      ) {
        return { ...serialized, url: requestPath, query: {} };
      }
      return serialized;
    },
  },
  genReqId: (_req, res) => {
    const requestId = randomUUID();
    res.setHeader("x-request-id", requestId);
    return requestId;
  },
  redact: {
    paths: [
      "req.headers.x-api-key",
      "req.headers.idempotency-key",
      "req.headers.stripe-signature",
      "req.headers.cookie",
      "req.headers.x-csrf-token",
      "req.headers.authorization",
      "res.headers.set-cookie",
      "res.headers.location",
    ],
    censor: "[REDACTED]",
  },
}));
app.use((req, res, next) => {
  const start = process.hrtime.bigint();
  res.on("finish", () => {
    const durationNs = process.hrtime.bigint() - start;
    const durationSec = Number(durationNs) / 1_000_000_000;
    const route = req.route?.path ?? req.path;
    recordHttpRequest(req.method, route, res.statusCode, durationSec);
  });
  next();
});
app.use((req, _res, next) => {
  const callbackPath =
    (req.path.startsWith("/auth/oidc/") || req.path.startsWith("/admin/auth/oidc/")) &&
    req.path.endsWith("/callback");
  if (callbackPath) {
    (req as Request & { oidcCallbackQuery?: URLSearchParams }).oidcCallbackQuery =
      new URL(req.originalUrl, "http://localhost").searchParams;
  }
  next();
});
app.use(express.json({
  limit: "1mb",
  verify: (req, _res, body) => {
    (req as Request & { rawBody?: Buffer }).rawBody = Buffer.from(body);
  },
}));
app.use(express.urlencoded({ extended: false, limit: "8kb" }));

const deps: PlatformDeps = buildPlatform();
const { authPool, rateLimitRedis, close: closeEngine } = deps;

(app as { authPool?: Pool }).authPool = authPool;

const {
  orchestrator,
  routing,
} = deps;

const platformAdmin = createPlatformAdminRouter({
  getProviderHealth: () => routing.getProviderHealth(),
  pool: deps.authPool,
});
app.use("/admin", platformAdmin.router);

// Mount versioned API routes
app.use("/v1", v1Router);
app.use("/v1", developerPlatformRouter);
app.use("/v1", missingModulesRouter);
app.use("/v1", walletsRouter);
app.use("/v1", securityRouter);
app.use("/v1/auth", authRouter);
app.use("/v1", businessRouter);

// Backward-compatible root mount for existing portals and SDK clients.
// New integrations should use the /v1 namespace.
app.use("/", (req: Request, res: Response, next: NextFunction) => {
  const sendJson = res.json.bind(res);
  res.json = ((body: unknown) => {
    if (
      typeof body === "object" &&
      body !== null &&
      "data" in body &&
      "meta" in body &&
      "error" in body
    ) {
      const envelope = body as {
        data?: unknown;
        error?: null | { code?: string; message?: string; issues?: Record<string, string[]> };
      };
      if (envelope.error === null) {
        return sendJson(envelope.data);
      }
      if (envelope.error) {
        return sendJson({
          error: envelope.error.code,
          message: envelope.error.message,
          ...(envelope.error.issues ? { issues: envelope.error.issues } : {}),
        });
      }
    }
    return sendJson(body);
  }) as typeof res.json;
  next();
});
app.use("/", v1Router);
app.use("/", developerPlatformRouter);
app.use("/", missingModulesRouter);
app.use("/", walletsRouter);
app.use("/", securityRouter);
app.use("/auth", authRouter);
app.use("/", businessRouter);

const close = async () => {
  await Promise.all([closeEngine(), closeV1Engine(), closeDevEngine(), closeMissingModulesEngine(), platformAdmin.close()]);
  await shutdownTracing();
};

/* ------------------------------------------------------------------ */
/* OIDC helper functions                                              */
/* ------------------------------------------------------------------ */

function parseOidcProvider(value: string): OidcProviderLiteral | null {
  return value === "google" || value === "apple" || value === "microsoft" || value === "custom"
    ? value
    : null;
}

function getOidcCallbackQuery(req: Request): URLSearchParams {
  const savedQuery = (req as Request & { oidcCallbackQuery?: URLSearchParams }).oidcCallbackQuery;
  return savedQuery ?? new URL(req.originalUrl, "http://localhost").searchParams;
}

function getOidcProviderSettings(
  provider: OidcProviderLiteral,
  portalSettings = getPortalSettings()
): OidcProviderSettings | null {
  if (!portalSettings) return null;

  const variables = provider === "google"
    ? {
        issuer: "https://accounts.google.com",
        clientId: process.env.ERA_GOOGLE_CLIENT_ID,
        clientSecret: process.env.ERA_GOOGLE_CLIENT_SECRET,
        redirectUri: process.env.ERA_GOOGLE_REDIRECT_URI,
      }
    : provider === "apple"
      ? {
          issuer: "https://appleid.apple.com",
          clientId: process.env.ERA_APPLE_CLIENT_ID,
          clientSecret: process.env.ERA_APPLE_CLIENT_SECRET,
          redirectUri: process.env.ERA_APPLE_REDIRECT_URI,
        }
      : provider === "microsoft"
        ? {
            issuer: `https://login.microsoftonline.com/${process.env.ERA_MICROSOFT_TENANT_ID ?? ""}/v2.0`,
            clientId: process.env.ERA_MICROSOFT_CLIENT_ID,
            clientSecret: process.env.ERA_MICROSOFT_CLIENT_SECRET,
            redirectUri: process.env.ERA_MICROSOFT_REDIRECT_URI,
          }
      : {
          issuer: process.env.ERA_OIDC_ISSUER,
          clientId: process.env.ERA_OIDC_CLIENT_ID,
          clientSecret: process.env.ERA_OIDC_CLIENT_SECRET,
          redirectUri: process.env.ERA_OIDC_REDIRECT_URI,
        };
  const credentials = [variables.clientId, variables.clientSecret, variables.redirectUri];
  if (credentials.every((value) => !value?.trim())) return null;
  if (credentials.some((value) => !value?.trim()) || !variables.issuer) {
    throw new Error(`All ${provider} OIDC settings must be configured together`);
  }
  if (!variables.issuer || !variables.clientId || !variables.clientSecret || !variables.redirectUri) {
    return null;
  }

  const issuer = new URL(variables.issuer);
  const redirectUri = new URL(variables.redirectUri);
  const expectedPath = provider === "custom"
    ? "/auth/oidc/callback"
    : `/auth/oidc/${provider}/callback`;
  if (
    provider === "microsoft" &&
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      process.env.ERA_MICROSOFT_TENANT_ID ?? ""
    )
  ) {
    throw new Error("ERA_MICROSOFT_TENANT_ID must be a tenant GUID for single-tenant sign-in");
  }
  const localRedirect = process.env.NODE_ENV !== "production" &&
    ["localhost", "127.0.0.1", "::1"].includes(redirectUri.hostname) &&
    ["localhost", "127.0.0.1", "::1"].includes(new URL(portalSettings.portalOrigin).hostname);
  const localHttpIssuer = localRedirect &&
    ["localhost", "127.0.0.1", "::1"].includes(issuer.hostname);
  if (
    (issuer.protocol !== "https:" && !localHttpIssuer) ||
    (redirectUri.protocol !== "https:" && !localRedirect) ||
    issuer.username ||
    issuer.password ||
    issuer.search ||
    issuer.hash ||
    redirectUri.username ||
    redirectUri.password ||
    redirectUri.search ||
    redirectUri.hash ||
    redirectUri.origin !== portalSettings.portalOrigin ||
    redirectUri.pathname !== expectedPath
  ) {
    throw new Error(`Invalid secure ${provider} OIDC configuration`);
  }
  return {
    ...portalSettings,
    provider,
    issuer,
    clientId: variables.clientId,
    clientSecret: variables.clientSecret,
    redirectUri,
  };
}

interface OidcProviderSettings extends PortalSettings {
  provider: OidcProviderLiteral;
  issuer: URL;
  clientId: string;
  clientSecret: string;
  redirectUri: URL;
}

async function getOidcConfiguration(settings: OidcProviderSettings): Promise<OidcConfiguration> {
  const key = `${settings.issuer.href}\u0000${settings.clientId}`;
  let configurationPromise = oidcConfigurationPromises.get(key);
  if (!configurationPromise) {
    configurationPromise = discovery(
      settings.issuer,
      settings.clientId,
      { client_secret: settings.clientSecret },
      undefined,
      settings.issuer.protocol === "https:"
        ? undefined
        : { execute: [allowInsecureRequests] }
    ).catch((error: unknown) => {
      oidcConfigurationPromises.delete(key);
      throw error;
    });
    oidcConfigurationPromises.set(key, configurationPromise);
  }
  return configurationPromise;
}

async function startOidcLogin(provider: OidcProviderLiteral, req: Request, res: Response): Promise<void> {
  const portalSettings = getPortalSettings();
  const settings = getOidcProviderSettings(provider, portalSettings);
  res.setHeader("Cache-Control", "no-store");
  if (!portalSettings || !settings) {
    res.status(503).json({
      error: "authentication_not_configured",
      message: `${provider} sign-in is not configured`,
    });
    return;
  }

  const intentValue = typeof req.query.intent === "string" ? req.query.intent : undefined;
  if (
    (req.query.intent !== undefined && intentValue === undefined) ||
    (intentValue !== undefined && intentValue !== "login" && intentValue !== "signup")
  ) {
    res.status(400).json({ error: "invalid_auth_intent" });
    return;
  }
  const intent: OidcIntent = intentValue === "signup" ? "signup" : "login";

  let configuration: OidcConfiguration;
  try {
    configuration = await getOidcConfiguration(settings);
  } catch (error) {
    req.log.error({ err: error, provider }, "OIDC provider discovery failed");
    await recordPortalAuthEvent(authPool, portalSettings, {
      provider,
      event: "login_denied",
      outcome: "denied",
      reasonCode: "provider_unavailable",
      requestId: typeof req.id === "string" ? req.id : "unknown",
    });
    res.redirect(303, "/login?error=provider_unavailable");
    return;
  }

  const state = randomState();
  const nonce = randomNonce();
  const verifier = randomPKCECodeVerifier();
  const challenge = await calculatePKCECodeChallenge(verifier);
  const client = await authPool.connect();
  try {
    await client.query("BEGIN");
    await client.query(`DELETE FROM portal_oidc_requests WHERE expires_at <= NOW()`);
    await client.query(
      `INSERT INTO portal_oidc_requests
         (state_hash, nonce, pkce_verifier, provider, intent, expires_at)
       VALUES ($1, $2, $3, $4, $5, NOW() + INTERVAL '5 minutes')`,
      [hashApiKey(state), nonce, verifier, provider, intent]
    );
    await insertPortalAuthEvent(client, portalSettings, {
      provider,
      event: "login_started",
      outcome: "started",
      requestId: typeof req.id === "string" ? req.id : "unknown",
    });
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }

  setAuthCookie(
    res,
    getOidcStateCookie(provider),
    state,
    5 * 60,
    provider === "apple" ? "none" : "lax"
  );
  const authorizationUrl = buildAuthorizationUrl(configuration, {
    redirect_uri: settings.redirectUri.href,
    response_type: "code",
    scope: provider === "apple" ? "openid email name" : "openid email profile",
    ...(provider === "apple" ? { response_mode: "form_post" } : {}),
    state,
    nonce,
    code_challenge: challenge,
    code_challenge_method: "S256",
    ...(provider === "google" ? { prompt: "select_account" } : {}),
  });
  res.redirect(302, authorizationUrl.href);
}

async function completeOidcLogin(provider: OidcProviderLiteral, req: Request, res: Response): Promise<void> {
  const portalSettings = getPortalSettings();
  const settings = getOidcProviderSettings(provider, portalSettings);
  res.setHeader("Cache-Control", "no-store");
  const stateCookieName = getOidcStateCookie(provider);
  const stateCookieSameSite = provider === "apple" ? "none" : "lax";
  clearAuthCookie(res, stateCookieName, stateCookieSameSite);
  if (!portalSettings || !settings) {
    res.status(503).json({ error: "authentication_not_configured" });
    return;
  }

  const callbackQuery = getOidcCallbackQuery(req);
  const callbackValue = (name: string): string | undefined => {
    const bodyValue = (req.body as Record<string, unknown> | undefined)?.[name];
    if (typeof bodyValue === "string") return bodyValue;
    return callbackQuery.get(name) ?? undefined;
  };
  const state = callbackValue("state") ?? "";
  const stateCookie = getCookieValue(req, stateCookieName);
  const code = callbackValue("code") ?? "";
  if (
    !state ||
    !stateCookie ||
    !code ||
    Buffer.byteLength(state) !== Buffer.byteLength(stateCookie) ||
    !timingSafeEqual(Buffer.from(state), Buffer.from(stateCookie))
  ) {
    await recordPortalAuthEvent(authPool, portalSettings, {
      provider,
      event: "login_denied",
      outcome: "denied",
      reasonCode: "invalid_state",
      requestId: typeof req.id === "string" ? req.id : "unknown",
    });
    res.redirect(303, "/login?error=sign_in_failed");
    return;
  }

  const stateResult = await authPool.query(
    `DELETE FROM portal_oidc_requests
     WHERE state_hash = $1 AND provider = $2 AND expires_at > NOW()
     RETURNING nonce, pkce_verifier, intent, link_user_id`,
    [hashApiKey(state), provider]
  );
  const oidcRequest = stateResult.rows[0];
  if (!oidcRequest) {
    await recordPortalAuthEvent(authPool, portalSettings, {
      provider,
      event: "login_denied",
      outcome: "denied",
      reasonCode: "expired_or_mismatched_state",
      requestId: typeof req.id === "string" ? req.id : "unknown",
    });
    res.redirect(303, "/login?error=sign_in_expired");
    return;
  }

  if (callbackValue("error") !== undefined || !code) {
    await recordPortalAuthEvent(authPool, portalSettings, {
      provider,
      event: "login_denied",
      outcome: "denied",
      reasonCode: "provider_declined",
      requestId: typeof req.id === "string" ? req.id : "unknown",
    });
    res.redirect(303, "/login?error=sign_in_failed");
    return;
  }

  const callbackUrl = new URL(settings.redirectUri.href);
  for (const [name, value] of callbackQuery.entries()) {
    callbackUrl.searchParams.set(name, value);
  }
  for (const [name, value] of Object.entries(req.body ?? {})) {
    if (typeof value === "string") callbackUrl.searchParams.set(name, value);
  }
  if (
    callbackUrl.pathname !== settings.redirectUri.pathname ||
    callbackUrl.origin !== settings.redirectUri.origin
  ) {
    await recordPortalAuthEvent(authPool, portalSettings, {
      provider,
      event: "login_denied",
      outcome: "denied",
      reasonCode: "invalid_callback",
      requestId: typeof req.id === "string" ? req.id : "unknown",
    });
    res.redirect(303, "/login?error=sign_in_failed");
    return;
  }
  let claims: ReturnType<Awaited<ReturnType<typeof authorizationCodeGrant>>["claims"]>;
  try {
    const configuration = await getOidcConfiguration(settings);
    const tokens = await authorizationCodeGrant(configuration, callbackUrl, {
      expectedState: state,
      expectedNonce: oidcRequest.nonce,
      pkceCodeVerifier: oidcRequest.pkce_verifier,
    });
    claims = tokens.claims();
  } catch {
    await recordPortalAuthEvent(authPool, portalSettings, {
      provider,
      event: "login_denied",
      outcome: "denied",
      reasonCode: "provider_response_invalid",
      requestId: typeof req.id === "string" ? req.id : "unknown",
    });
    res.redirect(303, "/login?error=sign_in_failed");
    return;
  }

  const claimEmail = claims && typeof claims.email === "string" ? claims.email : undefined;
  if (!claims || typeof claims.sub !== "string") {
    await recordPortalAuthEvent(authPool, portalSettings, {
      email: claimEmail,
      provider,
      event: "login_denied",
      outcome: "denied",
      reasonCode: "identity_subject_required",
      requestId: typeof req.id === "string" ? req.id : "unknown",
    });
    res.redirect(303, "/login?error=sign_in_failed");
    return;
  }
  const subject = claims.sub;

  if (oidcRequest.intent === "link") {
    const linkUserId = oidcRequest.link_user_id as string | undefined;
    const activeSession = await authenticatePortalSession(req, authPool);
    if (!linkUserId || activeSession?.userId !== linkUserId) {
      res.redirect(303, "/security?identity=link_failed");
      return;
    }
    const client = await authPool.connect();
    try {
      await client.query("BEGIN");
      const owner = await client.query(
        `SELECT user_id FROM portal_user_identities WHERE issuer = $1 AND subject = $2 FOR UPDATE`,
        [settings.issuer.href, subject]
      );
      if (owner.rows[0] && owner.rows[0].user_id !== linkUserId) {
        await client.query("ROLLBACK");
        res.redirect(303, "/security?identity=already_linked");
        return;
      }
      const user = await client.query(
        `SELECT id FROM portal_users WHERE id = $1 AND status = 'active' FOR UPDATE`,
        [linkUserId]
      );
      if (!user.rows[0]) {
        await client.query("ROLLBACK");
        res.redirect(303, "/security?identity=link_failed");
        return;
      }
      await client.query(
        `INSERT INTO portal_user_identities (id, user_id, provider, issuer, subject)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (issuer, subject) DO NOTHING`,
        [randomUUID(), linkUserId, provider, settings.issuer.href, subject]
      );
      await insertPortalAuthEvent(client, portalSettings, {
        userId: linkUserId,
        provider,
        event: "identity_linked",
        outcome: "success",
        reasonCode: provider,
        requestId: typeof req.id === "string" ? req.id : "unknown",
      });
      await client.query("COMMIT");
      res.redirect(303, "/security?identity=linked");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
    return;
  }

  const emailResult = claims.email_verified === true
    ? z.string().trim().email().max(320).safeParse(claimEmail)
    : null;
  const linkedIdentity = await authPool.query(
    `SELECT u.email, u.display_name
     FROM portal_user_identities i
     JOIN portal_users u ON u.id = i.user_id AND u.status = 'active'
     WHERE i.issuer = $1 AND i.subject = $2`,
    [settings.issuer.href, subject]
  );
  const email = emailResult?.success
    ? emailResult.data.toLowerCase()
    : linkedIdentity.rows[0]?.email;
  if (!email) {
    await recordPortalAuthEvent(authPool, portalSettings, {
      email: claimEmail,
      provider,
      event: "login_denied",
      outcome: "denied",
      reasonCode: "invalid_email",
      requestId: typeof req.id === "string" ? req.id : "unknown",
    });
    res.redirect(303, "/login?error=verified_email_required");
    return;
  }
  const displayName = emailResult?.success && claims && typeof claims.name === "string" && claims.name.trim()
    ? claims.name.trim().slice(0, 200)
    : linkedIdentity.rows[0]?.display_name ?? email.split("@")[0];

  const client = await authPool.connect();
  let sessionToken: string | undefined;
  try {
    await client.query("BEGIN");
    const invitation = await client.query(
      `SELECT mp.user_id, u.status AS user_status
       FROM merchant_portal_memberships mp
       JOIN merchants m ON m.id = mp.merchant_id AND m.status = 'active'
       LEFT JOIN portal_users u ON u.id = mp.user_id
       WHERE LOWER(mp.invited_email) = $1 AND mp.status = 'active'
       ORDER BY (mp.user_id IS NULL), mp.created_at, mp.id
       LIMIT 1`,
      [email]
    );
    if (!invitation.rows[0]) {
      if (oidcRequest.intent === "signup") {
        await client.query(
          `INSERT INTO portal_signup_requests
             (id, email, display_name, provider, request_id)
           VALUES ($1, $2, $3, $4, $5)
           ON CONFLICT (LOWER(email)) WHERE status = 'pending'
           DO UPDATE SET
             display_name = EXCLUDED.display_name,
             provider = EXCLUDED.provider,
             request_id = EXCLUDED.request_id,
             updated_at = NOW()`,
          [randomUUID(), email, displayName, provider, typeof req.id === "string" ? req.id : "unknown"]
        );
        await insertPortalAuthEvent(client, portalSettings, {
          email,
          provider,
          event: "signup_requested",
          outcome: "pending",
          reasonCode: "membership_approval_required",
          requestId: typeof req.id === "string" ? req.id : "unknown",
        });
        await client.query("COMMIT");
        res.redirect(303, "/login?status=access_request_submitted");
      } else {
        await insertPortalAuthEvent(client, portalSettings, {
          email,
          provider,
          event: "login_denied",
          outcome: "denied",
          reasonCode: "membership_required",
          requestId: typeof req.id === "string" ? req.id : "unknown",
        });
        await client.query("COMMIT");
        res.redirect(303, "/login?error=access_not_provisioned");
      }
      return;
    }

    const identityResult = await client.query(
      `SELECT u.id, u.status
       FROM portal_user_identities i
       JOIN portal_users u ON u.id = i.user_id
       WHERE i.issuer = $1 AND i.subject = $2
       FOR UPDATE OF u`,
      [settings.issuer.href, subject]
    );
    let user = identityResult.rows[0] as { id: string; status: string } | undefined;
    if (user && invitation.rows[0].user_id && invitation.rows[0].user_id !== user.id) {
      await insertPortalAuthEvent(client, portalSettings, {
        email,
        provider,
        event: "login_denied",
        outcome: "denied",
        reasonCode: "membership_identity_conflict",
        requestId: typeof req.id === "string" ? req.id : "unknown",
      });
      await client.query("COMMIT");
      res.redirect(303, "/login?error=access_not_provisioned");
      return;
    }

    if (!user && invitation.rows[0].user_id) {
      user = {
        id: invitation.rows[0].user_id,
        status: invitation.rows[0].user_status,
      };
    }

    if (!user) {
      const userResult = await client.query(
        `INSERT INTO portal_users (id, issuer, subject, email, display_name)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (issuer, subject) DO UPDATE SET
           email = EXCLUDED.email,
           display_name = EXCLUDED.display_name,
           updated_at = NOW()
         RETURNING id, status`,
        [randomUUID(), settings.issuer.href, subject, email, displayName]
      );
      user = userResult.rows[0];
    }
    if (!user) throw new Error("Portal user was not resolved");

    if (user.status !== "active") {
      await insertPortalAuthEvent(client, portalSettings, {
        userId: user.id,
        email,
        provider,
        event: "login_denied",
        outcome: "denied",
        reasonCode: "account_suspended",
        requestId: typeof req.id === "string" ? req.id : "unknown",
      });
      await client.query("COMMIT");
      res.redirect(303, "/login?error=access_not_provisioned");
      return;
    }

    await client.query(
      `UPDATE portal_users
       SET email = $2, display_name = $3, updated_at = NOW()
       WHERE id = $1`,
      [user.id, email, displayName]
    );
    await client.query(
      `INSERT INTO portal_user_identities (id, user_id, provider, issuer, subject)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (issuer, subject) DO NOTHING`,
      [randomUUID(), user.id, provider, settings.issuer.href, subject]
    );
    const identityOwner = await client.query(
      `SELECT user_id FROM portal_user_identities WHERE issuer = $1 AND subject = $2`,
      [settings.issuer.href, subject]
    );
    if (identityOwner.rows[0]?.user_id !== user.id) {
      await insertPortalAuthEvent(client, portalSettings, {
        email,
        provider,
        event: "login_denied",
        outcome: "denied",
        reasonCode: "identity_conflict",
        requestId: typeof req.id === "string" ? req.id : "unknown",
      });
      await client.query("COMMIT");
      res.redirect(303, "/login?error=access_not_provisioned");
      return;
    }

    await client.query(
      `UPDATE merchant_portal_memberships mp
       SET user_id = $1
       FROM merchants m
       WHERE m.id = mp.merchant_id
         AND m.status = 'active'
         AND mp.user_id IS NULL
         AND LOWER(mp.invited_email) = $2
           AND mp.status = 'active'`,
      [user.id, email]
    );
    const membershipResult = await client.query(
      `SELECT mp.merchant_id, m.name AS merchant_name
       FROM merchant_portal_memberships mp
       JOIN merchants m ON m.id = mp.merchant_id AND m.status = 'active'
       WHERE mp.user_id = $1 AND mp.status = 'active'
       ORDER BY m.name, mp.merchant_id`,
      [user.id]
    );
    const membership = membershipResult.rows[0];
    if (!membership) {
      await client.query("ROLLBACK");
      res.redirect(303, "/login?error=access_not_provisioned");
      return;
    }

    const activeMfaMethod = await client.query(
      `SELECT 1 FROM portal_mfa_methods
       WHERE user_id = $1 AND is_verified = TRUE
         AND (
           (method_type = 'totp' AND secret_ciphertext IS NOT NULL) OR
           (method_type = 'webauthn' AND credential_id IS NOT NULL AND public_key IS NOT NULL)
         )
       LIMIT 1`,
      [user.id]
    );
    if (activeMfaMethod.rows[0]) {
      const challengeToken = randomBytes(32).toString("base64url");
      await client.query(
        `DELETE FROM portal_mfa_challenges WHERE expires_at <= NOW()`
      );
      await client.query(
        `INSERT INTO portal_mfa_challenges
           (id, token_hash, user_id, selected_merchant_id, auth_provider, expires_at)
         VALUES ($1, $2, $3, $4, $5, NOW() + INTERVAL '5 minutes')`,
        [randomUUID(), hashOtpToken(challengeToken), user.id, membership.merchant_id, provider]
      );
      await insertPortalAuthEvent(client, portalSettings, {
        userId: user.id,
        email,
        provider,
        event: "login_started",
        outcome: "pending",
        reasonCode: "mfa_required",
        requestId: typeof req.id === "string" ? req.id : "unknown",
      });
      await client.query("COMMIT");
      setAuthCookie(res, PORTAL_MFA_CHALLENGE_COOKIE, challengeToken, 5 * 60);
      res.redirect(303, "/mfa-challenge");
      return;
    }

    sessionToken = randomBytes(32).toString("base64url");
    await client.query(
      `INSERT INTO merchant_portal_sessions
         (id, token_hash, user_id, selected_merchant_id, auth_provider, expires_at, ip_address, user_agent)
       VALUES ($1, $2, $3, $4, $5, NOW() + INTERVAL '8 hours', $6, $7)`,
      [
        randomUUID(),
        hashApiKey(sessionToken),
        user.id,
        membership.merchant_id,
        provider,
        req.ip,
        req.get("user-agent")?.slice(0, 512) ?? null,
      ]
    );
    await client.query(
      `INSERT INTO merchant_portal_audit_events (id, user_id, merchant_id, action, request_id)
       VALUES ($1, $2, $3, 'login', $4)`,
      [randomUUID(), user.id, membership.merchant_id, typeof req.id === "string" ? req.id : "unknown"]
    );
    await insertPortalAuthEvent(client, portalSettings, {
      userId: user.id,
      email,
      provider,
      event: "login_succeeded",
      outcome: "success",
      requestId: typeof req.id === "string" ? req.id : "unknown",
    });
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }

  if (!sessionToken) throw new Error("Portal session was not created");
  setAuthCookie(res, PORTAL_SESSION_COOKIE, sessionToken, PORTAL_SESSION_DURATION_SECONDS);
  res.redirect(303, "/");
}

function getCookieValue(req: Request, name: string): string | undefined {
  const cookieHeader = req.headers.cookie;
  if (!cookieHeader) return undefined;
  for (const part of cookieHeader.split(";")) {
    const separator = part.indexOf("=");
    if (separator < 0 || part.slice(0, separator).trim() !== name) continue;
    return part.slice(separator + 1).trim();
  }
  return undefined;
}

function getOidcProviderStatus() {
  const missingSessionConfiguration = ["ERA_SESSION_SECRET", "ERA_PORTAL_ORIGIN"]
    .filter((name) => !process.env[name]?.trim());
  const missingProviderConfiguration = Object.fromEntries(
    Object.entries(OIDC_PROVIDER_ENVIRONMENT_VARIABLES).map(([provider, names]) => [
      provider,
      names.filter((name) => !process.env[name]?.trim()),
    ])
  ) as Record<OidcProviderLiteral, string[]>;
  const invalidConfiguration: string[] = [];
  let portalSettings: PortalSettings | null = null;
  if (missingSessionConfiguration.length === 0) {
    try {
      portalSettings = getPortalSettings();
    } catch {
      invalidConfiguration.push("session");
    }
  }

  const providers: Record<OidcProviderLiteral, boolean> = {
    google: false,
    apple: false,
    microsoft: false,
    custom: false,
  };
  if (portalSettings) {
    for (const provider of Object.keys(providers) as OidcProviderLiteral[]) {
      if (missingProviderConfiguration[provider].length > 0) continue;
      try {
        providers[provider] = getOidcProviderSettings(provider, portalSettings) !== null;
      } catch {
        invalidConfiguration.push(provider);
      }
    }
  }

  return {
    configured: portalSettings !== null && Object.values(providers).some(Boolean),
    sessionConfigured: portalSettings !== null,
    providers,
    missingConfiguration: {
      session: missingSessionConfiguration,
      providers: missingProviderConfiguration,
    },
    invalidConfiguration,
  };
}

async function ensureBootstrapApiKey(): Promise<void> {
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
    [randomUUID(), merchantId, keyHash, apiKey.slice(0, 12), [
      "payments:write",
      "payments:read",
      "refunds:read",
      "refunds:write",
      "webhooks:write",
      "webhooks:read",
      "policies:write",
      "policies:read",
      "transfers:write",
      "transfers:read",
      "chargebacks:write",
      "reconciliation:write",
      "reconciliation:read",
      "settlements:read",
      "operations:read",
      "operations:write",
      "api_keys:read",
      "api_keys:write",
    ]]
  );
}

/* ------------------------------------------------------------------ */
/* Root-level routes                                                  */
/* ------------------------------------------------------------------ */

app.get("/auth/oidc/status", async (_req: Request, res: Response) => {
  res.setHeader("Cache-Control", "no-store");
  res.json(getOidcProviderStatus());
});

app.get("/auth/oidc/start", async (req: Request, res: Response) => {
  await startOidcLogin("custom", req, res);
});

app.get("/auth/oidc/:provider/start", async (req: Request, res: Response) => {
  const provider = parseOidcProvider(req.params.provider);
  if (!provider) {
    res.status(404).json({ error: "provider_not_found" });
    return;
  }
  await startOidcLogin(provider, req, res);
});

app.get("/auth/oidc/callback", async (req: Request, res: Response) => {
  await completeOidcLogin("custom", req, res);
});

app.get("/auth/oidc/:provider/callback", async (req: Request, res: Response) => {
  const provider = parseOidcProvider(req.params.provider);
  if (!provider) {
    res.status(404).json({ error: "provider_not_found" });
    return;
  }
  await completeOidcLogin(provider, req, res);
});

app.get("/auth/identities", async (req: Request, res: Response) => {
  const context = await authenticatePortalSession(req, authPool);
  if (!context?.userId) {
    res.status(401).json({ error: "unauthorized" });
    return;
  }
  const result = await authPool.query(
    `SELECT provider, MIN(created_at) AS linked_at
     FROM portal_user_identities
     WHERE user_id = $1
     GROUP BY provider
     ORDER BY MIN(created_at)`,
    [context.userId]
  );
  const identities = result.rows.map((row) => ({ provider: row.provider, linkedAt: row.linked_at }));
  res.setHeader("Cache-Control", "no-store");
  res.json({ identities });
});

app.post("/auth/oidc/:provider/link", async (req: Request, res: Response) => {
  const provider = parseOidcProvider(req.params.provider);
  const context = await authenticatePortalSession(req, authPool);
  const portalSettings = getPortalSettings();
  if (!provider || provider === "custom") {
    res.status(404).json({ error: "provider_not_found" });
    return;
  }
  if (!context?.userId || !context.sessionToken || !context.sessionCreatedAt || !portalSettings) {
    res.status(401).json({ error: "unauthorized" });
    return;
  }
  if (Date.now() - new Date(context.sessionCreatedAt).getTime() > 5 * 60 * 1000) {
    res.status(403).json({ error: "step_up_verification_required" });
    return;
  }
  if (!validPortalCsrf(req, context.sessionToken, portalSettings)) {
    res.status(403).json({ error: "csrf_validation_failed" });
    return;
  }
  const settings = getOidcProviderSettings(provider, portalSettings);
  if (!settings) {
    res.status(503).json({ error: "authentication_not_configured" });
    return;
  }
  const configuration = await getOidcConfiguration(settings);
  const state = randomState();
  const nonce = randomNonce();
  const verifier = randomPKCECodeVerifier();
  const challenge = await calculatePKCECodeChallenge(verifier);
  const client = await authPool.connect();
  try {
    await client.query("BEGIN");
    await client.query(`DELETE FROM portal_oidc_requests WHERE expires_at <= NOW()`);
    await client.query(
      `INSERT INTO portal_oidc_requests
         (state_hash, nonce, pkce_verifier, provider, intent, link_user_id, expires_at)
       VALUES ($1, $2, $3, $4, 'link', $5, NOW() + INTERVAL '5 minutes')`,
      [hashApiKey(state), nonce, verifier, provider, context.userId]
    );
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
  setAuthCookie(res, getOidcStateCookie(provider), state, 5 * 60, provider === "apple" ? "none" : "lax");
  const authorizationUrl = buildAuthorizationUrl(configuration, {
    redirect_uri: settings.redirectUri.href,
    response_type: "code",
    scope: provider === "apple" ? "openid email name" : "openid email profile",
    ...(provider === "apple" ? { response_mode: "form_post" } : {}),
    state,
    nonce,
    code_challenge: challenge,
    code_challenge_method: "S256",
    ...(provider === "google" ? { prompt: "select_account" } : {}),
  });
  res.setHeader("Cache-Control", "no-store");
  res.json({ authorizationUrl: authorizationUrl.href });
});

app.delete("/auth/oidc/:provider/link", async (req: Request, res: Response) => {
  const provider = parseOidcProvider(req.params.provider);
  const context = await authenticatePortalSession(req, authPool);
  const portalSettings = getPortalSettings();
  if (!provider || provider === "custom") {
    res.status(404).json({ error: "provider_not_found" });
    return;
  }
  if (!context?.userId || !context.sessionToken || !context.sessionCreatedAt || !portalSettings) {
    res.status(401).json({ error: "unauthorized" });
    return;
  }
  if (Date.now() - new Date(context.sessionCreatedAt).getTime() > 5 * 60 * 1000) {
    res.status(403).json({ error: "step_up_verification_required" });
    return;
  }
  if (!validPortalCsrf(req, context.sessionToken, portalSettings)) {
    res.status(403).json({ error: "csrf_validation_failed" });
    return;
  }
  const settings = getOidcProviderSettings(provider, portalSettings);
  if (!settings) {
    res.status(503).json({ error: "authentication_not_configured" });
    return;
  }
  const client = await authPool.connect();
  try {
    await client.query("BEGIN");
    await client.query(`SELECT id FROM portal_users WHERE id = $1 FOR UPDATE`, [context.userId]);
    const identityCount = await client.query(
      `SELECT COUNT(*)::int AS count
       FROM portal_user_identities WHERE user_id = $1`,
      [context.userId]
    );
    const passwordMethod = await client.query(
      `SELECT 1 FROM portal_user_credentials
       WHERE email = (SELECT email FROM portal_users WHERE id = $1)
         AND status = 'active' AND email_verified = TRUE
       LIMIT 1`,
      [context.userId]
    );
    if (Number(identityCount.rows[0]?.count ?? 0) + (passwordMethod.rows[0] ? 1 : 0) <= 1) {
      await client.query("ROLLBACK");
      res.status(409).json({ error: "recovery_method_required" });
      return;
    }
    const deleted = await client.query(
      `DELETE FROM portal_user_identities
       WHERE user_id = $1 AND provider = $2
       RETURNING id`,
      [context.userId, provider]
    );
    if (!deleted.rows[0]) {
      await client.query("ROLLBACK");
      res.status(404).json({ error: "identity_not_found" });
      return;
    }
    await insertPortalAuthEvent(client, portalSettings, {
      userId: context.userId,
      provider,
      event: "identity_unlinked",
      outcome: "success",
      reasonCode: provider,
      requestId: typeof req.id === "string" ? req.id : "unknown",
    });
    await client.query("COMMIT");
    res.status(204).send();
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
});

app.post("/auth/oidc/apple/callback", async (req: Request, res: Response) => {
  await completeOidcLogin("apple", req, res);
});

app.get("/auth/activity", requireAuth(authPool), async (req: Request, res: Response) => {
  const context = getAuthContext(req);
  const settings = getPortalSettings();
  if (
    context.authType !== "portal_session" ||
    !context.userId ||
    !context.portalUser ||
    !settings
  ) {
    res.status(403).json({ error: "forbidden" });
    return;
  }
  const emailHash = portalAuthEmailHash(context.portalUser.email, settings.sessionSecret);
  const result = await authPool.query(
    `SELECT provider, event, outcome, reason_code, request_id, created_at
     FROM portal_auth_events
     WHERE user_id = $1 OR email_hash = $2
     ORDER BY created_at DESC
     LIMIT 50`,
    [context.userId, emailHash]
  );
  res.setHeader("Cache-Control", "no-store");
  res.json({ events: result.rows });
});

app.get("/auth/session", async (req: Request, res: Response) => {
  res.setHeader("Cache-Control", "no-store");
  const context = await authenticatePortalSession(req, authPool);
  const settings = getPortalSettings();
  if (!context && settings) {
    const onboarding = await authenticatePortalOnboardingSession(req, authPool);
    if (onboarding) {
      res.json({
        user: { email: onboarding.email, displayName: onboarding.displayName },
        memberships: [],
        selectedMerchantId: "",
        scopes: [],
        csrfToken: portalCsrfToken(onboarding.sessionToken, settings.sessionSecret),
        environment: process.env.ERA_ENVIRONMENT === "sandbox" || process.env.ERA_ENVIRONMENT === "live"
          ? process.env.ERA_ENVIRONMENT
          : "unknown",
        onboardingRequired: true,
      });
      return;
    }
  }
  if (
    !settings ||
    !context ||
    !context.userId ||
    !context.sessionId ||
    !context.sessionToken ||
    !context.portalUser
  ) {
    clearAuthCookie(res, PORTAL_SESSION_COOKIE);
    clearAuthCookie(res, PORTAL_ONBOARDING_SESSION_COOKIE);
    res.status(401).json({ error: "unauthorized" });
    return;
  }

  const result = await authPool.query(
    `SELECT mp.merchant_id, m.name AS merchant_name, mp.role
     FROM merchant_portal_memberships mp
     JOIN merchants m ON m.id = mp.merchant_id AND m.status = 'active'
     WHERE mp.user_id = $1 AND mp.status = 'active'
     ORDER BY m.name, mp.merchant_id`,
    [context.userId]
  );
  res.json({
    user: context.portalUser,
    memberships: result.rows.map((row) => ({
      merchantId: row.merchant_id,
      merchantName: row.merchant_name,
      role: row.role,
    })),
    selectedMerchantId: context.merchantId,
    scopes: context.scopes,
    csrfToken: portalCsrfToken(context.sessionToken, settings.sessionSecret),
    environment: process.env.ERA_ENVIRONMENT === "sandbox" || process.env.ERA_ENVIRONMENT === "live"
      ? process.env.ERA_ENVIRONMENT
      : "unknown",
  });
});

app.post("/auth/merchant", async (req: Request, res: Response) => {
  const context = await authenticatePortalSession(req, authPool);
  const settings = getPortalSettings();
  if (!context || !context.userId || !context.sessionId || !context.sessionToken || !settings) {
    res.status(401).json({ error: "unauthorized" });
    return;
  }
  if (!validPortalCsrf(req, context.sessionToken, settings)) {
    res.status(403).json({ error: "csrf_validation_failed" });
    return;
  }
  const { merchantId } = z.object({ merchantId: z.string().min(1) }).strict().parse(req.body);
  const membership = await authPool.query(
    `SELECT m.id
     FROM merchant_portal_memberships mp
     JOIN merchants m ON m.id = mp.merchant_id AND m.status = 'active'
     WHERE mp.user_id = $1 AND mp.merchant_id = $2 AND mp.status = 'active'`,
    [context.userId, merchantId]
  );
  if (!membership.rows[0]) {
    res.status(404).json({ error: "not_found" });
    return;
  }

  const client = await authPool.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      `UPDATE merchant_portal_sessions
       SET selected_merchant_id = $1, last_seen_at = NOW()
       WHERE id = $2 AND user_id = $3 AND expires_at > NOW()`,
      [merchantId, context.sessionId, context.userId]
    );
    await client.query(
      `INSERT INTO merchant_portal_audit_events (id, user_id, merchant_id, action, request_id)
       VALUES ($1, $2, $3, 'merchant_selected', $4)`,
      [randomUUID(), context.userId, merchantId, typeof req.id === "string" ? req.id : "unknown"]
    );
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
  res.json({ selectedMerchantId: merchantId });
});

app.post("/auth/logout", async (req: Request, res: Response) => {
  res.setHeader("Cache-Control", "no-store");
  const context = await authenticatePortalSession(req, authPool);
  if (!context) {
    const onboarding = await authenticatePortalOnboardingSession(req, authPool);
    const settings = getPortalSettings();
    if (onboarding && settings) {
      if (!validPortalCsrf(req, onboarding.sessionToken, settings)) {
        res.status(403).json({ error: "csrf_validation_failed" });
        return;
      }
      await authPool.query(
        `DELETE FROM portal_onboarding_sessions WHERE token_hash = $1`,
        [hashApiKey(onboarding.sessionToken)]
      );
      clearAuthCookie(res, PORTAL_ONBOARDING_SESSION_COOKIE);
      res.status(204).send();
      return;
    }
    clearAuthCookie(res, PORTAL_SESSION_COOKIE);
    clearAuthCookie(res, PORTAL_ONBOARDING_SESSION_COOKIE);
    res.status(204).send();
    return;
  }
  const settings = getPortalSettings();
  if (!context.sessionToken || !settings || !validPortalCsrf(req, context.sessionToken, settings)) {
    res.status(403).json({ error: "csrf_validation_failed" });
    return;
  }

  const client = await authPool.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      `DELETE FROM merchant_portal_sessions WHERE id = $1 AND user_id = $2`,
      [context.sessionId, context.userId]
    );
    await client.query(
      `INSERT INTO merchant_portal_audit_events (id, user_id, merchant_id, action, request_id)
       VALUES ($1, $2, $3, 'logout', $4)`,
      [randomUUID(), context.userId, context.merchantId, typeof req.id === "string" ? req.id : "unknown"]
    );
    if (context.authProvider && context.portalUser) {
      await insertPortalAuthEvent(client, settings, {
        userId: context.userId,
        email: context.portalUser.email,
        provider: context.authProvider,
        event: "logout",
        outcome: "success",
        requestId: typeof req.id === "string" ? req.id : "unknown",
      });
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
  clearAuthCookie(res, PORTAL_SESSION_COOKIE);
  res.status(204).send();
});

app.get("/health", async (_req: Request, res: Response) => {
  const checks: Record<string, string> = {};
  let healthy = true;
  try {
    await authPool.query("SELECT 1");
    checks.database = "ok";
  } catch {
    checks.database = "error";
    healthy = false;
  }
  res.status(healthy ? 200 : 503).json({
    status: healthy ? "ok" : "unhealthy",
    service: "era-api",
    time: new Date().toISOString(),
    checks,
  });
});

app.get("/ready", async (_req: Request, res: Response) => {
  const checks: Record<string, string> = {};
  let ready = true;
  try {
    await authPool.query("SELECT 1");
    checks.database = "ok";
  } catch {
    checks.database = "error";
    ready = false;
  }
  try {
    if (rateLimitRedis.status === "wait") await rateLimitRedis.connect();
    await rateLimitRedis.ping();
    checks.redis = "ok";
  } catch {
    checks.redis = "error";
    ready = false;
  }
  res.status(ready ? 200 : 503).json({
    status: ready ? "ready" : "not_ready",
    service: "era-api",
    time: new Date().toISOString(),
    checks,
  });
});

app.get("/metrics", (_req: Request, res: Response) => {
  metricsHandler(_req, res);
});

app.get(
  "/providers/health",
  requireAuth(authPool),
  requireScope("operations:read"),
  async (_req: Request, res: Response) => {
    res.json({ providers: routing.getProviderHealth() });
  }
);

/* ------------------------------------------------------------------ */
/* Error handler (must be after all routes)                           */
/* ------------------------------------------------------------------ */

app.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
  if (err instanceof IdempotencyPayloadMismatchError) {
    apiError(res, "idempotency_key_conflict",
      "This idempotency key was already used with a different request",
      409, _req);
    recordApiError("idempotency_key_conflict", 409);
    return;
  }
  if (err instanceof IdempotencyInProgressError) {
    apiError(res, "request_in_progress",
      "A request with this idempotency key is still being processed",
      409, _req);
    recordApiError("request_in_progress", 409);
    return;
  }
  if (err instanceof NoProviderAvailableError) {
    const code = err.reason === "unsupported"
      ? "payment_method_unavailable"
      : "provider_unavailable";
    apiError(res, code, err.message, 503, _req);
    recordApiError(code, 503);
    return;
  }
  if (err instanceof ChargebackValidationError) {
    apiError(res, "validation_error", err.message, 400, _req);
    recordApiError("validation_error", 400);
    return;
  }
  const validationMessages = [
    "Partial refunds not allowed",
    "exceeds maximum percentage",
    "exceeds maximum amount",
    "Refund window",
    "exceeds 50%",
  ];
  if (validationMessages.some((message) => err.message.includes(message))) {
    apiError(res, "validation_error", err.message, 400, _req);
    recordApiError("validation_error", 400);
    return;
  }
  if (err instanceof ZodError) {
    apiError(res, "validation_error", "Request validation failed", 400, _req, err.flatten().fieldErrors);
    recordApiError("validation_error", 400);
    return;
  }
  const isProduction = process.env.NODE_ENV === "production";
  apiError(res, "internal_error",
    isProduction ? "An unexpected error occurred" : err.message,
    500, _req);
  recordApiError("internal_error", 500);
});

const PORT = Number(process.env.PORT ?? 8080);

if (require.main === module) {
  initTracing();
  void ensureBootstrapApiKey()
    .then(() => {
      const server = app.listen(PORT, () => {
        // eslint-disable-next-line no-console
        console.log(`ERA API listening on :${PORT}`);
      });

      process.on("SIGTERM", async () => {
        await close();
        server.close(() => process.exit(0));
      });
      process.on("SIGINT", async () => {
        await close();
        server.close(() => process.exit(0));
      });
    })
    .catch((err) => {
      // eslint-disable-next-line no-console
      console.error("ERA API failed to initialize authentication:", err);
      process.exit(1);
    });
}

export { app, close };

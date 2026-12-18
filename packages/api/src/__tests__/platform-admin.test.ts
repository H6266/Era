import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import {
  createHash,
  createHmac,
  generateKeyPairSync,
  randomBytes,
  randomUUID,
  sign as signJwt,
} from "node:crypto";
import { Pool } from "pg";
import { app, close } from "../index.js";

type TestIdentity = {
  email: string;
  verified: boolean;
  amr: string[];
};

function hash(value: string) {
  return createHash("sha256").update(value).digest("hex");
}

function setCookie(response: Response, name: string) {
  return response.headers.get("set-cookie")
    ?.match(new RegExp(`(?:^|,\\s*)${name}=([^;,]*)`))?.[1];
}

async function closeServer(server: Server) {
  await new Promise<void>((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  });
}

async function main() {
  const pool = new Pool({
    connectionString: process.env.DATABASE_URL ?? "postgres://era:era@localhost:5432/era",
  });
  const testId = randomUUID();
  const merchantId = `platform-admin-test-${testId}`;
  const accessRequestId = randomUUID();
  const accessEmail = `approved-${testId}@example.test`;
  const provisionEmail = `provisioned-${testId}@example.test`;
  const ownerEmail = `owner-${testId}@example.test`;
  const keyCreatorId = randomUUID();
  const keyCreatorEmail = `key-creator-${testId}@example.test`;
  const apiKeyId = `platform-admin-key-${testId}`;
  const adminEmail = "platform-admin@example.test";
  const sessionSecret = randomBytes(48).toString("base64url");
  const originalEnvironment = new Map<string, string | undefined>();
  const environmentNames = [
    "ERA_ADMIN_OIDC_ISSUER",
    "ERA_ADMIN_OIDC_CLIENT_ID",
    "ERA_ADMIN_OIDC_CLIENT_SECRET",
    "ERA_ADMIN_OIDC_REDIRECT_URI",
    "ERA_ADMIN_ORIGIN",
    "ERA_ADMIN_SESSION_SECRET",
    "ERA_ADMIN_EMAIL_ALLOWLIST",
    "ERA_ADMIN_MFA_REQUIRED",
  ];
  for (const name of environmentNames) originalEnvironment.set(name, process.env[name]);

  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const publicJwk = {
    ...publicKey.export({ format: "jwk" }),
    kid: "era-admin-test-key",
    alg: "RS256",
    use: "sig",
  };
  const codes = new Map<string, { identity: TestIdentity; nonce: string; verifier: string }>();
  let issuer: URL;
  const issuerServer = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", issuer);
    if (url.pathname === "/.well-known/openid-configuration") {
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({
        issuer: issuer.href,
        authorization_endpoint: new URL("/authorize", issuer).href,
        token_endpoint: new URL("/token", issuer).href,
        jwks_uri: new URL("/jwks", issuer).href,
        response_types_supported: ["code"],
        subject_types_supported: ["public"],
        id_token_signing_alg_values_supported: ["RS256"],
        token_endpoint_auth_methods_supported: ["client_secret_basic"],
      }));
      return;
    }
    if (url.pathname === "/jwks") {
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ keys: [publicJwk] }));
      return;
    }
    if (url.pathname === "/token" && req.method === "POST") {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      const parameters = new URLSearchParams(Buffer.concat(chunks).toString("utf8"));
      const code = parameters.get("code") ?? "";
      const authorization = codes.get(code);
      if (!authorization || parameters.get("code_verifier") !== authorization.verifier) {
        res.statusCode = 400;
        res.end(JSON.stringify({ error: "invalid_grant" }));
        return;
      }
      const now = Math.floor(Date.now() / 1000);
      const header = Buffer.from(JSON.stringify({ alg: "RS256", kid: "era-admin-test-key" })).toString("base64url");
      const payload = Buffer.from(JSON.stringify({
        iss: issuer.href,
        aud: "era-admin-test-client",
        sub: `staff-${authorization.identity.email}`,
        email: authorization.identity.email,
        email_verified: authorization.identity.verified,
        name: "Platform Admin Test",
        nonce: authorization.nonce,
        amr: authorization.identity.amr,
        iat: now,
        auth_time: now,
        exp: now + 300,
      })).toString("base64url");
      const signingInput = `${header}.${payload}`;
      const signature = signJwt("RSA-SHA256", Buffer.from(signingInput), privateKey).toString("base64url");
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({
        access_token: "mock-access-token",
        token_type: "Bearer",
        expires_in: 300,
        id_token: `${signingInput}.${signature}`,
      }));
      return;
    }
    res.statusCode = 404;
    res.end();
  });

  await new Promise<void>((resolve) => issuerServer.listen(0, "127.0.0.1", resolve));
  const issuerAddress = issuerServer.address() as { port: number };
  issuer = new URL(`http://127.0.0.1:${issuerAddress.port}/`);
  process.env.ERA_ADMIN_OIDC_ISSUER = issuer.href;
  process.env.ERA_ADMIN_OIDC_CLIENT_ID = "era-admin-test-client";
  process.env.ERA_ADMIN_OIDC_CLIENT_SECRET = "era-admin-test-client-secret";
  process.env.ERA_ADMIN_OIDC_REDIRECT_URI = "http://localhost:5173/admin/auth/oidc/callback";
  process.env.ERA_ADMIN_ORIGIN = "http://localhost:5173";
  process.env.ERA_ADMIN_SESSION_SECRET = sessionSecret;
  process.env.ERA_ADMIN_EMAIL_ALLOWLIST = adminEmail;
  process.env.ERA_ADMIN_MFA_REQUIRED = "true";

  const server = createServer(app);
  const requestIds: string[] = [];
  const stateHashes: string[] = [];
  let sessionToken: string | null = null;
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const address = server.address() as { port: number };
  const base = `http://localhost:${address.port}`;

  async function request(
    path: string,
    options: {
      method?: string;
      body?: unknown;
      token?: string;
      cookie?: string;
      csrf?: string;
      apiKey?: string;
    } = {}
  ) {
    const headers = new Headers();
    if (options.body !== undefined) headers.set("Content-Type", "application/json");
    if (options.cookie) headers.set("Cookie", options.cookie);
    else if (options.token) headers.set("Cookie", `era_platform_admin_session=${options.token}`);
    if (options.apiKey) headers.set("X-API-Key", options.apiKey);
    if (options.csrf) {
      headers.set("X-CSRF-Token", options.csrf);
      headers.set("Origin", "http://localhost:5173");
    }
    const response = await fetch(`${base}${path}`, {
      method: options.method ?? "GET",
      headers,
      ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
      redirect: "manual",
    });
    const id = response.headers.get("x-request-id");
    if (id) requestIds.push(id);
    const json = response.headers.get("content-type")?.includes("application/json")
      ? await response.json()
      : null;
    return { response, json };
  }

  async function beginStaffLogin(identity: TestIdentity) {
    const started = await request("/admin/auth/oidc/start");
    assert.equal(started.response.status, 302);
    const location = new URL(started.response.headers.get("location") ?? "");
    const state = location.searchParams.get("state");
    const stateCookie = setCookie(started.response, "era_platform_admin_state");
    assert.ok(state);
    assert.equal(stateCookie, state);
    stateHashes.push(hash(state));
    const stored = await pool.query(
      `SELECT nonce, pkce_verifier FROM platform_admin_oidc_requests WHERE state_hash = $1`,
      [hash(state)]
    );
    assert.equal(stored.rowCount, 1);
    const code = randomUUID();
    codes.set(code, {
      identity,
      nonce: stored.rows[0].nonce,
      verifier: stored.rows[0].pkce_verifier,
    });
    return { state, cookie: `era_platform_admin_state=${state}`, code };
  }

  try {
    const status = await request("/admin/auth/status");
    assert.equal(status.response.status, 200);
    assert.equal(status.json.configured, true);
    assert.equal(status.json.mfaRequired, true);

    await pool.query(
      `INSERT INTO merchants (id, name, status) VALUES ($1, 'Platform admin test merchant', 'active')`,
      [merchantId]
    );
    await pool.query(
      `INSERT INTO portal_signup_requests (id, email, display_name, provider, request_id)
       VALUES ($1, $2, 'Access Request Test', 'custom', $3)`,
      [accessRequestId, accessEmail, `signup-${testId}`]
    );
    await pool.query(
      `INSERT INTO portal_users (id, issuer, subject, email, display_name)
       VALUES ($1, $2, $3, $4, 'API Key Creator Test')`,
      [keyCreatorId, `issuer-${testId}`, `subject-${testId}`, keyCreatorEmail]
    );
    await pool.query(
      `INSERT INTO api_keys (id, merchant_id, key_hash, key_prefix, name, scopes, status)
       VALUES ($1, $2, $3, 'era_test_', 'Dashboard test key', ARRAY['payments:read'], 'active')`,
      [apiKeyId, merchantId, hash(`secret-${testId}`)]
    );
    await pool.query(
      `INSERT INTO api_key_audit_events
         (id, merchant_id, api_key_id, actor_user_id, action, correlation_id)
       VALUES ($1, $2, $3, $4, 'created', $5)`,
      [randomUUID(), merchantId, apiKeyId, keyCreatorId, `key-create-${testId}`]
    );

    const missingState = await fetch(
      `${base}/admin/auth/oidc/callback?state=invalid&code=invalid`,
      { redirect: "manual" }
    );
    const missingStateRequestId = missingState.headers.get("x-request-id");
    if (missingStateRequestId) requestIds.push(missingStateRequestId);
    assert.equal(missingState.status, 303);
    assert.match(missingState.headers.get("location") ?? "", /error=invalid_state/);

    const unlisted = await beginStaffLogin({
      email: `unlisted-${testId}@example.test`,
      verified: true,
      amr: ["mfa"],
    });
    const denied = await request(
      `/admin/auth/oidc/callback?state=${encodeURIComponent(unlisted.state)}&code=${unlisted.code}`,
      { cookie: unlisted.cookie }
    );
    assert.equal(denied.response.status, 303);
    assert.match(denied.response.headers.get("location") ?? "", /error=access_denied/);

    const missingMfa = await beginStaffLogin({
      email: adminEmail,
      verified: true,
      amr: ["pwd"],
    });
    const mfaDenied = await request(
      `/admin/auth/oidc/callback?state=${encodeURIComponent(missingMfa.state)}&code=${missingMfa.code}`,
      { cookie: missingMfa.cookie }
    );
    assert.equal(mfaDenied.response.status, 303);
    assert.match(mfaDenied.response.headers.get("location") ?? "", /error=mfa_required/);

    const unverified = await beginStaffLogin({
      email: adminEmail,
      verified: false,
      amr: ["mfa"],
    });
    const unverifiedDenied = await request(
      `/admin/auth/oidc/callback?state=${encodeURIComponent(unverified.state)}&code=${unverified.code}`,
      { cookie: unverified.cookie }
    );
    assert.equal(unverifiedDenied.response.status, 303);
    assert.match(unverifiedDenied.response.headers.get("location") ?? "", /error=verified_email_required/);

    const login = await beginStaffLogin({
      email: adminEmail,
      verified: true,
      amr: ["pwd", "mfa"],
    });
    const authenticated = await request(
      `/admin/auth/oidc/callback?state=${encodeURIComponent(login.state)}&code=${login.code}`,
      { cookie: login.cookie }
    );
    assert.equal(authenticated.response.status, 303);
    assert.equal(authenticated.response.headers.get("location"), "/admin");
    sessionToken = setCookie(authenticated.response, "era_platform_admin_session") ?? null;
    assert.ok(sessionToken);

    const session = await request("/admin/auth/session", { token: sessionToken! });
    assert.equal(session.response.status, 200);
    assert.equal(session.json.user.email, adminEmail);
    const csrf = createHmac("sha256", sessionSecret).update(sessionToken!).digest("base64url");
    const merchantSessionAttempt = await request("/admin/api/dashboard", {
      cookie: "era_portal_session=merchant-session-is-not-admin",
    });
    assert.equal(merchantSessionAttempt.response.status, 401);
    const apiKeyAttempt = await request("/admin/api/dashboard", { apiKey: "sk_test_not_a_staff_session" });
    assert.equal(apiKeyAttempt.response.status, 401);

    const dashboard = await request("/admin/api/dashboard", { token: sessionToken! });
    assert.equal(dashboard.response.status, 200);
    assert.ok(Array.isArray(dashboard.json.merchants));
    assert.ok(Array.isArray(dashboard.json.providers));
    assert.ok(dashboard.json.apiKeys.counts.active >= 1);
    assert.ok(dashboard.json.apiKeys.counts.expired >= 0);
    assert.deepEqual(
      dashboard.json.apiKeys.byCreator.find((row: { creator_email: string }) =>
        row.creator_email === keyCreatorEmail
      ),
      {
        merchant_id: merchantId,
        merchant_name: "Platform admin test merchant",
        creator_email: keyCreatorEmail,
        active_count: 1,
      }
    );
    assert.equal(JSON.stringify(dashboard.json).includes(hash(`secret-${testId}`)), false);
    const requests = await request("/admin/api/access-requests", { token: sessionToken! });
    assert.ok(requests.json.requests.some((item: { id: string }) => item.id === accessRequestId));

    const missingCsrf = await request("/admin/api/access-requests/invalid/decision", {
      method: "POST",
      token: sessionToken!,
      body: { decision: "reject" },
    });
    assert.equal(missingCsrf.response.status, 403);

    const approved = await request(`/admin/api/access-requests/${accessRequestId}/decision`, {
      method: "POST",
      token: sessionToken!,
      csrf,
      body: { decision: "approve", merchantId, role: "finance" },
    });
    assert.equal(approved.response.status, 200);
    assert.equal(approved.json.status, "approved");

    const unverifiedProvisioning = await request("/admin/api/memberships", {
      method: "POST",
      token: sessionToken!,
      csrf,
      body: {
        merchantId,
        email: provisionEmail,
        role: "viewer",
        verifiedEmailConfirmed: false,
      },
    });
    assert.equal(unverifiedProvisioning.response.status, 400);
    const provisioned = await request("/admin/api/memberships", {
      method: "POST",
      token: sessionToken!,
      csrf,
      body: {
        merchantId,
        email: provisionEmail,
        role: "finance",
        verifiedEmailConfirmed: true,
      },
    });
    assert.equal(provisioned.response.status, 201);
    const membershipId = provisioned.json.membership.id as string;
    const provisionedOwner = await request("/admin/api/memberships", {
      method: "POST",
      token: sessionToken!,
      csrf,
      body: {
        merchantId,
        email: ownerEmail,
        role: "owner",
        verifiedEmailConfirmed: true,
      },
    });
    assert.equal(provisionedOwner.response.status, 201);
    const lastOwner = await request(
      `/admin/api/memberships/${provisionedOwner.json.membership.id}`,
      {
        method: "PATCH",
        token: sessionToken!,
        csrf,
        body: { role: "viewer", status: "suspended" },
      }
    );
    assert.equal(lastOwner.response.status, 409);
    assert.equal(lastOwner.json.error, "merchant_requires_active_owner");
    const updatedMembership = await request(`/admin/api/memberships/${membershipId}`, {
      method: "PATCH",
      token: sessionToken!,
      csrf,
      body: { role: "viewer", status: "suspended" },
    });
    assert.equal(updatedMembership.response.status, 200);
    assert.equal(updatedMembership.json.membership.status, "suspended");

    const suspendedMerchant = await request(`/admin/api/merchants/${merchantId}`, {
      method: "PATCH",
      token: sessionToken!,
      csrf,
      body: { status: "suspended" },
    });
    assert.equal(suspendedMerchant.response.status, 200);
    assert.equal(suspendedMerchant.json.merchant.status, "suspended");
    const reactivatedMerchant = await request(`/admin/api/merchants/${merchantId}`, {
      method: "PATCH",
      token: sessionToken!,
      csrf,
      body: { status: "active" },
    });
    assert.equal(reactivatedMerchant.response.status, 200);
    const audit = await request("/admin/api/audit", { token: sessionToken! });
    assert.ok(audit.json.events.some((event: { action: string }) => event.action === "membership_provisioned"));
    assert.ok(audit.json.events.some((event: { action: string }) => event.action === "merchant_suspended"));

    const logout = await request("/admin/auth/logout", {
      method: "POST",
      token: sessionToken!,
      csrf,
    });
    assert.equal(logout.response.status, 204);
    const expiredSession = await request("/admin/auth/session", { token: sessionToken! });
    assert.equal(expiredSession.response.status, 401);

    console.log("PASS: isolated staff OIDC, allowlist, MFA, CSRF, admin actions, and audit");
  } finally {
    if (sessionToken) {
      await pool.query(`DELETE FROM platform_admin_sessions WHERE token_hash = $1`, [hash(sessionToken)]);
    }
    if (stateHashes.length) {
      await pool.query(
        `DELETE FROM platform_admin_oidc_requests WHERE state_hash = ANY($1::TEXT[])`,
        [stateHashes]
      );
    }
    await pool.query(
      `DELETE FROM platform_admin_audit_events WHERE request_id = ANY($1::TEXT[])`,
      [requestIds]
    );
    await pool.query(`DELETE FROM portal_signup_requests WHERE id = $1`, [accessRequestId]);
    await pool.query(`DELETE FROM merchants WHERE id = $1`, [merchantId]);
    await pool.query(`DELETE FROM portal_users WHERE id = $1`, [keyCreatorId]);
    await pool.end();
    await closeServer(server);
    await new Promise<void>((resolve) => issuerServer.close(() => resolve()));
    await close();
    for (const [name, value] of originalEnvironment) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
}

main().then(
  () => process.exit(0),
  (error) => {
    console.error("PLATFORM ADMIN TEST FAILED:", error);
    process.exit(1);
  }
);

import { Pool } from "pg";

const providerVariables = {
  custom: [
    "ERA_OIDC_ISSUER",
    "ERA_OIDC_CLIENT_ID",
    "ERA_OIDC_CLIENT_SECRET",
    "ERA_OIDC_REDIRECT_URI",
  ],
  google: [
    "ERA_GOOGLE_CLIENT_ID",
    "ERA_GOOGLE_CLIENT_SECRET",
    "ERA_GOOGLE_REDIRECT_URI",
  ],
  apple: [
    "ERA_APPLE_CLIENT_ID",
    "ERA_APPLE_CLIENT_SECRET",
    "ERA_APPLE_REDIRECT_URI",
  ],
};

let hasFailure = false;

function report(name, passed, detail) {
  console.log(`${passed ? "PASS" : "FAIL"} ${name}: ${detail}`);
  if (!passed) hasFailure = true;
}

function getLocalPortalConfiguration() {
  const sessionMissing = ["ERA_SESSION_SECRET", "ERA_PORTAL_ORIGIN"]
    .filter((name) => !process.env[name]);
  const sessionSecretValid = Buffer.byteLength(process.env.ERA_SESSION_SECRET ?? "") >= 32;
  let portalOrigin;
  let portalOriginValid = false;

  try {
    portalOrigin = new URL(process.env.ERA_PORTAL_ORIGIN ?? "");
    const localHttpAllowed =
      process.env.NODE_ENV !== "production" &&
      ["localhost", "127.0.0.1", "::1"].includes(portalOrigin.hostname);
    portalOriginValid =
      (portalOrigin.protocol === "https:" || localHttpAllowed) &&
      !portalOrigin.username &&
      !portalOrigin.password &&
      portalOrigin.pathname === "/" &&
      !portalOrigin.search &&
      !portalOrigin.hash;
  } catch {
    portalOriginValid = false;
  }

  const sessionValid =
    sessionMissing.length === 0 && sessionSecretValid && portalOriginValid;
  return { sessionMissing, sessionSecretValid, portalOrigin, portalOriginValid, sessionValid };
}

function checkProvider(name, variables, portal) {
  const missing = variables.filter((variable) => !process.env[variable]?.trim());
  if (missing.length) {
    report(`${name} OIDC configuration`, false, `missing ${missing.join(", ")}`);
    return false;
  }
  if (!portal.sessionValid) {
    report(`${name} OIDC configuration`, false, "session configuration is not valid");
    return false;
  }

  try {
    const issuer = new URL(
      name === "google" ? "https://accounts.google.com" :
        name === "apple" ? "https://appleid.apple.com" :
          process.env.ERA_OIDC_ISSUER
    );
    const callbackName = name === "custom" ? "ERA_OIDC_REDIRECT_URI" :
      name === "google" ? "ERA_GOOGLE_REDIRECT_URI" : "ERA_APPLE_REDIRECT_URI";
    const callback = new URL(process.env[callbackName]);
    const callbackPath = name === "custom" ? "/auth/oidc/callback" : `/auth/oidc/${name}/callback`;
    const localHttpAllowed =
      process.env.NODE_ENV !== "production" &&
      ["localhost", "127.0.0.1", "::1"].includes(callback.hostname) &&
      ["localhost", "127.0.0.1", "::1"].includes(portal.portalOrigin.hostname);
    const valid =
      (issuer.protocol === "https:" ||
        (localHttpAllowed && ["localhost", "127.0.0.1", "::1"].includes(issuer.hostname))) &&
      !issuer.username &&
      !issuer.password &&
      !issuer.search &&
      !issuer.hash &&
      (callback.protocol === "https:" || localHttpAllowed) &&
      callback.origin === portal.portalOrigin.origin &&
      callback.pathname === callbackPath &&
      !callback.username &&
      !callback.password &&
      !callback.search &&
      !callback.hash;
    if (!valid) {
      report(`${name} OIDC configuration`, false, "issuer or callback URI is invalid or does not match the portal origin");
      return false;
    }
    report(`${name} OIDC configuration`, true, `complete; callback path ${callbackPath} matches portal origin`);
    return true;
  } catch {
    report(`${name} OIDC configuration`, false, "issuer or callback URI is not a valid URL");
    return false;
  }
}

async function checkApi(expectedProviders, sessionValid) {
  for (const [label, path] of [["API health", "/health"], ["API auth status", "/auth/oidc/status"]]) {
    try {
      const response = await fetch(`http://localhost:8080${path}`, {
        signal: AbortSignal.timeout(5000),
      });
      if (!response.ok) {
        report(label, false, `HTTP ${response.status}`);
        continue;
      }
      const body = await response.json();
      if (path === "/health") {
        report(label, body.status === "ok", body.status === "ok" ? "API is responding" : "unexpected health response");
      } else {
        const providerSettingsMatch = Object.entries(expectedProviders).every(
          ([name, expected]) => body.providers?.[name] === expected
        );
        const statusMatchesLocal =
          body.sessionConfigured === sessionValid &&
          body.configured === (sessionValid && Object.values(expectedProviders).some(Boolean)) &&
          providerSettingsMatch;
        report(
          label,
          statusMatchesLocal,
          statusMatchesLocal
            ? `configured=${body.configured}; sessionConfigured=${body.sessionConfigured}`
            : "API runtime auth settings differ from this command's environment"
        );
      }
    } catch {
      report(label, false, "API is unreachable at http://localhost:8080");
    }
  }
}

async function checkDatabase() {
  const pool = new Pool({
    connectionString: process.env.DATABASE_URL ?? "postgres://era:era@localhost:5432/era",
    max: 1,
  });
  try {
    await pool.query("SELECT 1");
    report("Database connectivity", true, "connected");

    const tableResult = await pool.query(
      `SELECT auth_table.name,
              to_regclass('public.' || auth_table.name) IS NOT NULL AS present
       FROM unnest($1::TEXT[]) AS auth_table(name)`,
      [[
        "portal_users",
        "portal_user_identities",
        "merchant_portal_memberships",
        "merchant_portal_sessions",
        "portal_oidc_requests",
        "portal_signup_requests",
        "portal_auth_events",
        "portal_membership_provisioning_audit",
      ]]
    );
    const missingTables = tableResult.rows
      .filter((row) => !row.present)
      .map((row) => row.name);
    report(
      "Auth migration",
      missingTables.length === 0,
      missingTables.length ? `missing tables: ${missingTables.join(", ")}` : "all required auth tables exist"
    );

    if (missingTables.length === 0) {
      const membershipResult = await pool.query(
        `SELECT
           (SELECT COUNT(*)::INTEGER FROM merchants WHERE status = 'active') AS active_merchants,
           COUNT(*) FILTER (WHERE mp.status = 'active' AND m.status = 'active')::INTEGER AS active_memberships
         FROM merchant_portal_memberships mp
         LEFT JOIN merchants m ON m.id = mp.merchant_id`
      );
      const { active_merchants, active_memberships } = membershipResult.rows[0];
      report(
        "Active merchant membership",
        active_merchants > 0 && active_memberships > 0,
        `${active_merchants} active merchants; ${active_memberships} active memberships`
      );
    } else {
      report("Active merchant membership", false, "cannot inspect memberships until the auth migration is applied");
    }
  } catch {
    report("Database connectivity", false, "connection or query failed; check DATABASE_URL and database availability");
    report("Auth migration", false, "could not inspect database schema");
    report("Active merchant membership", false, "could not inspect memberships");
  } finally {
    await pool.end();
  }
}

async function main() {
  const portal = getLocalPortalConfiguration();
  const missingSession = [...portal.sessionMissing];
  if (!portal.sessionSecretValid && !missingSession.includes("ERA_SESSION_SECRET")) {
    missingSession.push("ERA_SESSION_SECRET (must be at least 32 bytes)");
  }
  if (!portal.portalOriginValid && !missingSession.includes("ERA_PORTAL_ORIGIN")) {
    missingSession.push("ERA_PORTAL_ORIGIN (must be an allowed origin)");
  }
  report(
    "Session configuration",
    portal.sessionValid,
    portal.sessionValid ? "secret length and portal origin are valid" :
      `missing or invalid: ${missingSession.join(", ")}`
  );

  const expectedProviders = Object.fromEntries(
    Object.entries(providerVariables).map(([name, variables]) => [
      name,
      checkProvider(name, variables, portal),
    ])
  );
  const configuredProviders = Object.values(expectedProviders).filter(Boolean).length;
  if (!configuredProviders) {
    report("Configured OIDC provider", false, "configure one complete OIDC provider; Auth0 uses the ERA_OIDC_* variables");
  }

  await Promise.all([checkApi(expectedProviders, portal.sessionValid), checkDatabase()]);
  if (hasFailure) process.exitCode = 1;
}

await main();

/**
 * ERA API — Stage 4 Integration Tests
 *
 * Tests authentication foundation:
 *   - Registration (email + password → OTP → verify)
 *   - Login (password → OTP → verify → session cookie)
 *   - Session management (GET / revoke / revoke-all)
 *   - Password reset (request → confirm)
 *   - MFA TOTP (enroll → verify → remove)
 *   - Phone verification (request → verify → add)
 *   - Email verification (token → verify)
 *   - Resend OTP
 *
 * Run: DATABASE_URL=... ERA_SESSION_SECRET=... ERA_PORTAL_ORIGIN=http://localhost
 *      node dist/__tests__/stage4.test.js
 */

import { createServer } from "node:http";
import assert from "node:assert";
import { createHmac } from "node:crypto";
import { Pool } from "pg";
import { app, close } from "../index.js";
import {
  findCredentialsByEmail,
  verifyPassword,
  createOtpTokenForPhone,
  findCredentialsByPhone,
  findMfaMethods,
  generateTotpCode,
  generateOtpCode,
  reserveAuthDelivery,
} from "../lib/auth-password.js";
import { deliverOtpByEmail, deliverVerificationByEmail, deliverRecoveryByEmail } from "../lib/email.js";
import { isValidE164 } from "../lib/sms.js";

async function main() {
  const testDatabase = new Pool({
    connectionString: process.env.DATABASE_URL ?? "postgres://era:era@localhost:5432/era",
  });
  const sessionSecret = process.env.ERA_SESSION_SECRET ?? "test-secret-01234567890123456789012345678901";
  const portalOrigin = process.env.ERA_PORTAL_ORIGIN ?? "http://localhost";
  process.env.ERA_SESSION_SECRET = sessionSecret;
  process.env.ERA_PORTAL_ORIGIN = portalOrigin;
  process.env.ERA_TERMS_URL = "https://era.example.test/terms";
  process.env.ERA_TERMS_VERSION = "test-terms-v1";
  process.env.ERA_PRIVACY_URL = "https://era.example.test/privacy";
  process.env.ERA_PRIVACY_VERSION = "test-privacy-v1";
  process.env.NODE_ENV = "development";
  process.env.ERA_EMAIL_TEST_MODE = "true";
  process.env.ERA_SMS_TEST_MODE = "true";
  process.env.ERA_AUTH_DELIVERY_COOLDOWN_SECONDS = "0";
  process.env.ERA_MFA_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64");
  assert.match(generateOtpCode(), /^\d{6}$/, "OTP generator always returns six digits");
  assert.equal(isValidE164("+233501234567"), true, "Ghanaian numbers are accepted as E.164");
  assert.equal(isValidE164("0501234567"), false, "local-format phone numbers are rejected");

  const throttlePurpose = `stage4_${crypto.randomUUID()}`;
  const firstThrottleReservation = await reserveAuthDelivery(testDatabase, {
    identity: throttlePurpose,
    ipAddress: "127.0.0.1",
    purpose: throttlePurpose,
    cooldownSeconds: 60,
  });
  const blockedThrottleReservation = await reserveAuthDelivery(testDatabase, {
    identity: throttlePurpose,
    ipAddress: "127.0.0.1",
    purpose: throttlePurpose,
    cooldownSeconds: 60,
  });
  assert.equal(firstThrottleReservation.allowed, true);
  assert.equal(blockedThrottleReservation.allowed, false, "delivery cooldown is enforced");
  await testDatabase.query(
    `DELETE FROM portal_auth_rate_limits WHERE purpose = $1`,
    [throttlePurpose]
  );

  const server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const addr = server.address() as { port: number };
  const base = `http://localhost:${addr.port}`;

  /* helpers */
  async function post(path: string, body: unknown, headers: Record<string, string> = {}) {
    const res = await fetch(`${base}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify(body),
    });
    const json = res.status === 204 ? {} : await res.json().catch(() => ({}));
    return { status: res.status, json, headers: res.headers };
  }

  async function get(path: string, headers: Record<string, string> = {}) {
    const res = await fetch(`${base}${path}`, { headers });
    const json = res.status === 204 ? {} : await res.json().catch(() => ({}));
    return { status: res.status, json };
  }

  async function del(path: string, headers: Record<string, string> = {}, body?: unknown) {
    const res = await fetch(`${base}${path}`, {
      method: "DELETE",
      headers: body === undefined ? headers : { "Content-Type": "application/json", ...headers },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const json = res.status === 204 ? {} : await res.json().catch(() => ({}));
    return { status: res.status, json };
  }

  function getCookie(headers: Headers, name: string): string | undefined {
    const cookie = headers.get("set-cookie");
    if (!cookie) return undefined;
    for (const part of String(cookie).split(",")) {
      const kv = part.split(";");
      const first = kv[0]?.trim();
      if (first?.startsWith(`${name}=`)) {
        return first.slice(name.length + 1);
      }
    }
    return undefined;
  }

  /* -------------------------------------------------------------- */
  /* Seed a merchant + membership so login/session flows work       */
  /* -------------------------------------------------------------- */

  const merchantId = `merchant_test_${crypto.randomUUID()}`;
  await testDatabase.query(
    `INSERT INTO merchants (id, name, created_at, updated_at)
     VALUES ($1, 'Test Merchant', NOW(), NOW())
     ON CONFLICT (id) DO NOTHING`,
    [merchantId]
  );

  const testEmail = `stage4_${crypto.randomUUID()}@era.test`;
  const policyTestEmail = `stage4_policy_test_${crypto.randomUUID()}@era.test`;
  const testPassword = "Str0ngP@ssw0rd!";
  const newPassword = "N3wP@ssw0rd!";
  const testPhone = `+23350${Math.floor(100000000 + Math.random() * 900000000)}`;

  /* -------------------------------------------------------------- */
  /* 1. Register → OTP → verify-otp (signup)                        */
  /* -------------------------------------------------------------- */

  const consentRejected = await post("/v1/auth/register", {
    fullName: "Stage Four Test",
    email: testEmail,
    countryCode: "GH",
    password: testPassword,
    acceptedTerms: false,
    acceptedPrivacy: true,
  });
  assert.equal(consentRejected.status, 400, "registration requires affirmative policy consent");

  const policyEnvironment = {
    ERA_TERMS_URL: process.env.ERA_TERMS_URL,
    ERA_TERMS_VERSION: process.env.ERA_TERMS_VERSION,
    ERA_PRIVACY_URL: process.env.ERA_PRIVACY_URL,
    ERA_PRIVACY_VERSION: process.env.ERA_PRIVACY_VERSION,
    ERA_ALLOW_UNCONFIGURED_POLICIES: process.env.ERA_ALLOW_UNCONFIGURED_POLICIES,
  };
  delete process.env.ERA_TERMS_URL;
  delete process.env.ERA_TERMS_VERSION;
  delete process.env.ERA_PRIVACY_URL;
  delete process.env.ERA_PRIVACY_VERSION;
  try {
    process.env.ERA_ALLOW_UNCONFIGURED_POLICIES = "false";
    const disabledTestSignup = await post("/v1/auth/register", {
      fullName: "Policy Test Signup",
      email: policyTestEmail,
      countryCode: "GH",
      password: testPassword,
      acceptedTerms: false,
      acceptedPrivacy: false,
      testSignupAcknowledged: true,
    });
    assert.equal(disabledTestSignup.status, 503, "test signup remains disabled without the explicit flag");

    process.env.ERA_ALLOW_UNCONFIGURED_POLICIES = "true";
    const unacknowledgedTestSignup = await post("/v1/auth/register", {
      fullName: "Policy Test Signup",
      email: policyTestEmail,
      countryCode: "GH",
      password: testPassword,
      acceptedTerms: false,
      acceptedPrivacy: false,
    });
    assert.equal(unacknowledgedTestSignup.status, 400, "test signup requires explicit acknowledgement");

    const testSignup = await post("/v1/auth/register", {
      fullName: "Policy Test Signup",
      email: policyTestEmail,
      countryCode: "GH",
      password: testPassword,
      acceptedTerms: false,
      acceptedPrivacy: false,
      testSignupAcknowledged: true,
    });
    assert.equal(testSignup.status, 200, `test signup: ${JSON.stringify(testSignup.json)}`);
    const testConsent = await testDatabase.query(
      `SELECT terms_accepted_at, terms_policy_version, privacy_accepted_at, privacy_policy_version
       FROM portal_user_credentials WHERE email = $1`,
      [policyTestEmail]
    );
    assert.deepEqual(
      Object.values(testConsent.rows[0] ?? {}),
      [null, null, null, null],
      "test signup must not record unprovided legal consent"
    );
  } finally {
    for (const [key, value] of Object.entries(policyEnvironment)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }

  const reg = await post("/v1/auth/register", {
    fullName: "Stage Four Test",
    email: testEmail,
    countryCode: "GH",
    password: testPassword,
    acceptedTerms: true,
    acceptedPrivacy: true,
  });
  assert.equal(reg.status, 200, `register: ${JSON.stringify(reg.json)}`);
  assert.equal(reg.json.requiresOtp, true);
  assert.equal(reg.json.email, testEmail);

  const otpResult = await deliverOtpByEmail(testDatabase, testEmail, "signup");
  assert.ok(otpResult.token, "test helper obtains the generated OTP for integration verification");

  const wrongOtp = ((Number(otpResult.token) + 1) % 1_000_000)
    .toString()
    .padStart(6, "0");
  for (let attempt = 0; attempt < 4; attempt++) {
    const invalidOtp = await post("/v1/auth/verify-otp", {
      email: testEmail,
      otp: wrongOtp,
      purpose: "signup",
    });
    assert.equal(invalidOtp.status, 401, "incorrect OTP is rejected and counted");
  }

  const verifySignup = await post("/v1/auth/verify-otp", {
    email: testEmail,
    otp: otpResult.token,
    purpose: "signup",
  });
  assert.equal(verifySignup.status, 200, `verify-otp signup: ${JSON.stringify(verifySignup.json)}`);
  assert.equal(verifySignup.json.emailVerified, true);
  assert.ok(verifySignup.json.user?.id, "user should be created");
  assert.equal(verifySignup.json.user?.displayName, "Stage Four Test");
  assert.equal(verifySignup.json.sessionCreated, true);
  assert.equal(verifySignup.json.onboardingRequired, true);
  const replayedSignupOtp = await post("/v1/auth/verify-otp", {
    email: testEmail,
    otp: otpResult.token,
    purpose: "signup",
  });
  assert.equal(replayedSignupOtp.status, 401, "a consumed OTP cannot be replayed");

  assert.ok(
    getCookie(verifySignup.headers, "era_portal_onboarding_session"),
    "verified signup receives an onboarding-only session cookie"
  );
  const loginWithoutMembership = await post("/v1/auth/login", {
    email: testEmail,
    password: testPassword,
  });
  assert.equal(loginWithoutMembership.status, 200);
  assert.equal(loginWithoutMembership.json.requiresOtp, true);
  const onboardingLoginOtp = await deliverOtpByEmail(testDatabase, testEmail, "login");
  assert.ok(onboardingLoginOtp.token);
  const verifyLoginWithoutMembership = await post("/v1/auth/verify-otp", {
    email: testEmail,
    otp: onboardingLoginOtp.token,
    purpose: "login",
  });
  assert.equal(verifyLoginWithoutMembership.status, 200);
  assert.equal(verifyLoginWithoutMembership.json.onboardingRequired, true);
  assert.equal(verifyLoginWithoutMembership.json.sessionCreated, true);
  const onboardingCookie = getCookie(
    verifyLoginWithoutMembership.headers,
    "era_portal_onboarding_session"
  );
  assert.ok(onboardingCookie, "password login without membership receives onboarding-only session");
  const onboardingHeaders = {
    Cookie: `era_portal_onboarding_session=${onboardingCookie}`,
    Origin: portalOrigin,
    "X-CSRF-Token": createHmac("sha256", sessionSecret).update(onboardingCookie).digest("base64url"),
  };
  const onboardingSession = await get("/auth/session", onboardingHeaders);
  assert.equal(onboardingSession.status, 200);
  assert.equal(onboardingSession.json.onboardingRequired, true);
  assert.deepEqual(onboardingSession.json.memberships, []);
  assert.deepEqual(onboardingSession.json.scopes, []);

  const emptyBusiness = await get("/v1/auth/onboarding/business", onboardingHeaders);
  assert.equal(emptyBusiness.status, 200);
  assert.equal(emptyBusiness.json.business, null);
  const csrfRejected = await post("/v1/auth/onboarding/business", {
    legalName: "Stage Four Test Company",
    country: "GH",
    businessType: "registered_company",
  }, { Cookie: onboardingHeaders.Cookie, Origin: portalOrigin });
  assert.equal(csrfRejected.status, 403, "business draft creation requires CSRF protection");
  const businessDraft = await post("/v1/auth/onboarding/business", {
    legalName: "Stage Four Test Company",
    tradingName: "Stage Four",
    country: "GH",
    businessType: "registered_company",
    industry: "Software",
  }, onboardingHeaders);
  assert.equal(businessDraft.status, 201, `business draft: ${JSON.stringify(businessDraft.json)}`);
  assert.equal(businessDraft.json.access, "onboarding_only");
  assert.equal(businessDraft.json.business.kybStatus, "IN_PROGRESS");
  const persistedDraft = await get("/v1/auth/onboarding/business", onboardingHeaders);
  assert.equal(persistedDraft.json.business.legalName, "Stage Four Test Company");
  const duplicateDraft = await post("/v1/auth/onboarding/business", {
    legalName: "Duplicate Company",
    country: "GH",
    businessType: "registered_company",
  }, onboardingHeaders);
  assert.equal(duplicateDraft.status, 409);

  const onboardingData = await testDatabase.query(
    `SELECT m.status AS merchant_status, ka.status AS kyb_status,
            (SELECT COUNT(*) FROM merchant_portal_memberships WHERE user_id = ka.user_id)::int AS membership_count,
            (SELECT COUNT(*) FROM merchant_portal_sessions WHERE user_id = ka.user_id)::int AS merchant_session_count
     FROM kyb_applications ka
     JOIN merchants m ON m.id = ka.merchant_id
     WHERE ka.user_id = $1`,
    [verifySignup.json.user.id]
  );
  assert.equal(onboardingData.rows[0]?.merchant_status, "suspended");
  assert.equal(onboardingData.rows[0]?.kyb_status, "IN_PROGRESS");
  assert.equal(onboardingData.rows[0]?.membership_count, 0);
  assert.equal(onboardingData.rows[0]?.merchant_session_count, 0);

  const creds = await findCredentialsByEmail(testDatabase, testEmail);
  assert.ok(creds, "credentials should exist");
  assert.equal(creds.emailVerified, true, "email should be marked verified");
  const registration = await testDatabase.query(
    `SELECT display_name, country_code, terms_policy_version, privacy_policy_version,
            terms_accepted_at, privacy_accepted_at
     FROM portal_user_credentials WHERE email = $1`,
    [testEmail]
  );
  assert.equal(registration.rows[0]?.display_name, "Stage Four Test");
  assert.equal(registration.rows[0]?.country_code, "GH");
  assert.ok(registration.rows[0]?.terms_policy_version);
  assert.ok(registration.rows[0]?.privacy_policy_version);
  assert.ok(registration.rows[0]?.terms_accepted_at);
  assert.ok(registration.rows[0]?.privacy_accepted_at);

  /* -------------------------------------------------------------- */
  /* 2. Login → OTP → verify-otp (login) → session cookie           */
  /* -------------------------------------------------------------- */

  const userId = await findOrCreatePortalUserId(testDatabase, testEmail);
  assert.ok(userId, "portal user should exist");

  await testDatabase.query(
    `INSERT INTO merchant_portal_memberships (id, user_id, merchant_id, invited_email, role, status)
     VALUES ($1, $2, $3, $4, 'owner', 'active')
     ON CONFLICT (merchant_id, LOWER(invited_email)) DO NOTHING`,
    [crypto.randomUUID(), userId, merchantId, testEmail]
  );

  const login = await post("/v1/auth/login", { email: testEmail, password: testPassword });
  assert.equal(login.status, 200, `login: ${JSON.stringify(login.json)}`);
  assert.equal(login.json.requiresOtp, true);

  const loginOtp = await deliverOtpByEmail(testDatabase, testEmail, "login");
  assert.ok(loginOtp.token, "login OTP token should be returned");

  const verifyLogin = await post("/v1/auth/verify-otp", {
    email: testEmail,
    otp: loginOtp.token,
    purpose: "login",
  });
  assert.equal(verifyLogin.status, 200, `verify-otp login: ${JSON.stringify(verifyLogin.json)}`);
  assert.equal(verifyLogin.json.sessionCreated, true);

  const sessionCookie = getCookie(login.headers, "era_portal_session") ??
    getCookie(verifyLogin.headers, "era_portal_session");
  assert.ok(sessionCookie, "session cookie should be set on login");

  const cookieHeaders = {
    Cookie: `era_portal_session=${sessionCookie}`,
    Origin: portalOrigin,
    "X-CSRF-Token": createHmac("sha256", sessionSecret).update(sessionCookie).digest("base64url"),
  };

  /* -------------------------------------------------------------- */
  /* 3. Session management                                          */
  /* -------------------------------------------------------------- */

  const sessions = await get("/v1/auth/sessions", cookieHeaders);
  assert.equal(sessions.status, 200, `get sessions: ${JSON.stringify(sessions.json)}`);
  assert.ok(Array.isArray(sessions.json.sessions));
  assert.ok(sessions.json.sessions.length >= 1);
  const currentSession = sessions.json.sessions.find((s: { isCurrent: boolean }) => s.isCurrent);
  assert.ok(currentSession, "current session should be flagged");

  const revokeAll = await post("/v1/auth/sessions/revoke-all", {}, cookieHeaders);
  assert.equal(revokeAll.status, 200, `revoke-all: ${JSON.stringify(revokeAll.json)}`);

  const sessionsAfter = await get("/v1/auth/sessions", cookieHeaders);
  assert.equal(sessionsAfter.status, 200);
  assert.equal(sessionsAfter.json.sessions.length, 1, "other sessions should be revoked");
  assert.equal(sessionsAfter.json.sessions[0].isCurrent, true, "the current session should remain active");

  /* -------------------------------------------------------------- */
  /* 4. Password reset                                              */
  /* -------------------------------------------------------------- */

  const resetRequest = await post("/v1/auth/password-reset-request", { email: testEmail });
  assert.equal(resetRequest.status, 200, `password-reset-request: ${JSON.stringify(resetRequest.json)}`);

  const recovery = await deliverRecoveryByEmail(testDatabase, userId, testEmail);
  assert.ok(recovery.token, "test helper obtains the generated recovery token");

  const resetConfirm = await post("/v1/auth/password-reset-confirm", {
    token: recovery.token,
    password: newPassword,
  });
  assert.equal(resetConfirm.status, 200, `password-reset-confirm: ${JSON.stringify(resetConfirm.json)}`);
  assert.equal(resetConfirm.json.message, "Password reset successfully. All sessions have been revoked.");
  const replayedRecovery = await post("/v1/auth/password-reset-confirm", {
    token: recovery.token,
    password: "An0therP@ssw0rd!",
  });
  assert.equal(replayedRecovery.status, 401, "a recovery token cannot be reused");

  const credsAfter = await findCredentialsByEmail(testDatabase, testEmail);
  assert.ok(credsAfter, "credentials should exist after reset");
  const pwValid = await verifyPassword(newPassword, credsAfter.passwordHash, credsAfter.passwordSalt);
  assert.equal(pwValid, true, "new password should be valid");

  /* -------------------------------------------------------------- */
  /* 5. MFA TOTP (enroll → verify → remove)                         */
  /* -------------------------------------------------------------- */

  // Re-login after password reset revoked all sessions
  const login2 = await post("/v1/auth/login", { email: testEmail, password: newPassword });
  assert.equal(login2.status, 200);
  const login2Otp = await deliverOtpByEmail(testDatabase, testEmail, "login");
  const verifyLogin2 = await post("/v1/auth/verify-otp", {
    email: testEmail,
    otp: login2Otp.token,
    purpose: "login",
  });
  assert.equal(verifyLogin2.status, 200);
  const sessionCookie2 = getCookie(verifyLogin2.headers, "era_portal_session") ??
    getCookie(login2.headers, "era_portal_session");
  assert.ok(sessionCookie2, "session cookie after password reset");
  const cookieHeaders2 = {
    Cookie: `era_portal_session=${sessionCookie2}`,
    Origin: portalOrigin,
    "X-CSRF-Token": createHmac("sha256", sessionSecret).update(sessionCookie2).digest("base64url"),
  };

  const enroll = await post(
    "/v1/auth/mfa/totp/enroll",
    { name: "Test Authenticator" },
    cookieHeaders2
  );
  assert.equal(enroll.status, 200, `MFA enroll: ${JSON.stringify(enroll.json)}`);
  assert.ok(enroll.json.methodId, "methodId should be returned");
  assert.ok(enroll.json.secret, "TOTP secret should be returned");
  assert.equal(enroll.json.isPrimary, true, "first MFA method should be primary");

  const methods = await findMfaMethods(testDatabase, userId);
  assert.equal(methods.length, 1);
  assert.equal(methods[0].method_type, "totp");
  assert.equal(methods[0].is_primary, true);
  assert.ok(methods[0].secret_ciphertext, "TOTP secret is encrypted at rest");
  assert.equal(methods[0].secret_hash, null, "TOTP secret is not stored as a one-way hash");

  // Generate a valid TOTP code from the enrolled secret
  const code = generateTotpCode(enroll.json.secret);
  assert.ok(/^\d{6}$/.test(code), "generated TOTP code should be 6 digits");

  const incorrectCode = String((Number(code) + 1) % 1_000_000).padStart(6, "0");
  const incorrectTotp = await post(
    "/v1/auth/mfa/totp/verify",
    { methodId: enroll.json.methodId, code: incorrectCode },
    cookieHeaders2
  );
  assert.equal(incorrectTotp.status, 401, "verification rejects an incorrect code");

  const verifyMfa = await post(
    "/v1/auth/mfa/totp/verify",
    { methodId: enroll.json.methodId, code },
    cookieHeaders2
  );
  assert.equal(verifyMfa.status, 200, `MFA verify: ${JSON.stringify(verifyMfa.json)}`);

  const methodsAfterVerify = await findMfaMethods(testDatabase, userId);
  assert.equal(methodsAfterVerify[0].is_verified, true, "MFA method should be verified after code check");

  const mfaLoginStart = await post("/v1/auth/login", { email: testEmail, password: newPassword });
  assert.equal(mfaLoginStart.status, 200);
  const mfaLoginOtp = await deliverOtpByEmail(testDatabase, testEmail, "login");
  const mfaLoginFirstFactor = await post("/v1/auth/verify-otp", {
    email: testEmail,
    otp: mfaLoginOtp.token,
    purpose: "login",
  });
  assert.equal(mfaLoginFirstFactor.status, 200);
  assert.equal(mfaLoginFirstFactor.json.requiresMfa, true);
  assert.equal(getCookie(mfaLoginFirstFactor.headers, "era_portal_session"), undefined);
  const challengeCookie = getCookie(mfaLoginFirstFactor.headers, "era_portal_mfa_challenge");
  assert.ok(challengeCookie, "first factor creates only a short-lived MFA challenge");
  const mfaLoginComplete = await post(
    "/v1/auth/mfa/login-challenge",
    { code: generateTotpCode(enroll.json.secret) },
    { Cookie: `era_portal_mfa_challenge=${challengeCookie}`, Origin: portalOrigin }
  );
  assert.equal(mfaLoginComplete.status, 200, `MFA login: ${JSON.stringify(mfaLoginComplete.json)}`);
  assert.ok(getCookie(mfaLoginComplete.headers, "era_portal_session"));

  // Remove MFA method
  const removeMfa = await del(
    `/v1/auth/mfa/methods/${encodeURIComponent(enroll.json.methodId)}`,
    cookieHeaders2,
    { code: generateTotpCode(enroll.json.secret) }
  );
  assert.equal(removeMfa.status, 200, `MFA remove: ${JSON.stringify(removeMfa.json)}`);

  const methodsAfterRemove = await findMfaMethods(testDatabase, userId);
  assert.equal(methodsAfterRemove.length, 0, "MFA method should be removed");

  /* -------------------------------------------------------------- */
  /* 6. Phone verification (add to credentials)                     */
  /* -------------------------------------------------------------- */

  // Re-login after MFA removal
  const login3 = await post("/v1/auth/login", { email: testEmail, password: newPassword });
  assert.equal(login3.status, 200);
  const login3Otp = await deliverOtpByEmail(testDatabase, testEmail, "login");
  const verifyLogin3 = await post("/v1/auth/verify-otp", {
    email: testEmail,
    otp: login3Otp.token,
    purpose: "login",
  });
  assert.equal(verifyLogin3.status, 200);
  const sessionCookie3 = getCookie(verifyLogin3.headers, "era_portal_session") ??
    getCookie(login3.headers, "era_portal_session");
  assert.ok(sessionCookie3, "session cookie for phone test");
  const cookieHeaders3 = {
    Cookie: `era_portal_session=${sessionCookie3}`,
    Origin: portalOrigin,
    "X-CSRF-Token": createHmac("sha256", sessionSecret).update(sessionCookie3).digest("base64url"),
  };

  const phoneReq = await post("/v1/auth/phone/verify-request", {
    phone: testPhone,
    purpose: "phone_add",
  }, cookieHeaders3);
  assert.equal(phoneReq.status, 200, `phone verify-request: ${JSON.stringify(phoneReq.json)}`);

  const phoneOtp = await createOtpTokenForPhone(testDatabase, testPhone, "phone_add");
  assert.ok(phoneOtp.token, "phone OTP token should be returned");

  const phoneVerify = await post("/v1/auth/phone/verify-otp", {
    phone: testPhone,
    otp: phoneOtp.token,
    purpose: "phone_add",
  }, cookieHeaders3);
  assert.equal(phoneVerify.status, 200, `phone verify-otp: ${JSON.stringify(phoneVerify.json)}`);
  assert.equal(phoneVerify.json.phoneAdded, true);
  assert.equal(phoneVerify.json.phoneVerified, true);

  const phoneCreds = await findCredentialsByPhone(testDatabase, testPhone);
  assert.ok(phoneCreds, "phone should be added to credentials");

  /* -------------------------------------------------------------- */
  /* 7. Email verification (token → verify-email)                   */
  /* -------------------------------------------------------------- */

  const verifyEmailResult = await deliverVerificationByEmail(testDatabase, testEmail);
  assert.ok(verifyEmailResult.token, "email verification token should be returned");

  const verifyEmail = await post("/v1/auth/verify-email", {
    email: testEmail,
    token: verifyEmailResult.token,
  });
  assert.equal(verifyEmail.status, 200, `verify-email: ${JSON.stringify(verifyEmail.json)}`);
  assert.equal(verifyEmail.json.emailVerified, true);
  const replayedEmailVerification = await post("/v1/auth/verify-email", {
    email: testEmail,
    token: verifyEmailResult.token,
  });
  assert.equal(replayedEmailVerification.status, 401, "email verification links are single-use");

  /* -------------------------------------------------------------- */
  /* 8. Resend OTP                                                  */
  /* -------------------------------------------------------------- */

  await testDatabase.query(
    `DELETE FROM portal_auth_rate_limits WHERE purpose = 'email_login'`
  );
  const resend = await post("/v1/auth/resend-otp", {
    email: testEmail,
    purpose: "login",
  });
  assert.equal(resend.status, 200, `resend-otp: ${JSON.stringify(resend.json)}`);
  assert.equal(resend.json.requiresOtp, true);

  /* -------------------------------------------------------------- */
  /* Cleanup                                                        */
  /* -------------------------------------------------------------- */

  const onboardingBusinesses = await testDatabase.query(
    `SELECT merchant_id FROM kyb_applications WHERE user_id = $1`,
    [userId]
  );
  await testDatabase.query(`DELETE FROM kyb_applications WHERE user_id = $1`, [userId]);
  for (const row of onboardingBusinesses.rows) {
    await testDatabase.query(`DELETE FROM merchants WHERE id = $1`, [row.merchant_id]);
  }
  await testDatabase.query(`DELETE FROM portal_onboarding_sessions WHERE user_id = $1`, [userId]);
  await testDatabase.query(`DELETE FROM merchant_portal_memberships WHERE user_id = $1`, [userId]);
  await testDatabase.query(`DELETE FROM merchants WHERE id = $1`, [merchantId]);
  await testDatabase.query(`DELETE FROM portal_user_credentials WHERE email = $1`, [testEmail]);
  await testDatabase.query(`DELETE FROM portal_user_credentials WHERE email = $1`, [policyTestEmail]);
  await testDatabase.query(`DELETE FROM otp_tokens WHERE email = $1`, [policyTestEmail]);
  await testDatabase.query(`DELETE FROM email_verification_tokens WHERE email = $1`, [policyTestEmail]);
  await testDatabase.query(`DELETE FROM portal_users WHERE email = $1`, [testEmail]);
  await testDatabase.query(`DELETE FROM portal_mfa_methods WHERE user_id = $1`, [userId]);
  await testDatabase.query(`DELETE FROM merchant_portal_sessions WHERE user_id = $1`, [userId]);
  await testDatabase.query(`DELETE FROM otp_tokens WHERE email = $1`, [testEmail]);
  await testDatabase.query(`DELETE FROM phone_verification_tokens WHERE phone = $1`, [testPhone]);
  await testDatabase.query(`DELETE FROM portal_recovery_tokens WHERE user_id = $1`, [userId]);
  await testDatabase.query(`DELETE FROM email_verification_tokens WHERE email = $1`, [testEmail]);
  const testEmailRateLimitBucket = createHmac("sha256", sessionSecret)
    .update(`identity:${testEmail}`)
    .digest("hex");
  await testDatabase.query(
    `DELETE FROM portal_auth_rate_limits WHERE bucket_hash = $1`,
    [testEmailRateLimitBucket]
  );

  await testDatabase.end();
  await close();

  console.log("PASS: Stage 4 authentication foundation tests");
}

async function findOrCreatePortalUserId(pool: Pool, email: string): Promise<string | null> {
  const r = await pool.query(`SELECT id FROM portal_users WHERE email = $1`, [email]);
  return r.rows[0]?.id ?? null;
}

main().catch((err) => {
  console.error("FAIL: Stage 4 tests", err);
  process.exit(1);
});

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
import { Pool } from "pg";
import { app, close } from "../index.js";
import {
  findCredentialsByEmail,
  verifyPassword,
  createOtpTokenForPhone,
  findCredentialsByPhone,
  findMfaMethods,
  generateTotpCode,
} from "../lib/auth-password.js";
import { deliverOtpByEmail, deliverVerificationByEmail, deliverRecoveryByEmail } from "../lib/email.js";

async function main() {
  const testDatabase = new Pool({
    connectionString: process.env.DATABASE_URL ?? "postgres://era:era@localhost:5432/era",
  });
  const sessionSecret = process.env.ERA_SESSION_SECRET ?? "test-secret-01234567890123456789012345678901";
  const portalOrigin = process.env.ERA_PORTAL_ORIGIN ?? "http://localhost";
  process.env.ERA_SESSION_SECRET = sessionSecret;
  process.env.ERA_PORTAL_ORIGIN = portalOrigin;
  process.env.NODE_ENV = "development";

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

  async function del(path: string, headers: Record<string, string> = {}) {
    const res = await fetch(`${base}${path}`, { method: "DELETE", headers });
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
    `INSERT INTO merchants (id, name, environment, created_at, updated_at)
     VALUES ($1, 'Test Merchant', 'sandbox', NOW(), NOW())
     ON CONFLICT (id) DO NOTHING`,
    [merchantId]
  );

  const testEmail = `stage4_${crypto.randomUUID()}@era.test`;
  const testPassword = "Str0ngP@ssw0rd!";
  const newPassword = "N3wP@ssw0rd!";
  const testPhone = `+23350${Math.floor(100000000 + Math.random() * 900000000)}`;

  /* -------------------------------------------------------------- */
  /* 1. Register → OTP → verify-otp (signup)                        */
  /* -------------------------------------------------------------- */

  const reg = await post("/v1/auth/register", { email: testEmail, password: testPassword });
  assert.equal(reg.status, 200, `register: ${JSON.stringify(reg.json)}`);
  assert.equal(reg.json.requiresOtp, true);
  assert.equal(reg.json.email, testEmail);

  const otpResult = await deliverOtpByEmail(testDatabase, testEmail, "signup");
  assert.ok(otpResult.token, "OTP token should be returned in dev mode");

  const verifySignup = await post("/v1/auth/verify-otp", {
    email: testEmail,
    otp: otpResult.token,
    purpose: "signup",
  });
  assert.equal(verifySignup.status, 200, `verify-otp signup: ${JSON.stringify(verifySignup.json)}`);
  assert.equal(verifySignup.json.emailVerified, true);
  assert.ok(verifySignup.json.user?.id, "user should be created");

  const creds = await findCredentialsByEmail(testDatabase, testEmail);
  assert.ok(creds, "credentials should exist");
  assert.equal(creds.emailVerified, true, "email should be marked verified");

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

  const cookieHeaders = { Cookie: `era_portal_session=${sessionCookie}` };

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
  assert.equal(sessionsAfter.json.sessions.length, 0, "all sessions should be revoked");

  /* -------------------------------------------------------------- */
  /* 4. Password reset                                              */
  /* -------------------------------------------------------------- */

  const resetRequest = await post("/v1/auth/password-reset-request", { email: testEmail });
  assert.equal(resetRequest.status, 200, `password-reset-request: ${JSON.stringify(resetRequest.json)}`);

  const recovery = await deliverRecoveryByEmail(testDatabase, userId, testEmail);
  assert.ok(recovery.token, "recovery token should be returned");

  const resetConfirm = await post("/v1/auth/password-reset-confirm", {
    token: recovery.token,
    password: newPassword,
  });
  assert.equal(resetConfirm.status, 200, `password-reset-confirm: ${JSON.stringify(resetConfirm.json)}`);
  assert.equal(resetConfirm.json.message, "Password reset successfully. All sessions have been revoked.");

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
  const cookieHeaders2 = { Cookie: `era_portal_session=${sessionCookie2}` };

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

  // Generate a valid TOTP code from the enrolled secret
  const code = generateTotpCode(enroll.json.secret);
  assert.ok(/^\d{6}$/.test(code), "generated TOTP code should be 6 digits");

  const verifyMfa = await post(
    "/v1/auth/mfa/totp/verify",
    { methodId: enroll.json.methodId, code, secret: enroll.json.secret },
    cookieHeaders2
  );
  assert.equal(verifyMfa.status, 200, `MFA verify: ${JSON.stringify(verifyMfa.json)}`);

  const methodsAfterVerify = await findMfaMethods(testDatabase, userId);
  assert.equal(methodsAfterVerify[0].is_verified, true, "MFA method should be verified after code check");

  // Remove MFA method
  const removeMfa = await del(
    `/v1/auth/mfa/methods/${encodeURIComponent(enroll.json.methodId)}`,
    cookieHeaders2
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
  const cookieHeaders3 = { Cookie: `era_portal_session=${sessionCookie3}` };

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

  /* -------------------------------------------------------------- */
  /* 8. Resend OTP                                                  */
  /* -------------------------------------------------------------- */

  const resend = await post("/v1/auth/resend-otp", {
    email: testEmail,
    purpose: "login",
  });
  assert.equal(resend.status, 200, `resend-otp: ${JSON.stringify(resend.json)}`);
  assert.equal(resend.json.requiresOtp, true);

  /* -------------------------------------------------------------- */
  /* Cleanup                                                        */
  /* -------------------------------------------------------------- */

  await testDatabase.query(`DELETE FROM merchant_portal_memberships WHERE user_id = $1`, [userId]);
  await testDatabase.query(`DELETE FROM merchants WHERE id = $1`, [merchantId]);
  await testDatabase.query(`DELETE FROM portal_user_credentials WHERE email = $1`, [testEmail]);
  await testDatabase.query(`DELETE FROM portal_users WHERE email = $1`, [testEmail]);
  await testDatabase.query(`DELETE FROM portal_mfa_methods WHERE user_id = $1`, [userId]);
  await testDatabase.query(`DELETE FROM merchant_portal_sessions WHERE user_id = $1`, [userId]);
  await testDatabase.query(`DELETE FROM otp_tokens WHERE email = $1`, [testEmail]);
  await testDatabase.query(`DELETE FROM phone_verification_tokens WHERE phone = $1`, [testPhone]);
  await testDatabase.query(`DELETE FROM recovery_tokens WHERE user_id = $1`, [userId]);
  await testDatabase.query(`DELETE FROM email_verification_tokens WHERE email = $1`, [testEmail]);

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

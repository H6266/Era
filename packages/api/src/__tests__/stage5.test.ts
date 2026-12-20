/**
 * ERA API — Stage 5 Integration Tests
 *
 * Tests business onboarding & membership management:
 *   - Business profile (register / get / update)
 *   - KYB application (start / get / transition status)
 *   - KYB documents (upload / list)
 *   - Invitations (create / list / revoke / accept)
 *   - Onboarding status aggregator
 *
 * Run: DATABASE_URL=... ERA_SESSION_SECRET=... ERA_PORTAL_ORIGIN=http://localhost
 *      node dist/__tests__/stage5.test.js
 */

import { createServer } from "node:http";
import assert from "node:assert";
import {
  createHash,
  createHmac,
  randomBytes,
  randomUUID,
} from "node:crypto";
import { Pool } from "pg";
import { app, close } from "../index.js";
import { deliverOtpByEmail } from "../lib/email.js";
import { createKybApplication } from "../lib/business-onboarding.js";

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

  async function patch(path: string, body: unknown, headers: Record<string, string> = {}) {
    const res = await fetch(`${base}${path}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify(body),
    });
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
  /* Seed merchant + user + membership + session                    */
  /* -------------------------------------------------------------- */

  const merchantId = `merchant_stage5_${randomUUID()}`;
  await testDatabase.query(
    `INSERT INTO merchants (id, name, created_at, updated_at)
     VALUES ($1, 'Stage 5 Test Merchant', NOW(), NOW())
     ON CONFLICT (id) DO NOTHING`,
    [merchantId]
  );

  const testEmail = `stage5_${randomUUID()}@era.test`;
  const testPassword = "Str0ngP@ssw0rd!";

  // Register user
  await post("/v1/auth/register", {
    fullName: "Stage Five Test",
    email: testEmail,
    countryCode: "GH",
    password: testPassword,
    acceptedTerms: true,
    acceptedPrivacy: true,
  });
  const otpResult = await deliverOtpByEmail(testDatabase, testEmail, "signup");
  const verifySignup = await post("/v1/auth/verify-otp", {
    email: testEmail,
    otp: otpResult.token,
    purpose: "signup",
  });
  assert.equal(verifySignup.status, 200, `signup verify: ${JSON.stringify(verifySignup.json)}`);

  const userId = await findOrCreatePortalUserIdLocal(testDatabase, testEmail);
  assert.ok(userId, "portal user should exist");

  await testDatabase.query(
    `INSERT INTO merchant_portal_memberships (id, user_id, merchant_id, invited_email, role, status)
     VALUES ($1, $2, $3, $4, 'owner', 'active')
     ON CONFLICT (merchant_id, LOWER(invited_email)) DO NOTHING`,
    [randomUUID(), userId, merchantId, testEmail]
  );

  // Login to get session cookie
  await post("/v1/auth/login", { email: testEmail, password: testPassword });
  const loginOtp = await deliverOtpByEmail(testDatabase, testEmail, "login");
  const verifyLogin = await post("/v1/auth/verify-otp", {
    email: testEmail,
    otp: loginOtp.token,
    purpose: "login",
  });
  assert.equal(verifyLogin.status, 200, `login verify: ${JSON.stringify(verifyLogin.json)}`);

  const sessionCookie = getCookie(verifyLogin.headers, "era_portal_session");
  assert.ok(sessionCookie, "session cookie should be set");
  const cookieHeaders = {
    Cookie: `era_portal_session=${sessionCookie}`,
    Origin: portalOrigin,
    "X-CSRF-Token": createHmac("sha256", sessionSecret).update(sessionCookie).digest("base64url"),
  };

  /* -------------------------------------------------------------- */
  /* 1. Register business profile                                   */
  /* -------------------------------------------------------------- */

  const businessData = {
    legalName: "Acme Trading Ltd",
    tradingName: "Acme",
    country: "GH",
    businessType: "registered_company",
    industry: "retail",
    registrationNumber: "RC123456",
    taxIdentificationNumber: "TIN-987654",
    registeredAddressLine1: "1 Independence Ave",
    registeredAddressCity: "Accra",
    registeredAddressPostalCode: "00233",
    registeredAddressCountry: "GH",
    website: "https://acme.example.com",
    contactEmail: "billing@acme.example.com",
    contactPhone: "+233501234567",
  };

  const regBusiness = await post("/v1/businesses/register", businessData, cookieHeaders);
  assert.equal(regBusiness.status, 201, `register business: ${JSON.stringify(regBusiness.json)}`);
  assert.ok(regBusiness.json.business?.id, "business id should be returned");
  assert.equal(regBusiness.json.business.legalName, "Acme Trading Ltd");
  assert.equal(regBusiness.json.business.country, "GH");

  /* -------------------------------------------------------------- */
  /* 2. Get business profile                                        */
  /* -------------------------------------------------------------- */

  const getBusiness = await get("/v1/businesses/profile", cookieHeaders);
  assert.equal(getBusiness.status, 200, `get business: ${JSON.stringify(getBusiness.json)}`);
  assert.equal(getBusiness.json.business.id, regBusiness.json.business.id);

  /* -------------------------------------------------------------- */
  /* 3. Update business profile                                     */
  /* -------------------------------------------------------------- */

  const updBusiness = await patch("/v1/businesses/profile", {
    industry: "wholesale",
    contactPhone: "+233501234999",
  }, cookieHeaders);
  assert.equal(updBusiness.status, 200, `update business: ${JSON.stringify(updBusiness.json)}`);
  assert.equal(updBusiness.json.business.industry, "wholesale");
  assert.equal(updBusiness.json.business.contactPhone, "+233501234999");

  /* -------------------------------------------------------------- */
  /* 4. KYB application                                             */
  /* -------------------------------------------------------------- */

  const kybStart = await post("/v1/businesses/kyb/start", {}, cookieHeaders);
  assert.equal(kybStart.status, 200, `kyb start: ${JSON.stringify(kybStart.json)}`);
  assert.equal(kybStart.json.kybApplication.status, "IN_PROGRESS");

  const kybGet = await get("/v1/businesses/kyb", cookieHeaders);
  assert.equal(kybGet.status, 200, `kyb get: ${JSON.stringify(kybGet.json)}`);
  assert.equal(kybGet.json.kybApplication.status, "IN_PROGRESS");

  // Transition to SUBMITTED is not allowed via this endpoint (review-only)
  const kybBadTransition = await post("/v1/businesses/kyb/transition", {
    status: "SUBMITTED",
  }, cookieHeaders);
  assert.equal(kybBadTransition.status, 400, `kyb bad transition should be 400: ${JSON.stringify(kybBadTransition.json)}`);

  // Approve the KYB application
  const kybApprove = await post("/v1/businesses/kyb/transition", {
    status: "APPROVED",
  }, cookieHeaders);
  assert.equal(kybApprove.status, 200, `kyb approve: ${JSON.stringify(kybApprove.json)}`);
  assert.equal(kybApprove.json.kybApplication.status, "APPROVED");

  /* -------------------------------------------------------------- */
  /* 5. KYB documents                                               */
  /* -------------------------------------------------------------- */

  // Create a fresh KYB application for document testing (since previous is APPROVED)
  const kybApp = await createKybApplication(testDatabase, merchantId, userId);
  const kybAppId = kybApp.id;

  const docData = {
    documentType: "certificate_of_incorporation",
    documentName: "Certificate of Incorporation",
    storageKey: `kyb/${merchantId}/cert_incorp.pdf`,
    contentType: "application/pdf",
    sizeBytes: 1024 * 100,
    sha256: createHash("sha256").update(randomBytes(32)).digest("hex"),
  };

  const uploadDoc = await post("/v1/businesses/kyb/documents", docData, cookieHeaders);
  assert.equal(uploadDoc.status, 201, `upload document: ${JSON.stringify(uploadDoc.json)}`);
  assert.ok(uploadDoc.json.document?.id, "document id should be returned");
  assert.equal(uploadDoc.json.document.documentType, "certificate_of_incorporation");

  const listDocs = await get("/v1/businesses/kyb/documents", cookieHeaders);
  assert.equal(listDocs.status, 200, `list documents: ${JSON.stringify(listDocs.json)}`);
  assert.ok(Array.isArray(listDocs.json.documents));
  assert.ok(listDocs.json.documents.length >= 1);

  // Test oversized document rejection
  const bigDoc = {
    ...docData,
    storageKey: `kyb/${merchantId}/big.pdf`,
    sizeBytes: 11 * 1024 * 1024, // 11MB > 10MB limit
  };
  const bigDocResult = await post("/v1/businesses/kyb/documents", bigDoc, cookieHeaders);
  assert.equal(bigDocResult.status, 400, `oversized doc should be 400: ${JSON.stringify(bigDocResult.json)}`);
  assert.equal(bigDocResult.json.error, "document_too_large");

  /* -------------------------------------------------------------- */
  /* 6. Invitations                                                 */
  /* -------------------------------------------------------------- */

  const inviteEmail = `invitee_${randomUUID()}@era.test`;

  const createInv = await post("/v1/businesses/invitations", {
    invitedEmail: inviteEmail,
    role: "admin",
  }, cookieHeaders);
  assert.equal(createInv.status, 201, `create invitation: ${JSON.stringify(createInv.json)}`);
  assert.ok(createInv.json.invitation?.id, "invitation id should be returned");
  assert.ok(createInv.json.token, "invitation token should be returned");
  assert.equal(createInv.json.invitation.role, "admin");

  const listInvs = await get("/v1/businesses/invitations", cookieHeaders);
  assert.equal(listInvs.status, 200, `list invitations: ${JSON.stringify(listInvs.json)}`);
  assert.ok(Array.isArray(listInvs.json.invitations));
  assert.ok(listInvs.json.invitations.some((i: { id: string }) => i.id === createInv.json.invitation.id));

  // Revoke the invitation
  const revokeInv = await del(
    `/v1/businesses/invitations/${encodeURIComponent(createInv.json.invitation.id)}`,
    cookieHeaders
  );
  assert.equal(revokeInv.status, 200, `revoke invitation: ${JSON.stringify(revokeInv.json)}`);

  /* -------------------------------------------------------------- */
  /* 7. Accept invitation (as a different user)                     */
  /* -------------------------------------------------------------- */

  // Create a second user to accept the invitation
  const inviteeEmail = `invitee2_${randomUUID()}@era.test`;
  await post("/v1/auth/register", { email: inviteeEmail, password: testPassword });
  const inviteeOtp = await deliverOtpByEmail(testDatabase, inviteeEmail, "signup");
  await post("/v1/auth/verify-otp", {
    email: inviteeEmail,
    otp: inviteeOtp.token,
    purpose: "signup",
  });
  const inviteeId = await findOrCreatePortalUserIdLocal(testDatabase, inviteeEmail);
  assert.ok(inviteeId, "invitee portal user should exist");

  // Create a fresh invitation for the invitee
  const createInv2 = await post("/v1/businesses/invitations", {
    invitedEmail: inviteeEmail,
    role: "viewer",
  }, cookieHeaders);
  assert.equal(createInv2.status, 201, `create invitation 2: ${JSON.stringify(createInv2.json)}`);

  // Login as invitee to accept
  await post("/v1/auth/login", { email: inviteeEmail, password: testPassword });
  const inviteeLoginOtp = await deliverOtpByEmail(testDatabase, inviteeEmail, "login");
  const inviteeVerifyLogin = await post("/v1/auth/verify-otp", {
    email: inviteeEmail,
    otp: inviteeLoginOtp.token,
    purpose: "login",
  });
  assert.equal(inviteeVerifyLogin.status, 200);
  const inviteeSessionCookie = getCookie(inviteeVerifyLogin.headers, "era_portal_session");
  assert.ok(inviteeSessionCookie, "invitee session cookie");
  const inviteeCookieHeaders = { Cookie: `era_portal_session=${inviteeSessionCookie}` };

  const acceptInv = await post("/v1/businesses/invitations/accept", {
    token: createInv2.json.token,
  }, inviteeCookieHeaders);
  assert.equal(acceptInv.status, 200, `accept invitation: ${JSON.stringify(acceptInv.json)}`);
  assert.equal(acceptInv.json.merchantId, merchantId);
  assert.equal(acceptInv.json.role, "viewer");

  /* -------------------------------------------------------------- */
  /* 8. Onboarding status                                           */
  /* -------------------------------------------------------------- */

  const onboarding = await get("/v1/auth/onboarding-status", cookieHeaders);
  assert.equal(onboarding.status, 200, `onboarding status: ${JSON.stringify(onboarding.json)}`);
  assert.equal(onboarding.json.onboarding.businessProfileComplete, true);
  assert.equal(onboarding.json.onboarding.hasMembership, true);
  assert.ok(typeof onboarding.json.onboarding.nextAction === "string");

  /* -------------------------------------------------------------- */
  /* Cleanup                                                        */
  /* -------------------------------------------------------------- */

  await testDatabase.query(`DELETE FROM merchant_portal_memberships WHERE user_id IN ($1, $2)`, [userId, inviteeId]);
  await testDatabase.query(`DELETE FROM merchants WHERE id = $1`, [merchantId]);
  await testDatabase.query(`DELETE FROM portal_user_credentials WHERE email IN ($1, $2)`, [testEmail, inviteeEmail]);
  await testDatabase.query(`DELETE FROM portal_users WHERE email IN ($1, $2)`, [testEmail, inviteeEmail]);
  await testDatabase.query(`DELETE FROM portal_mfa_methods WHERE user_id IN ($1, $2)`, [userId, inviteeId]);
  await testDatabase.query(`DELETE FROM merchant_portal_sessions WHERE user_id IN ($1, $2)`, [userId, inviteeId]);
  await testDatabase.query(`DELETE FROM otp_tokens WHERE email IN ($1, $2)`, [testEmail, inviteeEmail]);
  await testDatabase.query(`DELETE FROM business_profiles WHERE merchant_id = $1`, [merchantId]);
  await testDatabase.query(`DELETE FROM kyb_applications WHERE merchant_id = $1`, [merchantId]);
  await testDatabase.query(`DELETE FROM kyb_documents WHERE merchant_id = $1`, [merchantId]);
  await testDatabase.query(`DELETE FROM portal_invitations WHERE merchant_id = $1`, [merchantId]);

  await testDatabase.end();
  await close();

  console.log("PASS: Stage 5 business onboarding tests");
}

async function findOrCreatePortalUserIdLocal(pool: Pool, email: string): Promise<string | null> {
  const r = await pool.query(`SELECT id FROM portal_users WHERE email = $1`, [email]);
  return r.rows[0]?.id ?? null;
}

main().catch((err) => {
  console.error("FAIL: Stage 5 tests", err);
  process.exit(1);
});

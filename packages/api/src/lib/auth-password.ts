import { Pool, type PoolClient } from "pg";
import type { Response } from "express";
import {
  createHash,
  createHmac,
  createCipheriv,
  createDecipheriv,
  randomBytes,
  randomInt,
  randomUUID,
  scrypt,
  timingSafeEqual,
} from "node:crypto";
import {
  setAuthCookie,
  PORTAL_SESSION_COOKIE,
  PORTAL_SESSION_DURATION_SECONDS,
  getPortalSettings,
  type PortalSettings,
  type OidcProvider,
} from "./auth.js";

const SCRYPT_KEYLEN = 64;
const OTP_CODE_LENGTH = 6;
const OTP_TTL_MINUTES = 10;
const EMAIL_VERIFICATION_TTL_MINUTES = 60;
const MAX_LOGIN_ATTEMPTS = 5;
const LOCKOUT_MINUTES = 30;

export function hashPassword(password: string): Promise<{ hash: string; salt: string }> {
  return new Promise((resolve, reject) => {
    const salt = randomBytes(16).toString("hex");
    scrypt(password, salt, SCRYPT_KEYLEN, (err, derivedKey) => {
      if (err) {
        reject(err);
        return;
      }
      resolve({ hash: (derivedKey as Buffer).toString("hex"), salt });
    });
  });
}

export function verifyPassword(password: string, hash: string, salt: string): Promise<boolean> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, SCRYPT_KEYLEN, (err, derivedKey) => {
      if (err) {
        reject(err);
        return;
      }
      const expected = Buffer.from(hash, "hex");
      const actual = (derivedKey as Buffer);
      if (actual.length !== expected.length) {
        resolve(false);
        return;
      }
      resolve(timingSafeEqual(actual, expected));
    });
  });
}

export function generateOtpCode(): string {
  return randomInt(0, 10 ** OTP_CODE_LENGTH).toString().padStart(OTP_CODE_LENGTH, "0");
}

export function hashOtpToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

function hashAuthRateLimitBucket(value: string): string {
  const secret = process.env.ERA_SESSION_SECRET;
  if (!secret) throw new Error("ERA_SESSION_SECRET is required for auth rate limiting");
  return createHmac("sha256", secret).update(value).digest("hex");
}

export async function reserveAuthDelivery(
  pool: Pool,
  input: {
    identity: string;
    ipAddress: string;
    purpose: string;
    cooldownSeconds?: number;
    maxRequests?: number;
  }
): Promise<{ allowed: boolean; retryAfterSeconds: number }> {
  const configuredCooldown = input.cooldownSeconds ??
    Number(process.env.ERA_AUTH_DELIVERY_COOLDOWN_SECONDS ?? 60);
  const cooldownSeconds = Number.isFinite(configuredCooldown)
    ? Math.max(0, configuredCooldown)
    : 60;
  const windowMinutes = 60;
  const buckets = [
    hashAuthRateLimitBucket(`identity:${input.identity}`),
    hashAuthRateLimitBucket(`ip:${input.ipAddress}`),
  ].sort();
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    if (randomInt(100) === 0) {
      await client.query(
        `DELETE FROM portal_auth_rate_limits
         WHERE window_started_at < NOW() - INTERVAL '24 hours'`
      );
    }
    for (const bucket of buckets) {
      await client.query(
        `INSERT INTO portal_auth_rate_limits (bucket_hash, purpose)
         VALUES ($1, $2)
         ON CONFLICT (bucket_hash, purpose) DO NOTHING`,
        [bucket, input.purpose]
      );
    }

    const result = await client.query<{
      bucket_hash: string;
      window_started_at: Date;
      request_count: number;
      last_requested_at: Date | null;
    }>(
      `SELECT bucket_hash, window_started_at, request_count, last_requested_at
       FROM portal_auth_rate_limits
       WHERE bucket_hash = ANY($1::text[]) AND purpose = $2
       ORDER BY bucket_hash
       FOR UPDATE`,
      [buckets, input.purpose]
    );
    const now = Date.now();
    const maximumRequests = input.maxRequests ?? 5;
    const rejected = result.rows.find((row) => {
      const windowStartedAt = new Date(row.window_started_at).getTime();
      const lastRequestedAt = row.last_requested_at
        ? new Date(row.last_requested_at).getTime()
        : 0;
      return (
        now - windowStartedAt < windowMinutes * 60_000 &&
        Number(row.request_count) >= maximumRequests
      ) || (
        cooldownSeconds > 0 &&
        lastRequestedAt > 0 &&
        now - lastRequestedAt < cooldownSeconds * 1000
      );
    });

    if (rejected) {
      const windowStartedAt = new Date(rejected.window_started_at).getTime();
      const lastRequestedAt = rejected.last_requested_at
        ? new Date(rejected.last_requested_at).getTime()
        : 0;
      const waitForCooldown = Math.max(
        0,
        Math.ceil((lastRequestedAt + cooldownSeconds * 1000 - now) / 1000)
      );
      const waitForWindow = Math.max(
        0,
        Math.ceil((windowStartedAt + windowMinutes * 60_000 - now) / 1000)
      );
      const retryAfterSeconds = Number(rejected.request_count) >= maximumRequests
        ? Math.max(waitForWindow, waitForCooldown)
        : waitForCooldown;
      await client.query("ROLLBACK");
      return { allowed: false, retryAfterSeconds };
    }

    for (const row of result.rows) {
      const resetWindow =
        now - new Date(row.window_started_at).getTime() >= windowMinutes * 60_000;
      await client.query(
        `UPDATE portal_auth_rate_limits
         SET window_started_at = CASE WHEN $3 THEN NOW() ELSE window_started_at END,
             request_count = CASE WHEN $3 THEN 1 ELSE request_count + 1 END,
             last_requested_at = NOW()
         WHERE bucket_hash = $1 AND purpose = $2`,
        [row.bucket_hash, input.purpose, resetWindow]
      );
    }
    await client.query("COMMIT");
    return { allowed: true, retryAfterSeconds: 0 };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function emailHash(email: string, sessionSecret: string): string {
  return createHash("sha256").update(email).digest("hex");
}

interface OtpTokenRow {
  id: string;
  email: string;
  token_hash: string;
  purpose: string;
  expires_at: Date;
  used_at: Date | null;
  attempts: number;
  max_attempts: number;
}

export async function createOtpToken(
  pool: Pool,
  email: string,
  purpose: "login" | "signup" | "password_reset" | "email_change",
  ttlMinutes: number = OTP_TTL_MINUTES
): Promise<{ token: string; tokenHash: string; expiresAt: Date }> {
  const token = generateOtpCode();
  const tokenHash = hashOtpToken(token);
  const id = randomUUID();
  const expiresAt = new Date(Date.now() + ttlMinutes * 60 * 1000);

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      `UPDATE otp_tokens SET used_at = NOW()
       WHERE email = $1 AND purpose = $2 AND used_at IS NULL`,
      [normalizeEmail(email), purpose]
    );
    await client.query(
      `INSERT INTO otp_tokens (id, email, token_hash, purpose, expires_at, attempts, max_attempts)
       VALUES ($1, $2, $3, $4, $5, 0, $6)`,
      [id, normalizeEmail(email), tokenHash, purpose, expiresAt, MAX_LOGIN_ATTEMPTS]
    );
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }

  return { token, tokenHash, expiresAt };
}

export async function consumeOtpToken(
  pool: Pool,
  email: string,
  token: string,
  purpose: "login" | "signup" | "password_reset" | "email_change"
): Promise<{ email: string; emailHash: string } | null> {
  const normalizedEmail = normalizeEmail(email);
  const tokenHash = hashOtpToken(token);

  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    const result = await client.query<OtpTokenRow>(
      `SELECT id, email, token_hash, purpose, expires_at, used_at, attempts, max_attempts
       FROM otp_tokens
       WHERE email = $1 AND purpose = $2 AND used_at IS NULL AND expires_at > NOW()
       ORDER BY created_at DESC
       LIMIT 1
       FOR UPDATE`,
      [normalizedEmail, purpose]
    );

    const row = result.rows[0];
    if (!row) {
      await client.query("ROLLBACK");
      return null;
    }

    const expectedHash = Buffer.from(row.token_hash, "hex");
    const suppliedHash = Buffer.from(tokenHash, "hex");
    const matches = expectedHash.length === suppliedHash.length &&
      timingSafeEqual(expectedHash, suppliedHash);
    if (row.attempts >= row.max_attempts || !matches) {
      await client.query(
        `UPDATE otp_tokens
         SET attempts = attempts + 1,
             used_at = CASE WHEN attempts + 1 >= max_attempts THEN NOW() ELSE used_at END
         WHERE id = $1 AND used_at IS NULL`,
        [row.id]
      );
      await client.query("COMMIT");
      return null;
    }

    await client.query(
      `UPDATE otp_tokens SET used_at = NOW(), attempts = attempts + 1 WHERE id = $1`,
      [row.id]
    );

    await client.query("COMMIT");

    const secret = process.env.ERA_SESSION_SECRET ?? "";
    return {
      email: row.email,
      emailHash: emailHash(row.email, secret),
    };
  } catch (_err) {
    await client.query("ROLLBACK");
    throw _err;
  } finally {
    client.release();
  }
}

export async function cleanupExpiredOtps(pool: Pool): Promise<void> {
  await pool.query(`DELETE FROM otp_tokens WHERE expires_at <= NOW() OR used_at IS NOT NULL`);
}

interface EmailVerificationTokenRow {
  id: string;
  email: string;
  token_hash: string;
  expires_at: Date;
  used_at: Date | null;
}

export async function createEmailVerificationToken(
  pool: Pool,
  email: string,
  ttlMinutes: number = EMAIL_VERIFICATION_TTL_MINUTES
): Promise<{ token: string; tokenHash: string; expiresAt: Date }> {
  const token = randomBytes(32).toString("hex");
  const tokenHash = hashOtpToken(token);
  const id = randomUUID();
  const expiresAt = new Date(Date.now() + ttlMinutes * 60 * 1000);

  const normalizedEmail = normalizeEmail(email);
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      `UPDATE email_verification_tokens
       SET used_at = NOW()
       WHERE email = $1 AND used_at IS NULL`,
      [normalizedEmail]
    );
    await client.query(
      `INSERT INTO email_verification_tokens (id, email, email_hash, token_hash, expires_at)
       VALUES ($1, $2, $3, $4, $5)`,
      [id, normalizedEmail, emailHash(normalizedEmail, process.env.ERA_SESSION_SECRET ?? ""), tokenHash, expiresAt]
    );
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }

  return { token, tokenHash, expiresAt };
}

export async function consumeEmailVerificationToken(
  pool: Pool,
  email: string,
  token: string
): Promise<boolean> {
  const normalizedEmail = normalizeEmail(email);
  const tokenHash = hashOtpToken(token);

  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    const result = await client.query<EmailVerificationTokenRow>(
      `SELECT id, email, token_hash, expires_at, used_at
       FROM email_verification_tokens
       WHERE email = $1 AND token_hash = $2 AND used_at IS NULL AND expires_at > NOW()
       FOR UPDATE`,
      [normalizedEmail, tokenHash]
    );

    const row = result.rows[0];
    if (!row) {
      await client.query("ROLLBACK");
      return false;
    }

    await client.query(
      `UPDATE email_verification_tokens SET used_at = NOW() WHERE id = $1`,
      [row.id]
    );

    await client.query("COMMIT");
    return true;
  } catch (_err) {
    await client.query("ROLLBACK");
    throw _err;
  } finally {
    client.release();
  }
}

export async function cleanupExpiredEmailVerificationTokens(pool: Pool): Promise<void> {
  await pool.query(`DELETE FROM email_verification_tokens WHERE expires_at <= NOW() OR used_at IS NOT NULL`);
}

export interface PasswordCredentials {
  id: string;
  email: string;
  emailHash: string;
  passwordHash: string;
  passwordSalt: string;
  emailVerified: boolean;
  status: string;
  failedLoginAttempts: number;
  lockedUntil: Date | null;
}

export async function findCredentialsByEmail(
  pool: Pool,
  email: string
): Promise<PasswordCredentials | null> {
  const normalizedEmail = normalizeEmail(email);
  const result = await pool.query(
    `SELECT id, email, email_hash, password_hash, password_salt, email_verified, status, failed_login_attempts, locked_until
     FROM portal_user_credentials
     WHERE email = $1`,
    [normalizedEmail]
  );
  if (!result.rows[0]) return null;
  const row = result.rows[0];
  return {
    id: row.id,
    email: row.email,
    emailHash: row.email_hash,
    passwordHash: row.password_hash,
    passwordSalt: row.password_salt,
    emailVerified: row.email_verified,
    status: row.status,
    failedLoginAttempts: row.failed_login_attempts,
    lockedUntil: row.locked_until,
  };
}

export async function createCredentials(
  pool: Pool,
  email: string,
  passwordHash: string,
  passwordSalt: string,
  profile: {
    displayName: string;
    countryCode: string;
    termsPolicyVersion: string | null;
    privacyPolicyVersion: string | null;
  }
): Promise<PasswordCredentials> {
  const id = randomUUID();
  const normalizedEmail = normalizeEmail(email);
  const secret = process.env.ERA_SESSION_SECRET ?? "";
  const result = await pool.query(
    `INSERT INTO portal_user_credentials (
       id, email, email_hash, password_hash, password_salt, display_name, country_code,
       terms_accepted_at, terms_policy_version, privacy_accepted_at, privacy_policy_version,
       email_verified, status
     )
     VALUES (
       $1, $2, $3, $4, $5, $6, $7,
       CASE WHEN $8::text IS NULL THEN NULL ELSE NOW() END, $8,
       CASE WHEN $9::text IS NULL THEN NULL ELSE NOW() END, $9,
       FALSE, 'active'
     )
     RETURNING id, email, email_hash, password_hash, password_salt, email_verified, status, failed_login_attempts, locked_until`,
    [
      id,
      normalizedEmail,
      emailHash(normalizedEmail, secret),
      passwordHash,
      passwordSalt,
      profile.displayName,
      profile.countryCode,
      profile.termsPolicyVersion,
      profile.privacyPolicyVersion,
    ]
  );
  const row = result.rows[0];
  return {
    id: row.id,
    email: row.email,
    emailHash: row.email_hash,
    passwordHash: row.password_hash,
    passwordSalt: row.password_salt,
    emailVerified: row.email_verified,
    status: row.status,
    failedLoginAttempts: row.failed_login_attempts,
    lockedUntil: row.locked_until,
  };
}

export async function incrementFailedLogin(pool: Pool, email: string): Promise<void> {
  await pool.query(
    `UPDATE portal_user_credentials
     SET failed_login_attempts = failed_login_attempts + 1,
         locked_until = CASE WHEN failed_login_attempts + 1 >= $2 THEN NOW() + INTERVAL '30 minutes' ELSE locked_until END
     WHERE email = $1`,
    [normalizeEmail(email), MAX_LOGIN_ATTEMPTS]
  );
}

export async function resetFailedLogin(pool: Pool, email: string): Promise<void> {
  await pool.query(
    `UPDATE portal_user_credentials
     SET failed_login_attempts = 0, locked_until = NULL
     WHERE email = $1`,
    [normalizeEmail(email)]
  );
}

export async function markEmailVerified(
  pool: Pool,
  email: string
): Promise<void> {
  await pool.query(
    `UPDATE portal_user_credentials SET email_verified = TRUE, updated_at = NOW() WHERE email = $1`,
    [normalizeEmail(email)]
  );
}

export interface PortalUserRow {
  id: string;
  email: string;
  displayName: string;
  status: string;
}

export async function findOrCreatePortalUser(
  pool: Pool,
  email: string,
  displayName?: string
): Promise<PortalUserRow> {
  const normalizedEmail = normalizeEmail(email);
  const credentialsProfile = await pool.query(
    `SELECT display_name FROM portal_user_credentials WHERE email = $1`,
    [normalizedEmail]
  );
  const display =
    displayName ??
    credentialsProfile.rows[0]?.display_name ??
    normalizedEmail.split("@")[0];

  // Try to find existing user by email via credentials join
  const result = await pool.query(
    `SELECT u.id, u.email, u.display_name, u.status
     FROM portal_users u
     JOIN portal_user_credentials c ON c.email = u.email
     WHERE c.email = $1`,
    [normalizedEmail]
  );

  if (result.rows[0]) {
    const row = result.rows[0];
    return {
      id: row.id,
      email: row.email,
      displayName: row.display_name,
      status: row.status,
    };
  }

  const id = randomUUID();
  const insertResult = await pool.query(
    `INSERT INTO portal_users (id, issuer, subject, email, display_name, status)
     VALUES ($1, 'era', $2, $3, $4, 'active')
     RETURNING id, email, display_name, status`,
    [id, normalizedEmail, normalizedEmail, display]
  );
  const row = insertResult.rows[0];
  return {
    id: row.id,
    email: row.email,
    displayName: row.display_name,
    status: row.status,
  };
}

export async function findPortalUserMemberships(
  pool: Pool,
  userId: string
): Promise<{ merchantId: string; merchantName: string; role: string }[]> {
  const result = await pool.query(
    `SELECT mp.merchant_id, m.name AS merchant_name, mp.role
     FROM merchant_portal_memberships mp
     JOIN merchants m ON m.id = mp.merchant_id AND m.status = 'active'
     WHERE mp.user_id = $1 AND mp.status = 'active'
     ORDER BY m.name, mp.merchant_id`,
    [userId]
  );
  return result.rows.map((row) => ({
    merchantId: row.merchant_id,
    merchantName: row.merchant_name,
    role: row.role,
  }));
}

export async function createPasswordPortalSession(
  pool: Pool,
  userId: string,
  merchantId: string,
  res: Response,
  metadata?: { ipAddress?: string; userAgent?: string }
): Promise<string> {
  return createPortalSession(pool, userId, merchantId, "password", res, metadata);
}

export async function createPortalSession(
  pool: Pool,
  userId: string,
  merchantId: string,
  authProvider: OidcProvider,
  res: Response,
  metadata?: { ipAddress?: string; userAgent?: string }
): Promise<string> {
  const settings = getPortalSettings();
  if (!settings) throw new Error("Portal session not configured");

  const sessionToken = randomBytes(32).toString("base64url");
  await pool.query(
    `INSERT INTO merchant_portal_sessions
       (id, token_hash, user_id, selected_merchant_id, auth_provider, expires_at, ip_address, user_agent)
     VALUES ($1, $2, $3, $4, $5, NOW() + INTERVAL '8 hours', $6, $7)`,
    [
      randomUUID(),
      createHash("sha256").update(sessionToken).digest("hex"),
      userId,
      merchantId,
      authProvider,
      metadata?.ipAddress ?? null,
      metadata?.userAgent?.slice(0, 512) ?? null,
    ]
  );

  setAuthCookie(res, PORTAL_SESSION_COOKIE, sessionToken, PORTAL_SESSION_DURATION_SECONDS);
  return sessionToken;
}

export async function createPortalMfaChallenge(
  pool: Pool,
  userId: string,
  selectedMerchantId: string | null,
  authProvider: OidcProvider
): Promise<string> {
  const token = randomBytes(32).toString("base64url");
  await pool.query(`DELETE FROM portal_mfa_challenges WHERE expires_at <= NOW()`, []);
  await pool.query(
    `INSERT INTO portal_mfa_challenges
       (id, token_hash, user_id, selected_merchant_id, auth_provider, expires_at)
     VALUES ($1, $2, $3, $4, $5, NOW() + INTERVAL '5 minutes')`,
    [randomUUID(), hashOtpToken(token), userId, selectedMerchantId, authProvider]
  );
  return token;
}

export async function recordPasswordAuthEvent(
  pool: Pool,
  event: {
    email?: string;
    event: "login_started" | "login_succeeded" | "login_denied" | "signup_requested" | "logout";
    outcome: "started" | "success" | "denied" | "pending";
    reasonCode?: string | null;
    requestId: string;
  }
): Promise<void> {
  const settings = getPortalSettings();
  if (!settings) return;
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      `INSERT INTO portal_auth_events
         (id, email_hash, provider, event, outcome, reason_code, request_id)
       VALUES ($1, $2, 'password', $3, $4, $5, $6)`,
      [
        randomUUID(),
        event.email ? emailHash(event.email, settings.sessionSecret) : null,
        event.event,
        event.outcome,
        event.reasonCode ?? null,
        event.requestId,
      ]
    );
    await client.query("COMMIT");
  } catch (_err) {
    await client.query("ROLLBACK");
    throw _err;
  } finally {
    client.release();
  }
}

/* ------------------------------------------------------------------ */
/* Password recovery tokens                                           */
/* ------------------------------------------------------------------ */

const RECOVERY_TTL_MINUTES = 30;

export interface RecoveryTokenRow {
  id: string;
  user_id: string;
  token_hash: string;
  email: string;
  expires_at: Date;
  used_at: Date | null;
}

export async function createRecoveryToken(
  pool: Pool,
  userId: string,
  email: string,
  ttlMinutes: number = RECOVERY_TTL_MINUTES
): Promise<{ token: string; tokenHash: string; expiresAt: Date }> {
  const token = randomBytes(32).toString("hex");
  const tokenHash = hashOtpToken(token);
  const id = randomUUID();
  const normalizedEmail = normalizeEmail(email);
  const expiresAt = new Date(Date.now() + ttlMinutes * 60 * 1000);
  const secret = process.env.ERA_SESSION_SECRET ?? "";

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      `UPDATE portal_recovery_tokens SET used_at = NOW()
       WHERE user_id = $1 AND used_at IS NULL`,
      [userId]
    );
    await client.query(
      `INSERT INTO portal_recovery_tokens (id, user_id, token_hash, email, email_hash, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [id, userId, tokenHash, normalizedEmail, emailHash(normalizedEmail, secret), expiresAt]
    );
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }

  return { token, tokenHash, expiresAt };
}

export async function consumeRecoveryToken(
  pool: Pool,
  token: string
): Promise<{ userId: string; email: string } | null> {
  const tokenHash = hashOtpToken(token);

  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    const result = await client.query<RecoveryTokenRow>(
      `SELECT id, user_id, token_hash, email, expires_at, used_at
       FROM portal_recovery_tokens
       WHERE token_hash = $1 AND used_at IS NULL AND expires_at > NOW()
       FOR UPDATE`,
      [tokenHash]
    );

    const row = result.rows[0];
    if (!row) {
      await client.query("ROLLBACK");
      return null;
    }

    await client.query(
      `UPDATE portal_recovery_tokens SET used_at = NOW() WHERE id = $1`,
      [row.id]
    );

    await client.query("COMMIT");

    return { userId: row.user_id, email: row.email };
  } catch (_err) {
    await client.query("ROLLBACK");
    throw _err;
  } finally {
    client.release();
  }
}

export async function cleanupExpiredRecoveryTokens(pool: Pool): Promise<void> {
  await pool.query(`DELETE FROM portal_recovery_tokens WHERE expires_at <= NOW() OR used_at IS NOT NULL`);
}

/* ------------------------------------------------------------------ */
/* MFA — TOTP                                                         */
/* ------------------------------------------------------------------ */

const TOTP_PERIOD_SECONDS = 30;
const TOTP_CODE_DIGITS = 6;
const TOTP_SECRET_BYTES = 20;

const BASE32_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export function generateTotpSecret(): string {
  const bytes = randomBytes(TOTP_SECRET_BYTES);
  let result = "";
  let bits = 0;
  let value = 0;

  for (let i = 0; i < bytes.length; i++) {
    value = (value << 8) | bytes[i];
    bits += 8;
    while (bits >= 5) {
      result += BASE32_CHARS[(value >> (bits - 5)) & 0x1f];
      bits -= 5;
    }
  }
  if (bits > 0) {
    result += BASE32_CHARS[(value << (5 - bits)) & 0x1f];
  }
  return result;
}

export function hashTotpSecret(secret: string): string {
  return createHash("sha256").update(secret).digest("hex");
}

function getTotpEncryptionKey(): Buffer {
  const configured = process.env.ERA_MFA_ENCRYPTION_KEY?.trim();
  if (!configured) {
    throw new Error("ERA_MFA_ENCRYPTION_KEY must be configured to use TOTP");
  }
  const key = /^[a-f0-9]{64}$/i.test(configured)
    ? Buffer.from(configured, "hex")
    : Buffer.from(configured, "base64");
  if (key.length !== 32) {
    throw new Error("ERA_MFA_ENCRYPTION_KEY must be 32 bytes encoded as base64 or 64 hex characters");
  }
  return key;
}

export function encryptTotpSecret(secret: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", getTotpEncryptionKey(), iv);
  const ciphertext = Buffer.concat([cipher.update(secret, "utf8"), cipher.final()]);
  return [
    "v1",
    iv.toString("base64"),
    cipher.getAuthTag().toString("base64"),
    ciphertext.toString("base64"),
  ].join(".");
}

export function decryptTotpSecret(encrypted: string): string {
  const [version, ivText, tagText, ciphertextText, extra] = encrypted.split(".");
  if (version !== "v1" || !ivText || !tagText || !ciphertextText || extra !== undefined) {
    throw new Error("Invalid encrypted TOTP secret format");
  }
  const iv = Buffer.from(ivText, "base64");
  const tag = Buffer.from(tagText, "base64");
  const ciphertext = Buffer.from(ciphertextText, "base64");
  if (iv.length !== 12 || tag.length !== 16 || ciphertext.length === 0) {
    throw new Error("Invalid encrypted TOTP secret data");
  }
  const decipher = createDecipheriv("aes-256-gcm", getTotpEncryptionKey(), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
}

function decodeBase32Secret(secret: string): Buffer {
  const normalized = secret.replace(/[^A-Z2-7]/g, "").toUpperCase();
  let buffer = Buffer.alloc(0);
  let bits = 0;
  let value = 0;
  const output: number[] = [];

  for (let i = 0; i < normalized.length; i++) {
    const char = normalized[i];
    const digit = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567".indexOf(char);
    if (digit < 0) continue;
    value = (value << 5) | digit;
    bits += 5;
    if (bits >= 8) {
      output.push((value >> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(output);
}

export function generateTotpCode(secret: string, time: number = Math.floor(Date.now() / 1000)): string {
  const key = decodeBase32Secret(secret);
  const counter = Buffer.alloc(8);
  counter.writeBigInt64BE(BigInt(Math.floor(time / TOTP_PERIOD_SECONDS)), 0);

  const hmac = createHmac("sha1", key).update(counter).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const binary =
    ((hmac[offset] & 0x7f) << 24) |
    ((hmac[offset + 1] & 0xff) << 16) |
    ((hmac[offset + 2] & 0xff) << 8) |
    (hmac[offset + 3] & 0xff);

  const code = (binary % 10 ** TOTP_CODE_DIGITS).toString().padStart(TOTP_CODE_DIGITS, "0");
  return code;
}

export function verifyTotpCode(secret: string, code: string): boolean {
  const now = Math.floor(Date.now() / 1000);
  for (let i = -1; i <= 1; i++) {
    const candidate = generateTotpCode(secret, now + i * TOTP_PERIOD_SECONDS);
    if (candidate === code) return true;
  }
  return false;
}

export function generateRecoveryCodes(count: number = 10): string[] {
  const codes: string[] = [];
  for (let i = 0; i < count; i++) {
    codes.push(randomBytes(4).toString("hex").toUpperCase().match(/.{1,4}/g)!.join("-"));
  }
  return codes;
}

export function hashRecoveryCode(code: string): string {
  return createHash("sha256").update(code).digest("hex");
}

/* ------------------------------------------------------------------ */
/* MFA methods                                                        */
/* ------------------------------------------------------------------ */

export interface MfaMethodRow {
  id: string;
  user_id: string;
  method_type: string;
  name: string;
  secret_hash: string | null;
  secret_ciphertext: string | null;
  credential_id: string | null;
  public_key: string | null;
  is_verified: boolean;
  is_primary: boolean;
  last_used_at: Date | null;
}

export async function findMfaMethods(pool: Pool, userId: string): Promise<MfaMethodRow[]> {
  const result = await pool.query(
    `SELECT id, user_id, method_type, name, secret_hash, secret_ciphertext, credential_id, public_key,
            is_verified, is_primary, last_used_at
     FROM portal_mfa_methods
     WHERE user_id = $1
     ORDER BY is_primary DESC, created_at ASC`,
    [userId]
  );
  return result.rows.map((row) => ({
    id: row.id,
    user_id: row.user_id,
    method_type: row.method_type,
    name: row.name,
    secret_hash: row.secret_hash,
    secret_ciphertext: row.secret_ciphertext,
    credential_id: row.credential_id,
    public_key: row.public_key,
    is_verified: row.is_verified,
    is_primary: row.is_primary,
    last_used_at: row.last_used_at,
  }));
}

export async function createMfaMethod(
  pool: Pool,
  userId: string,
  methodType: "totp" | "webauthn" | "sms",
  name: string,
  secretCiphertext: string | null = null,
  credentialId: string | null = null,
  publicKey: string | null = null,
  isPrimary: boolean = false
): Promise<MfaMethodRow> {
  const id = randomUUID();

  if (isPrimary) {
    await pool.query(
      `UPDATE portal_mfa_methods SET is_primary = FALSE WHERE user_id = $1`,
      [userId]
    );
  }

  const result = await pool.query(
    `INSERT INTO portal_mfa_methods
       (id, user_id, method_type, name, secret_ciphertext, credential_id, public_key, is_primary)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     RETURNING id, user_id, method_type, name, secret_hash, secret_ciphertext, credential_id, public_key,
               is_verified, is_primary, last_used_at`,
    [id, userId, methodType, name, secretCiphertext, credentialId, publicKey, isPrimary]
  );

  return {
    id: result.rows[0].id,
    user_id: result.rows[0].user_id,
    method_type: result.rows[0].method_type,
    name: result.rows[0].name,
    secret_hash: result.rows[0].secret_hash,
    secret_ciphertext: result.rows[0].secret_ciphertext,
    credential_id: result.rows[0].credential_id,
    public_key: result.rows[0].public_key,
    is_verified: result.rows[0].is_verified,
    is_primary: result.rows[0].is_primary,
    last_used_at: result.rows[0].last_used_at,
  };
}

export async function verifyMfaMethod(
  pool: Pool,
  methodId: string
): Promise<void> {
  await pool.query(
    `UPDATE portal_mfa_methods SET is_verified = TRUE, updated_at = NOW() WHERE id = $1`,
    [methodId]
  );
}

export async function deleteMfaMethod(pool: Pool, methodId: string): Promise<boolean> {
  const result = await pool.query(
    `DELETE FROM portal_mfa_methods WHERE id = $1 RETURNING id`,
    [methodId]
  );
  return result.rows.length > 0;
}

export async function findPrimaryMfaMethod(pool: Pool, userId: string): Promise<MfaMethodRow | null> {
  const result = await pool.query(
    `SELECT id, user_id, method_type, name, secret_hash, secret_ciphertext, credential_id, public_key,
            is_verified, is_primary, last_used_at
     FROM portal_mfa_methods
     WHERE user_id = $1 AND is_primary = TRUE AND is_verified = TRUE
     LIMIT 1`,
    [userId]
  );
  if (!result.rows[0]) return null;
  const row = result.rows[0];
  return {
    id: row.id,
    user_id: row.user_id,
    method_type: row.method_type,
    name: row.name,
    secret_hash: row.secret_hash,
    secret_ciphertext: row.secret_ciphertext,
    credential_id: row.credential_id,
    public_key: row.public_key,
    is_verified: row.is_verified,
    is_primary: row.is_primary,
    last_used_at: row.last_used_at,
  };
}

/* ------------------------------------------------------------------ */
/* Recovery codes                                                     */
/* ------------------------------------------------------------------ */

export async function createRecoveryCodes(
  pool: Pool,
  userId: string,
  codes: string[]
): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(`DELETE FROM portal_recovery_codes WHERE user_id = $1`, [userId]);

    for (const code of codes) {
      const codeHash = hashRecoveryCode(code);
      await client.query(
        `INSERT INTO portal_recovery_codes (id, user_id, code_hash)
         VALUES ($1, $2, $3)`,
        [randomUUID(), userId, codeHash]
      );
    }

    await client.query("COMMIT");
  } catch (_err) {
    await client.query("ROLLBACK");
    throw _err;
  } finally {
    client.release();
  }
}

export async function consumeRecoveryCode(
  pool: Pool,
  userId: string,
  code: string
): Promise<boolean> {
  const codeHash = hashRecoveryCode(code);

  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    const result = await client.query(
      `SELECT id FROM portal_recovery_codes
       WHERE user_id = $1 AND code_hash = $2 AND used_at IS NULL
       FOR UPDATE`,
      [userId, codeHash]
    );

    if (!result.rows[0]) {
      await client.query("ROLLBACK");
      return false;
    }

    await client.query(
      `UPDATE portal_recovery_codes SET used_at = NOW() WHERE id = $1`,
      [result.rows[0].id]
    );

    await client.query("COMMIT");
    return true;
  } catch (_err) {
    await client.query("ROLLBACK");
    throw _err;
  } finally {
    client.release();
  }
}

/* ------------------------------------------------------------------ */
/* Login history                                                      */
/* ------------------------------------------------------------------ */

export interface LoginHistoryRow {
  id: string;
  user_id: string | null;
  email: string | null;
  ip_address: string | null;
  user_agent: string | null;
  success: boolean;
  failure_reason: string | null;
  mfa_required: boolean;
  mfa_completed: boolean;
  created_at: Date;
}

export async function recordLoginHistory(
  pool: Pool,
  data: {
    userId?: string | null;
    email?: string | null;
    ipAddress?: string | null;
    userAgent?: string | null;
    success: boolean;
    failureReason?: string | null;
    mfaRequired?: boolean;
    mfaCompleted?: boolean;
  }
): Promise<void> {
  await pool.query(
    `INSERT INTO portal_login_history
       (id, user_id, email, ip_address, user_agent, success, failure_reason, mfa_required, mfa_completed)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [
      randomUUID(),
      data.userId ?? null,
      data.email ?? null,
      data.ipAddress ?? null,
      data.userAgent ?? null,
      data.success,
      data.failureReason ?? null,
      data.mfaRequired ?? false,
      data.mfaCompleted ?? false,
    ]
  );
}

/* ------------------------------------------------------------------ */
/* Phone verification                                                 */
/* ------------------------------------------------------------------ */

export function hashPhone(phone: string): string {
  return createHash("sha256").update(phone).digest("hex");
}

export interface PhoneCredentials {
  id: string;
  email: string | null;
  phone: string | null;
  phoneHash: string | null;
  phoneVerified: boolean;
  status: string;
}

export async function findCredentialsByPhone(
  pool: Pool,
  phone: string
): Promise<PhoneCredentials | null> {
  const normalizedPhone = phone.trim();
  const result = await pool.query(
    `SELECT id, email, phone, phone_hash, phone_verified, status
     FROM portal_user_credentials
     WHERE phone = $1`,
    [normalizedPhone]
  );
  if (!result.rows[0]) return null;
  const row = result.rows[0];
  return {
    id: row.id,
    email: row.email,
    phone: row.phone,
    phoneHash: row.phone_hash,
    phoneVerified: row.phone_verified,
    status: row.status,
  };
}

export async function addPhoneToCredentials(
  pool: Pool,
  userId: string,
  phone: string
): Promise<void> {
  const result = await pool.query(
    `UPDATE portal_user_credentials AS credentials
     SET phone = $1, phone_hash = $2, updated_at = NOW()
     FROM portal_users AS users
     WHERE users.id = $3 AND credentials.email = users.email`,
    [phone, hashPhone(phone), userId]
  );
  if (result.rowCount !== 1) {
    throw new Error("Portal user credentials not found");
  }
}

export async function markPhoneVerified(
  pool: Pool,
  phone: string
): Promise<void> {
  await pool.query(
    `UPDATE portal_user_credentials SET phone_verified = TRUE, updated_at = NOW() WHERE phone = $1`,
    [phone]
  );
}

interface PhoneVerificationTokenRow {
  id: string;
  phone: string;
  token_hash: string;
  purpose: string;
  expires_at: Date;
  used_at: Date | null;
  attempts: number;
  max_attempts: number;
}

export async function createPhoneVerificationToken(
  pool: Pool,
  phone: string,
  purpose: "login" | "signup" | "password_reset" | "phone_add",
  ttlMinutes: number = OTP_TTL_MINUTES
): Promise<{ token: string; tokenHash: string; expiresAt: Date }> {
  const token = generateOtpCode();
  const tokenHash = hashOtpToken(token);
  const id = randomUUID();
  const normalizedPhone = phone.trim();
  const expiresAt = new Date(Date.now() + ttlMinutes * 60 * 1000);

  await pool.query(
    `INSERT INTO phone_verification_tokens (id, phone, phone_hash, token_hash, purpose, expires_at, attempts, max_attempts)
     VALUES ($1, $2, $3, $4, $5, $6, 0, $7)`,
    [id, normalizedPhone, hashPhone(normalizedPhone), tokenHash, purpose, expiresAt, MAX_LOGIN_ATTEMPTS]
  );

  return { token, tokenHash, expiresAt };
}

export async function consumePhoneVerificationToken(
  pool: Pool,
  phone: string,
  token: string,
  purpose: "login" | "signup" | "password_reset" | "phone_add"
): Promise<{ phone: string } | null> {
  const normalizedPhone = phone.trim();
  const tokenHash = hashOtpToken(token);

  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    const result = await client.query<PhoneVerificationTokenRow>(
      `SELECT id, phone, token_hash, purpose, expires_at, used_at, attempts, max_attempts
       FROM phone_verification_tokens
       WHERE phone = $1 AND purpose = $2 AND used_at IS NULL AND expires_at > NOW()
       ORDER BY created_at DESC
       LIMIT 1
       FOR UPDATE`,
      [normalizedPhone, purpose]
    );

    const row = result.rows[0];
    if (!row) {
      await client.query("ROLLBACK");
      return null;
    }

    const expectedHash = Buffer.from(row.token_hash, "hex");
    const suppliedHash = Buffer.from(tokenHash, "hex");
    const matches = expectedHash.length === suppliedHash.length &&
      timingSafeEqual(expectedHash, suppliedHash);
    if (Number(row.attempts) >= Number(row.max_attempts) || !matches) {
      await client.query(
        `UPDATE phone_verification_tokens
         SET attempts = attempts + 1,
             used_at = CASE WHEN attempts + 1 >= max_attempts THEN NOW() ELSE used_at END
         WHERE id = $1 AND used_at IS NULL`,
        [row.id]
      );
      await client.query("COMMIT");
      return null;
    }

    await client.query(
      `UPDATE phone_verification_tokens SET used_at = NOW(), attempts = attempts + 1 WHERE id = $1`,
      [row.id]
    );

    await client.query("COMMIT");

    return { phone: row.phone };
  } catch (_err) {
    await client.query("ROLLBACK");
    throw _err;
  } finally {
    client.release();
  }
}

export async function cleanupExpiredPhoneVerificationTokens(pool: Pool): Promise<void> {
  await pool.query(`DELETE FROM phone_verification_tokens WHERE expires_at <= NOW() OR used_at IS NOT NULL`);
}

/* ------------------------------------------------------------------ */
/* OTP via phone (extends createOtpToken for phone)                   */
/* ------------------------------------------------------------------ */

export async function createOtpTokenForPhone(
  pool: Pool,
  phone: string,
  purpose: "login" | "signup" | "password_reset" | "phone_verify" | "phone_add",
  ttlMinutes: number = OTP_TTL_MINUTES
): Promise<{ token: string; tokenHash: string; expiresAt: Date }> {
  const token = generateOtpCode();
  const tokenHash = hashOtpToken(token);
  const id = randomUUID();
  const normalizedPhone = phone.trim();
  const expiresAt = new Date(Date.now() + ttlMinutes * 60 * 1000);

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      `UPDATE otp_tokens SET used_at = NOW()
       WHERE phone = $1 AND purpose = $2 AND used_at IS NULL`,
      [normalizedPhone, purpose]
    );
    await client.query(
      `INSERT INTO otp_tokens (id, phone, phone_hash, token_hash, purpose, expires_at, attempts, max_attempts)
       VALUES ($1, $2, $3, $4, $5, $6, 0, $7)`,
      [id, normalizedPhone, hashPhone(normalizedPhone), tokenHash, purpose, expiresAt, MAX_LOGIN_ATTEMPTS]
    );
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }

  return { token, tokenHash, expiresAt };
}

export async function consumeOtpTokenForPhone(
  pool: Pool,
  phone: string,
  token: string,
  purpose: "login" | "signup" | "password_reset" | "phone_verify" | "phone_add"
): Promise<{ phone: string } | null> {
  const normalizedPhone = phone.trim();
  const tokenHash = hashOtpToken(token);

  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    const result = await client.query(
      `SELECT id, phone, token_hash, purpose, expires_at, used_at, attempts, max_attempts
       FROM otp_tokens
        WHERE phone = $1 AND purpose = $2 AND used_at IS NULL AND expires_at > NOW()
       ORDER BY created_at DESC
       LIMIT 1
       FOR UPDATE`,
       [normalizedPhone, purpose]
    );

    const row = result.rows[0];
    if (!row) {
      await client.query("ROLLBACK");
      return null;
    }

    const expectedHash = Buffer.from(row.token_hash, "hex");
    const suppliedHash = Buffer.from(tokenHash, "hex");
    const matches = expectedHash.length === suppliedHash.length &&
      timingSafeEqual(expectedHash, suppliedHash);
    if (Number(row.attempts) >= Number(row.max_attempts) || !matches) {
      await client.query(
        `UPDATE otp_tokens
         SET attempts = attempts + 1,
             used_at = CASE WHEN attempts + 1 >= max_attempts THEN NOW() ELSE used_at END
         WHERE id = $1 AND used_at IS NULL`,
        [row.id]
      );
      await client.query("COMMIT");
      return null;
    }

    await client.query(
      `UPDATE otp_tokens SET used_at = NOW(), attempts = attempts + 1 WHERE id = $1`,
      [row.id]
    );

    await client.query("COMMIT");

    return { phone: row.phone };
  } catch (_err) {
    await client.query("ROLLBACK");
    throw _err;
  } finally {
    client.release();
  }
}

export async function cleanupExpiredPhoneOtps(pool: Pool): Promise<void> {
  await pool.query(`DELETE FROM otp_tokens WHERE phone IS NOT NULL AND (expires_at <= NOW() OR used_at IS NOT NULL)`);
}


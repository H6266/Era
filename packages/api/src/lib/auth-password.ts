import { Pool, type PoolClient } from "pg";
import type { Response } from "express";
import {
  createHash,
  randomBytes,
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
  let code = "";
  for (let i = 0; i < OTP_CODE_LENGTH; i++) {
    code += String(Math.floor(Math.random() * 10));
  }
  return code;
}

export function hashOtpToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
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

  await pool.query(
    `INSERT INTO otp_tokens (id, email, token_hash, purpose, expires_at, attempts, max_attempts)
     VALUES ($1, $2, $3, $4, $5, 0, $6)`,
    [id, normalizeEmail(email), tokenHash, purpose, expiresAt, MAX_LOGIN_ATTEMPTS]
  );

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
       WHERE email = $1 AND token_hash = $2 AND purpose = $3 AND used_at IS NULL AND expires_at > NOW()
       FOR UPDATE`,
      [normalizedEmail, tokenHash, purpose]
    );

    const row = result.rows[0];
    if (!row) {
      await client.query("ROLLBACK");
      return null;
    }

    if (row.attempts >= row.max_attempts) {
      await client.query("ROLLBACK");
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

  await pool.query(
    `INSERT INTO email_verification_tokens (id, email, email_hash, token_hash, expires_at)
     VALUES ($1, $2, $3, $4, $5)`,
    [id, normalizeEmail(email), emailHash(email, process.env.ERA_SESSION_SECRET ?? ""), tokenHash, expiresAt]
  );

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
  passwordSalt: string
): Promise<PasswordCredentials> {
  const id = randomUUID();
  const normalizedEmail = normalizeEmail(email);
  const secret = process.env.ERA_SESSION_SECRET ?? "";
  const result = await pool.query(
    `INSERT INTO portal_user_credentials (id, email, email_hash, password_hash, password_salt, email_verified, status)
     VALUES ($1, $2, $3, $4, $5, FALSE, 'active')
     RETURNING id, email, email_hash, password_hash, password_salt, email_verified, status, failed_login_attempts, locked_until`,
    [id, normalizedEmail, emailHash(normalizedEmail, secret), passwordHash, passwordSalt]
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
  const display = displayName ?? normalizedEmail.split("@")[0];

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
  res: Response
): Promise<string> {
  const settings = getPortalSettings();
  if (!settings) throw new Error("Portal session not configured");

  const sessionToken = randomBytes(32).toString("base64url");
  await pool.query(
    `INSERT INTO merchant_portal_sessions
       (id, token_hash, user_id, selected_merchant_id, auth_provider, expires_at)
     VALUES ($1, $2, $3, $4, 'password', NOW() + INTERVAL '8 hours')`,
    [randomUUID(), createHash("sha256").update(sessionToken).digest("hex"), userId, merchantId]
  );

  setAuthCookie(res, PORTAL_SESSION_COOKIE, sessionToken, PORTAL_SESSION_DURATION_SECONDS);
  return sessionToken;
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

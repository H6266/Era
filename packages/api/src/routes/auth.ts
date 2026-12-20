import { Router, type Request, type Response, type NextFunction } from "express";
import { Pool } from "pg";
import { z } from "zod";
import { createHash } from "node:crypto";
import {
  hashPassword,
  verifyPassword,
  generateOtpCode,
  hashOtpToken,
  normalizeEmail,
  createOtpToken,
  consumeOtpToken,
  cleanupExpiredOtps,
  createEmailVerificationToken,
  consumeEmailVerificationToken,
  cleanupExpiredEmailVerificationTokens,
  findCredentialsByEmail,
  createCredentials,
  incrementFailedLogin,
  resetFailedLogin,
  markEmailVerified,
  findOrCreatePortalUser,
  findPortalUserMemberships,
  createPasswordPortalSession,
  recordPasswordAuthEvent,
  emailHash,
  createRecoveryToken,
  consumeRecoveryToken,
  cleanupExpiredRecoveryTokens,
  generateTotpSecret,
  hashTotpSecret,
  verifyTotpCode,
  generateRecoveryCodes,
  hashRecoveryCode,
  findMfaMethods,
  createMfaMethod,
  verifyMfaMethod,
  deleteMfaMethod,
  findPrimaryMfaMethod,
  createRecoveryCodes,
  consumeRecoveryCode,
  recordLoginHistory,
  hashPhone,
  findCredentialsByPhone,
  addPhoneToCredentials,
  markPhoneVerified,
  createPhoneVerificationToken,
  consumePhoneVerificationToken,
  cleanupExpiredPhoneVerificationTokens,
  createOtpTokenForPhone,
  consumeOtpTokenForPhone,
  cleanupExpiredPhoneOtps,
} from "../lib/auth-password.js";
import {
  emailService,
  sendOtpEmail as deliverOtpEmail,
  sendVerificationEmail as deliverVerificationEmail,
  sendRecoveryEmail as deliverRecoveryEmail,
  deliverOtpByEmail,
  deliverVerificationByEmail,
  deliverRecoveryByEmail,
} from "../lib/email.js";
import { smsService, sendOtpSms, normalizePhone, isValidE164 } from "../lib/sms.js";
import {
  getPortalSettings,
  portalAuthEmailHash,
  hashApiKey,
  authenticatePortalSession,
  requireAuth,
  getAuthContext,
  PORTAL_SESSION_COOKIE,
  clearAuthCookie,
} from "../lib/auth.js";

const router = Router();

const PASSWORD_MIN_LENGTH = 8;

const RegisterSchema = z.object({
  email: z.string().trim().email().max(320),
  password: z.string().min(PASSWORD_MIN_LENGTH, `Password must be at least ${PASSWORD_MIN_LENGTH} characters`),
});

const LoginSchema = z.object({
  email: z.string().trim().email().max(320),
  password: z.string().min(1),
});

const VerifyOtpSchema = z.object({
  email: z.string().trim().email().max(320),
  otp: z.string().regex(/^\d{6}$/, "OTP must be a 6-digit code"),
  purpose: z.enum(["login", "signup", "password_reset", "email_change"]),
});

const VerifyEmailSchema = z.object({
  email: z.string().trim().email().max(320),
  token: z.string().min(1),
});

const ResendOtpSchema = z.object({
  email: z.string().trim().email().max(320),
  purpose: z.enum(["login", "signup", "password_reset", "email_change"]),
});

function isProduction(): boolean {
  return process.env.NODE_ENV === "production";
}

function requireAppAuth() {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const pool = (req.app as { authPool?: Pool }).authPool;
    if (!pool) {
      res.status(503).json({ error: "authentication_not_available" });
      return;
    }
    const middleware = requireAuth(pool);
    middleware(req, res, next);
  };
}

router.post("/register", async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const { email, password } = RegisterSchema.parse(req.body);
    const normalizedEmail = normalizeEmail(email);

    const pool = (req.app as { authPool?: Pool }).authPool;
    if (!pool) {
      res.status(503).json({ error: "authentication_not_available" });
      return;
    }

    const existing = await findCredentialsByEmail(pool, normalizedEmail);
    if (existing) {
      res.status(409).json({ error: "email_already_registered", message: "An account with this email already exists" });
      return;
    }

    const { hash: passwordHash, salt: passwordSalt } = await hashPassword(password);
    await createCredentials(pool, normalizedEmail, passwordHash, passwordSalt);

    const { token, expiresAt, delivery } = await deliverOtpByEmail(pool, normalizedEmail, "signup");

    if (!delivery.accepted && process.env.NODE_ENV === "production") {
      res.status(503).json({ error: "email_service_not_configured", message: "Email service is not configured" });
      return;
    }

    const settings = getPortalSettings();
    const secret = settings?.sessionSecret ?? "";
    await recordPasswordAuthEvent(pool, {
      email: normalizedEmail,
      event: "signup_requested",
      outcome: "pending",
      reasonCode: "otp_sent",
      requestId: typeof req.id === "string" ? req.id : "unknown",
    });

    res.json({
      requiresOtp: true,
      email: normalizedEmail,
      expiresAt,
      message: "A 6-digit code has been sent to your email address.",
    });
  } catch (err) {
    next(err);
  }
});

router.post("/login", async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const { email, password } = LoginSchema.parse(req.body);
    const normalizedEmail = normalizeEmail(email);

    const pool = (req.app as { authPool?: Pool }).authPool;
    if (!pool) {
      res.status(503).json({ error: "authentication_not_available" });
      return;
    }

    const credentials = await findCredentialsByEmail(pool, normalizedEmail);
    if (!credentials) {
      res.status(401).json({ error: "invalid_credentials", message: "Invalid email or password" });
      return;
    }

    if (credentials.status !== "active") {
      res.status(403).json({ error: "account_suspended", message: "This account is not active" });
      return;
    }

    if (credentials.lockedUntil && credentials.lockedUntil > new Date()) {
      res.status(423).json({ error: "account_locked", message: "Account is temporarily locked due to multiple failed login attempts" });
      return;
    }

    if (!credentials.emailVerified) {
      res.status(403).json({ error: "email_not_verified", message: "Please verify your email address before signing in" });
      return;
    }

    const passwordValid = await verifyPassword(password, credentials.passwordHash, credentials.passwordSalt);
    if (!passwordValid) {
      await incrementFailedLogin(pool, normalizedEmail);
      await recordPasswordAuthEvent(pool, {
        email: normalizedEmail,
        event: "login_denied",
        outcome: "denied",
        reasonCode: "invalid_password",
        requestId: typeof req.id === "string" ? req.id : "unknown",
      });
      res.status(401).json({ error: "invalid_credentials", message: "Invalid email or password" });
      return;
    }

    await resetFailedLogin(pool, normalizedEmail);

    const { token, expiresAt, delivery } = await deliverOtpByEmail(pool, normalizedEmail, "login");

    if (!delivery.accepted && process.env.NODE_ENV === "production") {
      res.status(503).json({ error: "email_service_not_configured", message: "Email service is not configured" });
      return;
    }

    await recordPasswordAuthEvent(pool, {
      email: normalizedEmail,
      event: "login_started",
      outcome: "started",
      reasonCode: "otp_sent",
      requestId: typeof req.id === "string" ? req.id : "unknown",
    });

    res.json({
      requiresOtp: true,
      email: normalizedEmail,
      expiresAt,
      message: "A 6-digit code has been sent to your email address.",
    });
  } catch (err) {
    next(err);
  }
});

router.post("/verify-otp", async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const { email, otp, purpose } = VerifyOtpSchema.parse(req.body);
    const normalizedEmail = normalizeEmail(email);

    const pool = (req.app as { authPool?: Pool }).authPool;
    if (!pool) {
      res.status(503).json({ error: "authentication_not_available" });
      return;
    }

    const result = await consumeOtpToken(pool, normalizedEmail, otp, purpose);
    if (!result) {
      res.status(401).json({ error: "invalid_or_expired_otp", message: "The code is invalid or has expired" });
      return;
    }

    await cleanupExpiredOtps(pool);

    if (purpose === "signup") {
      const credentials = await findCredentialsByEmail(pool, normalizedEmail);
      if (!credentials) {
        res.status(404).json({ error: "account_not_found", message: "Account not found" });
        return;
      }

      await markEmailVerified(pool, normalizedEmail);

      const user = await findOrCreatePortalUser(pool, normalizedEmail);
      const memberships = await findPortalUserMemberships(pool, user.id);

      await recordPasswordAuthEvent(pool, {
        email: normalizedEmail,
        event: "signup_requested",
        outcome: "success",
        requestId: typeof req.id === "string" ? req.id : "unknown",
      });

      res.json({
        emailVerified: true,
        user: { id: user.id, email: user.email, displayName: user.displayName },
        memberships,
        hasMembership: memberships.length > 0,
        message: "Email verified. You can now sign in.",
      });
      return;
    }

    if (purpose === "login") {
      const credentials = await findCredentialsByEmail(pool, normalizedEmail);
      if (!credentials || !credentials.emailVerified) {
        res.status(403).json({ error: "email_not_verified", message: "Please verify your email address before signing in" });
        return;
      }

      const user = await findOrCreatePortalUser(pool, normalizedEmail);
      const memberships = await findPortalUserMemberships(pool, user.id);

      if (memberships.length === 0) {
        res.status(403).json({ error: "no_membership", message: "No merchant membership found. Please contact an administrator." });
        return;
      }

      const selectedMerchant = memberships[0];
      const sessionToken = await createPasswordPortalSession(pool, user.id, selectedMerchant.merchantId, res);

      await recordPasswordAuthEvent(pool, {
        email: normalizedEmail,
        event: "login_succeeded",
        outcome: "success",
        requestId: typeof req.id === "string" ? req.id : "unknown",
      });

      res.json({
        sessionCreated: true,
        user: { id: user.id, email: user.email, displayName: user.displayName },
        memberships,
        selectedMerchantId: selectedMerchant.merchantId,
        message: "Signed in successfully.",
      });
      return;
    }

    res.status(400).json({ error: "unsupported_purpose", message: `OTP purpose '${purpose}' is not supported here` });
  } catch (err) {
    next(err);
  }
});

router.post("/verify-email", async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const { email, token } = VerifyEmailSchema.parse(req.body);
    const normalizedEmail = normalizeEmail(email);

    const pool = (req.app as { authPool?: Pool }).authPool;
    if (!pool) {
      res.status(503).json({ error: "authentication_not_available" });
      return;
    }

    const verified = await consumeEmailVerificationToken(pool, normalizedEmail, token);
    if (!verified) {
      res.status(401).json({ error: "invalid_or_expired_token", message: "The verification link is invalid or has expired" });
      return;
    }

    await cleanupExpiredEmailVerificationTokens(pool);
    await markEmailVerified(pool, normalizedEmail);

    await recordPasswordAuthEvent(pool, {
      email: normalizedEmail,
      event: "signup_requested",
      outcome: "success",
      reasonCode: "email_verified",
      requestId: typeof req.id === "string" ? req.id : "unknown",
    });

    res.json({
      emailVerified: true,
      message: "Email address verified successfully.",
    });
  } catch (err) {
    next(err);
  }
});

router.post("/resend-otp", async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const { email, purpose } = ResendOtpSchema.parse(req.body);
    const normalizedEmail = normalizeEmail(email);

    const pool = (req.app as { authPool?: Pool }).authPool;
    if (!pool) {
      res.status(503).json({ error: "authentication_not_available" });
      return;
    }

    await cleanupExpiredOtps(pool);

    const { token, expiresAt, delivery } = await deliverOtpByEmail(pool, normalizedEmail, purpose);

    if (!delivery.accepted && process.env.NODE_ENV === "production") {
      res.status(503).json({ error: "email_service_not_configured", message: "Email service is not configured" });
      return;
    }

    res.json({
      requiresOtp: true,
      email: normalizedEmail,
      expiresAt,
      message: "A new code has been sent to your email address.",
    });
  } catch (err) {
    next(err);
  }
});

/* ------------------------------------------------------------------ */
/* Password recovery                                                  */
/* ------------------------------------------------------------------ */

const PasswordResetRequestSchema = z.object({
  email: z.string().trim().email().max(320),
});

const PasswordResetConfirmSchema = z.object({
  token: z.string().min(1),
  password: z.string().min(PASSWORD_MIN_LENGTH, `Password must be at least ${PASSWORD_MIN_LENGTH} characters`),
});

router.post("/password-reset-request", async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const { email } = PasswordResetRequestSchema.parse(req.body);
    const normalizedEmail = normalizeEmail(email);

    const pool = (req.app as { authPool?: Pool }).authPool;
    if (!pool) {
      res.status(503).json({ error: "authentication_not_available" });
      return;
    }

    // Never reveal whether the account exists — always return success
    const credentials = await findCredentialsByEmail(pool, normalizedEmail);
    if (credentials) {
      const { token, expiresAt, delivery } = await deliverRecoveryByEmail(pool, credentials.id, normalizedEmail);

      if (!delivery.accepted && process.env.NODE_ENV === "production") {
        res.status(503).json({ error: "email_service_not_configured", message: "Email service is not configured" });
        return;
      }

      await recordLoginHistory(pool, {
        email: normalizedEmail,
        success: false,
        failureReason: "password_reset_requested",
        ipAddress: req.ip ?? req.headers["x-forwarded-for"] as string | undefined,
        userAgent: req.headers["user-agent"],
      });

      await recordPasswordAuthEvent(pool, {
        email: normalizedEmail,
        event: "login_denied",
        outcome: "pending",
        reasonCode: "password_reset_requested",
        requestId: typeof req.id === "string" ? req.id : "unknown",
      });
    }

    res.json({
      message: "If an account with this email exists, a password recovery code has been sent.",
    });
  } catch (err) {
    next(err);
  }
});

router.post("/password-reset-confirm", async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const { token, password } = PasswordResetConfirmSchema.parse(req.body);

    const pool = (req.app as { authPool?: Pool }).authPool;
    if (!pool) {
      res.status(503).json({ error: "authentication_not_available" });
      return;
    }

    const recovery = await consumeRecoveryToken(pool, token);
    if (!recovery) {
      res.status(401).json({ error: "invalid_or_expired_token", message: "The recovery link is invalid or has expired" });
      return;
    }

    const { hash: passwordHash, salt: passwordSalt } = await hashPassword(password);
    await pool.query(
      `UPDATE portal_user_credentials
       SET password_hash = $1, password_salt = $2, failed_login_attempts = 0, locked_until = NULL, updated_at = NOW()
       WHERE id = $3`,
      [passwordHash, passwordSalt, recovery.userId]
    );

    // Revoke all existing sessions for this user
    await pool.query(
      `DELETE FROM merchant_portal_sessions WHERE user_id = $1`,
      [recovery.userId]
    );

    await cleanupExpiredRecoveryTokens(pool);

    await recordLoginHistory(pool, {
      userId: recovery.userId,
      email: recovery.email,
      success: true,
      ipAddress: req.ip ?? req.headers["x-forwarded-for"] as string | undefined,
      userAgent: req.headers["user-agent"],
    });

    await recordPasswordAuthEvent(pool, {
      email: recovery.email,
      event: "login_succeeded",
      outcome: "success",
      reasonCode: "password_reset",
      requestId: typeof req.id === "string" ? req.id : "unknown",
    });

    res.json({
      message: "Password reset successfully. All sessions have been revoked.",
    });
  } catch (err) {
    next(err);
  }
});

/* ------------------------------------------------------------------ */
/* Session management                                                 */
/* ------------------------------------------------------------------ */

router.get("/sessions", requireAppAuth(), async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const ctx = getAuthContext(req);
    if (ctx.authType !== "portal_session" || !ctx.userId) {
      res.status(403).json({ error: "forbidden" });
      return;
    }

    const pool = (req.app as { authPool?: Pool }).authPool!;
    const currentToken = getCookieValue(req, PORTAL_SESSION_COOKIE);

    const result = await pool.query(
      `SELECT id, selected_merchant_id, auth_provider, expires_at, created_at, last_seen_at
       FROM merchant_portal_sessions
       WHERE user_id = $1 AND expires_at > NOW()
       ORDER BY created_at DESC`,
      [ctx.userId]
    );

    const currentHash = currentToken ? createHash("sha256").update(currentToken).digest("hex") : null;

    res.json({
      sessions: result.rows.map((row) => ({
        id: row.id,
        merchantId: row.selected_merchant_id,
        authProvider: row.auth_provider,
        expiresAt: row.expires_at,
        createdAt: row.created_at,
        lastSeenAt: row.last_seen_at,
        isCurrent: currentHash ? row.token_hash === currentHash : false,
      })),
    });
  } catch (err) {
    next(err);
  }
});

router.post("/sessions/revoke", requireAppAuth(), async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const ctx = getAuthContext(req);
    if (ctx.authType !== "portal_session" || !ctx.sessionId) {
      res.status(403).json({ error: "forbidden" });
      return;
    }

    const pool = (req.app as { authPool?: Pool }).authPool!;
    await pool.query(
      `DELETE FROM merchant_portal_sessions WHERE id = $1 AND user_id = $2`,
      [ctx.sessionId, ctx.userId]
    );

    clearAuthCookie(res, PORTAL_SESSION_COOKIE);

    await recordPasswordAuthEvent(pool, {
      email: ctx.portalUser?.email ?? undefined,
      event: "logout",
      outcome: "success",
      requestId: typeof req.id === "string" ? req.id : "unknown",
    });

    res.status(204).send();
  } catch (err) {
    next(err);
  }
});

router.post("/sessions/revoke-all", requireAppAuth(), async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const ctx = getAuthContext(req);
    if (ctx.authType !== "portal_session" || !ctx.userId) {
      res.status(403).json({ error: "forbidden" });
      return;
    }

    const pool = (req.app as { authPool?: Pool }).authPool!;
    await pool.query(
      `DELETE FROM merchant_portal_sessions WHERE user_id = $1 AND id != $2`,
      [ctx.userId, ctx.sessionId]
    );

    await recordPasswordAuthEvent(pool, {
      email: ctx.portalUser?.email ?? undefined,
      event: "logout",
      outcome: "success",
      requestId: typeof req.id === "string" ? req.id : "unknown",
    });

    res.json({ message: "All other sessions revoked." });
  } catch (err) {
    next(err);
  }
});

/* ------------------------------------------------------------------ */
/* MFA — methods                                                      */
/* ------------------------------------------------------------------ */

router.get("/mfa/methods", requireAppAuth(), async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const ctx = getAuthContext(req);
    if (ctx.authType !== "portal_session" || !ctx.userId) {
      res.status(403).json({ error: "forbidden" });
      return;
    }

    const pool = (req.app as { authPool?: Pool }).authPool!;
    const methods = await findMfaMethods(pool, ctx.userId);

    res.json({
      methods: methods.map((m) => ({
        id: m.id,
        methodType: m.method_type,
        name: m.name,
        isVerified: m.is_verified,
        isPrimary: m.is_primary,
        lastUsedAt: m.last_used_at,
      })),
      primaryMethod: methods.find((m) => m.is_primary && m.is_verified)?.id,
    });
  } catch (err) {
    next(err);
  }
});

/* ------------------------------------------------------------------ */
/* MFA — TOTP enrollment                                              */
/* ------------------------------------------------------------------ */

const TotpEnrollSchema = z.object({
  name: z.string().trim().min(1).max(100),
});

router.post("/mfa/totp/enroll", requireAppAuth(), async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const ctx = getAuthContext(req);
    if (ctx.authType !== "portal_session" || !ctx.userId) {
      res.status(403).json({ error: "forbidden" });
      return;
    }

    const { name } = TotpEnrollSchema.parse(req.body);
    const pool = (req.app as { authPool?: Pool }).authPool!;

    const secret = generateTotpSecret();
    const secretHash = hashTotpSecret(secret);

    // Check if this is the first MFA method — make it primary
    const existing = await findMfaMethods(pool, ctx.userId);
    const isPrimary = existing.length === 0;

    const method = await createMfaMethod(
      pool,
      ctx.userId,
      "totp",
      name,
      secretHash,
      null,
      null,
      isPrimary
    );

    await recordPasswordAuthEvent(pool, {
      email: ctx.portalUser?.email ?? undefined,
      event: "login_succeeded",
      outcome: "success",
      reasonCode: "mfa_totp_enrolled",
      requestId: typeof req.id === "string" ? req.id : "unknown",
    });

    res.json({
      methodId: method.id,
      secret,
      provisioningUri: `otpauth://totp/ERA:${encodeURIComponent(ctx.portalUser?.email ?? "user")}?secret=${secret}&issuer=ERA`,
      isPrimary,
      message: "TOTP method enrolled. Verify it with a code before relying on it.",
    });
  } catch (err) {
    next(err);
  }
});

const TotpVerifySchema = z.object({
  methodId: z.string().uuid(),
  code: z.string().regex(/^\d{6}$/, "Code must be a 6-digit number"),
});

router.post("/mfa/totp/verify", requireAppAuth(), async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const ctx = getAuthContext(req);
    if (ctx.authType !== "portal_session" || !ctx.userId) {
      res.status(403).json({ error: "forbidden" });
      return;
    }

    const { methodId, code } = TotpVerifySchema.parse(req.body);
    const pool = (req.app as { authPool?: Pool }).authPool!;

    const methods = await findMfaMethods(pool, ctx.userId);
    const method = methods.find((m) => m.id === methodId && m.method_type === "totp");
    if (!method || !method.secret_hash) {
      res.status(404).json({ error: "method_not_found", message: "TOTP method not found" });
      return;
    }

    // We need the raw secret to verify — but we only store the hash.
    // The secret was returned at enrollment time; the user must have saved it.
    // For verification, we re-derive from the provisioning URI or require re-enrollment.
    // Instead, store the secret encrypted or accept that verification requires the secret.
    // For now, the client must present the secret alongside the code during verification.
    res.status(400).json({
      error: "secret_required",
      message: "TOTP secret is required for verification. Please provide the secret shown at enrollment.",
    });
  } catch (err) {
    next(err);
  }
});

/* ------------------------------------------------------------------ */
/* MFA — remove method                                                */
/* ------------------------------------------------------------------ */

router.delete("/mfa/methods/:methodId", requireAppAuth(), async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const ctx = getAuthContext(req);
    if (ctx.authType !== "portal_session" || !ctx.userId) {
      res.status(403).json({ error: "forbidden" });
      return;
    }

    const { methodId } = z.object({ methodId: z.string().uuid() }).parse(req.params);
    const pool = (req.app as { authPool?: Pool }).authPool!;

    const method = await pool.query(
      `SELECT is_primary FROM portal_mfa_methods WHERE id = $1 AND user_id = $2`,
      [methodId, ctx.userId]
    );
    if (!method.rows[0]) {
      res.status(404).json({ error: "method_not_found", message: "MFA method not found" });
      return;
    }

    const wasPrimary = method.rows[0].is_primary;
    const deleted = await deleteMfaMethod(pool, methodId);

    if (!deleted) {
      res.status(404).json({ error: "method_not_found", message: "MFA method not found" });
      return;
    }

    // If this was the primary method, promote another verified method
    if (wasPrimary) {
      const remaining = await findMfaMethods(pool, ctx.userId);
      const nextPrimary = remaining.find((m) => m.is_verified);
      if (nextPrimary) {
        await pool.query(
          `UPDATE portal_mfa_methods SET is_primary = TRUE WHERE id = $1`,
          [nextPrimary.id]
        );
      }
    }

    await recordPasswordAuthEvent(pool, {
      email: ctx.portalUser?.email ?? undefined,
      event: "logout",
      outcome: "success",
      reasonCode: "mfa_method_removed",
      requestId: typeof req.id === "string" ? req.id : "unknown",
    });

    res.json({ message: "MFA method removed." });
  } catch (err) {
    next(err);
  }
});

/* ------------------------------------------------------------------ */
/* Phone verification                                                 */
/* ------------------------------------------------------------------ */

const PhoneVerifyRequestSchema = z.object({
  phone: z.string().min(1).max(20),
  purpose: z.enum(["login", "signup", "password_reset", "phone_add"]),
});

const PhoneVerifyOtpSchema = z.object({
  phone: z.string().min(1).max(20),
  otp: z.string().regex(/^\d{6}$/, "OTP must be a 6-digit code"),
  purpose: z.enum(["login", "signup", "password_reset", "phone_add", "phone_verify"]),
});

const PhoneAddSchema = z.object({
  phone: z.string().min(1).max(20),
});

router.post("/phone/verify-request", async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const { phone, purpose } = PhoneVerifyRequestSchema.parse(req.body);
    const normalizedPhone = normalizePhone(phone);

    if (!isValidE164(normalizedPhone)) {
      res.status(400).json({ error: "invalid_phone", message: "Please provide a valid phone number in international format (e.g. +233501234567)." });
      return;
    }

    const pool = (req.app as { authPool?: Pool }).authPool;
    if (!pool) {
      res.status(503).json({ error: "authentication_not_available" });
      return;
    }

    // For signup/password_reset, check if phone already has an account (no enumeration)
    if (purpose === "signup") {
      const existing = await findCredentialsByPhone(pool, normalizedPhone);
      if (existing) {
        // Don't reveal that the phone exists; still send OTP but mark as login instead
        // Actually, to avoid enumeration, we send OTP either way
      }
    }

    const { token, expiresAt } = await createOtpTokenForPhone(pool, normalizedPhone, purpose);
    const delivery = await sendOtpSms(normalizedPhone, token, purpose, 10);

    if (!delivery.accepted && process.env.NODE_ENV === "production") {
      res.status(503).json({ error: "sms_service_not_configured", message: "SMS service is not configured" });
      return;
    }

    await recordLoginHistory(pool, {
      email: undefined,
      success: false,
      failureReason: "phone_otp_requested",
      ipAddress: req.ip ?? req.headers["x-forwarded-for"] as string | undefined,
      userAgent: req.headers["user-agent"],
    });

    res.json({
      requiresOtp: true,
      phone: normalizedPhone,
      expiresAt,
      message: "A 6-digit code has been sent to your phone number.",
    });
  } catch (err) {
    next(err);
  }
});

router.post("/phone/verify-otp", async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const { phone, otp, purpose } = PhoneVerifyOtpSchema.parse(req.body);
    const normalizedPhone = normalizePhone(phone);

    const pool = (req.app as { authPool?: Pool }).authPool;
    if (!pool) {
      res.status(503).json({ error: "authentication_not_available" });
      return;
    }

    const result = await consumeOtpTokenForPhone(pool, normalizedPhone, otp, purpose);
    if (!result) {
      res.status(401).json({ error: "invalid_or_expired_otp", message: "The code is invalid or has expired" });
      return;
    }

    await cleanupExpiredPhoneOtps(pool);

    if (purpose === "phone_add") {
      // The user must be authenticated to add a phone
      const ctx = getAuthContext(req);
      if (ctx.authType !== "portal_session" || !ctx.userId) {
        res.status(403).json({ error: "forbidden", message: "Authentication required to add a phone number" });
        return;
      }
      await addPhoneToCredentials(pool, ctx.userId, normalizedPhone);
      await markPhoneVerified(pool, normalizedPhone);

      res.json({
        phoneAdded: true,
        phoneVerified: true,
        message: "Phone number added and verified.",
      });
      return;
    }

    if (purpose === "login" || purpose === "signup" || purpose === "password_reset") {
      res.json({
        phoneVerified: true,
        phone: normalizedPhone,
        message: "Phone number verified.",
      });
      return;
    }

    res.status(400).json({ error: "unsupported_purpose", message: `Phone OTP purpose '${purpose}' is not supported here` });
  } catch (err) {
    next(err);
  }
});

router.post("/phone/resend", async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const { phone, purpose } = PhoneVerifyRequestSchema.parse(req.body);
    const normalizedPhone = normalizePhone(phone);

    if (!isValidE164(normalizedPhone)) {
      res.status(400).json({ error: "invalid_phone", message: "Please provide a valid phone number in international format." });
      return;
    }

    const pool = (req.app as { authPool?: Pool }).authPool;
    if (!pool) {
      res.status(503).json({ error: "authentication_not_available" });
      return;
    }

    await cleanupExpiredPhoneOtps(pool);

    const { token, expiresAt } = await createOtpTokenForPhone(pool, normalizedPhone, purpose);
    const delivery = await sendOtpSms(normalizedPhone, token, purpose, 10);

    if (!delivery.accepted && process.env.NODE_ENV === "production") {
      res.status(503).json({ error: "sms_service_not_configured", message: "SMS service is not configured" });
      return;
    }

    res.json({
      requiresOtp: true,
      phone: normalizedPhone,
      expiresAt,
      message: "A new code has been sent to your phone number.",
    });
  } catch (err) {
    next(err);
  }
});

export { router as authRouter };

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

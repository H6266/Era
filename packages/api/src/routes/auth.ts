import { Router, type Request, type Response, type NextFunction } from "express";
import { Pool } from "pg";
import { z } from "zod";
import { createHash, randomUUID } from "node:crypto";
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type RegistrationResponseJSON,
  type WebAuthnCredential,
} from "@simplewebauthn/server";
import {
  hashPassword,
  verifyPassword,
  generateOtpCode,
  hashOtpToken,
  normalizeEmail,
  createOtpToken,
  consumeOtpToken,
  cleanupExpiredOtps,
  reserveAuthDelivery,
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
  createPortalMfaChallenge,
  createPortalSession,
  recordPasswordAuthEvent,
  emailHash,
  createRecoveryToken,
  consumeRecoveryToken,
  cleanupExpiredRecoveryTokens,
  generateTotpSecret,
  encryptTotpSecret,
  decryptTotpSecret,
  verifyTotpCode,
  generateRecoveryCodes,
  hashRecoveryCode,
  findMfaMethods,
  createMfaMethod,
  verifyMfaMethod,
  findPrimaryMfaMethod,
  createRecoveryCodes,
  consumeRecoveryCode,
  recordLoginHistory,
  hashPhone,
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
  recordPortalAuthEvent,
  portalAuthEmailHash,
  hashApiKey,
  authenticatePortalSession,
  requireAuth,
  getAuthContext,
  PORTAL_SESSION_COOKIE,
  PORTAL_SESSION_DURATION_SECONDS,
  PORTAL_MFA_CHALLENGE_COOKIE,
  PORTAL_ONBOARDING_SESSION_COOKIE,
  authenticatePortalOnboardingSession,
  createPortalOnboardingSession,
  clearAuthCookie,
  setAuthCookie,
  type OidcProvider,
  validPortalCsrf,
} from "../lib/auth.js";
import { getRegistrationPolicySettings } from "../lib/registration-policy.js";

const router = Router();

const PASSWORD_MIN_LENGTH = 8;

const RegisterSchema = z.object({
  fullName: z.string().trim().min(1).max(200),
  email: z.string().trim().email().max(320),
  countryCode: z.string().trim().toUpperCase().regex(/^[A-Z]{2}$/),
  password: z.string().min(PASSWORD_MIN_LENGTH, `Password must be at least ${PASSWORD_MIN_LENGTH} characters`).max(128),
  acceptedTerms: z.boolean(),
  acceptedPrivacy: z.boolean(),
  testSignupAcknowledged: z.literal(true).optional(),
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

function requirePhoneAddSession(req: Request, res: Response, next: NextFunction): void {
  if (req.body?.purpose !== "phone_add") {
    next();
    return;
  }
  void requireAppAuth()(req, res, next);
}

function requireRecentSession(
  ctx: ReturnType<typeof getAuthContext>,
  res: Response
): boolean {
  const sessionCreatedAt = ctx.sessionCreatedAt
    ? new Date(ctx.sessionCreatedAt).getTime()
    : Number.NaN;
  const age = Date.now() - sessionCreatedAt;
  if (
    !Number.isFinite(sessionCreatedAt) ||
    age < 0 ||
    age > 5 * 60 * 1000
  ) {
    res.status(403).json({
      error: "step_up_verification_required",
      message: "Sign in again before changing authentication methods.",
    });
    return false;
  }
  return true;
}

async function reserveAuthDeliveryAttempt(
  req: Request,
  res: Response,
  pool: Pool,
  identity: string,
  purpose: string,
  options?: { cooldownSeconds?: number; maxRequests?: number }
): Promise<boolean> {
  const reservation = await reserveAuthDelivery(pool, {
    identity,
    ipAddress: req.ip || "unknown",
    purpose,
    ...options,
  });
  if (reservation.allowed) return true;
  if (reservation.retryAfterSeconds > 0) {
    res.setHeader("Retry-After", String(reservation.retryAfterSeconds));
  }
  res.status(429).json({
    error: "auth_delivery_rate_limited",
    message: "Too many verification requests. Please wait before trying again.",
  });
  return false;
}

router.post("/register", async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const {
      fullName,
      email,
      countryCode,
      password,
      acceptedTerms,
      acceptedPrivacy,
      testSignupAcknowledged,
    } = RegisterSchema.parse(req.body);
    const normalizedEmail = normalizeEmail(email);
    const policySettings = getRegistrationPolicySettings();
    if (policySettings.mode === "unavailable") {
      res.status(503).json({
        error: "registration_policy_not_configured",
        message: "Registration is unavailable until the Terms of Service and Privacy Policy are configured.",
      });
      return;
    }

    if (
      (policySettings.mode === "configured" && (!acceptedTerms || !acceptedPrivacy)) ||
      (policySettings.mode === "test" &&
        (!testSignupAcknowledged || acceptedTerms || acceptedPrivacy))
    ) {
      res.status(400).json({
        error: policySettings.mode === "test"
          ? "test_signup_consent_must_be_unset"
          : "policy_consent_required",
        message: policySettings.mode === "test"
          ? "Test signup cannot record legal policy consent."
          : "You must accept the Terms of Service and Privacy Policy.",
      });
      return;
    }

    const pool = (req.app as { authPool?: Pool }).authPool;
    if (!pool) {
      res.status(503).json({ error: "authentication_not_available" });
      return;
    }

    const existing = await findCredentialsByEmail(pool, normalizedEmail);
    if (existing?.emailVerified) {
      res.status(409).json({ error: "email_already_registered", message: "An account with this email already exists" });
      return;
    }

    if (!(await reserveAuthDeliveryAttempt(req, res, pool, normalizedEmail, "email_signup"))) return;

    if (!existing) {
      const { hash: passwordHash, salt: passwordSalt } = await hashPassword(password);
      await createCredentials(pool, normalizedEmail, passwordHash, passwordSalt, {
        displayName: fullName,
        countryCode,
        termsPolicyVersion: policySettings.termsPolicyVersion,
        privacyPolicyVersion: policySettings.privacyPolicyVersion,
      });
    }

    const { expiresAt, delivery } = await deliverOtpByEmail(pool, normalizedEmail, "signup");

    if (!delivery.accepted) {
      res.status(503).json({
        error: delivery.error ?? "email_delivery_failed",
        message: "Your account details are saved, but we could not send the verification email. Try again after email delivery is configured.",
      });
      return;
    }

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

    if (!(await reserveAuthDeliveryAttempt(req, res, pool, normalizedEmail, "email_login"))) return;
    const { expiresAt, delivery } = await deliverOtpByEmail(pool, normalizedEmail, "login");

    if (!delivery.accepted) {
      res.status(503).json({
        error: delivery.error ?? "email_delivery_failed",
        message: "We could not send a sign-in code. Please try again after email delivery is available.",
      });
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

    if (!(await reserveAuthDeliveryAttempt(
      req,
      res,
      pool,
      normalizedEmail,
      `otp_verify_${purpose}`,
      { cooldownSeconds: 0, maxRequests: 15 }
    ))) return;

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
      let onboardingRequired = false;
      let selectedMerchantId: string | undefined;

      if (memberships.length > 0) {
        selectedMerchantId = memberships[0].merchantId;
        await createPasswordPortalSession(pool, user.id, selectedMerchantId, res, {
          ipAddress: req.ip,
          userAgent: req.get("user-agent"),
        });
        await pool.query(`DELETE FROM portal_onboarding_sessions WHERE user_id = $1`, [user.id]);
        clearAuthCookie(res, PORTAL_ONBOARDING_SESSION_COOKIE);
      } else {
        await createPortalOnboardingSession(pool, user.id, res);
        onboardingRequired = true;
      }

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
        sessionCreated: true,
        onboardingRequired,
        selectedMerchantId,
        message: onboardingRequired
          ? "Email verified. Continue to business onboarding."
          : "Email verified. Your merchant session is ready.",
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
      const mfaMethods = await findMfaMethods(pool, user.id);
      const selectedMerchantId = memberships[0]?.merchantId ?? null;
      if (mfaMethods.some((method) =>
        method.is_verified && (
          (method.method_type === "totp" && method.secret_ciphertext !== null) ||
          (method.method_type === "webauthn" && method.credential_id !== null && method.public_key !== null)
        )
      )) {
        const challengeToken = await createPortalMfaChallenge(
          pool,
          user.id,
          selectedMerchantId,
          "password"
        );
        setAuthCookie(res, PORTAL_MFA_CHALLENGE_COOKIE, challengeToken, 5 * 60);
        res.json({
          requiresMfa: true,
          sessionCreated: false,
          email: normalizedEmail,
          message: "Verify your authenticator or use a recovery code to finish signing in.",
        });
        return;
      }

      if (memberships.length === 0) {
        await createPortalOnboardingSession(pool, user.id, res);
        await recordPasswordAuthEvent(pool, {
          email: normalizedEmail,
          event: "login_succeeded",
          outcome: "success",
          reasonCode: "onboarding_session_created",
          requestId: typeof req.id === "string" ? req.id : "unknown",
        });
        res.json({
          sessionCreated: true,
          onboardingRequired: true,
          user: { id: user.id, email: user.email, displayName: user.displayName },
          memberships,
          message: "Signed in. Continue to business onboarding.",
        });
        return;
      }

      const selectedMerchant = memberships[0];
      const sessionToken = await createPasswordPortalSession(
        pool,
        user.id,
        selectedMerchant.merchantId,
        res,
        { ipAddress: req.ip, userAgent: req.get("user-agent") }
      );
      await pool.query(`DELETE FROM portal_onboarding_sessions WHERE user_id = $1`, [user.id]);
      clearAuthCookie(res, PORTAL_ONBOARDING_SESSION_COOKIE);

      await recordPasswordAuthEvent(pool, {
        email: normalizedEmail,
        event: "login_succeeded",
        outcome: "success",
        requestId: typeof req.id === "string" ? req.id : "unknown",
      });

      res.json({
        user: { id: user.id, email: user.email, displayName: user.displayName },
        memberships,
        selectedMerchantId: selectedMerchant.merchantId,
        onboardingRequired: false,
        sessionCreated: true,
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

    if (!(await reserveAuthDeliveryAttempt(req, res, pool, normalizedEmail, `email_${purpose}`))) return;
    const { expiresAt, delivery } = await deliverOtpByEmail(pool, normalizedEmail, purpose);

    if (!delivery.accepted) {
      res.status(503).json({
        error: delivery.error ?? "email_delivery_failed",
        message: "We could not send a verification code. Please try again after email delivery is available.",
      });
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
  password: z.string().min(PASSWORD_MIN_LENGTH, `Password must be at least ${PASSWORD_MIN_LENGTH} characters`).max(128),
});

const OnboardingBusinessSchema = z.object({
  legalName: z.string().trim().min(1).max(200),
  tradingName: z.string().trim().max(200).nullish(),
  country: z.string().trim().toUpperCase().regex(/^[A-Z]{2}$/),
  businessType: z.enum(["registered_company", "sole_proprietor", "freelancer", "partnership", "other"]),
  industry: z.string().trim().max(100).nullish(),
}).strict();

async function getOnboardingContext(req: Request, res: Response) {
  const pool = (req.app as { authPool?: Pool }).authPool;
  if (!pool) {
    res.status(503).json({ error: "authentication_not_available" });
    return null;
  }
  const context = await authenticatePortalOnboardingSession(req, pool);
  const settings = getPortalSettings();
  if (!context || !settings) {
    clearAuthCookie(res, PORTAL_ONBOARDING_SESSION_COOKIE);
    res.status(401).json({ error: "onboarding_session_required" });
    return null;
  }
  if (
    req.method !== "GET" &&
    !validPortalCsrf(req, context.sessionToken, settings)
  ) {
    res.status(403).json({ error: "csrf_validation_failed" });
    return null;
  }
  return { pool, context };
}

router.get("/onboarding/business", async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const onboarding = await getOnboardingContext(req, res);
    if (!onboarding) return;
    const result = await onboarding.pool.query(
      `SELECT bp.legal_name, bp.trading_name, bp.country, bp.business_type, bp.industry,
              ka.status AS kyb_status, ka.created_at
       FROM kyb_applications ka
       JOIN business_profiles bp ON bp.merchant_id = ka.merchant_id
       WHERE ka.user_id = $1
       ORDER BY ka.created_at DESC
       LIMIT 1`,
      [onboarding.context.userId]
    );
    res.setHeader("Cache-Control", "no-store");
    res.json({
      business: result.rows[0] ? {
        legalName: result.rows[0].legal_name,
        tradingName: result.rows[0].trading_name,
        country: result.rows[0].country,
        businessType: result.rows[0].business_type,
        industry: result.rows[0].industry,
        kybStatus: result.rows[0].kyb_status,
        createdAt: result.rows[0].created_at,
      } : null,
    });
  } catch (err) {
    next(err);
  }
});

router.post("/onboarding/business", async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const onboarding = await getOnboardingContext(req, res);
    if (!onboarding) return;
    const data = OnboardingBusinessSchema.parse(req.body);
    const client = await onboarding.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(`SELECT id FROM portal_users WHERE id = $1 FOR UPDATE`, [onboarding.context.userId]);
      const existing = await client.query(
        `SELECT id FROM kyb_applications WHERE user_id = $1 LIMIT 1`,
        [onboarding.context.userId]
      );
      if (existing.rows[0]) {
        await client.query("ROLLBACK");
        res.status(409).json({
          error: "onboarding_business_already_registered",
          message: "Business onboarding has already been started for this account.",
        });
        return;
      }

      const businessId = `onboarding_${randomUUID()}`;
      const applicationId = randomUUID();
      await client.query(
        `INSERT INTO merchants (id, name, status)
         VALUES ($1, $2, 'suspended')`,
        [businessId, data.tradingName || data.legalName]
      );
      await client.query(
        `INSERT INTO business_profiles
           (id, merchant_id, legal_name, trading_name, country, business_type, industry)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [
          randomUUID(),
          businessId,
          data.legalName,
          data.tradingName || null,
          data.country,
          data.businessType,
          data.industry || null,
        ]
      );
      await client.query(
        `INSERT INTO kyb_applications (id, merchant_id, user_id, status)
         VALUES ($1, $2, $3, 'IN_PROGRESS')`,
        [applicationId, businessId, onboarding.context.userId]
      );
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }

    res.status(201).json({
      business: {
        legalName: data.legalName,
        tradingName: data.tradingName ?? null,
        country: data.country,
        businessType: data.businessType,
        industry: data.industry ?? null,
        kybStatus: "IN_PROGRESS",
      },
      access: "onboarding_only",
      message: "Business details saved. The business remains inactive while verification is completed.",
    });
  } catch (err) {
    next(err);
  }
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
    if (!(await reserveAuthDeliveryAttempt(req, res, pool, normalizedEmail, "password_reset"))) return;
    const credentials = await findCredentialsByEmail(pool, normalizedEmail);
    const portalUser = credentials
      ? await pool.query<{ id: string }>(
          "SELECT id FROM portal_users WHERE email = $1",
          [normalizedEmail]
        )
      : null;
    if (portalUser?.rows[0]) {
      const { delivery } = await deliverRecoveryByEmail(pool, portalUser.rows[0].id, normalizedEmail);
      if (!delivery.accepted) {
        console.warn("Password recovery email delivery failed", {
          requestId: typeof req.id === "string" ? req.id : "unknown",
          reason: delivery.error ?? "email_delivery_failed",
        });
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
      message: "Request received. If your account is eligible, recovery instructions may be sent. This confirmation does not guarantee delivery.",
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
       WHERE email = $3`,
      [passwordHash, passwordSalt, recovery.email]
    );

    // Revoke all existing sessions for this user
    await pool.query(
      `DELETE FROM merchant_portal_sessions WHERE user_id = $1`,
      [recovery.userId]
    );
    await pool.query(
      `DELETE FROM portal_onboarding_sessions WHERE user_id = $1`,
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
      `SELECT id, token_hash, selected_merchant_id, auth_provider, expires_at, created_at, last_seen_at,
              host(ip_address) AS ip_address, user_agent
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
        ipAddress: row.ip_address,
        userAgent: row.user_agent,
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

router.post("/sessions/:sessionId/revoke", requireAppAuth(), async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const ctx = getAuthContext(req);
    if (ctx.authType !== "portal_session" || !ctx.userId || !ctx.sessionId) {
      res.status(403).json({ error: "forbidden" });
      return;
    }
    const { sessionId } = z.object({ sessionId: z.string().uuid() }).parse(req.params);
    const pool = (req.app as { authPool?: Pool }).authPool!;
    const deleted = await pool.query(
      `DELETE FROM merchant_portal_sessions
       WHERE id = $1 AND user_id = $2
       RETURNING id`,
      [sessionId, ctx.userId]
    );
    if (!deleted.rows[0]) {
      res.status(404).json({ error: "session_not_found" });
      return;
    }
    if (sessionId === ctx.sessionId) {
      clearAuthCookie(res, PORTAL_SESSION_COOKIE);
    }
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
    if (!requireRecentSession(ctx, res)) return;

    const { name } = TotpEnrollSchema.parse(req.body);
    const pool = (req.app as { authPool?: Pool }).authPool!;

    if (!process.env.ERA_MFA_ENCRYPTION_KEY?.trim()) {
      res.status(503).json({
        error: "mfa_encryption_not_configured",
        message: "TOTP enrollment is unavailable until ERA configures its MFA encryption key.",
      });
      return;
    }
    const secret = generateTotpSecret();
    const secretCiphertext = encryptTotpSecret(secret);

    // Check if this is the first MFA method — make it primary
    const existing = await findMfaMethods(pool, ctx.userId);
    const isPrimary = existing.length === 0;

    const method = await createMfaMethod(
      pool,
      ctx.userId,
      "totp",
      name,
      secretCiphertext,
      null,
      null,
      isPrimary
    );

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
    if (!requireRecentSession(ctx, res)) return;

    const { methodId, code } = TotpVerifySchema.parse(req.body);
    const pool = (req.app as { authPool?: Pool }).authPool!;

    const methods = await findMfaMethods(pool, ctx.userId);
    const method = methods.find((m) => m.id === methodId && m.method_type === "totp");
    if (!method || !method.secret_ciphertext) {
      res.status(404).json({ error: "method_not_found", message: "TOTP method not found" });
      return;
    }

    const secret = decryptTotpSecret(method.secret_ciphertext);
    if (!verifyTotpCode(secret, code)) {
      res.status(401).json({ error: "invalid_totp_code", message: "The authenticator code is invalid." });
      return;
    }

    await verifyMfaMethod(pool, methodId);
    const portalSettings = getPortalSettings();
    if (!portalSettings) throw new Error("Portal settings are unavailable");
    await recordPortalAuthEvent(pool, portalSettings, {
      userId: ctx.userId,
      email: ctx.portalUser?.email,
      provider: ctx.authProvider ?? "password",
      event: "mfa_enrolled",
      outcome: "success",
      reasonCode: "totp",
      requestId: typeof req.id === "string" ? req.id : "unknown",
    });
    res.json({
      methodId,
      verified: true,
      message: "TOTP method verified successfully.",
    });
  } catch (err) {
    next(err);
  }
});

const RecoveryCodesSchema = z.object({
  code: z.string().regex(/^\d{6}$/),
}).strict();

router.post("/mfa/recovery-codes", requireAppAuth(), async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const ctx = getAuthContext(req);
    if (ctx.authType !== "portal_session" || !ctx.userId) {
      res.status(403).json({ error: "forbidden" });
      return;
    }
    if (!requireRecentSession(ctx, res)) return;
    const { code } = RecoveryCodesSchema.parse(req.body);
    const pool = (req.app as { authPool?: Pool }).authPool!;
    if (!(await reserveAuthDeliveryAttempt(
      req,
      res,
      pool,
      ctx.userId,
      "mfa_recovery_codes",
      { cooldownSeconds: 0, maxRequests: 5 }
    ))) return;
    const methods = await findMfaMethods(pool, ctx.userId);
    const verified = methods.some((method) =>
      method.is_verified &&
      method.method_type === "totp" &&
      method.secret_ciphertext !== null &&
      verifyTotpCode(decryptTotpSecret(method.secret_ciphertext), code)
    );
    if (!verified) {
      res.status(401).json({ error: "invalid_totp_code" });
      return;
    }
    const recoveryCodes = generateRecoveryCodes();
    await createRecoveryCodes(pool, ctx.userId, recoveryCodes);
    const portalSettings = getPortalSettings();
    if (!portalSettings) throw new Error("Portal settings are unavailable");
    await recordPortalAuthEvent(pool, portalSettings, {
      userId: ctx.userId,
      email: ctx.portalUser?.email,
      provider: ctx.authProvider ?? "password",
      event: "recovery_codes_generated",
      outcome: "success",
      requestId: typeof req.id === "string" ? req.id : "unknown",
    });
    res.setHeader("Cache-Control", "no-store");
    res.json({
      codes: recoveryCodes,
      message: "Save these recovery codes now. They will not be shown again.",
    });
  } catch (err) {
    next(err);
  }
});

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isRegistrationResponse(value: unknown): value is RegistrationResponseJSON {
  if (!isRecord(value) || !isRecord(value.response)) return false;
  return typeof value.id === "string" &&
    typeof value.rawId === "string" &&
    value.type === "public-key" &&
    isRecord(value.clientExtensionResults) &&
    typeof value.response.clientDataJSON === "string" &&
    typeof value.response.attestationObject === "string";
}

function isAuthenticationResponse(value: unknown): value is AuthenticationResponseJSON {
  if (!isRecord(value) || !isRecord(value.response)) return false;
  return typeof value.id === "string" &&
    typeof value.rawId === "string" &&
    value.type === "public-key" &&
    isRecord(value.clientExtensionResults) &&
    typeof value.response.clientDataJSON === "string" &&
    typeof value.response.authenticatorData === "string" &&
    typeof value.response.signature === "string";
}

const WebAuthnRegistrationSchema = z.object({
  name: z.string().trim().min(1).max(100),
  response: z.custom<RegistrationResponseJSON>(isRegistrationResponse),
}).strict();

router.post("/mfa/webauthn/registration/options", requireAppAuth(), async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const ctx = getAuthContext(req);
    if (ctx.authType !== "portal_session" || !ctx.userId || !ctx.sessionId || !ctx.portalUser) {
      res.status(403).json({ error: "forbidden" });
      return;
    }
    if (!requireRecentSession(ctx, res)) return;
    const pool = (req.app as { authPool?: Pool }).authPool!;
    const settings = getPortalSettings();
    if (!settings) {
      res.status(503).json({ error: "authentication_not_available" });
      return;
    }
    const existing = await pool.query(
      `SELECT credential_id, credential_transports
       FROM portal_mfa_methods
       WHERE user_id = $1 AND method_type = 'webauthn'`,
      [ctx.userId]
    );
    const options = await generateRegistrationOptions({
      rpName: "ERA",
      rpID: new URL(settings.portalOrigin).hostname,
      userID: Buffer.from(ctx.userId.replaceAll("-", ""), "hex"),
      userName: ctx.portalUser.email,
      userDisplayName: ctx.portalUser.displayName,
      attestationType: "none",
      authenticatorSelection: {
        residentKey: "required",
        userVerification: "required",
      },
      excludeCredentials: existing.rows
        .filter((row) => typeof row.credential_id === "string")
        .map((row) => ({
          id: row.credential_id as string,
          transports: Array.isArray(row.credential_transports) ? row.credential_transports : undefined,
        })),
    });
    await pool.query(
      `DELETE FROM portal_webauthn_registration_challenges
       WHERE expires_at <= NOW() OR (user_id = $1 AND session_id = $2)`,
      [ctx.userId, ctx.sessionId]
    );
    await pool.query(
      `INSERT INTO portal_webauthn_registration_challenges
         (id, user_id, session_id, challenge, expires_at)
       VALUES ($1, $2, $3, $4, NOW() + INTERVAL '5 minutes')`,
      [randomUUID(), ctx.userId, ctx.sessionId, options.challenge]
    );
    res.setHeader("Cache-Control", "no-store");
    res.json(options);
  } catch (err) {
    next(err);
  }
});

router.post("/mfa/webauthn/registration/verify", requireAppAuth(), async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const ctx = getAuthContext(req);
    if (ctx.authType !== "portal_session" || !ctx.userId || !ctx.sessionId) {
      res.status(403).json({ error: "forbidden" });
      return;
    }
    if (!requireRecentSession(ctx, res)) return;
    const { name, response } = WebAuthnRegistrationSchema.parse(req.body);
    const pool = (req.app as { authPool?: Pool }).authPool!;
    const settings = getPortalSettings();
    if (!settings) {
      res.status(503).json({ error: "authentication_not_available" });
      return;
    }
    const client = await pool.connect();
    let methodId: string | undefined;
    let isPrimary = false;
    try {
      await client.query("BEGIN");
      const challengeResult = await client.query(
        `SELECT id, challenge FROM portal_webauthn_registration_challenges
         WHERE user_id = $1 AND session_id = $2 AND expires_at > NOW()
         ORDER BY created_at DESC LIMIT 1 FOR UPDATE`,
        [ctx.userId, ctx.sessionId]
      );
      const registrationChallenge = challengeResult.rows[0];
      if (!registrationChallenge) {
        await client.query("ROLLBACK");
        res.status(401).json({ error: "webauthn_registration_expired" });
        return;
      }

      let verification;
      try {
        verification = await verifyRegistrationResponse({
          response,
          expectedChallenge: registrationChallenge.challenge,
          expectedOrigin: settings.portalOrigin,
          expectedRPID: new URL(settings.portalOrigin).hostname,
          requireUserVerification: true,
        });
      } catch {
        await client.query(`DELETE FROM portal_webauthn_registration_challenges WHERE id = $1`, [registrationChallenge.id]);
        await client.query("COMMIT");
        res.status(401).json({ error: "webauthn_registration_invalid" });
        return;
      }
      if (!verification.verified) {
        await client.query(`DELETE FROM portal_webauthn_registration_challenges WHERE id = $1`, [registrationChallenge.id]);
        await client.query("COMMIT");
        res.status(401).json({ error: "webauthn_registration_invalid" });
        return;
      }

      const credential = verification.registrationInfo.credential;
      const duplicate = await client.query(
        `SELECT 1 FROM portal_mfa_methods WHERE credential_id = $1`,
        [credential.id]
      );
      if (duplicate.rows[0]) {
        await client.query(`DELETE FROM portal_webauthn_registration_challenges WHERE id = $1`, [registrationChallenge.id]);
        await client.query("COMMIT");
        res.status(409).json({ error: "webauthn_credential_already_registered" });
        return;
      }
      const existingPrimary = await client.query(
        `SELECT 1 FROM portal_mfa_methods
         WHERE user_id = $1 AND is_verified = TRUE AND is_primary = TRUE`,
        [ctx.userId]
      );
      isPrimary = !existingPrimary.rows[0];
      if (isPrimary) {
        await client.query(
          `UPDATE portal_mfa_methods SET is_primary = FALSE WHERE user_id = $1`,
          [ctx.userId]
        );
      }
      methodId = randomUUID();
      await client.query(
        `INSERT INTO portal_mfa_methods
           (id, user_id, method_type, name, credential_id, public_key,
            credential_counter, credential_transports, credential_device_type,
            credential_backed_up, is_verified, is_primary)
         VALUES ($1, $2, 'webauthn', $3, $4, $5, $6, $7::jsonb, $8, $9, TRUE, $10)`,
        [
          methodId,
          ctx.userId,
          name,
          credential.id,
          Buffer.from(credential.publicKey).toString("base64url"),
          credential.counter,
          JSON.stringify(credential.transports ?? response.response.transports ?? []),
          verification.registrationInfo.credentialDeviceType,
          verification.registrationInfo.credentialBackedUp,
          isPrimary,
        ]
      );
      await client.query(
        `DELETE FROM portal_webauthn_registration_challenges WHERE id = $1`,
        [registrationChallenge.id]
      );
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
    const portalSettings = getPortalSettings();
    if (!portalSettings || !methodId) throw new Error("Passkey registration did not complete");
    await recordPortalAuthEvent(pool, portalSettings, {
      userId: ctx.userId,
      email: ctx.portalUser?.email,
      provider: ctx.authProvider ?? "password",
      event: "mfa_enrolled",
      outcome: "success",
      reasonCode: "webauthn",
      requestId: typeof req.id === "string" ? req.id : "unknown",
    });
    res.json({ methodId, isPrimary, verified: true, message: "Passkey registered successfully." });
  } catch (err) {
    next(err);
  }
});

const MfaLoginChallengeSchema = z.object({
  code: z.string().trim().regex(/^(?:\d{6}|[A-Fa-f0-9]{4}-[A-Fa-f0-9]{4})$/),
}).strict();

const WebAuthnLoginResponseSchema = z.object({
  response: z.custom<AuthenticationResponseJSON>(isAuthenticationResponse),
}).strict();

router.post("/mfa/webauthn/login/options", async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  const settings = getPortalSettings();
  if (!settings || req.headers.origin !== settings.portalOrigin) {
    res.status(settings ? 403 : 503).json({ error: settings ? "origin_validation_failed" : "authentication_not_available" });
    return;
  }
  const token = getCookieValue(req, PORTAL_MFA_CHALLENGE_COOKIE);
  const pool = (req.app as { authPool?: Pool }).authPool;
  if (!pool || !token || !/^[A-Za-z0-9_-]{40,}$/.test(token)) {
    res.status(401).json({ error: "mfa_challenge_expired" });
    return;
  }
  try {
    if (!(await reserveAuthDeliveryAttempt(
      req,
      res,
      pool,
      token,
      "mfa_webauthn_options",
      { cooldownSeconds: 0, maxRequests: 10 }
    ))) return;
    const challenge = await pool.query(
      `SELECT user_id FROM portal_mfa_challenges
       WHERE token_hash = $1 AND expires_at > NOW() AND attempts < 5`,
      [hashOtpToken(token)]
    );
    if (!challenge.rows[0]) {
      clearAuthCookie(res, PORTAL_MFA_CHALLENGE_COOKIE);
      res.status(401).json({ error: "mfa_challenge_expired" });
      return;
    }
    const credentials = await pool.query(
      `SELECT credential_id, credential_transports
       FROM portal_mfa_methods
       WHERE user_id = $1 AND method_type = 'webauthn' AND is_verified = TRUE`,
      [challenge.rows[0].user_id]
    );
    if (credentials.rows.length === 0) {
      res.status(404).json({ error: "webauthn_method_not_found" });
      return;
    }
    const options = await generateAuthenticationOptions({
      rpID: new URL(settings.portalOrigin).hostname,
      allowCredentials: credentials.rows.map((row) => ({
        id: row.credential_id,
        transports: Array.isArray(row.credential_transports) ? row.credential_transports : undefined,
      })),
      userVerification: "required",
    });
    await pool.query(
      `UPDATE portal_mfa_challenges SET webauthn_challenge = $2
       WHERE token_hash = $1 AND expires_at > NOW()`,
      [hashOtpToken(token), options.challenge]
    );
    res.setHeader("Cache-Control", "no-store");
    res.json(options);
  } catch (err) {
    next(err);
  }
});

router.post("/mfa/webauthn/login/verify", async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  const settings = getPortalSettings();
  if (!settings || req.headers.origin !== settings.portalOrigin) {
    res.status(settings ? 403 : 503).json({ error: settings ? "origin_validation_failed" : "authentication_not_available" });
    return;
  }
  const token = getCookieValue(req, PORTAL_MFA_CHALLENGE_COOKIE);
  const pool = (req.app as { authPool?: Pool }).authPool;
  if (!pool || !token || !/^[A-Za-z0-9_-]{40,}$/.test(token)) {
    res.status(401).json({ error: "mfa_challenge_expired" });
    return;
  }
  try {
    const { response } = WebAuthnLoginResponseSchema.parse(req.body);
    if (!(await reserveAuthDeliveryAttempt(
      req,
      res,
      pool,
      token,
      "mfa_webauthn_verify",
      { cooldownSeconds: 0, maxRequests: 10 }
    ))) return;
    const client = await pool.connect();
    let userId: string | undefined;
    let email: string | undefined;
    let authProvider: OidcProvider | undefined;
    let selectedMerchantId: string | null = null;
    let verified = false;
    try {
      await client.query("BEGIN");
      const challengeResult = await client.query(
        `SELECT c.id, c.user_id, c.selected_merchant_id, c.auth_provider, c.attempts,
                c.webauthn_challenge, u.email
         FROM portal_mfa_challenges c
         JOIN portal_users u ON u.id = c.user_id AND u.status = 'active'
         WHERE c.token_hash = $1 AND c.expires_at > NOW() AND c.attempts < 5
         FOR UPDATE OF c`,
        [hashOtpToken(token)]
      );
      const challenge = challengeResult.rows[0];
      if (!challenge?.webauthn_challenge) {
        await client.query("ROLLBACK");
        clearAuthCookie(res, PORTAL_MFA_CHALLENGE_COOKIE);
        res.status(401).json({ error: "webauthn_challenge_expired" });
        return;
      }
      const methodResult = await client.query(
        `SELECT id, credential_id, public_key, credential_counter, credential_transports
         FROM portal_mfa_methods
         WHERE user_id = $1 AND method_type = 'webauthn' AND is_verified = TRUE
           AND credential_id = $2`,
        [challenge.user_id, response.id]
      );
      const method = methodResult.rows[0];
      if (method) {
        const credential: WebAuthnCredential = {
          id: method.credential_id,
          publicKey: Buffer.from(method.public_key, "base64url"),
          counter: Number(method.credential_counter),
          transports: Array.isArray(method.credential_transports)
            ? method.credential_transports
            : [],
        };
        try {
          const result = await verifyAuthenticationResponse({
            response,
            expectedChallenge: challenge.webauthn_challenge,
            expectedOrigin: settings.portalOrigin,
            expectedRPID: new URL(settings.portalOrigin).hostname,
            credential,
            requireUserVerification: true,
          });
          verified = result.verified;
          if (verified) {
            await client.query(
              `UPDATE portal_mfa_methods
               SET credential_counter = $2, credential_device_type = $3,
                   credential_backed_up = $4, last_used_at = NOW(), updated_at = NOW()
               WHERE id = $1`,
              [
                method.id,
                result.authenticationInfo.newCounter,
                result.authenticationInfo.credentialDeviceType,
                result.authenticationInfo.credentialBackedUp,
              ]
            );
          }
        } catch {
          verified = false;
        }
      }
      if (!verified) {
        const attempts = Number(challenge.attempts) + 1;
        if (attempts >= 5) {
          await client.query(`DELETE FROM portal_mfa_challenges WHERE id = $1`, [challenge.id]);
        } else {
          await client.query(
            `UPDATE portal_mfa_challenges
             SET attempts = $2, webauthn_challenge = NULL WHERE id = $1`,
            [challenge.id, attempts]
          );
        }
        await recordLoginHistory(pool, {
          userId: challenge.user_id,
          email: challenge.email,
          success: false,
          failureReason: "invalid_webauthn_assertion",
          mfaRequired: true,
        });
        await client.query("COMMIT");
        if (attempts >= 5) clearAuthCookie(res, PORTAL_MFA_CHALLENGE_COOKIE);
        res.status(401).json({
          error: attempts >= 5 ? "mfa_challenge_exhausted" : "webauthn_assertion_invalid",
        });
        return;
      }
      userId = challenge.user_id;
      email = challenge.email;
      authProvider = z.enum(["google", "apple", "microsoft", "custom", "password"])
        .parse(challenge.auth_provider);
      selectedMerchantId = challenge.selected_merchant_id;
      if (selectedMerchantId) {
        const membership = await client.query(
          `SELECT 1 FROM merchant_portal_memberships mp
           JOIN merchants m ON m.id = mp.merchant_id AND m.status = 'active'
           WHERE mp.user_id = $1 AND mp.merchant_id = $2 AND mp.status = 'active'`,
          [userId, selectedMerchantId]
        );
        if (!membership.rows[0]) {
          await client.query(`DELETE FROM portal_mfa_challenges WHERE id = $1`, [challenge.id]);
          await client.query("COMMIT");
          clearAuthCookie(res, PORTAL_MFA_CHALLENGE_COOKIE);
          res.status(401).json({ error: "membership_revoked" });
          return;
        }
      }
      await client.query(`DELETE FROM portal_mfa_challenges WHERE id = $1`, [challenge.id]);
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
    if (!userId || !email || !authProvider) {
      throw new Error("Passkey challenge completed without a resolved account");
    }
    clearAuthCookie(res, PORTAL_MFA_CHALLENGE_COOKIE);
    if (selectedMerchantId) {
      await createPortalSession(pool, userId, selectedMerchantId, authProvider, res, {
        ipAddress: req.ip,
        userAgent: req.get("user-agent"),
      });
    } else {
      await createPortalOnboardingSession(pool, userId, res);
    }
    await recordPortalAuthEvent(pool, settings, {
      userId,
      email,
      provider: authProvider,
      event: "login_succeeded",
      outcome: "success",
      reasonCode: "mfa_webauthn_verified",
      requestId: typeof req.id === "string" ? req.id : "unknown",
    });
    await recordLoginHistory(pool, {
      userId,
      email,
      ipAddress: req.ip,
      userAgent: req.get("user-agent"),
      success: true,
      mfaRequired: true,
      mfaCompleted: true,
    });
    res.json({
      sessionCreated: true,
      onboardingRequired: !selectedMerchantId,
      selectedMerchantId,
      message: "Passkey verification completed.",
    });
  } catch (err) {
    next(err);
  }
});

router.post("/mfa/login-challenge", async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  const settings = getPortalSettings();
  if (!settings) {
    res.status(503).json({ error: "authentication_not_available" });
    return;
  }
  if (req.headers.origin !== settings.portalOrigin) {
    res.status(403).json({ error: "origin_validation_failed" });
    return;
  }
  const token = getCookieValue(req, PORTAL_MFA_CHALLENGE_COOKIE);
  if (!token || !/^[A-Za-z0-9_-]{40,}$/.test(token)) {
    clearAuthCookie(res, PORTAL_MFA_CHALLENGE_COOKIE);
    res.status(401).json({ error: "mfa_challenge_expired" });
    return;
  }

  try {
    const { code } = MfaLoginChallengeSchema.parse(req.body);
    const pool = (req.app as { authPool?: Pool }).authPool;
    if (!pool) {
      res.status(503).json({ error: "authentication_not_available" });
      return;
    }
    if (!(await reserveAuthDeliveryAttempt(
      req,
      res,
      pool,
      token,
      "mfa_login_verify",
      { cooldownSeconds: 0, maxRequests: 10 }
    ))) return;

    const client = await pool.connect();
    let sessionToken: string | undefined;
    let userId: string | undefined;
    let email: string | undefined;
    let authProvider: OidcProvider | undefined;
    let selectedMerchantId: string | null = null;
    let onboardingRequired = false;
    try {
      await client.query("BEGIN");
      const challengeResult = await client.query(
        `SELECT c.id, c.user_id, c.selected_merchant_id, c.auth_provider, c.attempts,
                u.email
         FROM portal_mfa_challenges c
         JOIN portal_users u ON u.id = c.user_id AND u.status = 'active'
         WHERE c.token_hash = $1 AND c.expires_at > NOW() AND c.attempts < 5
         FOR UPDATE OF c`,
        [hashOtpToken(token)]
      );
      const challenge = challengeResult.rows[0];
      if (!challenge) {
        await client.query("ROLLBACK");
        clearAuthCookie(res, PORTAL_MFA_CHALLENGE_COOKIE);
        res.status(401).json({ error: "mfa_challenge_expired" });
        return;
      }

      const mfaMethods = await client.query(
        `SELECT id, secret_ciphertext
         FROM portal_mfa_methods
         WHERE user_id = $1 AND method_type = 'totp'
           AND is_verified = TRUE AND secret_ciphertext IS NOT NULL`,
        [challenge.user_id]
      );
      let verifiedMethodId: string | undefined;
      if (/^\d{6}$/.test(code)) {
        for (const method of mfaMethods.rows) {
          if (verifyTotpCode(decryptTotpSecret(method.secret_ciphertext), code)) {
            verifiedMethodId = method.id;
            break;
          }
        }
      }

      let recoveryCodeId: string | undefined;
      if (!verifiedMethodId && /^[A-Fa-f0-9]{4}-[A-Fa-f0-9]{4}$/.test(code)) {
        const recoveryCode = await client.query(
          `SELECT id FROM portal_recovery_codes
           WHERE user_id = $1 AND code_hash = $2 AND used_at IS NULL
           FOR UPDATE`,
          [challenge.user_id, hashRecoveryCode(code.toUpperCase())]
        );
        recoveryCodeId = recoveryCode.rows[0]?.id;
      }
      if (!verifiedMethodId && !recoveryCodeId) {
        const attempts = Number(challenge.attempts) + 1;
        if (attempts >= 5) {
          await client.query(`DELETE FROM portal_mfa_challenges WHERE id = $1`, [challenge.id]);
        } else {
          await client.query(
            `UPDATE portal_mfa_challenges SET attempts = $2 WHERE id = $1`,
            [challenge.id, attempts]
          );
        }
        await recordLoginHistory(pool, {
          userId: challenge.user_id,
          email: challenge.email,
          success: false,
          failureReason: "invalid_mfa_code",
          mfaRequired: true,
        });
        await client.query("COMMIT");
        if (attempts >= 5) clearAuthCookie(res, PORTAL_MFA_CHALLENGE_COOKIE);
        res.status(401).json({
          error: attempts >= 5 ? "mfa_challenge_exhausted" : "invalid_mfa_code",
          message: "The authenticator or recovery code is invalid.",
        });
        return;
      }

      if (verifiedMethodId) {
        await client.query(
          `UPDATE portal_mfa_methods SET last_used_at = NOW(), updated_at = NOW() WHERE id = $1`,
          [verifiedMethodId]
        );
      }
      if (recoveryCodeId) {
        await client.query(
          `UPDATE portal_recovery_codes SET used_at = NOW() WHERE id = $1`,
          [recoveryCodeId]
        );
      }

      userId = challenge.user_id;
      email = challenge.email;
      authProvider = challenge.auth_provider as OidcProvider;
      selectedMerchantId = challenge.selected_merchant_id;
      if (selectedMerchantId) {
        const membership = await client.query(
          `SELECT 1
           FROM merchant_portal_memberships mp
           JOIN merchants m ON m.id = mp.merchant_id AND m.status = 'active'
           WHERE mp.user_id = $1 AND mp.merchant_id = $2 AND mp.status = 'active'`,
          [userId, selectedMerchantId]
        );
        if (!membership.rows[0]) {
          await client.query(`DELETE FROM portal_mfa_challenges WHERE id = $1`, [challenge.id]);
          await client.query("COMMIT");
          clearAuthCookie(res, PORTAL_MFA_CHALLENGE_COOKIE);
          res.status(401).json({ error: "membership_revoked" });
          return;
        }
        sessionToken = randomUUID() + randomUUID();
        await client.query(
          `INSERT INTO merchant_portal_sessions
             (id, token_hash, user_id, selected_merchant_id, auth_provider, expires_at, ip_address, user_agent)
           VALUES ($1, $2, $3, $4, $5, NOW() + INTERVAL '8 hours', $6, $7)`,
          [
            randomUUID(),
            hashApiKey(sessionToken),
            userId,
            selectedMerchantId,
            authProvider,
            req.ip,
            req.get("user-agent")?.slice(0, 512) ?? null,
          ]
        );
      } else {
        onboardingRequired = true;
      }
      await client.query(`DELETE FROM portal_mfa_challenges WHERE id = $1`, [challenge.id]);
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }

    if (!userId || !email || !authProvider) {
      throw new Error("MFA challenge completed without a resolved portal identity");
    }
    clearAuthCookie(res, PORTAL_MFA_CHALLENGE_COOKIE);
    if (sessionToken) {
      setAuthCookie(res, PORTAL_SESSION_COOKIE, sessionToken, PORTAL_SESSION_DURATION_SECONDS);
      clearAuthCookie(res, PORTAL_ONBOARDING_SESSION_COOKIE);
    } else if (onboardingRequired) {
      await createPortalOnboardingSession(pool, userId, res);
    }
    await recordPortalAuthEvent(pool, settings, {
      userId,
      email,
      provider: authProvider,
      event: "login_succeeded",
      outcome: "success",
      reasonCode: "mfa_verified",
      requestId: typeof req.id === "string" ? req.id : "unknown",
    });
    await recordLoginHistory(pool, {
      userId,
      email,
      ipAddress: req.ip,
      userAgent: req.get("user-agent"),
      success: true,
      mfaRequired: true,
      mfaCompleted: true,
    });
    res.json({
      sessionCreated: true,
      onboardingRequired,
      selectedMerchantId,
      message: "Multi-factor authentication completed.",
    });
  } catch (err) {
    next(err);
  }
});

/* ------------------------------------------------------------------ */
/* MFA — remove method                                                */
/* ------------------------------------------------------------------ */

const MfaRemoveSchema = z.object({
  code: z.string().regex(/^\d{6}$/).optional(),
}).strict();

router.delete("/mfa/methods/:methodId", requireAppAuth(), async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const ctx = getAuthContext(req);
    if (ctx.authType !== "portal_session" || !ctx.userId) {
      res.status(403).json({ error: "forbidden" });
      return;
    }
    if (!requireRecentSession(ctx, res)) return;

    const { methodId } = z.object({ methodId: z.string().uuid() }).parse(req.params);
    const { code } = MfaRemoveSchema.parse(req.body ?? {});
    const pool = (req.app as { authPool?: Pool }).authPool!;

    const client = await pool.connect();
    let wasPrimary = false;
    let removedMethodType: string | undefined;
    try {
      await client.query("BEGIN");
      await client.query(`SELECT id FROM portal_users WHERE id = $1 FOR UPDATE`, [ctx.userId]);
      const method = await client.query(
        `SELECT is_primary, is_verified, method_type, secret_ciphertext
         FROM portal_mfa_methods WHERE id = $1 AND user_id = $2 FOR UPDATE`,
        [methodId, ctx.userId]
      );
      if (!method.rows[0]) {
        await client.query("ROLLBACK");
        res.status(404).json({ error: "method_not_found", message: "MFA method not found" });
        return;
      }

      if (method.rows[0].is_verified && method.rows[0].method_type === "totp") {
        if (!code || !method.rows[0].secret_ciphertext ||
            !verifyTotpCode(decryptTotpSecret(method.rows[0].secret_ciphertext), code)) {
          await client.query("ROLLBACK");
          res.status(401).json({ error: "step_up_verification_required" });
          return;
        }
      }

      const recoveryOptions = await client.query(
        `SELECT
           (SELECT COUNT(*)::int FROM portal_mfa_methods
            WHERE user_id = $1 AND id <> $2 AND is_verified = TRUE) AS other_mfa,
           (SELECT COUNT(*)::int FROM portal_user_identities WHERE user_id = $1) AS identities,
           EXISTS (
             SELECT 1 FROM portal_user_credentials
             WHERE email = (SELECT email FROM portal_users WHERE id = $1)
               AND status = 'active' AND email_verified = TRUE
           ) AS has_password`,
        [ctx.userId, methodId]
      );
      const options = recoveryOptions.rows[0];
      if (
        Number(options.other_mfa) +
        Number(options.identities) +
        (options.has_password ? 1 : 0) <= 0
      ) {
        await client.query("ROLLBACK");
        res.status(409).json({ error: "recovery_method_required" });
        return;
      }

      wasPrimary = method.rows[0].is_primary;
      removedMethodType = method.rows[0].method_type;
      const deleted = await client.query(
        `DELETE FROM portal_mfa_methods WHERE id = $1 AND user_id = $2 RETURNING id`,
        [methodId, ctx.userId]
      );
      if (!deleted.rows[0]) {
        await client.query("ROLLBACK");
        res.status(404).json({ error: "method_not_found", message: "MFA method not found" });
        return;
      }

      if (wasPrimary) {
        const remaining = await client.query(
          `SELECT id FROM portal_mfa_methods
           WHERE user_id = $1 AND is_verified = TRUE
           ORDER BY created_at ASC LIMIT 1`,
          [ctx.userId]
        );
        if (remaining.rows[0]) {
          await client.query(
            `UPDATE portal_mfa_methods SET is_primary = TRUE WHERE id = $1`,
            [remaining.rows[0].id]
          );
        }
      }
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }

    const portalSettings = getPortalSettings();
    if (!portalSettings) throw new Error("Portal settings are unavailable");
    await recordPortalAuthEvent(pool, portalSettings, {
      userId: ctx.userId,
      email: ctx.portalUser?.email,
      provider: ctx.authProvider ?? "password",
      event: "mfa_method_removed",
      outcome: "success",
      reasonCode: removedMethodType,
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

router.post("/phone/verify-request", requirePhoneAddSession, async (req: Request, res: Response, next: NextFunction): Promise<void> => {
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

    if (!(await reserveAuthDeliveryAttempt(req, res, pool, normalizedPhone, `sms_${purpose}`))) return;
    const { token, expiresAt } = await createOtpTokenForPhone(pool, normalizedPhone, purpose);
    const delivery = await sendOtpSms(normalizedPhone, token, purpose, 10);

    if (!delivery.accepted) {
      res.status(503).json({
        error: delivery.error ?? "sms_delivery_failed",
        message: "We could not send a verification code. Please try again after SMS delivery is available.",
      });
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

router.post("/phone/verify-otp", requirePhoneAddSession, async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const { phone, otp, purpose } = PhoneVerifyOtpSchema.parse(req.body);
    const normalizedPhone = normalizePhone(phone);

    const pool = (req.app as { authPool?: Pool }).authPool;
    if (!pool) {
      res.status(503).json({ error: "authentication_not_available" });
      return;
    }

    if (!(await reserveAuthDeliveryAttempt(
      req,
      res,
      pool,
      normalizedPhone,
      `sms_verify_${purpose}`,
      { cooldownSeconds: 0, maxRequests: 15 }
    ))) return;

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

    if (!(await reserveAuthDeliveryAttempt(req, res, pool, normalizedPhone, `sms_${purpose}`))) return;
    const { token, expiresAt } = await createOtpTokenForPhone(pool, normalizedPhone, purpose);
    const delivery = await sendOtpSms(normalizedPhone, token, purpose, 10);

    if (!delivery.accepted) {
      res.status(503).json({
        error: delivery.error ?? "sms_delivery_failed",
        message: "We could not send a verification code. Please try again after SMS delivery is available.",
      });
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

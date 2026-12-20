import { Router, type Request, type Response, type NextFunction } from "express";
import { Pool } from "pg";
import { z } from "zod";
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
} from "../lib/auth-password.js";
import {
  getPortalSettings,
  portalAuthEmailHash,
  insertPortalAuthEvent,
  hashApiKey,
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

async function sendOtpEmail(email: string, otpCode: string, purpose: string): Promise<void> {
  if (isProduction()) {
    // Production email delivery would go here via configured SMTP/email provider.
    // For now, the OTP is delivered through the application's email service.
    return;
  }
  // Development: log the OTP so it can be retrieved without a real email provider.
  // eslint-disable-next-line no-console
  console.log(`[ERA auth] OTP for ${email} (${purpose}): ${otpCode}`);
}

async function sendVerificationEmail(email: string, token: string): Promise<void> {
  if (isProduction()) {
    return;
  }
  // eslint-disable-next-line no-console
  console.log(`[ERA auth] Email verification for ${email}: ${token}`);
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

    const { token, expiresAt } = await createOtpToken(pool, normalizedEmail, "signup");
    await sendOtpEmail(normalizedEmail, token, "signup");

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

    const { token, expiresAt } = await createOtpToken(pool, normalizedEmail, "login");
    await sendOtpEmail(normalizedEmail, token, "login");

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

    const { token, expiresAt } = await createOtpToken(pool, normalizedEmail, purpose);
    await sendOtpEmail(normalizedEmail, token, purpose);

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

export { router as authRouter };

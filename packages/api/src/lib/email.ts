import { Pool } from "pg";
import type { Transporter, SendMailOptions, SentMessageInfo } from "nodemailer";
import nodemailer from "nodemailer";
import { normalizeEmail, createOtpToken, createEmailVerificationToken, createRecoveryToken } from "./auth-password.js";

const EMAIL_FROM = process.env.ERA_EMAIL_FROM ?? "no-reply@era.local";
const EMAIL_FROM_NAME = process.env.ERA_EMAIL_FROM_NAME ?? "ERA";

export interface EmailProviderConfig {
  host: string;
  port: number;
  secure: boolean;
  auth: { user: string; pass: string };
}

export interface EmailDeliveryResult {
  accepted: boolean;
  messageId: string | null;
  error: string | null;
}

class EmailService {
  private transporter: Transporter | null = null;
  private configured: boolean;

  constructor() {
    const host = process.env.ERA_SMTP_HOST;
    const port = Number(process.env.ERA_SMTP_PORT ?? 587);
    const user = process.env.ERA_SMTP_USER;
    const pass = process.env.ERA_SMTP_PASS;
    const secure = process.env.ERA_SMTP_SECURE === "true";
    const allowUnauthenticated =
      process.env.NODE_ENV !== "production" &&
      process.env.ERA_SMTP_ALLOW_UNAUTHENTICATED === "true";
    const smtpAuth = user && pass ? { user, pass } : undefined;

    if (host && (smtpAuth || allowUnauthenticated)) {
      this.transporter = nodemailer.createTransport({
        host,
        port,
        secure,
        ...(smtpAuth ? { auth: smtpAuth } : {}),
        connectionTimeout: 10_000,
        greetingTimeout: 10_000,
        socketTimeout: 15_000,
      });
      this.configured = true;
    } else {
      this.configured = false;
    }
  }

  isConfigured(): boolean {
    return this.configured;
  }

  async send(options: {
    to: string;
    subject: string;
    text: string;
    html?: string;
  }): Promise<EmailDeliveryResult> {
    if (process.env.NODE_ENV !== "production" && process.env.ERA_EMAIL_TEST_MODE === "true") {
      return { accepted: true, messageId: "test-captured", error: null };
    }
    if (!this.configured || !this.transporter) {
      return {
        accepted: false,
        messageId: null,
        error: "email_service_not_configured",
      };
    }

    const mailOptions: SendMailOptions = {
      from: `${EMAIL_FROM_NAME} <${EMAIL_FROM}>`,
      to: options.to,
      subject: options.subject,
      text: options.text,
      ...(options.html ? { html: options.html } : {}),
    };

    try {
      const info: SentMessageInfo = await this.transporter.sendMail(mailOptions);
      if (!info.accepted?.length) {
        return {
          accepted: false,
          messageId: info.messageId ?? null,
          error: "email_recipient_rejected",
        };
      }
      return {
        accepted: true,
        messageId: info.messageId ?? null,
        error: null,
      };
    } catch (_err) {
      return {
        accepted: false,
        messageId: null,
        error: "email_delivery_failed",
      };
    }
  }
}

export const emailService = new EmailService();

function portalLink(path: string, parameters: Record<string, string>): string | null {
  const configuredOrigin = process.env.ERA_PORTAL_ORIGIN;
  if (!configuredOrigin) return null;
  try {
    const origin = new URL(configuredOrigin);
    const allowLocalHttp = process.env.NODE_ENV !== "production" &&
      ["localhost", "127.0.0.1", "::1"].includes(origin.hostname);
    if (
      (origin.protocol !== "https:" && !allowLocalHttp) ||
      origin.username ||
      origin.password ||
      origin.pathname !== "/" ||
      origin.search ||
      origin.hash
    ) return null;
    const link = new URL(path, origin);
    for (const [key, value] of Object.entries(parameters)) {
      link.searchParams.set(key, value);
    }
    return link.toString();
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------ */
/* OTP email delivery                                                 */
/* ------------------------------------------------------------------ */

export async function sendOtpEmail(
  email: string,
  otpCode: string,
  purpose: string,
  ttlMinutes: number,
  verificationToken?: string
): Promise<EmailDeliveryResult> {
  const subject = purpose === "signup"
    ? "Verify your ERA account"
    : purpose === "login"
      ? "Your ERA sign-in code"
      : purpose === "password_reset"
        ? "Reset your ERA password"
        : "Your ERA verification code";

  const verificationLink = verificationToken
    ? portalLink("/verify-email", { email: normalizeEmail(email), t: verificationToken })
    : null;
  const verificationText = verificationLink
    ? `\n\nOr verify your email using this link:\n${verificationLink}`
    : "";
  const text = `
You requested a ${purpose} code for ERA.

Your verification code is: ${otpCode}
This code expires in ${ttlMinutes} minutes.
${verificationText}

If you did not request this code, please ignore this email.

— ERA
  `.trim();

  return emailService.send({
    to: normalizeEmail(email),
    subject,
    text,
  });
}

/* ------------------------------------------------------------------ */
/* Email verification delivery                                        */
/* ------------------------------------------------------------------ */

export async function sendVerificationEmail(
  email: string,
  token: string,
  ttlMinutes: number
): Promise<EmailDeliveryResult> {
  const subject = "Verify your ERA email address";
  const verificationLink = portalLink("/verify-email", {
    email: normalizeEmail(email),
    t: token,
  });
  if (!verificationLink) {
    return { accepted: false, messageId: null, error: "portal_origin_not_configured" };
  }
  const text = `
Welcome to ERA.

Please verify your email address using this link:

${verificationLink}

This code expires in ${ttlMinutes} minutes.

If you did not sign up for ERA, please ignore this email.

— ERA
  `.trim();

  return emailService.send({
    to: normalizeEmail(email),
    subject,
    text,
  });
}

/* ------------------------------------------------------------------ */
/* Password recovery email delivery                                   */
/* ------------------------------------------------------------------ */

export async function sendRecoveryEmail(
  email: string,
  token: string,
  ttlMinutes: number
): Promise<EmailDeliveryResult> {
  const subject = "Reset your ERA password";
  const recoveryLink = portalLink("/reset-password", { token });
  if (!recoveryLink) {
    return { accepted: false, messageId: null, error: "portal_origin_not_configured" };
  }
  const text = `
You requested a password reset for your ERA account.

Use this link to reset your password:

${recoveryLink}

This code expires in ${ttlMinutes} minutes.

If you did not request this reset, please ignore this email.

— ERA
  `.trim();

  return emailService.send({
    to: normalizeEmail(email),
    subject,
    text,
  });
}

/* ------------------------------------------------------------------ */
/* Helper: send OTP via email and record in DB                        */
/* ------------------------------------------------------------------ */

export async function deliverOtpByEmail(
  pool: Pool,
  email: string,
  purpose: "login" | "signup" | "password_reset" | "email_change",
  ttlMinutes: number = 10
): Promise<{ token: string; tokenHash: string; expiresAt: Date; delivery: EmailDeliveryResult }> {
  const { token, tokenHash, expiresAt } = await createOtpToken(pool, email, purpose, ttlMinutes);
  const verificationToken = purpose === "signup"
    ? (await createEmailVerificationToken(pool, email)).token
    : undefined;
  const delivery = await sendOtpEmail(email, token, purpose, ttlMinutes, verificationToken);
  return { token, tokenHash, expiresAt, delivery };
}

export async function deliverVerificationByEmail(
  pool: Pool,
  email: string,
  ttlMinutes: number = 60
): Promise<{ token: string; tokenHash: string; expiresAt: Date; delivery: EmailDeliveryResult }> {
  const { token, tokenHash, expiresAt } = await createEmailVerificationToken(pool, email, ttlMinutes);
  const delivery = await sendVerificationEmail(email, token, ttlMinutes);
  return { token, tokenHash, expiresAt, delivery };
}

export async function deliverRecoveryByEmail(
  pool: Pool,
  userId: string,
  email: string,
  ttlMinutes: number = 30
): Promise<{ token: string; tokenHash: string; expiresAt: Date; delivery: EmailDeliveryResult }> {
  const { token, tokenHash, expiresAt } = await createRecoveryToken(pool, userId, email, ttlMinutes);
  const delivery = await sendRecoveryEmail(email, token, ttlMinutes);
  return { token, tokenHash, expiresAt, delivery };
}

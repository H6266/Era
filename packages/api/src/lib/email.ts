import { Pool } from "pg";
import type { Transporter, SendMailOptions, SentMessageInfo } from "nodemailer";
import nodemailer from "nodemailer";
import { hashOtpToken, normalizeEmail, createOtpToken, createEmailVerificationToken, createRecoveryToken } from "./auth-password.js";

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

    if (host && user && pass) {
      this.transporter = nodemailer.createTransport({
        host,
        port,
        secure,
        auth: { user, pass },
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
    if (!this.configured || !this.transporter) {
      if (process.env.NODE_ENV === "production") {
        return {
          accepted: false,
          messageId: null,
          error: "email_service_not_configured",
        };
      }
      // Development: log instead of sending
      // eslint-disable-next-line no-console
      console.log(`[ERA email] To: ${options.to} | Subject: ${options.subject}`);
      // eslint-disable-next-line no-console
      console.log(`[ERA email] Body: ${options.text}`);
      return {
        accepted: true,
        messageId: "dev-logged",
        error: null,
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
      return {
        accepted: true,
        messageId: info.messageId ?? null,
        error: null,
      };
    } catch (_err) {
      return {
        accepted: false,
        messageId: null,
        error: _err instanceof Error ? _err.message : "email_send_failed",
      };
    }
  }
}

export const emailService = new EmailService();

/* ------------------------------------------------------------------ */
/* OTP email delivery                                                 */
/* ------------------------------------------------------------------ */

export async function sendOtpEmail(
  email: string,
  otpCode: string,
  purpose: string,
  ttlMinutes: number
): Promise<EmailDeliveryResult> {
  const subject = purpose === "signup"
    ? "Verify your ERA account"
    : purpose === "login"
      ? "Your ERA sign-in code"
      : purpose === "password_reset"
        ? "Reset your ERA password"
        : "Your ERA verification code";

  const text = `
You requested a ${purpose} code for ERA.

Your verification code is: ${otpCode}
This code expires in ${ttlMinutes} minutes.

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
  const text = `
Welcome to ERA.

Please verify your email address using the following code:

${token}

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
  const text = `
You requested a password reset for your ERA account.

Use the following code to reset your password:

${token}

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
  const delivery = await sendOtpEmail(email, token, purpose, ttlMinutes);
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

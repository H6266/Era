import twilio from "twilio";

export interface SMSProviderConfig {
  accountSid: string;
  authToken: string;
  fromNumber: string;
}

export interface SMSDeliveryResult {
  accepted: boolean;
  messageId: string | null;
  error: string | null;
}

class SmsService {
  private configured: boolean;

  constructor() {
    const accountSid = process.env.ERA_SMS_ACCOUNT_SID;
    const authToken = process.env.ERA_SMS_AUTH_TOKEN;
    const fromNumber = process.env.ERA_SMS_FROM_NUMBER;
    this.configured = Boolean(accountSid && authToken && fromNumber);
  }

  isConfigured(): boolean {
    return this.configured;
  }

  async send(options: {
    to: string;
    body: string;
  }): Promise<SMSDeliveryResult> {
    if (process.env.NODE_ENV !== "production" && process.env.ERA_SMS_TEST_MODE === "true") {
      return { accepted: true, messageId: "test-captured", error: null };
    }
    if (!this.configured) {
      return {
        accepted: false,
        messageId: null,
        error: "sms_service_not_configured",
      };
    }

    try {
      const client = twilio(this.getAccountSid(), this.getAuthToken(), {
        timeout: 15_000,
        autoRetry: false,
      });
      const message = await client.messages.create({
        body: options.body,
        from: this.getFromNumber(),
        to: options.to,
      });
      return {
        accepted: true,
        messageId: message.sid ?? null,
        error: null,
      };
    } catch (_err) {
      return {
        accepted: false,
        messageId: null,
        error: "sms_delivery_failed",
      };
    }
  }

  private getAccountSid(): string {
    const sid = process.env.ERA_SMS_ACCOUNT_SID;
    if (!sid) throw new Error("SMS not configured");
    return sid;
  }

  private getAuthToken(): string {
    const token = process.env.ERA_SMS_AUTH_TOKEN;
    if (!token) throw new Error("SMS not configured");
    return token;
  }

  private getFromNumber(): string {
    const from = process.env.ERA_SMS_FROM_NUMBER;
    if (!from) throw new Error("SMS not configured");
    return from;
  }
}

export const smsService = new SmsService();

/* ------------------------------------------------------------------ */
/* SMS OTP delivery                                                   */
/* ------------------------------------------------------------------ */

export async function sendOtpSms(
  phone: string,
  otpCode: string,
  purpose: string,
  ttlMinutes: number
): Promise<SMSDeliveryResult> {
  const subjectMap: Record<string, string> = {
    login: "ERA sign-in code",
    signup: "ERA account verification code",
    password_reset: "ERA password reset code",
    email_change: "ERA verification code",
  };
  const label = subjectMap[purpose] ?? "ERA verification code";

  const body = `
${label}: ${otpCode}

This code expires in ${ttlMinutes} minutes.
If you did not request this code, please ignore this message.

— ERA
  `.trim();

  return smsService.send({ to: phone, body });
}

/* ------------------------------------------------------------------ */
/* Phone number normalization                                         */
/* ------------------------------------------------------------------ */

export function normalizePhone(phone: string): string {
  // Remove all non-digit characters except leading +
  let normalized = phone.trim();
  if (normalized.startsWith("+")) {
    normalized = "+" + normalized.slice(1).replace(/\D/g, "");
  } else {
    normalized = normalized.replace(/\D/g, "");
  }
  return normalized;
}

export function isValidE164(phone: string): boolean {
  const normalized = normalizePhone(phone);
  return /^\+[1-9]\d{1,14}$/.test(normalized);
}

export function formatPhoneForDisplay(phone: string): string {
  const normalized = normalizePhone(phone);
  if (normalized.startsWith("+233")) {
    // Ghana: +233 XX XXX XXXX
    const rest = normalized.slice(4);
    if (rest.length === 9) {
      return `+233 ${rest.slice(0, 2)} ${rest.slice(2, 5)} ${rest.slice(5, 9)}`;
    }
  }
  return normalized;
}

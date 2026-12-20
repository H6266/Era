import { useState, useEffect } from "react";
import { Mail, ArrowRight, Loader2 } from "lucide-react";
import { useNavigate, useLocation, useSearchParams } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { portalApi, type AuthVerifyOtpRequest } from "../../api";
import "../../features/auth/auth.css";
import { getPublicAuthLinks } from "./auth-links";

const OTP_LENGTH = 6;

type OtpState = {
  email?: string;
  purpose?: "login" | "signup";
} | null;

export default function OtpVerifyPage() {
  const [code, setCode] = useState("");
  const [email, setEmail] = useState("");
  const [purpose, setPurpose] = useState<"login" | "signup">("login");
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const [signupHasMembership, setSignupHasMembership] = useState<boolean | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isResending, setIsResending] = useState(false);
  const [resendEnabled, setResendEnabled] = useState(false);
  const [resendCountdown, setResendCountdown] = useState(0);
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const supportUrl = getPublicAuthLinks().supportUrl;

  useEffect(() => {
    const state = location.state as OtpState;
    const emailFromState = state?.email ?? searchParams.get("email") ?? "";
    const purposeFromState = state?.purpose ??
      (searchParams.get("purpose") as "login" | "signup") ??
      "login";
    setEmail(emailFromState);
    setPurpose(purposeFromState);
  }, [location, searchParams]);

  const handleOtpChange = (value: string) => {
    setError("");
    setCode(value.replace(/\D/g, "").slice(0, OTP_LENGTH));
  };

  const handleCodeInput = (e: React.ChangeEvent<HTMLInputElement>) => {
    handleOtpChange(e.target.value);
  };

  const handlePaste = (e: React.ClipboardEvent<HTMLInputElement>) => {
    e.preventDefault();
    const pasted = e.clipboardData.getData("text");
    handleOtpChange(pasted);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    setStatus("");
    if (code.length !== OTP_LENGTH) {
      setError("Please enter a complete 6-digit code.");
      return;
    }
    setIsSubmitting(true);
    try {
      const body: AuthVerifyOtpRequest = { email, otp: code, purpose };
      const result = await portalApi.verifyOtp(body);

      if (purpose === "login" && result.requiresMfa) {
        navigate("/mfa-challenge");
        return;
      }

      if (purpose === "signup") {
        if (result.emailVerified && result.sessionCreated) {
          setSignupHasMembership(result.hasMembership ?? false);
          await queryClient.invalidateQueries({ queryKey: ["portal-session"] });
          navigate(result.onboardingRequired ? "/onboarding" : "/");
          return;
        }
      }

      if (purpose === "login" && result.sessionCreated) {
        await queryClient.invalidateQueries({ queryKey: ["portal-session"] });
        navigate(result.onboardingRequired ? "/onboarding" : "/");
        return;
      }

      setError(result.message || "Verification failed. Please try again.");
    } catch (err: unknown) {
      const message =
        err instanceof Error ? err.message : "Verification failed. Please try again.";
      setError(message);
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleResend = async () => {
    setError("");
    setStatus("");
    setResendEnabled(false);
    setResendCountdown(60);
    setIsResending(true);
    try {
      await portalApi.resendOtp({ email, purpose });
      setStatus("A new verification code was requested. Check your inbox.");
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "The code could not be resent. Please try again.");
    } finally {
      setIsResending(false);
    }
  };

  const handleBack = () => {
    navigate(-1);
  };

  useEffect(() => {
    const timer = setInterval(() => {
      if (resendCountdown > 0) {
        setResendCountdown((c) => c - 1);
      } else {
        setResendEnabled(true);
        clearInterval(timer);
      }
    }, 1000);
    return () => clearInterval(timer);
  }, [resendCountdown]);

  return (
    <main className="auth-page" aria-label="Verify your email address">
      <div className="auth-card">
        <div className="auth-brand">
          <div className="auth-brand-mark">E</div>
          <span>ERA</span>
        </div>
        <div className="auth-eyebrow">MERCHANT PORTAL</div>
        <h1>
          {purpose === "login" ? "Enter your code" : "Verify your email"}
        </h1>
        <p className="subtitle">
          We sent a 6-digit code to <strong>{email}</strong>. Enter it below to continue.
        </p>

        {error && (
          <div className="auth-notice auth-notice-error" role="alert">
            {error}
          </div>
        )}
        {status && (
          <div className="auth-notice auth-notice-success" role="status">
            {status}
          </div>
        )}

        <form onSubmit={handleSubmit} noValidate>
          <div className="auth-field" style={{ position: "relative" }}>
            <label htmlFor="otp-code">Verification code</label>
            <Mail className="auth-field-icon" aria-hidden="true" />
            <input
              id="otp-code"
              type="text"
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={OTP_LENGTH}
              value={code}
              onChange={handleCodeInput}
              onPaste={handlePaste}
              placeholder={`••••••`}
              aria-invalid={!!error}
              disabled={isSubmitting}
            />
          </div>

          <button
            type="submit"
            className="auth-button"
            disabled={isSubmitting || code.length !== OTP_LENGTH}
          >
            {isSubmitting ? (
              <>
                <Loader2 className="auth-spinner" size={16} aria-hidden="true" />
                Verifying…
              </>
            ) : (
              <>
                Verify <ArrowRight size={16} />
              </>
            )}
          </button>
        </form>

        <div className="auth-divider">
          <span>Didn't receive a code?</span>
        </div>

        <button
          type="button"
          className="auth-link"
          onClick={handleResend}
          disabled={!resendEnabled || isResending}
        >
          {isResending ? "Resending…" : resendEnabled ? "Resend code" : `Resend code in ${resendCountdown}s`}
        </button>

        <p className="auth-footer">
          {purpose === "signup" && status && signupHasMembership ? (
            <button className="auth-link" type="button" onClick={() => navigate("/login")}>
              Continue to sign in
            </button>
          ) : purpose === "signup" && status && supportUrl ? (
            <a className="auth-link" href={supportUrl} target="_blank" rel="noreferrer">
              Contact ERA support
            </a>
          ) : (
            <button className="auth-link" type="button" onClick={handleBack}>
              ← Back
            </button>
          )}
        </p>
      </div>
    </main>
  );
}

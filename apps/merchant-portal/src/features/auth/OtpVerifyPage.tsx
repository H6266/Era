import { useState, useEffect } from "react";
import { Mail, ArrowRight, Loader2 } from "lucide-react";
import { useNavigate, useLocation, useSearchParams } from "react-router-dom";
import { portalApi, type AuthVerifyOtpRequest } from "../../api";
import "../../features/auth/auth.css";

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
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [resendEnabled, setResendEnabled] = useState(false);
  const [resendCountdown, setResendCountdown] = useState(0);
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams] = useSearchParams();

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
    if (code.length !== OTP_LENGTH) {
      setError("Please enter a complete 6-digit code.");
      return;
    }
    setIsSubmitting(true);
    try {
      const body: AuthVerifyOtpRequest = { email, otp: code, purpose };
      const result = await portalApi.verifyOtp(body);

      if (purpose === "signup") {
        if (result.emailVerified && !result.hasMembership) {
          navigate("/login");
          return;
        }
        navigate("/login");
        return;
      }

      if (purpose === "login" && result.sessionCreated) {
        navigate("/");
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
    setResendEnabled(false);
    setResendCountdown(60);
    try {
      await portalApi.resendOtp({ email, purpose });
    } catch {
      // Ignore resend errors; the user can retry later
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
          disabled={!resendEnabled}
        >
          {resendEnabled ? "Resend code" : `Resend code in ${resendCountdown}s`}
        </button>

        <p className="auth-footer">
          <button className="auth-link" type="button" onClick={handleBack}>
            ← Back
          </button>
        </p>
      </div>
    </main>
  );
}

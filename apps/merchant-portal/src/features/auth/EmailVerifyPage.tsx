import { useState, useEffect } from "react";
import { MailCheck, Mail, ArrowRight } from "lucide-react";
import { useNavigate, useLocation, useSearchParams } from "react-router-dom";
import { portalApi, type AuthVerifyEmailRequest } from "../../api";
import "../../features/auth/auth.css";

export default function EmailVerifyPage() {
  const [email, setEmail] = useState("");
  const [token, setToken] = useState("");
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isResending, setIsResending] = useState(false);
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams] = useSearchParams();

  useEffect(() => {
    const state = location.state as { email?: string } | null;
    const emailFromLink = state?.email ?? searchParams.get("email") ?? "";
    const tokenFromLink = searchParams.get("t") ?? "";
    setEmail(emailFromLink);
    setToken(tokenFromLink);
    if (tokenFromLink) window.history.replaceState(window.history.state, "", "/verify-email");
  }, [location.state, navigate, searchParams]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    setStatus("");
    if (!email || !token) {
      setError("Email and verification token are required.");
      return;
    }
    setIsSubmitting(true);
    try {
      const body: AuthVerifyEmailRequest = { email, token };
      await portalApi.verifyEmail(body);
      navigate("/login", { state: { emailVerified: true } });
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
    if (!email) return;
    setIsResending(true);
    try {
      await portalApi.resendOtp({ email, purpose: "signup" });
      navigate("/verify-otp", { state: { email, purpose: "signup" } });
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "The verification message could not be resent.");
    } finally {
      setIsResending(false);
    }
  };

  return (
    <main className="auth-page" aria-label="Verify your email address">
      <div className="auth-card">
        <div className="auth-brand">
          <div className="auth-brand-mark">E</div>
          <span>ERA</span>
        </div>
        <div className="auth-eyebrow">MERCHANT PORTAL</div>
        <h1>Verify your email</h1>
        <p className="subtitle">
          Click the link in your email to confirm your address, or enter the verification
          token below.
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
            <label htmlFor="verify-email">Email address</label>
            <Mail className="auth-field-icon" aria-hidden="true" />
            <input
              id="verify-email"
              type="email"
              autoComplete="email"
              autoCapitalize="none"
              spellCheck={false}
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@company.com"
              disabled={isSubmitting}
            />
          </div>

          <button
            type="submit"
            className="auth-button"
            disabled={isSubmitting || !email || !token}
          >
            {isSubmitting ? (
              <>
                <MailCheck className="auth-spinner" size={16} aria-hidden="true" />
                Verifying…
              </>
            ) : (
              <>
                Verify <ArrowRight size={16} />
              </>
            )}
          </button>
        </form>

        <p className="auth-footer">
          Didn't receive the email?{" "}
          <button className="auth-link" type="button" onClick={handleResend} disabled={!email || isResending}>
            {isResending ? "Resending…" : "Resend"}
          </button>
        </p>
        <p className="auth-footer">
          Already have an account?{" "}
          <button className="auth-link" type="button" onClick={() => navigate("/login")}>
            Sign in
          </button>
        </p>
      </div>
    </main>
  );
}

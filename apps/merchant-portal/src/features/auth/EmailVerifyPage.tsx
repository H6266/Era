import { useState, useEffect } from "react";
import { MailCheck, Mail, ArrowRight } from "lucide-react";
import { useNavigate, useLocation, useSearchParams } from "react-router-dom";
import { portalApi, type AuthVerifyEmailRequest } from "../../api";
import "../../features/auth/auth.css";

export default function EmailVerifyPage() {
  const [email, setEmail] = useState("");
  const [token, setToken] = useState("");
  const [error, setError] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams] = useSearchParams();

  useEffect(() => {
    const state = location.state as { email?: string } | null;
    setEmail(state?.email ?? searchParams.get("email") ?? "");
    setToken(searchParams.get("t") ?? "");
  }, [location, searchParams]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    if (!email || !token) {
      setError("Email and verification token are required.");
      return;
    }
    setIsSubmitting(true);
    try {
      const body: AuthVerifyEmailRequest = { email, token };
      await portalApi.verifyEmail(body);
      navigate("/login");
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
    if (!email) return;
    try {
      await portalApi.resendOtp({ email, purpose: "email_change" });
    } catch {
      // Ignore resend errors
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
          <button className="auth-link" type="button" onClick={handleResend} disabled={!email}>
            Resend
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

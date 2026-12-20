import { useState } from "react";
import { Link } from "react-router-dom";
import { portalApi } from "../../api";
import "../../features/auth/auth.css";

export default function ForgotPasswordPage() {
  const [email, setEmail] = useState("");
  const [error, setError] = useState("");
  const [submitted, setSubmitted] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError("");
    setIsSubmitting(true);
    try {
      await portalApi.passwordResetRequest({ email: email.trim().toLowerCase() });
      setSubmitted(true);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "We could not submit your request. Please try again.");
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <main className="auth-page" aria-label="Reset your password">
      <section className="auth-card">
        <Link className="auth-brand" to="/login" aria-label="ERA sign in">
          <span className="auth-brand-mark">E</span>
          <span>ERA</span>
        </Link>
        <div className="auth-eyebrow">ACCOUNT RECOVERY</div>
        <h1>Forgot your password?</h1>
        <p className="subtitle">Enter the email address associated with your account.</p>
        {error && <div className="auth-notice auth-notice-error" role="alert">{error}</div>}
        {submitted ? (
          <div className="auth-notice auth-notice-success" role="status">
            If the account is eligible, recovery instructions may be sent. This confirmation does not guarantee delivery.
          </div>
        ) : (
          <form onSubmit={handleSubmit}>
            <div className="auth-field">
              <label htmlFor="recovery-email">Email address</label>
              <input
                id="recovery-email"
                type="email"
                autoComplete="email"
                maxLength={320}
                required
                value={email}
                onChange={(event) => setEmail(event.target.value)}
              />
            </div>
            <button type="submit" className="auth-button" disabled={isSubmitting || !email.trim()}>
              {isSubmitting ? "Sending…" : "Send recovery instructions"}
            </button>
          </form>
        )}
        <p className="auth-footer"><Link to="/login">Back to sign in</Link></p>
      </section>
    </main>
  );
}

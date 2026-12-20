import { useEffect, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { portalApi } from "../../api";
import "../../features/auth/auth.css";

export default function ResetPasswordPage() {
  const location = useLocation();
  const token = new URLSearchParams(location.search).get("token") ?? "";
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState("");
  const [submitted, setSubmitted] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);

  useEffect(() => {
    if (token) window.history.replaceState(window.history.state, "", "/reset-password");
  }, [token]);

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError("");
    if (!token) {
      setError("This recovery link is missing its token. Request a new link to continue.");
      return;
    }
    if (password !== confirmation) {
      setError("The passwords do not match.");
      return;
    }
    setIsSubmitting(true);
    try {
      await portalApi.passwordResetConfirm({ token, password });
      setSubmitted(true);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "The password could not be changed. Request a new recovery link.");
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <main className="auth-page" aria-label="Choose a new password">
      <section className="auth-card">
        <Link className="auth-brand" to="/login" aria-label="ERA sign in">
          <span className="auth-brand-mark">E</span>
          <span>ERA</span>
        </Link>
        <div className="auth-eyebrow">ACCOUNT RECOVERY</div>
        <h1>Choose a new password</h1>
        {error && <div className="auth-notice auth-notice-error" role="alert">{error}</div>}
        {submitted ? (
          <>
            <div className="auth-notice auth-notice-success" role="status">Your password has been updated.</div>
            <Link className="auth-button auth-button-link" to="/login">Return to sign in</Link>
          </>
        ) : (
          <>
            {!token && (
              <div className="auth-notice auth-notice-info" role="status">
                A valid recovery link is required. <Link to="/forgot-password">Request a new link</Link>.
              </div>
            )}
            <form onSubmit={handleSubmit}>
              <div className="auth-field">
                <label htmlFor="reset-password">New password</label>
                <input
                  id="reset-password"
                  type={showPassword ? "text" : "password"}
                  autoComplete="new-password"
                  minLength={8}
                  maxLength={128}
                  required
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                />
              </div>
              <div className="auth-field">
                <label htmlFor="reset-password-confirm">Confirm new password</label>
                <input
                  id="reset-password-confirm"
                  type={showPassword ? "text" : "password"}
                  autoComplete="new-password"
                  minLength={8}
                  maxLength={128}
                  required
                  value={confirmation}
                  onChange={(event) => setConfirmation(event.target.value)}
                />
              </div>
              <label className="auth-consent auth-show-password">
                <input type="checkbox" checked={showPassword} onChange={(event) => setShowPassword(event.target.checked)} />
                <span>Show passwords</span>
              </label>
              <button type="submit" className="auth-button" disabled={isSubmitting || !token || password.length < 8}>
                {isSubmitting ? "Updating…" : "Update password"}
              </button>
            </form>
          </>
        )}
        <p className="auth-footer"><Link to="/login">Back to sign in</Link></p>
      </section>
    </main>
  );
}

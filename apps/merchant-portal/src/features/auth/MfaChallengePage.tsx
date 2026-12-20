import { useState } from "react";
import { ArrowRight, ShieldCheck } from "lucide-react";
import { useNavigate } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { startAuthentication } from "@simplewebauthn/browser";
import { portalApi } from "../../api";
import "./auth.css";

export default function MfaChallengePage() {
  const [code, setCode] = useState("");
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const submit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError("");
    setSubmitting(true);
    try {
      const result = await portalApi.verifyMfaLoginChallenge(code.trim().toUpperCase());
      await queryClient.invalidateQueries({ queryKey: ["portal-session"] });
      navigate(result.onboardingRequired ? "/onboarding" : "/", { replace: true });
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Verification failed.");
    } finally {
      setSubmitting(false);
    }
  };

  const usePasskey = async () => {
    setError("");
    setSubmitting(true);
    try {
      const optionsJSON = await portalApi.getWebAuthnLoginOptions();
      const response = await startAuthentication({ optionsJSON });
      const result = await portalApi.verifyWebAuthnLogin(response);
      await queryClient.invalidateQueries({ queryKey: ["portal-session"] });
      navigate(result.onboardingRequired ? "/onboarding" : "/", { replace: true });
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Passkey verification failed.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <main className="auth-page" aria-label="Complete multi-factor authentication">
      <section className="auth-card">
        <div className="auth-brand"><span className="auth-brand-mark">E</span><span>ERA</span></div>
        <div className="auth-eyebrow">ACCOUNT SECURITY</div>
        <h1>Verify it’s you</h1>
        <p className="subtitle">
          Enter the 6-digit code from your authenticator app, or one unused recovery code.
        </p>
        {error && <div className="auth-notice auth-notice-error" role="alert">{error}</div>}
        <form onSubmit={submit} noValidate>
          <div className="auth-field">
            <label htmlFor="mfa-code">Authenticator or recovery code</label>
            <ShieldCheck className="auth-field-icon" aria-hidden="true" />
            <input
              id="mfa-code"
              type="text"
              inputMode="text"
              autoComplete="one-time-code"
              maxLength={16}
              required
              value={code}
              onChange={(event) => setCode(event.target.value.replace(/[^a-zA-Z0-9-]/g, ""))}
              autoFocus
            />
          </div>
          <button className="auth-button" type="submit" disabled={submitting || code.length < 6}>
            {submitting ? "Verifying…" : <>Continue <ArrowRight size={16} /></>}
          </button>
        </form>
        <button
          type="button"
          className="auth-provider"
          disabled={submitting}
          onClick={() => void usePasskey()}
        >
          Use a passkey
        </button>
      </section>
    </main>
  );
}

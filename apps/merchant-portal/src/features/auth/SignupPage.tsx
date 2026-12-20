import { useState, useCallback } from "react";
import { Mail, Lock, ShieldCheck, ArrowRight, MailCheck } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { portalApi, type PortalAuthProvider, type PortalAuthStatus } from "../../api";
import "../../features/auth/auth.css";

interface SignupPageProps {
  onLogin: () => void;
}

const PROVIDER_LABELS: Record<PortalAuthProvider, string> = {
  google: "Google",
  apple: "Apple",
  custom: "Continue with secure sign-in",
};

const PROVIDER_ICONS: Record<PortalAuthProvider, React.ElementType> = {
  google: Mail,
  apple: Lock,
  custom: ShieldCheck,
};

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export default function SignupPage({ onLogin }: SignupPageProps) {
  const [step, setStep] = useState<"email" | "provider" | "submitted">("provider");
  const [email, setEmail] = useState("");
  const [emailError, setEmailError] = useState("");
  const [providerError, setProviderError] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);

  const authStatus = useQuery<PortalAuthStatus>({
    queryKey: ["portal-auth-status"],
    queryFn: portalApi.getAuthStatus,
    retry: false,
  });

  const configuredProviders = Object.entries(authStatus.data?.providers ?? {}).filter(
    ([, configured]) => configured === true
  ) as [PortalAuthProvider, boolean][];

  const validateEmail = useCallback((value: string) => {
    if (!value) return "Email address is required.";
    if (!EMAIL_REGEX.test(value)) return "Please enter a valid email address.";
    return "";
  }, []);

  const handleEmailChange = (value: string) => {
    setEmail(value);
    setEmailError("");
  };

  const handleEmailSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const error = validateEmail(email);
    if (error) {
      setEmailError(error);
      return;
    }
    setStep("provider");
  };

  const handleProviderSelect = (provider: PortalAuthProvider) => {
    setProviderError("");
    setIsSubmitting(true);
    portalApi.startLogin(provider, "signup");
  };

  const handleBack = () => {
    setStep("email");
  };

  return (
    <main className="auth-page" aria-label="Create an ERA account">
      <div className="auth-card">
        {step === "submitted" ? (
          <div className="auth-submitted">
            <div className="auth-brand">
              <div className="auth-brand-mark">E</div>
              <span>ERA</span>
            </div>
            <div className="auth-eyebrow">MERCHANT PORTAL</div>
            <MailCheck className="auth-success-icon" aria-hidden="true" />
            <h1>Access requested.</h1>
            <p className="subtitle">
              Your sign-up request has been recorded. An ERA administrator will review your
              merchant membership and approve access shortly.
            </p>
            <button className="auth-button" type="button" onClick={onLogin}>
              Go to sign in <ArrowRight size={16} />
            </button>
            <p className="auth-footer">
              Already have an account?{" "}
              <button className="auth-link" type="button" onClick={onLogin}>
                Sign in
              </button>
            </p>
          </div>
        ) : step === "provider" ? (
          <form onSubmit={(e) => e.preventDefault()} noValidate>
            <div className="auth-brand">
              <div className="auth-brand-mark">E</div>
              <span>ERA</span>
            </div>
            <div className="auth-eyebrow">MERCHANT PORTAL</div>
            <button className="auth-back" type="button" onClick={handleBack}>
              <span style={{ transform: "rotate(180deg)" }}>{">"}</span>
              Back
            </button>
            <h1>Choose how to sign up</h1>
            <p className="subtitle">
              Verify your email with an identity provider. An administrator must approve your
              merchant access before you can enter the portal.
            </p>
            {authStatus.data?.configured === false && !authStatus.isPending && !authStatus.isError && (
              <div className="auth-notice auth-notice-info" role="status">
                <ShieldCheck size={16} aria-hidden="true" />
                <span style={{ marginLeft: 8 }}>
                  <strong>Secure sign-in is not available yet.</strong>
                  <span style={{ display: "block", marginTop: 4 }}>
                    Contact an ERA administrator to configure an identity provider.
                  </span>
                </span>
              </div>
            )}
            {providerError && (
              <div className="auth-notice auth-notice-error" role="alert">
                {providerError}
              </div>
            )}
            <div className="auth-provider-list">
              {configuredProviders.map(([provider]) => {
                const Icon = PROVIDER_ICONS[provider];
                return (
                  <button
                    key={provider}
                    type="button"
                    className="auth-provider"
                    onClick={() => handleProviderSelect(provider)}
                    disabled={isSubmitting}
                  >
                    <Icon className="auth-provider-icon" aria-hidden="true" />
                    {`Create account with ${PROVIDER_LABELS[provider]}`}
                  </button>
                );
              })}
              {authStatus.data?.providers.custom === true && (
                <button
                  type="button"
                  className="auth-provider auth-provider-primary"
                  onClick={() => handleProviderSelect("custom")}
                  disabled={isSubmitting}
                >
                  <ShieldCheck className="auth-provider-icon" aria-hidden="true" />
                  {PROVIDER_LABELS.custom}
                </button>
              )}
            </div>
            <p className="auth-terms">
              By creating an account you agree to our{" "}
              <a href="/terms" target="_blank" rel="noreferrer">
                Terms of Service
              </a>{" "}
              and{" "}
              <a href="/privacy" target="_blank" rel="noreferrer">
                Privacy Policy
              </a>
              .
            </p>
            <p className="auth-footer">
              Already have an account?{" "}
              <button className="auth-link" type="button" onClick={onLogin}>
                Sign in
              </button>
            </p>
          </form>
        ) : (
          <form onSubmit={handleEmailSubmit} noValidate>
            <div className="auth-brand">
              <div className="auth-brand-mark">E</div>
              <span>ERA</span>
            </div>
            <div className="auth-eyebrow">MERCHANT PORTAL</div>
            <h1>Create an account</h1>
            <p className="subtitle">
              Join ERA to manage payments, transfers, and settlements for your business.
            </p>
            {emailError && (
              <div className="auth-notice auth-notice-error" role="alert">
                {emailError}
              </div>
            )}
            <div className="auth-field">
              <label htmlFor="signup-email">Email address</label>
              <Mail className="auth-field-icon" aria-hidden="true" />
              <input
                id="signup-email"
                type="email"
                autoComplete="email"
                autoCapitalize="none"
                spellCheck={false}
                value={email}
                onChange={(e) => handleEmailChange(e.target.value)}
                placeholder="you@company.com"
                aria-invalid={!!emailError}
                aria-describedby={emailError ? "signup-email-error" : undefined}
              />
              {emailError && (
                <p id="signup-email-error" className="auth-field-error" role="alert">
                  {emailError}
                </p>
              )}
            </div>
            <button
              type="submit"
              className="auth-button"
              disabled={isSubmitting || !email || !!emailError}
            >
              {isSubmitting ? (
                <>
                  <span className="auth-spinner" aria-hidden="true"></span>
                  Checking…
                </>
              ) : (
                <>
                  Continue <ArrowRight size={16} />
                </>
              )}
            </button>
            <p className="auth-terms">
              By creating an account you agree to our{" "}
              <a href="/terms" target="_blank" rel="noreferrer">
                Terms of Service
              </a>{" "}
              and{" "}
              <a href="/privacy" target="_blank" rel="noreferrer">
                Privacy Policy
              </a>
              .
            </p>
            <p className="auth-footer">
              Already have an account?{" "}
              <button className="auth-link" type="button" onClick={onLogin}>
                Sign in
              </button>
            </p>
          </form>
        )}
      </div>
    </main>
  );
}

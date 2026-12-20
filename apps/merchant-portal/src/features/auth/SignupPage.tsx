import { useState, useCallback } from "react";
import { Mail, Lock, ShieldCheck, ArrowRight } from "lucide-react";
import { useNavigate } from "react-router-dom";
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
const PASSWORD_MIN_LENGTH = 8;

export default function SignupPage({ onLogin }: SignupPageProps) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [emailError, setEmailError] = useState("");
  const [passwordError, setPasswordError] = useState("");
  const [error, setError] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);

  const navigate = useNavigate();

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

  const validatePassword = useCallback((value: string) => {
    if (!value) return "Password is required.";
    if (value.length < PASSWORD_MIN_LENGTH) return `Password must be at least ${PASSWORD_MIN_LENGTH} characters.`;
    return "";
  }, []);

  const handleEmailChange = (value: string) => {
    setEmail(value);
    setEmailError("");
  };

  const handlePasswordChange = (value: string) => {
    setPassword(value);
    setPasswordError("");
  };

  const handleSignUp = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    const emailErr = validateEmail(email);
    const passwordErr = validatePassword(password);
    if (emailErr) {
      setEmailError(emailErr);
      return;
    }
    if (passwordErr) {
      setPasswordError(passwordErr);
      return;
    }
    setIsSubmitting(true);
    try {
      const result = await portalApi.register({ email, password });
      if (result.requiresOtp) {
        navigate("/verify-otp", { state: { email, purpose: "signup" } });
      } else {
        navigate("/login");
      }
    } catch (err: unknown) {
      const message =
        err instanceof Error ? err.message : "Sign-up failed. Please try again.";
      setError(message);
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleProviderSelect = (provider: PortalAuthProvider) => {
    portalApi.startLogin(provider, "signup");
  };

  return (
    <main className="auth-page" aria-label="Create an ERA account">
      <div className="auth-card">
        <div className="auth-brand">
          <div className="auth-brand-mark">E</div>
          <span>ERA</span>
        </div>
        <div className="auth-eyebrow">MERCHANT PORTAL</div>
        <h1>Create an account</h1>
        <p className="subtitle">
          Join ERA to manage payments, transfers, and settlements for your business.
        </p>

        {error && (
          <div className="auth-notice auth-notice-error" role="alert">
            {error}
          </div>
        )}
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

        <form onSubmit={handleSignUp} noValidate>
          <div className="auth-field" style={{ position: "relative" }}>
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
          <div className="auth-field" style={{ position: "relative" }}>
            <label htmlFor="signup-password">Password</label>
            <Lock className="auth-field-icon" aria-hidden="true" />
            <input
              id="signup-password"
              type="password"
              autoComplete="new-password"
              value={password}
              onChange={(e) => handlePasswordChange(e.target.value)}
              placeholder="••••••••"
              aria-invalid={!!passwordError}
              aria-describedby={passwordError ? "signup-password-error" : undefined}
            />
            {passwordError && (
              <p id="signup-password-error" className="auth-field-error" role="alert">
                {passwordError}
              </p>
            )}
          </div>
          <button
            type="submit"
            className="auth-button"
            disabled={isSubmitting || !!emailError || !!passwordError || !email || !password}
          >
            {isSubmitting ? (
              <>
                <span className="auth-spinner" aria-hidden="true"></span>
                Creating account…
              </>
            ) : (
              <>
                Create account <ArrowRight size={16} />
              </>
            )}
          </button>
        </form>

        <div className="auth-divider">
          <span>Or continue with</span>
        </div>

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
      </div>
    </main>
  );
}

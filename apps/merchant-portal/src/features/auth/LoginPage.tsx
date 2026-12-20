import { useState } from "react";
import { Mail, Lock, ShieldCheck, ArrowRight, Building2 } from "lucide-react";
import { Link, useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { portalApi, type PortalAuthProvider, type PortalAuthStatus } from "../../api";
import "../../features/auth/auth.css";
import { getPublicAuthLinks } from "./auth-links";

interface LoginPageProps {
  onSignup: () => void;
}

const PROVIDER_LABELS: Record<Exclude<PortalAuthProvider, "custom">, string> = {
  google: "Google",
  apple: "Apple",
  microsoft: "Microsoft",
};

const PROVIDER_ICONS: Record<Exclude<PortalAuthProvider, "custom">, React.ElementType> = {
  google: Mail,
  apple: Lock,
  microsoft: Building2,
};

const SIGN_IN_MESSAGES: Record<string, string> = {
  sign_in_failed: "Sign-in could not be completed. Please try again.",
  sign_in_expired: "Your sign-in request expired. Please start again.",
  verified_email_required: "Your identity provider must return a verified email address.",
  access_not_provisioned:
    "This verified email does not have approved merchant access yet. If you have requested access, wait for an ERA administrator to review it.",
  provider_unavailable:
    "ERA could not reach the configured sign-in provider. Check your connection or try again shortly.",
  authentication_not_configured:
    "Secure sign-in is not configured for this ERA environment. Contact an ERA administrator.",
  membership_required: "No merchant membership found for this email.",
  invalid_credentials: "Invalid email or password.",
  email_not_verified:
    "Please verify your email address before signing in. Check your inbox for a verification message.",
  account_locked:
    "Your account is temporarily locked due to multiple failed login attempts. Please try again later.",
  account_suspended: "This account is not active.",
};

export default function LoginPage({ onSignup }: LoginPageProps) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);

  const navigate = useNavigate();

  const authStatus = useQuery<PortalAuthStatus>({
    queryKey: ["portal-auth-status"],
    queryFn: portalApi.getAuthStatus,
    retry: false,
  });

  const configuredProviders = Object.entries(authStatus.data?.providers ?? {}).filter(
    ([provider, configured]) => provider !== "custom" && configured === true
  ) as [Exclude<PortalAuthProvider, "custom">, boolean][];
  const publicLinks = getPublicAuthLinks();

  const signInError = new URLSearchParams(
    typeof window !== "undefined" ? window.location.search : ""
  ).get("error");
  const signInStatus = new URLSearchParams(
    typeof window !== "undefined" ? window.location.search : ""
  ).get("status");

  const handleProviderSelect = (provider: PortalAuthProvider) => {
    portalApi.startLogin(provider, "login");
  };

  const handleSignIn = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    if (!email || !password) {
      setError("Email and password are required.");
      return;
    }
    setIsSubmitting(true);
    try {
      const result = await portalApi.login({ email, password });
      if (result.requiresOtp) {
        navigate("/verify-otp", { state: { email, purpose: "login" } });
      } else {
        navigate("/");
      }
    } catch (err: unknown) {
      const message =
        err instanceof Error ? err.message : "Sign-in failed. Please try again.";
      setError(message);
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <main className="auth-page" aria-label="Sign in to ERA">
      <div className="auth-card">
        <div className="auth-brand">
          <div className="auth-brand-mark">E</div>
          <span>ERA</span>
        </div>
        <div className="auth-eyebrow">MERCHANT PORTAL</div>
        <h1>Sign in to ERA</h1>
        <p className="subtitle">
          Continue securely with your email and password to open your merchant workspace.
        </p>

        {signInError && (
          <div className="auth-notice auth-notice-error" role="alert">
            {SIGN_IN_MESSAGES[signInError] ?? "Sign-in could not be completed."}
          </div>
        )}
        {signInStatus === "access_request_submitted" && (
          <div className="auth-notice auth-notice-success" role="status">
            Your access request was recorded. An ERA administrator must approve your merchant
            membership before you can sign in.
          </div>
        )}

        <form onSubmit={handleSignIn} noValidate>
          {error && (
            <div className="auth-notice auth-notice-error" role="alert">
              {error}
            </div>
          )}
          <div className="auth-field" style={{ position: "relative" }}>
            <label htmlFor="login-email">Email address</label>
            <Mail className="auth-field-icon" aria-hidden="true" />
            <input
              id="login-email"
              type="email"
              autoComplete="email"
              autoCapitalize="none"
              spellCheck={false}
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@company.com"
            />
          </div>
          <div className="auth-field" style={{ position: "relative" }}>
            <label htmlFor="login-password">Password</label>
            <Lock className="auth-field-icon" aria-hidden="true" />
            <input
              id="login-password"
              type={showPassword ? "text" : "password"}
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="••••••••"
            />
            <button
              className="auth-password-toggle"
              type="button"
              onClick={() => setShowPassword((visible) => !visible)}
              aria-label={showPassword ? "Hide password" : "Show password"}
            >
              {showPassword ? "Hide" : "Show"}
            </button>
          </div>
          <button
            type="submit"
            className="auth-button"
            disabled={isSubmitting || !email || !password}
          >
            {isSubmitting ? (
              <>
                <span className="auth-spinner" aria-hidden="true"></span>
                Signing in…
              </>
            ) : (
              <>
                Sign in <ArrowRight size={16} />
              </>
            )}
          </button>
          <p className="auth-footer">
            <Link to="/forgot-password" className="auth-link">
              Forgot password?
            </Link>
          </p>
        </form>

        {(configuredProviders.length > 0 || authStatus.data?.providers.custom === true) && (
          <>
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
                  >
                    <Icon className="auth-provider-icon" aria-hidden="true" />
                    {`Sign in with ${PROVIDER_LABELS[provider]}`}
                  </button>
                );
              })}
          {authStatus.data?.providers.custom === true && (
            <button
              type="button"
              className="auth-provider auth-provider-primary"
              onClick={() => handleProviderSelect("custom")}
            >
              <ShieldCheck className="auth-provider-icon" aria-hidden="true" />
              Continue with secure sign-in
            </button>
          )}
            </div>
          </>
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
        {authStatus.isError && (
          <div className="auth-notice auth-notice-info" role="status">
            Identity provider availability could not be checked. Email sign-in remains available.
          </div>
        )}

        <p className="auth-footer">
          Don't have an account?{" "}
          <button className="auth-link" type="button" onClick={onSignup}>
            Create an account
          </button>
        </p>
        {import.meta.env.DEV && (
          <div className="auth-demo-preview">
            <p className="auth-demo-preview-text">
              Preview either workspace with fictional data. Nothing is sent to ERA.
            </p>
            <div className="auth-demo-preview-links">
              <Link className="auth-link" to="/demo">
                Open user demo
              </Link>{" "}
              <Link className="auth-link" to="/admin-demo">
                Open admin demo
              </Link>
            </div>
          </div>
        )}
        {(publicLinks.termsUrl || publicLinks.privacyUrl || publicLinks.supportUrl) && (
          <nav className="auth-utility-links" aria-label="Legal and support">
            {publicLinks.termsUrl && (
              <a href={publicLinks.termsUrl} target="_blank" rel="noreferrer">Terms of Service</a>
            )}
            {publicLinks.privacyUrl && (
              <a href={publicLinks.privacyUrl} target="_blank" rel="noreferrer">Privacy Policy</a>
            )}
            {publicLinks.supportUrl && (
              <a href={publicLinks.supportUrl} target="_blank" rel="noreferrer">Help and support</a>
            )}
          </nav>
        )}
      </div>
    </main>
  );
}

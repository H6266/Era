import { useState } from "react";
import { ArrowRight, Lock, Mail, UserRound, Building2 } from "lucide-react";
import { Link, useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { portalApi, type PortalAuthProvider, type PortalAuthStatus } from "../../api";
import "../../features/auth/auth.css";
import { getPublicAuthLinks } from "./auth-links";

interface SignupPageProps {
  onLogin: () => void;
}

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const COUNTRIES = [
  ["GH", "Ghana"],
  ["NG", "Nigeria"],
  ["KE", "Kenya"],
  ["ZA", "South Africa"],
  ["UG", "Uganda"],
  ["TZ", "Tanzania"],
  ["CI", "Cote d'Ivoire"],
  ["SN", "Senegal"],
  ["GB", "United Kingdom"],
  ["US", "United States"],
  ["CA", "Canada"],
  ["AU", "Australia"],
  ["IN", "India"],
  ["AE", "United Arab Emirates"],
];

function getPasswordStrength(password: string): string {
  if (!password) return "Enter a password";
  const classes = [
    /[a-z]/.test(password),
    /[A-Z]/.test(password),
    /\d/.test(password),
    /[^A-Za-z0-9]/.test(password),
  ].filter(Boolean).length;
  if (password.length >= 12 && classes >= 3) return "Strong";
  if (password.length >= 10 && classes >= 2) return "Good";
  if (password.length >= 8) return "Fair";
  return "Weak — use at least 8 characters";
}

export default function SignupPage({ onLogin }: SignupPageProps) {
  const [fullName, setFullName] = useState("");
  const [email, setEmail] = useState("");
  const [countryCode, setCountryCode] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [acceptedPolicies, setAcceptedPolicies] = useState(false);
  const [error, setError] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const navigate = useNavigate();
  const authStatus = useQuery<PortalAuthStatus>({
    queryKey: ["portal-auth-status"],
    queryFn: portalApi.getAuthStatus,
    retry: false,
  });
  const configuredProviders = Object.entries(authStatus.data?.providers ?? {}).filter(
    ([provider, configured]) => provider !== "custom" && configured
  ) as [Exclude<PortalAuthProvider, "custom">, boolean][];
  const providerLabels: Record<Exclude<PortalAuthProvider, "custom">, string> = {
    google: "Google",
    apple: "Apple",
    microsoft: "Microsoft",
  };

  const { termsUrl, privacyUrl, supportUrl } = getPublicAuthLinks();
  const policiesConfigured = Boolean(termsUrl && privacyUrl);
  const policyTestMode =
    !policiesConfigured && import.meta.env.VITE_AUTH_TEST_MODE === "true";
  const canSubmit =
    (policiesConfigured || policyTestMode) &&
    acceptedPolicies &&
    fullName.trim().length > 0 &&
    EMAIL_REGEX.test(email.trim()) &&
    countryCode.length === 2 &&
    password.length >= 8 &&
    password.length <= 128 &&
    password === confirmPassword &&
    !isSubmitting;

  const handleSignUp = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError("");

    if (!policiesConfigured && !policyTestMode) {
      setError("Account registration is unavailable until ERA configures its Terms of Service and Privacy Policy.");
      return;
    }
    if (password !== confirmPassword) {
      setError("The passwords do not match.");
      return;
    }
    if (!canSubmit) return;

    setIsSubmitting(true);
    try {
      const result = await portalApi.register({
        fullName: fullName.trim(),
        email: email.trim().toLowerCase(),
        countryCode,
        password,
        acceptedTerms: policiesConfigured,
        acceptedPrivacy: policiesConfigured,
        ...(policyTestMode ? { testSignupAcknowledged: true } : {}),
      });
      if (result.requiresOtp) {
        navigate("/verify-otp", { state: { email: email.trim().toLowerCase(), purpose: "signup" } });
      } else {
        navigate("/login");
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Account creation failed. Please try again.");
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <main className="auth-page" aria-label="Create an ERA account">
      <section className="auth-card">
        <Link className="auth-brand" to="/login" aria-label="ERA sign in">
          <span className="auth-brand-mark">E</span>
          <span>ERA</span>
        </Link>
        <div className="auth-eyebrow">MERCHANT PORTAL</div>
        <h1>Create an account</h1>
        <p className="subtitle">Start securely managing payments for your business.</p>

        {!policiesConfigured && !policyTestMode && (
          <div className="auth-notice auth-notice-info" role="status">
            Registration is temporarily unavailable while ERA configures its legal policy links.
          </div>
        )}
        {policyTestMode && (
          <div className="auth-notice auth-notice-info" role="status">
            Test mode: legal policies are not configured. This creates a test account without recording legal consent.
          </div>
        )}
        {error && <div className="auth-notice auth-notice-error" role="alert">{error}</div>}

        <form onSubmit={handleSignUp} noValidate>
          <div className="auth-field">
            <label htmlFor="signup-name">Full name</label>
            <UserRound className="auth-field-icon" aria-hidden="true" />
            <input
              id="signup-name"
              name="name"
              type="text"
              autoComplete="name"
              maxLength={200}
              required
              value={fullName}
              onChange={(event) => setFullName(event.target.value)}
              placeholder="Your name"
            />
          </div>
          <div className="auth-field">
            <label htmlFor="signup-email">Email address</label>
            <Mail className="auth-field-icon" aria-hidden="true" />
            <input
              id="signup-email"
              name="email"
              type="email"
              autoComplete="email"
              autoCapitalize="none"
              spellCheck={false}
              maxLength={320}
              required
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              placeholder="you@company.com"
            />
          </div>
          <div className="auth-field">
            <label htmlFor="signup-country">Country</label>
            <select
              id="signup-country"
              name="countryCode"
              autoComplete="country"
              required
              value={countryCode}
              onChange={(event) => setCountryCode(event.target.value)}
            >
              <option value="">Select your country</option>
              {COUNTRIES.map(([code, name]) => (
                <option key={code} value={code}>{name}</option>
              ))}
            </select>
          </div>
          <div className="auth-field">
            <label htmlFor="signup-password">Password</label>
            <Lock className="auth-field-icon" aria-hidden="true" />
            <input
              id="signup-password"
              name="new-password"
              type={showPassword ? "text" : "password"}
              autoComplete="new-password"
              minLength={8}
              maxLength={128}
              required
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              placeholder="At least 8 characters"
            />
            <button
              className="auth-password-toggle"
              type="button"
              onClick={() => setShowPassword((visible) => !visible)}
              aria-label={showPassword ? "Hide password" : "Show password"}
            >
              {showPassword ? "Hide" : "Show"}
            </button>
            <p className="auth-password-strength" aria-live="polite">
              Password strength: <strong>{getPasswordStrength(password)}</strong>
            </p>
          </div>
          <div className="auth-field">
            <label htmlFor="signup-confirm-password">Confirm password</label>
            <input
              id="signup-confirm-password"
              name="confirm-password"
              type={showPassword ? "text" : "password"}
              autoComplete="new-password"
              minLength={8}
              maxLength={128}
              required
              value={confirmPassword}
              onChange={(event) => setConfirmPassword(event.target.value)}
              aria-invalid={Boolean(confirmPassword && password !== confirmPassword)}
              aria-describedby={confirmPassword && password !== confirmPassword ? "signup-password-mismatch" : undefined}
              placeholder="Re-enter your password"
            />
            {confirmPassword && password !== confirmPassword && (
              <p id="signup-password-mismatch" className="auth-field-error" role="alert">
                The passwords do not match.
              </p>
            )}
          </div>

          <label className="auth-consent">
            <input
              type="checkbox"
              checked={acceptedPolicies}
              disabled={!policiesConfigured && !policyTestMode}
              onChange={(event) => setAcceptedPolicies(event.target.checked)}
              required
            />
            <span>
              {policyTestMode ? (
                "I understand this is a test signup and no Terms or Privacy consent will be recorded."
              ) : (
                <>
                  I agree to the{" "}
                  {termsUrl ? <a href={termsUrl} target="_blank" rel="noreferrer">Terms of Service</a> : "Terms of Service"}
                  {" "}and{" "}
                  {privacyUrl ? <a href={privacyUrl} target="_blank" rel="noreferrer">Privacy Policy</a> : "Privacy Policy"}.
                </>
              )}
            </span>
          </label>

          <button type="submit" className="auth-button" disabled={!canSubmit}>
            {isSubmitting ? (
              <>
                <span className="auth-spinner" aria-hidden="true" />
                Creating account…
              </>
            ) : (
              <>Create account <ArrowRight size={16} aria-hidden="true" /></>
            )}
          </button>
        </form>

        {configuredProviders.length > 0 && (
          <>
            <div className="auth-divider"><span>Or sign up with</span></div>
            <div className="auth-provider-list">
              {configuredProviders.map(([provider]) => (
                <button
                  key={provider}
                  type="button"
                  className="auth-provider"
                  onClick={() => portalApi.startLogin(provider, "signup")}
                >
                  {provider === "microsoft" ? (
                    <Building2 className="auth-provider-icon" aria-hidden="true" />
                  ) : provider === "google" ? (
                    <Mail className="auth-provider-icon" aria-hidden="true" />
                  ) : (
                    <Lock className="auth-provider-icon" aria-hidden="true" />
                  )}
                  {`Continue with ${providerLabels[provider]}`}
                </button>
              ))}
            </div>
          </>
        )}

        <p className="auth-footer">
          Already have an account?{" "}
          <button className="auth-link" type="button" onClick={onLogin}>Sign in</button>
        </p>
        {supportUrl && (
          <nav className="auth-utility-links" aria-label="Support">
            <a href={supportUrl} target="_blank" rel="noreferrer">Help and support</a>
          </nav>
        )}
      </section>
    </main>
  );
}

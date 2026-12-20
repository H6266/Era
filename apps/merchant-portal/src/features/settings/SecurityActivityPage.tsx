import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { portalApi, type PortalAuthProvider } from "../../api";
import { Card, CardHeader } from "../../components/ui/Card";
import { PageHeader } from "../../components/ui/PageHeader";
import { usePortalSession } from "../../session-context";
import { useNavigate } from "react-router-dom";
import { startRegistration } from "@simplewebauthn/browser";

const eventLabels: Record<string, string> = {
  login_started: "Sign-in started",
  login_succeeded: "Signed in",
  login_denied: "Sign-in denied",
  signup_requested: "Access requested",
  logout: "Signed out",
  identity_linked: "Sign-in method linked",
  identity_unlinked: "Sign-in method unlinked"
};
const providerLabels: Record<PortalAuthProvider, string> = {
  google: "Google",
  apple: "Apple",
  microsoft: "Microsoft",
  custom: "Configured provider",
};
const linkedProviderLabels: Record<PortalAuthProvider | "password" | "other", string> = {
  ...providerLabels,
  password: "Email and password",
  other: "Other identity",
};
function isExternalProvider(
  provider: PortalAuthProvider | "password" | "other"
): provider is Exclude<PortalAuthProvider, "custom"> {
  return provider === "google" || provider === "apple" || provider === "microsoft";
}

function formatDate(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? "Unavailable"
    : new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(date);
}

export default function SecurityActivityPage() {
  const session = usePortalSession();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [linkError, setLinkError] = useState("");
  const [enrollment, setEnrollment] = useState<{
    methodId: string;
    secret: string;
    provisioningUri: string;
  } | null>(null);
  const [totpCode, setTotpCode] = useState("");
  const [recoveryCode, setRecoveryCode] = useState("");
  const [recoveryCodes, setRecoveryCodes] = useState<string[]>([]);
  const [removeCode, setRemoveCode] = useState("");
  const [securityError, setSecurityError] = useState("");
  const [securityStatus, setSecurityStatus] = useState("");
  const activityQuery = useQuery({
    queryKey: ["portal-auth-activity"],
    queryFn: portalApi.getAuthActivity,
    retry: false
  });
  const authStatus = useQuery({
    queryKey: ["portal-auth-status"],
    queryFn: portalApi.getAuthStatus,
    retry: false,
  });
  const identitiesQuery = useQuery({
    queryKey: ["portal-identities"],
    queryFn: portalApi.getIdentities,
    retry: false,
  });
  const mfaQuery = useQuery({
    queryKey: ["portal-mfa-methods"],
    queryFn: portalApi.getMfaMethods,
    retry: false,
  });
  const sessionsQuery = useQuery({
    queryKey: ["portal-auth-sessions"],
    queryFn: portalApi.getSessions,
    retry: false,
  });
  const unlinkIdentity = useMutation({
    mutationFn: (provider: Exclude<PortalAuthProvider, "custom">) =>
      portalApi.unlinkIdentity(provider, session.csrfToken),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["portal-identities"] }),
  });
  const revokeSession = useMutation({
    mutationFn: (id: string) => portalApi.revokeSession(id, session.csrfToken),
    onSuccess: async (_result, sessionId) => {
      await queryClient.invalidateQueries({ queryKey: ["portal-auth-sessions"] });
      if (sessionsQuery.data?.sessions.some((record) => record.id === sessionId && record.isCurrent)) {
        await queryClient.invalidateQueries({ queryKey: ["portal-session"] });
        navigate("/login", { replace: true });
      }
    },
  });
  const linkIdentity = async (provider: Exclude<PortalAuthProvider, "custom">) => {
    setLinkError("");
    try {
      const { authorizationUrl } = await portalApi.startIdentityLink(provider, session.csrfToken);
      window.location.assign(authorizationUrl);
    } catch (error) {
      setLinkError(error instanceof Error ? error.message : "Could not start identity linking.");
    }
  };
  const unlinkIdentityByProvider = (
    provider: PortalAuthProvider | "password" | "other"
  ) => {
    if (isExternalProvider(provider)) unlinkIdentity.mutate(provider);
  };
  const enrollTotp = async () => {
    setSecurityError("");
    setSecurityStatus("");
    try {
      const result = await portalApi.enrollMfaTotp({ name: "Authenticator app" }, session.csrfToken);
      setEnrollment(result);
      setSecurityStatus("Scan the QR URI or enter the secret in your authenticator app, then verify a current code.");
      await queryClient.invalidateQueries({ queryKey: ["portal-mfa-methods"] });
    } catch (error) {
      setSecurityError(error instanceof Error ? error.message : "Could not start TOTP enrollment.");
    }
  };
  const verifyTotp = async () => {
    if (!enrollment) return;
    setSecurityError("");
    try {
      await portalApi.verifyMfaTotp(
        { methodId: enrollment.methodId, code: totpCode },
        session.csrfToken
      );
      setEnrollment(null);
      setTotpCode("");
      setSecurityStatus("Authenticator app verified. Multi-factor authentication is now required at sign-in.");
      await queryClient.invalidateQueries({ queryKey: ["portal-mfa-methods"] });
    } catch (error) {
      setSecurityError(error instanceof Error ? error.message : "The authenticator code was rejected.");
    }
  };
  const generateRecoveryCodes = async () => {
    setSecurityError("");
    try {
      const result = await portalApi.createMfaRecoveryCodes(recoveryCode, session.csrfToken);
      setRecoveryCodes(result.codes);
      setRecoveryCode("");
      setSecurityStatus(result.message);
    } catch (error) {
      setSecurityError(error instanceof Error ? error.message : "Could not generate recovery codes.");
    }
  };
  const removeMfa = async (methodId: string) => {
    setSecurityError("");
    try {
      await portalApi.removeMfaMethod(methodId, removeCode || undefined, session.csrfToken);
      setRemoveCode("");
      setSecurityStatus("Authenticator method removed.");
      await queryClient.invalidateQueries({ queryKey: ["portal-mfa-methods"] });
    } catch (error) {
      setSecurityError(error instanceof Error ? error.message : "Could not remove the MFA method.");
    }
  };
  const enrollPasskey = async () => {
    setSecurityError("");
    setSecurityStatus("");
    try {
      const optionsJSON = await portalApi.getWebAuthnRegistrationOptions(session.csrfToken);
      const response = await startRegistration({ optionsJSON });
      await portalApi.verifyWebAuthnRegistration("Passkey", response, session.csrfToken);
      setSecurityStatus("Passkey added and verified. ERA will require it as a second factor at sign-in.");
      await queryClient.invalidateQueries({ queryKey: ["portal-mfa-methods"] });
    } catch (error) {
      setSecurityError(error instanceof Error ? error.message : "Passkey registration failed.");
    }
  };
  const linkedProviders = new Set<Exclude<PortalAuthProvider, "custom">>(
    (identitiesQuery.data ?? [])
      .map((identity) => identity.provider)
      .filter(
        (provider): provider is Exclude<PortalAuthProvider, "custom"> =>
          provider === "google" || provider === "apple" || provider === "microsoft"
      )
  );
  const configuredProviders: Exclude<PortalAuthProvider, "custom">[] = Object.entries(authStatus.data?.providers ?? {})
    .filter(([provider, configured]) => provider !== "custom" && configured)
    .map(([provider]) => provider as Exclude<PortalAuthProvider, "custom">);

  return (
    <div className="page-wrap">
      <PageHeader
        eyebrow="ACCOUNT SECURITY"
        title="Sign-in activity"
        description="Review recent sign-in and access-request events associated with your verified email."
      />
      <Card>
        <CardHeader
          title="Sign-in methods"
          description="Linking requires an active ERA session. Keep another recovery method before unlinking a provider."
        />
        {identitiesQuery.isError && (
          <div className="table-state table-error" role="alert">{identitiesQuery.error.message}</div>
        )}
        {identitiesQuery.data?.map((identity) => (
          <div className="auth-security-method" key={`${identity.provider}-${identity.linkedAt}`}>
            <span>{linkedProviderLabels[identity.provider]}</span>
            <span>Linked {formatDate(identity.linkedAt)}</span>
            {isExternalProvider(identity.provider) && (
              <button
                type="button"
                className="auth-link"
                disabled={unlinkIdentity.isPending}
                onClick={() => unlinkIdentityByProvider(identity.provider)}
              >
                Unlink
              </button>
            )}
          </div>
        ))}
        {unlinkIdentity.isError && (
          <div className="auth-notice auth-notice-error" role="alert">
            {unlinkIdentity.error.message}
          </div>
        )}
        {linkError && <div className="auth-notice auth-notice-error" role="alert">{linkError}</div>}
        {configuredProviders.filter((provider) => !linkedProviders.has(provider)).map((provider) => (
          <button
            key={provider}
            type="button"
            className="auth-provider"
            disabled={identitiesQuery.isPending}
            onClick={() => void linkIdentity(provider)}
          >
            Link {providerLabels[provider]}
          </button>
        ))}
      </Card>
      <Card>
        <CardHeader
          title="Multi-factor authentication"
          description="TOTP secrets are encrypted at rest. A verified authenticator is required after the primary sign-in step."
        />
        {mfaQuery.isError && (
          <div className="table-state table-error" role="alert">{mfaQuery.error.message}</div>
        )}
        {mfaQuery.data?.methods.map((method) => (
          <div className="auth-security-method" key={method.id}>
            <span>{method.name} ({method.methodType})</span>
            <span>{method.isVerified ? "Verified" : "Needs verification"}</span>
            {method.methodType === "totp" && method.isVerified && (
              <>
                <label htmlFor={`remove-code-${method.id}`}>Current code to remove</label>
                <input
                  id={`remove-code-${method.id}`}
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={6}
                  value={removeCode}
                  onChange={(event) => setRemoveCode(event.target.value.replace(/\D/g, ""))}
                />
              </>
            )}
            {(method.isVerified || method.methodType === "totp") && (
              <button
                type="button"
                className="auth-link"
                disabled={method.methodType === "totp" && removeCode.length !== 6}
                onClick={() => void removeMfa(method.id)}
              >
                Remove
              </button>
            )}
          </div>
        ))}
        {!mfaQuery.data?.methods.some((method) => method.methodType === "totp" && method.isVerified) && !enrollment && (
          <button type="button" className="auth-button" onClick={() => void enrollTotp()}>
            Set up authenticator
          </button>
        )}
        <button type="button" className="auth-provider" onClick={() => void enrollPasskey()}>
          Add a passkey
        </button>
        {enrollment && (
          <div className="auth-mfa-enrollment">
            <p>Provisioning URI</p>
            <code>{enrollment.provisioningUri}</code>
            <p>Manual setup secret: <strong>{enrollment.secret}</strong></p>
            <label htmlFor="enroll-totp-code">6-digit authenticator code</label>
            <input
              id="enroll-totp-code"
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              value={totpCode}
              onChange={(event) => setTotpCode(event.target.value.replace(/\D/g, ""))}
            />
            <button type="button" className="auth-button" disabled={totpCode.length !== 6} onClick={() => void verifyTotp()}>
              Verify authenticator
            </button>
          </div>
        )}
        {mfaQuery.data?.methods.some((method) => method.methodType === "totp" && method.isVerified) && (
          <div className="auth-mfa-enrollment">
            <label htmlFor="recovery-code-authenticator">Current authenticator code to generate recovery codes</label>
            <input
              id="recovery-code-authenticator"
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              value={recoveryCode}
              onChange={(event) => setRecoveryCode(event.target.value.replace(/\D/g, ""))}
            />
            <button type="button" className="auth-button" disabled={recoveryCode.length !== 6} onClick={() => void generateRecoveryCodes()}>
              Generate new recovery codes
            </button>
          </div>
        )}
        {securityError && <div className="auth-notice auth-notice-error" role="alert">{securityError}</div>}
        {securityStatus && <div className="auth-notice auth-notice-info" role="status">{securityStatus}</div>}
        {recoveryCodes.length > 0 && (
          <div className="auth-mfa-recovery-codes" aria-label="Recovery codes">
            {recoveryCodes.map((code) => <code key={code}>{code}</code>)}
          </div>
        )}
      </Card>
      <Card>
        <CardHeader
          title="Active sessions"
          description="Review devices and locations where your account has an active session."
        />
        {sessionsQuery.isPending && <div className="table-state">Loading sessions…</div>}
        {sessionsQuery.isError && <div className="table-state table-error" role="alert">{sessionsQuery.error.message}</div>}
        {sessionsQuery.data?.sessions.map((record) => (
          <div className="auth-security-method" key={record.id}>
            <span>{record.isCurrent ? "This device" : record.userAgent || "Unknown device"}</span>
            <span>{record.ipAddress || "IP unavailable"} · Last seen {formatDate(record.lastSeenAt)}</span>
            <span>Expires {formatDate(record.expiresAt)}</span>
            <button
              type="button"
              className="auth-link"
              disabled={revokeSession.isPending}
              onClick={() => revokeSession.mutate(record.id)}
            >
              Revoke
            </button>
          </div>
        ))}
        {revokeSession.isError && (
          <div className="auth-notice auth-notice-error" role="alert">{revokeSession.error.message}</div>
        )}
      </Card>
      <Card>
        <CardHeader
          title="Recent activity"
          description="Only your own sign-in activity is shown. Credentials and provider tokens are never included."
        />
        {activityQuery.isPending && <div className="table-state">Loading sign-in activity…</div>}
        {activityQuery.isError && <div className="table-state table-error" role="alert">{activityQuery.error.message}</div>}
        {activityQuery.data && activityQuery.data.length === 0 && (
          <div className="table-state">No sign-in activity has been recorded yet.</div>
        )}
        {activityQuery.data && activityQuery.data.length > 0 && (
          <div className="responsive-table-wrap">
            <table className="data-table">
              <thead>
                <tr><th>Activity</th><th>Provider</th><th>Result</th><th>Details</th><th>Time</th></tr>
              </thead>
              <tbody>
                {activityQuery.data.map((event, index) => (
                  <tr key={`${event.request_id}-${index}`}>
                    <td>{eventLabels[event.event] ?? "Account activity"}</td>
                    <td>{linkedProviderLabels[event.provider]}</td>
                    <td>{event.outcome}</td>
                    <td>{event.reason_code?.replaceAll("_", " ") ?? "—"}</td>
                    <td>{formatDate(event.created_at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}

# ERA Authentication Implementation Plan

## Scope and audit baseline

This plan organizes the requested work into exactly four implementation phases.
Each phase is a gate: complete its implementation, tests, documentation, and
acceptance checks before beginning the next phase. External identity and
delivery services must not be reported as operational until configured with
owner-supplied credentials and verified against the real provider.

## Execution status — 2026-12-20

Phase 1 is complete. In addition to the auth-page and proxy work below,
password signup and login now create a short-lived onboarding-only session for
verified users without active memberships. The session has no merchant
membership or scopes, and its routes only allow the user to view or create one
business/KYB draft. Draft creation is transactional and creates a suspended
merchant; the portal confines that session to a responsive onboarding form.

Validation: all 32 merchant-portal tests pass, including signup-to-onboarding
routing and the business-draft UI; the portal production build and API
TypeScript check/build pass; `git diff --check` passes. After approval, the
schema was applied to the confirmed non-production local database. The
database-backed Stage 4 test passed the onboarding cookie/session restoration,
CSRF, persisted draft, duplicate submission, and no-membership/no-financial-
session assertions. It then exposed a pre-existing, incomplete TOTP verification
handler; a narrow fix now validates the client-returned TOTP secret against its
stored hash and validates the code, but the full Stage 4 suite could not be
rerun because the local database and other services were no longer available.
This remaining validation limitation is outside the Phase 1 acceptance gate.
The portal and API were verified responding on ports 8080 and 8081 during
validation; those processes have since stopped.

Phase 2 has started and is in progress. This batch replaces OTP randomness
with cryptographic generation, invalidates older outstanding codes/link
tokens, counts failed email/SMS OTP attempts, adds hashed account/IP delivery
limits and cooldowns, makes SMTP delivery bounded and truthful without
logging secrets, sends signup verification and password-recovery links, and
uses the explicit Twilio SDK with E.164 validation and a bounded request
timeout. Portal coverage is now 33 passing tests; portal/API type checks and
builds pass, and `git diff --check` passes. The API Stage 4 integration test
has new coverage for OTP attempts/replay, account/IP cooldowns, recovery and
email-link replay, and Ghana E.164 handling, but could not be run because
PostgreSQL/Redis/Kafka are currently unavailable. Redocly reports no errors in
the new auth operations; its overall lint still fails on two pre-existing
operations without security declarations.

The Phase 2 exit gate is not met: no SMTP or Twilio credentials/test recipient
were provided, so real delivery and provider rejection/timeout behavior have
not been exercised. Email delivery is still synchronous (bounded by transport
timeouts), with no durable retry queue or bounce webhook handling. Do not
describe email or SMS as operational or begin Phase 3 until the remaining
durable-delivery and real-provider validation decisions/gates are resolved.

### Phase 3/4 implementation follow-up

The current working tree adds Microsoft Entra single-tenant OIDC, explicit
provider linking/unlinking, encrypted TOTP storage, TOTP/recovery-code login
challenges, WebAuthn passkeys, recent-session checks for authentication-factor
changes, device/session metadata and revocation, and `operator`/`auditor`
merchant roles. The portal now exposes Microsoft sign-in, identity controls,
TOTP/recovery-code setup, passkey registration/challenge, and active-session
management. The schema and OpenAPI/merchant-portal documentation were updated.

This is **not a Phase 3 or Phase 4 completion declaration**. Workspace
type-checking currently passes, but the latest implementation still needs
focused automated tests, schema application and database-backed integration
tests. No Microsoft/Google/Apple provider credentials were supplied, so no
real-provider sign-in or linking flow has been verified. Existing TOTP
records stored only as one-way hashes cannot be migrated into decryptable
secrets; the schema disables those factors and clears the hash while retaining
the method record, so affected users must re-enroll. Ghana is the initial
beneficial-ownership jurisdiction, but its required fields await
legal/product confirmation. The
operator selected metadata-only as a temporary KYB document approach;
production file storage still needs a provider/region/encryption/access-policy
decision.
The existing onboarding/KYB code must not be represented as satisfying those
outstanding Phase 4 requirements.

The audit reviewed the current portal, API, database schema, environment
example, onboarding routes, and related documentation. The repository has
pre-existing uncommitted authentication changes; those changes are part of the
audit baseline and must be preserved and reviewed before any implementation
edits. This plan does not declare those working-tree changes complete.

### Existing foundation

- The portal already has sign-in, signup, email OTP, email verification,
  password recovery, a shared session check, and role-scope-protected
  workspace routes.
- The API already stores password credentials and consent, uses scrypt for
  password hashing, supports email OTP and recovery tokens, manages
  cookie-backed sessions, and has generic OIDC plus Google and Apple provider
  configuration.
- PostgreSQL already has portal identity, credential, session, OTP, MFA,
  membership, KYB, document, invitation, and audit-related tables.
- Business onboarding routes already cover profiles, KYB transitions,
  documents, invitations, and onboarding status.
- Existing validation entry points include the portal tests/build and API
  `api.test`, `stage4.test`, `stage5.test`, and production-safety tests.

### Gaps and risks to resolve

- Verified password signup/login use an explicit restricted onboarding route
  without automatic membership; its persisted flow and financial-access
  boundary passed the database-backed assertions.
- OTP generation currently uses `Math.random()`. The attempt limit is not
  incremented for incorrect guesses because lookup requires a matching token
  hash. Resend cooldowns and server-side throttles need explicit verification.
- Development email/SMS paths log message contents and return an accepted
  result; that behavior must never be treated as production delivery. Email
  delivery is synchronous SMTP without a durable retry queue or bounce
  processing. Phone delivery calls Twilio dynamically, but Twilio is not an
  API package dependency.
- Verification-token helpers exist, but registration sends OTP rather than a
  verification link; the current email templates do not construct the reset
  URL expected by the portal reset page.
- OIDC has Authorization Code + PKCE, state, nonce, issuer/audience processing,
  and callback validation for generic OIDC, Google, and Apple. Microsoft is
  absent. There is no user-facing provider-link/unlink flow; membership
  provisioning is not a substitute for secure account linking.
- The signup page does not offer social providers. Routes for `/verify-phone`,
  `/mfa`, `/auth/callback`, and `/onboarding` are not currently present as
  portal routes. The SPA's OAuth callback is currently handled server-side at
  `/auth/oidc/...`.
- TOTP enrollment stores only a hash of the secret, while its verification
  endpoint intentionally returns `secret_required`; there is no completed TOTP
  verification or MFA login challenge. Passkeys/WebAuthn are not implemented.
- Sessions have an eight-hour expiry and revocation endpoints, but device
  metadata, refresh rotation/reuse detection, and MFA enforcement for sensitive
  changes are not complete. Existing portal roles are owner/admin/developer/
  finance/viewer rather than the requested finer-grained permission model.
- The local portal's default port is 5173 while the API also uses 8080 and the
  Vite proxy targets 8080. Running the portal itself on 8080 collides with that
  API/proxy arrangement; settle the frontend/API origin and port configuration
  before relying on local end-to-end auth testing.
- The checked-in `.env.example` contains blank provider/delivery credentials
  and currently documents Google, Apple, and generic OIDC, but not Microsoft.
  Production policy URLs/versions and permanent HTTPS callback origins also
  require operator configuration.

## Phase 1 — Premium signup, login, and account experience

### Files and components in scope

- Portal: `apps/merchant-portal/src/App.tsx`,
  `apps/merchant-portal/src/api.ts`,
  `apps/merchant-portal/src/features/auth/LoginPage.tsx`,
  `SignupPage.tsx`, `OtpVerifyPage.tsx`, `EmailVerifyPage.tsx`,
  `ForgotPasswordPage.tsx`, `ResetPasswordPage.tsx`, and `auth.css`.
- Backend/account records: `packages/api/src/routes/auth.ts`,
  `packages/api/src/lib/auth-password.ts`,
  `packages/engine/src/schema.sql`, and auth route registration in
  `packages/api/src/index.ts`.
- Focused validation: `apps/merchant-portal/src/App.test.tsx`,
  `apps/merchant-portal/src/api.test.ts`, and
  `packages/api/src/__tests__/stage4.test.ts`.
- Directly related setup documentation: `docs/merchant-portal.md`,
  `.env.example`, and auth-related paths in `docs/openapi.yaml`.

### Implementation and gate

1. Reconcile current uncommitted work, then establish route and API contracts
   for direct page loads, refresh, logged-in redirects, session restoration,
   and protected routes. Align the local portal/API origin so the portal proxy
   cannot point back at the portal itself.
2. Refine the ERA-branded login/signup/recovery UI and accessibility, loading,
   validation, keyboard, and network-error behavior. Add social buttons only
   for providers the server reports configured; add no simulated provider
   success.
3. Keep signup writes server-authoritative: normalized unique email, secure
   password hashing, consent versions/timestamps, and unverified account
   status. Resolve the product/backend transition from a newly verified
   individual account to business onboarding without silently granting
   merchant access.
4. Ensure an error or failed request never renders a successful registration
   or login state. Do not bypass email verification or fabricate credentials
   while delivery functionality is pending.
5. Run focused portal tests and API tests, then portal/API type checks/builds.

**Exit gate:** responsive, keyboard-accessible pages and refresh-safe routes
work; account creation persists actual backend records and consent; password
login authenticates only an eligible account; protected routes remain blocked
without a server session. Signup-to-workspace behavior has an explicitly
authorized membership/onboarding path. No production success is claimed for
email- or provider-dependent steps that Phase 2 or Phase 3 has not enabled.

## Phase 2 — Real email, OTP, phone verification, and password recovery

### Files and components in scope

- Delivery and token services: `packages/api/src/lib/email.ts`,
  `packages/api/src/lib/sms.ts`, `packages/api/src/lib/auth-password.ts`,
  `packages/api/src/routes/auth.ts`, and, if durable retries are selected,
  `packages/worker/src/**` plus the existing outbox/job conventions.
- Persistence/contracts: `packages/engine/src/schema.sql`,
  `docs/openapi.yaml`, `.env.example`, and delivery/auth configuration in
  `packages/api/src/index.ts`.
- Portal flows: `OtpVerifyPage.tsx`, `EmailVerifyPage.tsx`,
  `ForgotPasswordPage.tsx`, `ResetPasswordPage.tsx`, and `api.ts`.
- Tests/docs: `packages/api/src/__tests__/stage4.test.ts`,
  related auth tests, `docs/merchant-portal.md`, and provider setup guidance.

### Implementation and gate

1. Retain one SMTP/provider abstraction unless a documented operational need
   justifies a different provider. Use owner-supplied credentials from a secret
   manager/environment; document sender-domain verification, SPF, DKIM, DMARC,
   and the configured webhook/bounce capability. Never claim delivery on a
   provider rejection.
2. Replace OTP randomness with a cryptographically secure generator. Correct
   attempt accounting, expiry, single-use/replay behavior, resend cooldowns,
   and per-account/IP rate limits. Store only protected token representations;
   never return codes or put them in logs.
3. Wire real verification links and password-reset links to their portal routes.
   Keep tokens single-use, short-lived, and protected at rest. Preserve
   enumeration-resistant responses and ensure provider failures do not expose
   whether an account exists.
4. Make email delivery resilient with durable, idempotent jobs and bounded
   retries if supported by existing worker/outbox patterns. Persist safe
   delivery outcomes for operations; do not block account database writes on
   an unbounded provider call.
5. Implement the configured SMS provider using an explicit dependency and
   verified E.164 handling, including Ghanaian `+233`. Mark phone verification
   unavailable until real credentials and a successful provider test exist.
6. Exercise accepted, rejected, timeout, retry, expired, reused, throttled, and
   incorrect-code paths with focused tests; run a real provider sandbox test
   only when credentials and test recipients are supplied.

**Exit gate:** a configured real provider delivers an email, a real delivered
code/link verifies the appropriate account, recovery changes the password and
revokes sessions, failure is reported truthfully, and rate/attempt controls
pass. SMS is separately labeled awaiting configuration until its real
provider has been exercised; no development console output is counted as
delivery.

## Phase 3 — Google, Apple, and Microsoft identity

### Files and components in scope

- OIDC integration: `packages/api/src/index.ts`,
  `packages/api/src/lib/auth.ts`, `packages/api/src/routes/auth.ts`,
  `packages/engine/src/schema.sql`, and provider configuration in
  `.env.example`.
- Portal: `LoginPage.tsx`, `SignupPage.tsx`, `App.tsx`, `api.ts`, and a
  dedicated callback route/component if the chosen architecture needs one.
- Contracts and validation: `docs/openapi.yaml`,
  `packages/api/src/__tests__/api.test.ts`, focused provider integration tests,
  and `docs/merchant-portal.md`.

### Implementation and gate

1. Extend the existing Authorization Code + PKCE design to Microsoft Entra ID
   with explicit personal/work-school account and authority/issuer policy.
   Preserve provider-specific Apple response handling and account for Apple
   only returning a name on initial authorization.
2. Review state, nonce, PKCE, callback allowlists, issuer/audience/signature/
   expiry checks, verified email handling, cookie behavior, and error logging
   across all three provider flows.
3. Implement explicit authenticated account linking and unlinking. Require
   proof of control of the existing ERA account and preserve at least one
   recovery method. Do not merge based only on equal email addresses or grant
   business/administrative access based on a provider email domain.
4. Show consistent official provider marks only when that provider is
   structurally configured. Keep missing or unverified integrations marked
   unavailable.
5. Cover invalid state/nonce/signature/issuer/audience, expiry, callback
   mismatch, duplicate identity, linking, unlinking, provider outage, and
   redirect handling. Test each real provider with its actual credentials and
   official test setup before describing it as operational.

**Exit gate:** each configured Google, Apple, and Microsoft flow has passed
real-provider sign-in and correct ERA identity/session checks; automated
negative tests reject invalid callbacks/tokens; linking requires proof of
existing account control. A provider without supplied credentials remains
explicitly unconfigured, not a phase-completion claim.

## Phase 4 — Financial-grade security, business onboarding, and production

### Files and components in scope

- Security/auth services: `packages/api/src/routes/auth.ts`,
  `packages/api/src/lib/auth.ts`, `packages/api/src/lib/auth-password.ts`,
  `packages/api/src/routes/business-onboarding.ts`,
  `packages/api/src/lib/business-onboarding.ts`, and
  `packages/engine/src/schema.sql`.
- Portal and authorization: `apps/merchant-portal/src/App.tsx`,
  `session-context.tsx`, auth/security/onboarding pages, and
  `apps/merchant-portal/src/api.ts`.
- Deployment/contracts/testing: `.env.example`, `docs/merchant-portal.md`,
  `docs/openapi.yaml`, production setup guidance, and focused API/portal
  security and integration tests.

### Implementation and gate

1. Complete TOTP with an encrypted, recoverable secret representation and
   verified enrollment/login challenge; keep recovery codes hashed and
   single-use. Implement WebAuthn/passkeys using a maintained library, and
   only advertise SMS as an MFA factor when configured and tested. Require
   step-up verification for sensitive authentication-method changes.
2. Harden session/device management: expiry, logout/revoke-all, session
   metadata and listing, new-login/security events, appropriate CSRF, and
   refresh-token rotation/reuse detection if refresh tokens are introduced.
   Keep long-lived secrets out of browser storage and preserve separate admin
   authentication/authorization.
3. Connect verified individual users to onboarding routes. Implement supported
   business types, authorized representative/beneficial ownership data,
   protected document storage/access, explicit KYB review states, and
   invitations. Expand backend-enforced roles/permissions only with a
   migration and compatibility mapping from existing roles; do not auto-approve
   a business or grant financial privileges on account creation.
4. Complete tenant isolation, server-side permission checks, rate limits,
   brute-force protection, audit events, and security review. Add the exact
   production environment-variable reference and setup steps for the selected
   delivery and identity providers, stable HTTPS domains, callback allowlists,
   cookie settings, and secret-manager separation across local/staging/
   production.
5. Run focused tests plus the integration suites available in CI, including
   database-backed auth, role/tenant isolation, CSRF, rate limits, session
   revocation/expiry, invitations, KYB access, and configured external
   provider scenarios.

**Exit gate:** real MFA enrollment and challenge, revocable audited sessions,
server-enforced business roles and tenant isolation, secure KYB/invitation
flows, documented production configuration, and all required configured
integration tests pass. Production launch remains blocked by absent provider
credentials, unverified domains/callbacks, or incomplete certification; this
plan does not certify ERA for live payment processing.

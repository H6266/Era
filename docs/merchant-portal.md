# ERA Merchant Portal

The Merchant Portal is a same-origin React application in
`apps/merchant-portal`. Its pages are connected only as the supporting
merchant APIs become available. Missing financial data is described as
unavailable; the application does not invent balances, transaction totals, or
settlement outcomes. The Operations Centre is intentionally not part of this
merchant application.

## Current implementation status

| Area | API support | Portal status |
| --- | --- | --- |
| Human sign-in and merchant membership | OIDC start/callback, session, logout, and merchant selection are implemented | Foundation implemented; requires provider configuration and provisioned memberships |
| Identity linking | Google, Apple, and Microsoft account linking/unlinking with recent-session and CSRF checks | Implemented; provider callback testing and credentials are still required |
| MFA and session security | Encrypted TOTP, recovery codes, WebAuthn passkeys, login challenges, session metadata and revocation | Implemented in code; requires schema migration, configured encryption key, and database-backed verification |
| Business KYB | Profiles, KYB states, invitations, and document metadata | Existing onboarding foundation; Ghana is the initial ownership scope, but required fields await legal/product confirmation; production file storage is not configured |
| Merchant overview | `GET /merchant/summary` returns transaction counts and ledger-derived captured/refunded totals grouped by currency | Connected; no available-balance or external-payout claims |
| Transactions | `GET /payments` provides merchant-scoped pagination and status, currency, date, amount, and text filters; `GET /payments/:id` provides the current record and refund capacity | Connected; full provider-attempt and event history is unavailable |
| Refunds | `GET /refunds` lists tracked requests and legacy ledger aggregates; `POST /payments/:id/refund` reserves capacity and uses idempotency | Connected for authorized roles; ambiguous outcomes are not retried and block new refunds until verified |
| API keys | List, audit, create, rotate, and revoke endpoints | Connected; secrets are displayed once and cleared when the view closes |
| Webhooks | Endpoint management, delivery history, and failed-delivery replay | Connected; replay is an explicit user action |
| Settlements | Merchant-scoped batch list and detail | Connected; records do not prove an external payout and do not include settlement line items |
| Refund settings | Create/read/update merchant refund policy endpoints | Connected for roles with `policies:read` or `policies:write` |
| Transfers | Create, verify, list, and detail merchant-scoped transfer endpoints | Connected; external payout confirmation is not claimed |
| Disputes | Create, list, detail, accept, contest, and resolve chargeback endpoints | Connected for roles with `chargebacks:write`; evidence and provider deadlines remain externally governed |
| Reconciliation | `POST /reconciliation/:transactionId/verify-provider` reads the configured provider and records evidence provenance; merchant-asserted comparisons remain separately labeled | Connected for provider-backed checks; merchant mismatch history and resolution require operational scopes |
| Team management and Operations Centre | Merchant-scoped and staff-only APIs | Separate staff console foundation implemented; requires dedicated OIDC configuration and allowlisting |

The portal is a product foundation, not a production-ready dashboard. Features
remain unavailable until their APIs return authoritative, merchant-scoped data.

## Frontend architecture and redesign

The portal uses a shared application layout with a fixed desktop sidebar,
responsive mobile drawer, sticky top navigation, merchant switcher, scoped
navigation, and page-level permission guards. Shared components provide page
headers, cards, status badges, loading, empty, error, and button states.

Feature routes are loaded lazily so the overview and shared layout do not need
to download every feature bundle at startup. The visual system uses restrained
forest-green tokens, white and light-neutral surfaces, readable table typography,
visible keyboard focus, consistent status semantics, and reduced-motion support.

The overview amounts are exact minor-unit strings from the API and are grouped
by currency. Captured totals are derived from ERA ledger entries; they are not
available balances, net settlement obligations, or confirmation of a payout.
The transaction list exposes only supported filters. Dates are interpreted as
UTC boundaries by the portal. Transaction details show stored lifecycle
timestamps and references, not a complete audit timeline.
The merchant reconciliation page asks the configured provider to verify a
transaction and compares its status, amount, currency, and provider reference
with ERA's stored record. The API verifies transaction ownership and records
the evidence source, provider reference, and ingestion time. Provider
verification confirms payment state only; it does not confirm an external
merchant payout. Merchant users cannot list or resolve mismatches; those
operations require staff authorization.

Refund requests accept positive integer minor units. The API records each
request with a hashed idempotency key and reserves its amount before calling a
provider. A completed request is returned from the idempotency record on a
repeat request. If the provider outcome is uncertain, the request remains
reserved, additional refunds for that transaction are blocked, and the portal
instructs the user not to retry. Provider-side verification and authorized
resolution of an unknown refund are not yet available in the portal; this is a
known operational prerequisite, not a self-service workflow.

## Authentication and Auth0 setup

The portal supports email/password registration as well as configured OIDC
sign-in. Registration collects a name, country, password confirmation, and
affirmative consent to the current Terms of Service and Privacy Policy. The
API persists the name, country, consent timestamps, and policy version labels
with the credential. It refuses registration unless both policy URLs are HTTPS
and both policy versions are configured. ERA does not provide legal policy
text; operators must publish the approved documents and set `ERA_TERMS_URL`,
`ERA_TERMS_VERSION`, `ERA_PRIVACY_URL`, and `ERA_PRIVACY_VERSION` in the API
environment. Set the matching public `VITE_TERMS_URL` and `VITE_PRIVACY_URL`
for the portal build. The Vite configuration loads the root `.env`; only
variables prefixed with `VITE_` are exposed to browser code.
For Codespaces development, set `ERA_PORTAL_ORIGIN` to the forwarded portal
origin on port 5173. The API accepts the matching local Vite proxy origin only
in development and still validates the session-bound CSRF token.
For local authentication testing only, set `ERA_ALLOW_UNCONFIGURED_POLICIES=true`
for the API and `VITE_AUTH_TEST_MODE=true` for Vite. This mode is ignored in
production, requires an explicit test-account acknowledgement, and stores no
policy consent timestamps or versions. The Compose stack captures test email
in Mailpit at `http://localhost:8025`; do not enable this mode in a deployed
environment.
Optionally set `VITE_SUPPORT_URL` to an HTTPS support page or a `mailto:` help
address to expose support access on the public auth screens.
The development server defaults to port 5173 and proxies API requests to
`http://localhost:8080`. If the portal must use port 8080, run the API on a
different port and set `VITE_API_PROXY_TARGET` to that API origin; the portal
and API cannot listen on the same host port.

Email signup requires OTP verification before an ERA user is created. A
verified account without an active merchant membership receives a short-lived,
onboarding-only session. It can submit one initial business profile and KYB
draft through `/v1/auth/onboarding/business`; this creates a suspended
merchant and grants no membership, financial scopes, or payment access.
Onboarding mutations require the session CSRF token and the configured portal
origin. The `/auth/session` endpoint marks this session with
`onboardingRequired: true`, and the portal confines it to the onboarding page.
Accounts with an active merchant membership continue to receive a regular
merchant session. Password login requires a verified email; users without an
active membership continue into the same restricted onboarding flow. Password recovery uses the existing
`/v1/auth/password-reset-request` and `/v1/auth/password-reset-confirm`
endpoints, returns a generic request confirmation, and revokes existing
sessions after a successful reset. Signup mail includes both the one-time code
and a short-lived email-verification link; password recovery sends a separate
short-lived single-use reset link. Tokens are hashed in PostgreSQL, previous
unused tokens are invalidated when a new one is issued, and OTP guesses are
counted against each active code. Delivery requests are limited by an
HMAC-protected account/IP bucket and a resend cooldown. SMTP connections have
bounded network timeouts. When SMTP is missing or rejects a recipient, auth
flows report that delivery failed; development never writes codes or reset
links to console logs.

Configure `ERA_SMTP_HOST`, `ERA_SMTP_PORT`, `ERA_SMTP_SECURE`,
`ERA_SMTP_USER`, `ERA_SMTP_PASS`, `ERA_EMAIL_FROM`, and `ERA_PORTAL_ORIGIN`
before enabling production email auth. Use TLS as required by the SMTP provider,
verify the sender domain, and publish SPF, DKIM, and DMARC records. ERA does not
currently process provider bounce webhooks or queue/retry email asynchronously;
monitor provider delivery status and do not claim delivery from an API request
alone. Password-reset responses intentionally do not confirm account existence
or guarantee delivery.

For Brevo, use `smtp-relay.brevo.com` on port `587` with
`ERA_SMTP_SECURE=false` (STARTTLS). Set `ERA_SMTP_USER` to the SMTP login,
`ERA_SMTP_PASS` to the Brevo SMTP key (not the API key), and `ERA_EMAIL_FROM`
to a sender address verified in Brevo. In local Compose, Mailpit is the default;
override `ERA_SMTP_HOST` and provide the SMTP credentials to send to real
mailboxes. Keep credentials in an ignored local env file or a secrets manager,
never in source control.

Phone OTP uses the Twilio SDK and validates international E.164 numbers
(including Ghana `+233`). Configure `ERA_SMS_ACCOUNT_SID`,
`ERA_SMS_AUTH_TOKEN`, and `ERA_SMS_FROM_NUMBER`, then test with an authorized
Twilio test destination before enabling it. Missing credentials or provider
rejection are reported as unavailable; phone verification is not considered
operational until a real sandbox delivery succeeds.

ERA supports its generic OIDC Authorization Code flow (including Auth0
Universal Login) and direct Google, Apple, and single-tenant Microsoft Entra ID
providers. All provider credentials remain server-side.

The OIDC sign-in flow is:

1. A user chooses a configured identity provider on the sign-in page.
2. ERA starts a server-side OIDC Authorization Code flow with PKCE, state, and
   nonce. Auth0 Universal Login presents the enabled connections.
3. ERA validates the callback and signed ID token, including issuer, audience,
   expiry, state, nonce, and `email_verified`.
4. Sign-in requires an active ERA user, merchant, and membership. A request
   access callback records a pending request and creates no user, membership,
   session, or access to merchant data.
5. After administrator provisioning, the user signs in again. If a verified
   TOTP or passkey factor is enrolled, ERA requires it before issuing its own
   eight-hour session.
6. Users can link or unlink an identity from an active, recently created ERA
   session. Linking completes a fresh provider authorization; unlinking
   preserves at least one sign-in/recovery method.

### Configure Auth0

1. Create an account at [auth0.com/signup](https://auth0.com/signup) and create
   a tenant. Keep the tenant domain and region available.
2. In **Applications → Applications**, choose **Create Application**, select
   **Regular Web Application**, and create it.
3. In the application settings, configure these exact values for local
   development:

   | Auth0 setting | Local value |
   | --- | --- |
   | Allowed Callback URLs | `http://localhost:5173/auth/oidc/callback` |
   | Allowed Logout URLs | `http://localhost:5173` |
   | Allowed Web Origins | `http://localhost:5173` |
   | Allowed Origins (CORS) | `http://localhost:5173` |

   Add the corresponding production portal origin and callback separately when
   deploying. Do not use wildcard callbacks or localhost in production.
4. Copy the application **Client ID** and **Client Secret** from its settings.
   The OIDC issuer is the tenant's issuer URL from the Auth0 domain/discovery
   metadata, normally `https://YOUR_TENANT.REGION.auth0.com/`; preserve the
   exact issuer, including its trailing slash. Do not use the management API
   audience as `ERA_OIDC_CLIENT_ID`.
5. Under **Authentication → Social**, create and enable Google/Gmail and/or
   Apple connections, then enable each connection for this Regular Web
   Application. Google requires a Google OAuth client configured with Auth0's
   own callback (`https://YOUR_AUTH0_DOMAIN/login/callback`). For Apple, follow
   the connection's Auth0 setup guide and use Apple Developer credentials.
   These external provider credentials belong in Auth0, not in ERA.
6. To require MFA, open **Security → Multi-factor Auth**, enable and configure
   at least one factor, then set the tenant policy to **Always** (or an
   organization policy with equivalent enforcement). Plan availability varies.
   Requiring MFA for all portal logins also covers privileged merchant roles.
   ERA does not configure or verify your tenant's MFA policy; test it in Auth0
   and confirm the resulting login prompt before representing MFA as enabled.

Official references:

- [Register a Regular Web Application](https://auth0.com/docs/get-started/auth0-overview/create-applications/regular-web-apps)
- [Auth0 application settings and callback/origin fields](https://auth0.com/docs/get-started/applications/application-settings)
- [Authorization Code Flow](https://auth0.com/docs/get-started/authentication-and-authorization-flow/authorization-code-flow)
- [Social identity providers](https://auth0.com/docs/authenticate/identity-providers/social-identity-providers)
- [Google social connection](https://auth0.com/docs/authenticate/identity-providers/social-identity-providers/google)
- [Enable MFA](https://auth0.com/docs/secure/multi-factor-authentication/enable-mfa)

### Configure ERA

Copy the root example and edit the root `.env` file. Keep secrets out of
source control and browser/build-time variables:

```bash
cp .env.example .env
```

Set these values in `.env`:

```dotenv
NODE_ENV=development
ERA_OIDC_ISSUER=https://YOUR_TENANT.REGION.auth0.com/
ERA_OIDC_CLIENT_ID=your-auth0-application-client-id
ERA_OIDC_CLIENT_SECRET=your-auth0-application-client-secret
ERA_OIDC_REDIRECT_URI=http://localhost:5173/auth/oidc/callback
ERA_SESSION_SECRET=replace-with-at-least-32-random-bytes
ERA_PORTAL_ORIGIN=http://localhost:5173
ERA_ENVIRONMENT=sandbox
```

Publish approved policy documents over HTTPS and configure the corresponding
API variables and portal build-time links:

```dotenv
ERA_TERMS_URL=https://YOUR_PUBLIC_DOMAIN/terms
ERA_TERMS_VERSION=2026-01
ERA_PRIVACY_URL=https://YOUR_PUBLIC_DOMAIN/privacy
ERA_PRIVACY_VERSION=2026-01
VITE_TERMS_URL=https://YOUR_PUBLIC_DOMAIN/terms
VITE_PRIVACY_URL=https://YOUR_PUBLIC_DOMAIN/privacy
VITE_SUPPORT_URL=https://YOUR_PUBLIC_DOMAIN/support
```

The version labels must identify the exact documents users accepted. Restart
the API after changing server variables and rebuild the portal after changing
`VITE_` variables. Registration remains disabled when the legal documents are
not configured; do not use placeholder legal documents or URLs in production.

Generate a session secret locally with `openssl rand -base64 48`. In
production, use HTTPS and a deployment secret manager, set
`NODE_ENV=production`, and use the exact production callback and portal origin
registered in Auth0. Restart the API after changing `.env`. Auth0 client
secrets and tokens are used only by the API.

Direct provider configuration is optional when Auth0 is the sole OIDC provider.
Register the exact portal callback URL with each provider and keep all client
secrets in a deployment secret manager:

- Google: OAuth web client ID, client secret, and callback URI in
  `ERA_GOOGLE_CLIENT_ID`, `ERA_GOOGLE_CLIENT_SECRET`, and
  `ERA_GOOGLE_REDIRECT_URI`.
- Apple: Sign in with Apple Services ID (client ID), Team ID, Key ID, and
  `.p8` private key are needed to create Apple's client-secret JWT. Store the
  Services ID in `ERA_APPLE_CLIENT_ID`, the generated JWT in
  `ERA_APPLE_CLIENT_SECRET`, and the callback in `ERA_APPLE_REDIRECT_URI`.
  Rotate the JWT before its Apple-defined expiry.
- Microsoft Entra ID: app registration client ID, client secret, tenant GUID,
  and callback URI in `ERA_MICROSOFT_CLIENT_ID`,
  `ERA_MICROSOFT_CLIENT_SECRET`, `ERA_MICROSOFT_TENANT_ID`, and
  `ERA_MICROSOFT_REDIRECT_URI`. The current implementation is single-tenant;
  the tenant ID must be a GUID.

The callback URI is the API callback path served through the portal origin,
for example `https://portal.example.com/auth/oidc/microsoft/callback`.
Provider configuration status only checks that settings exist. Validate each
real provider sign-in and identity-link/unlink flow before enabling it for
users.

### MFA and sensitive authentication settings

Set `ERA_SESSION_SECRET` to at least 32 random bytes and
`ERA_MFA_ENCRYPTION_KEY` to a stable, secret 32-byte key (base64 or 64 hex
characters). The encryption key protects TOTP secrets at rest; rotating it
without first decrypting and re-encrypting enrolled secrets makes those
authenticator factors unusable. Use separate values in local, staging, and
production secret stores. Do not send secrets in chat or commit them to source
control.

MFA enrollment, recovery-code regeneration, passkey enrollment, identity
linking/unlinking, and MFA removal require a session created within five
minutes. TOTP and WebAuthn login challenges are short-lived and attempt-limited.
Recovery codes are shown once, stored hashed, and single-use. WebAuthn requires
a secure browser origin in production; localhost is suitable only for local
development. SMS remains phone verification only and is not advertised as an
MFA factor. Existing TOTP rows that contain only one-way hashes cannot be
converted to encrypted secrets; the schema disables those factors and clears
the unusable hash while retaining the method record, so affected users must
enroll a new authenticator.

### Configuration and credentials checklist

Supply these values to the deployment operator through the secret manager or
deployment configuration, not in this repository or chat:

| Purpose | Required values |
| --- | --- |
| ERA session/security | `ERA_SESSION_SECRET`, `ERA_MFA_ENCRYPTION_KEY`, `ERA_PORTAL_ORIGIN`; production HTTPS origins and secure-cookie configuration |
| Core services | PostgreSQL `DATABASE_URL`, Redis `REDIS_URL`, Kafka `KAFKA_BROKERS` |
| Microsoft sign-in | Entra app client ID, client secret, tenant GUID, exact callback URI |
| Google sign-in (if enabled) | OAuth client ID, client secret, exact callback URI |
| Apple sign-in (if enabled) | Services ID, Team ID, Key ID, `.p8` private key to create a client-secret JWT, exact callback URI |
| Email OTP and recovery | SMTP host, port, TLS mode, username/password, sender address/name, verified sending domain, SPF/DKIM/DMARC; test recipient |
| SMS phone verification (if enabled) | Twilio Account SID, Auth Token, E.164 sender number, permitted test recipient |
| Registration consent | Public HTTPS Terms and Privacy URLs plus immutable version labels (`ERA_TERMS_*`, `ERA_PRIVACY_*`); matching `VITE_*` URLs for portal build |
| Production KYB documents | Metadata-only is the temporary choice; no object-storage credentials are needed yet. Before storing file contents, choose the provider, bucket/container, region, encryption/KMS, retention, and access policy |

Auth0 can be used instead of direct Google/Apple/Microsoft configuration via
`ERA_OIDC_ISSUER`, `ERA_OIDC_CLIENT_ID`, `ERA_OIDC_CLIENT_SECRET`, and
`ERA_OIDC_REDIRECT_URI`. The Auth0 app must be configured with the provider
connections and policies you expect; ERA cannot verify those settings from
environment-variable presence alone.

Phase 3/4 are not certified complete until the schema is applied to an
approved environment, focused and database-backed tests pass, and each enabled
external provider/delivery service is tested with real credentials. Production
KYB file storage remains open. Ghana is the initial beneficial-ownership
jurisdiction, but field requirements await legal/product confirmation. No
production-readiness or live-payment-processing claim is implied.

The API status endpoint reports which providers are configured and the names of
missing environment variables, never their values:

```bash
curl http://localhost:8080/auth/oidc/status
```

An enabled status means the local configuration is structurally complete; it
does not prove that the Auth0 application, social connections, or MFA policy
are configured correctly. Do not claim live sign-in works until an actual
provider callback and authorized dashboard access have been tested.

### Local development and diagnostics

The example `.env` is for local development (`NODE_ENV=development`). This
allows the localhost HTTP callback and non-Secure development cookie; the API
container defaults to production mode unless `NODE_ENV` is explicitly set.
Production must remain `NODE_ENV=production`. The Vite server proxies
authentication and API routes, including `/admin/auth` and `/admin/api`, to
`http://localhost:8080`, so browser requests and cookies remain same-origin at
`http://localhost:5173`. OIDC start and callback paths are always proxied;
they must not be handled by the SPA fallback.

### Separate ERA platform admin console

The Merchant Portal at `/` and the platform admin console at `/admin` use
different sessions and different authorization rules. A merchant membership
with role `admin` never grants platform access. Staff sign-in uses a separate
Auth0 Regular Web Application, an explicit server-side
`ERA_ADMIN_EMAIL_ALLOWLIST`, a separate hashed session cookie, CSRF validation,
and an `amr` claim containing `mfa`. Configure Auth0 to require MFA for every
staff sign-in; the callback rejects tokens without that MFA claim.

Create a separate **Regular Web Application** in Auth0 for staff. For local
development, configure:

```text
Allowed Callback URLs: http://localhost:5173/admin/auth/oidc/callback
Allowed Logout URLs:   http://localhost:5173
Allowed Web Origins:   http://localhost:5173
```

Enable MFA for the staff application with tenant policy **Always**. Confirm the
verified ID token contains `amr: ["mfa", ...]`; the API rejects staff logins
without that claim. Use this application’s own client ID and secret, separate
from the merchant portal’s OIDC client.

Set `ERA_ADMIN_OIDC_ISSUER`, `ERA_ADMIN_OIDC_CLIENT_ID`,
`ERA_ADMIN_OIDC_CLIENT_SECRET`, `ERA_ADMIN_OIDC_REDIRECT_URI`,
`ERA_ADMIN_ORIGIN`, `ERA_ADMIN_SESSION_SECRET`,
`ERA_ADMIN_EMAIL_ALLOWLIST`, and `ERA_ADMIN_MFA_REQUIRED=true` in the root
`.env`. The allowlist is a comma-separated list of verified staff emails. Use a
separate random session secret of at least 32 bytes. Keep all client secrets
and allowlist changes in the deployment secret manager for production.

Merchant members with the `api_keys:write` permission can create, rotate, and
revoke merchant-scoped API keys from **Developer → API keys**. They see only
their merchant’s keys; secret values are shown once at creation or rotation.
The separate staff dashboard shows platform-wide active, revoked, and expired
key counts, plus active-key counts grouped by merchant and verified creator.
It never returns key secrets or hashes, and older or automated credentials
without user attribution are labelled accordingly.

The first release also supports reviewing access requests, provisioning or
changing merchant memberships, suspending/reactivating merchant organizations,
and viewing aggregated cross-merchant summaries, provider health, and admin
audit events. Every mutation is server-authorized, CSRF-protected, and audited.
Provider/routing state is read-only: runtime route configuration currently
loads at API startup, so the console does not offer a live routing editor.
Access the staff console at `/admin`; the merchant login page links to it
separately. Run `npm run auth:doctor` to validate the staff configuration and
required migration.

Start the local dependencies, apply the schema, and run API and portal in
separate terminals:

```bash
docker compose up -d postgres redis kafka
npm run db:migrate
npm run dev --workspace @era/api
npm run dev --workspace @era/merchant-portal
```

Run the secret-safe diagnostic command:

```bash
npm run auth:doctor
```

It checks database connectivity, session configuration, OIDC provider fields
and callback consistency, API health/status, required auth tables, active
merchants, and active memberships. It prints no secret values and exits
non-zero when a required check fails.

During local Vite development, the login page links to separate **user demo**
(`/demo`) and **admin demo** (`/admin-demo`) workspaces. The user demo simulates
merchant actions and includes a signup-progress view at `/demo/signup`. Submit a
fictional access request there, review it in the admin demo, and return to see
the decision reflected in the user's progress. Signup demo state is stored only
in browser local storage so both screens can share it; other sample actions stay
in memory. Reset the admin demo to clear shared requests. Neither demo makes API
requests or grants real access. Both routes are disabled in production builds.

### Account registration, approval, and first-user provisioning

Email/password registration creates a credential only after consent and
successful OTP verification; it does not create a merchant membership.
**Sign in** is for a user whose verified email already has an active ERA
membership. An OIDC access request records a pending request only. Pending
users do not receive merchant access or a session. ERA does not create an
administrator from a Google, Apple, or Auth0 login.

For a local first user:

1. Finish Auth0 setup and confirm `npm run auth:doctor` reports the Auth0
   configuration, database, API, and active merchant as ready. Before the
   first membership is provisioned, the doctor will correctly report that no
   active membership exists yet.
2. Sign in through **Request access** once. Verify the email with Auth0; the
   access request remains pending.
3. As the authorized local operator, confirm that the email is verified
   (including in Auth0) and run the provisioning command below. The command
   requires an explicit environment, an operator identity, a verified-email
   confirmation, and `ERA_PORTAL_PROVISIONING_ENABLED=true`. It only accepts an
   existing active merchant, uses an explicit role, rejects duplicate
   memberships, marks a matching request approved, and records an audit event.
   It does not create a portal identity or session.
4. Sign in normally. ERA verifies the Auth0 email claim and active membership,
   creates the user identity and session, then opens the dashboard.

Example for a local sandbox merchant:

```bash
ERA_PORTAL_PROVISIONING_ENABLED=true \
ERA_PORTAL_PROVISIONED_BY="operator@example.com" \
npm run auth:provision-membership -- \
  --merchant-id merchant_sandbox_1 \
  --verified-email "you@example.com" \
  --role owner \
  --environment sandbox \
  --confirm-verified-email
```

The sample merchant must already exist and be active; this command never
creates merchants. Use only a trusted operator shell and turn the provisioning
gate back off immediately afterward. Production provisioning requires
`ERA_ENVIRONMENT=live`, matching `--environment live`, and the same explicit
operator gate. The audit table is `portal_membership_provisioning_audit`.
Supported merchant membership roles are `owner`, `admin`, `developer`,
`finance`, `viewer`, `operator`, and `auditor`. The new `operator` and
`auditor` scopes are intentionally limited; a role assignment does not bypass
merchant membership or tenant checks.

The API checks active user, membership, and merchant status on each request and
on merchant selection. Suspended or removed memberships cannot access
merchant data. Portal roles never receive operational scopes. Browser
permission checks are presentational; API authorization remains authoritative.
Sessions use hashed random tokens, `HttpOnly`, `SameSite=Lax` cookies, `Secure`
in production, origin-bound CSRF checks, eight-hour expiry, and server-side
logout invalidation. Auth0's own SSO cookie may remain after ERA logout; this
does not preserve the invalidated ERA session.

Pending signup requests are available to trusted operators in
`portal_signup_requests`:

```sql
SELECT id, email, display_name, provider, created_at
FROM portal_signup_requests
WHERE status = 'pending'
ORDER BY created_at;
```

Auth activity stores a keyed email hash rather than the raw email and never
stores tokens, codes, or client secrets. API-key authentication remains
available for server-to-server clients and is not used by browser code.

## Security boundaries

- Never put merchant API keys in browser bundles, local storage, or logs.
- API keys are returned only by the create/rotate response; the portal must
  display a new secret once and discard it when the one-time view closes.
- Do not add a merchant-facing view of provider health, dead-letter queues,
  internal reconciliation resolution, or other operational routes.
- Do not show ledger balances or payouts until authoritative APIs define them.
- Do not retry ambiguous payment, refund, transfer, or replay mutations.
- Operator authentication, MFA enforcement, role separation, and audit review
  remain prerequisites for a separate Operations Centre.

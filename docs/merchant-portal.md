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
| Merchant overview | `GET /merchant/summary` returns transaction counts and ledger-derived captured/refunded totals grouped by currency | Connected; no available-balance or external-payout claims |
| Transactions | `GET /payments` provides merchant-scoped pagination and status, currency, date, amount, and text filters; `GET /payments/:id` provides the current record and refund capacity | Connected; full provider-attempt and event history is unavailable |
| Refunds | `GET /refunds` lists tracked requests and legacy ledger aggregates; `POST /payments/:id/refund` reserves capacity and uses idempotency | Connected for authorized roles; ambiguous outcomes are not retried and block new refunds until verified |
| API keys | List, audit, create, rotate, and revoke endpoints | Connected; secrets are displayed once and cleared when the view closes |
| Webhooks | Endpoint management, delivery history, and failed-delivery replay | Connected; replay is an explicit user action |
| Settlements | Merchant-scoped batch list and detail | Connected; records do not prove an external payout and do not include settlement line items |
| Refund settings | Create/read/update merchant refund policy endpoints | Connected for roles with `policies:read` or `policies:write` |
| Transfers | Create, verify, list, and detail merchant-scoped transfer endpoints | Connected; external payout confirmation is not claimed |
| Disputes | Create, list, detail, accept, contest, and resolve chargeback endpoints | Connected for roles with `chargebacks:write`; evidence and provider deadlines remain externally governed |
| Reconciliation | `POST /reconciliation/:transactionId` compares expected merchant transaction state with ERA's current record; mismatch listing and resolution require operational scopes | Connected for merchant-scoped checks; no merchant mismatch history or resolution workflow |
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
The merchant reconciliation page submits one expected transaction snapshot to
the engine and displays the returned comparison. The API verifies transaction
ownership and records the compared minor-unit amounts. Merchant users cannot list or
resolve mismatches; those operations require staff authorization.

Refund requests accept positive integer minor units. The API records each
request with a hashed idempotency key and reserves its amount before calling a
provider. A completed request is returned from the idempotency record on a
repeat request. If the provider outcome is uncertain, the request remains
reserved, additional refunds for that transaction are blocked, and the portal
instructs the user not to retry. Provider-side verification and authorized
resolution of an unknown refund are not yet available in the portal; this is a
known operational prerequisite, not a self-service workflow.

## Authentication and Auth0 setup

Auth0 is the recommended identity provider for the portal. ERA uses its existing
generic OIDC Authorization Code flow; Auth0 Universal Login can present Google,
Apple, and other connections without putting provider credentials in the
browser or adding a second authentication system. Google and Apple may also be
configured directly, but that is optional.

The flow is:

1. A user chooses **Sign in** or **Request access** in ERA.
2. ERA starts a server-side OIDC Authorization Code flow with PKCE, state, and
   nonce. Auth0 Universal Login presents the enabled connections.
3. ERA validates the callback and signed ID token, including issuer, audience,
   expiry, state, nonce, and `email_verified`.
4. Sign-in requires an active ERA user, merchant, and membership. A request
   access callback records a pending request and creates no user, membership,
   session, or access to merchant data.
5. After administrator provisioning, the user signs in again and ERA creates
   its own eight-hour session.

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

Generate a session secret locally with `openssl rand -base64 48`. In
production, use HTTPS and a deployment secret manager, set
`NODE_ENV=production`, and use the exact production callback and portal origin
registered in Auth0. Restart the API after changing `.env`. Auth0 client
secrets and tokens are used only by the API.

The direct Google and Apple flows are optional alternatives. They use
`ERA_GOOGLE_CLIENT_ID`, `ERA_GOOGLE_CLIENT_SECRET`,
`ERA_GOOGLE_REDIRECT_URI` and the corresponding `ERA_APPLE_*` settings. Do not
set these when Auth0 is the sole identity provider.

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

### Signup, approval, and first-user provisioning

**Sign in** is for a user whose verified email already has an active ERA
membership. **Request access** authenticates the person and records a pending
request only. Pending users do not receive a portal user, membership, session,
or access to financial APIs. ERA does not create an administrator from a
Google, Apple, or Auth0 login.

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
Supported roles are `owner`, `admin`, `developer`, `finance`, and `viewer`.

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

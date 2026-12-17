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
| Team management and Operations Centre | No complete user invitation or staff identity workflow | Not implemented |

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

## Authentication and deployment

The API uses an OIDC Authorization Code flow with PKCE, state, and nonce. It
requires a verified email claim and an existing active membership; there is no
self-service account or membership provisioning. The API stores only a hash of
the opaque session token, sends it in a `Secure` (in production), `HttpOnly`,
`SameSite=Lax` cookie, and uses an origin-bound CSRF token for session-authenticated
mutations. Session lifetime is eight hours. API-key authentication remains
available for machine clients and is not used by browser code.

Configure all settings together:

```text
ERA_OIDC_ISSUER=https://identity.example/tenant
ERA_OIDC_CLIENT_ID=<registered confidential-client id>
ERA_OIDC_CLIENT_SECRET=<secret from the deployment secret manager>
ERA_OIDC_REDIRECT_URI=https://portal.example.com/auth/oidc/callback
ERA_SESSION_SECRET=<at least 32 cryptographically random bytes>
ERA_PORTAL_ORIGIN=https://portal.example.com
ERA_ENVIRONMENT=sandbox
```

Register the redirect URI exactly with the identity provider. Production
issuer and callback URLs must use HTTPS. `ERA_PORTAL_ORIGIN` must be the exact
origin that serves the portal and proxies API requests; the application uses
same-origin requests and does not support a browser-to-API cross-origin session.
Use the identity provider's policy to require MFA and appropriate sign-in
controls. The portal does not implement MFA itself.

Set `ERA_ENVIRONMENT` explicitly to `sandbox` or `live` only when that accurately
describes the deployment. Otherwise the UI shows that the environment has not
been configured. The API does not infer a live/sandbox label from a payment
status.

For local development, the Vite server proxies API paths to `localhost:8080`.
The OIDC callback registered for the local identity-provider configuration
should therefore be `http://localhost:5173/auth/oidc/callback`. Plain HTTP is
accepted only for localhost outside production.

Apply the database schema before starting the API:

```bash
npm run db:migrate
npm run dev --workspace @era/api
npm run dev --workspace @era/merchant-portal
```

The membership table is `merchant_portal_memberships`. A trusted administrator
must provision an active merchant and verified email before that person can
sign in. For example, after creating the merchant through the normal merchant
provisioning process:

```sql
INSERT INTO merchant_portal_memberships
  (id, merchant_id, invited_email, role, status)
VALUES
  (gen_random_uuid(), 'merchant_123', 'owner@example.com', 'owner', 'active');
```

Supported roles are `owner`, `admin`, `developer`, `finance`, and `viewer`.
Membership removal or suspension should be performed by an authorized
administrator; there is not yet a portal-based invitation or team-management
screen. The session endpoint returns the active merchant's effective scopes so
the portal can hide unauthorized navigation and actions; API authorization
remains authoritative. Portal users receive only merchant scopes for their
active role, and operational scopes are never granted to portal sessions.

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

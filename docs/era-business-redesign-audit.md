# ERA Business Platform Redesign Audit

## Audit status

This document records the current implementation and the controlled redesign path. It is an architecture and readiness audit, not a claim that the complete ERA product is production-ready.

## Existing user experiences

### ERA Merchant Portal

- React 19, TypeScript, Vite, React Router, TanStack Query.
- Fixed desktop sidebar and mobile drawer in `AppLayout.tsx`.
- Merchant selection and portal-session context are provided by server-side APIs.
- Routes: overview, transactions and detail, refunds, transfers, settlements, reconciliation, disputes, API keys, webhooks, developer tools, refund settings, and sign-in activity.
- The overview and several feature pages show unavailable or unknown data instead of inventing balances or outcomes.
- Shared UI components cover page headers, cards, status badges, loading/empty/error content, buttons, and tables.

### ERA platform admin console

- Separate `/admin` route and server-side `/admin/auth` and `/admin/api` APIs.
- Merchant memberships do not grant platform-admin access.
- Staff sessions require dedicated OIDC configuration, allowlisting, MFA, CSRF validation, and server-side sessions.
- Preserve this console and its route boundaries throughout the redesign.

### Demo experiences

- `/demo` is a merchant-user interactive fictional-data workspace and is available only in development.
- `/admin-demo` is a fictional staff-workflow workspace and is available only in development.
- Demo actions never call ERA financial APIs.

## Authentication and authorization

- Human merchant authentication uses an OIDC Authorization Code flow with PKCE, state, nonce, and an ERA session cookie.
- Merchant access requires an active user, membership, and merchant.
- Merchant API operations enforce session or API-key authentication and scoped permissions.
- Existing scopes include payments, refunds, transfers, chargebacks, reconciliation, settlements, webhook, policy, operations, and API-key permissions.
- Merchant role and permission mapping is server-side. New navigation must continue to hide unauthorized operations and backend endpoints must remain independently guarded.

## Existing authoritative backend capabilities

| Capability | Backend surface | Portal status |
| --- | --- | --- |
| Merchant summary | `GET /merchant/summary` | Connected; ledger-derived counts and captured/refunded totals only |
| Payments | Initiate, verify, capture, refund, list, detail | Connected where merchant permissions permit |
| Refunds | List, create refund, refund policy | Connected; ambiguous provider outcomes require verification |
| Transfers | Create, verify, list, detail | Connected; external payout confirmation is not claimed |
| Settlements | Batch list and detail | Connected; batch status is not payout confirmation |
| Reconciliation | Merchant comparison, staff mismatch and resolution APIs | Partially connected |
| Chargebacks/disputes | Create, list, detail, accept, contest, resolve | Connected for chargeback write permissions |
| API keys | List, audit, create, rotate, revoke | Connected |
| Webhooks | Create, list, update, delete, delivery history, replay | Connected |
| Human auth | OIDC start/callback, session, logout, merchant switching | Connected when provider configuration exists |
| Platform admin | Staff OIDC, sessions, memberships, access requests, merchants, audit | Connected when dedicated configuration exists |

## Database and ledger inventory

The database contains merchant, portal user, membership, session, OIDC request, signup, audit, API key, transaction, ledger, refund, settlement, idempotency, outbox, webhook, refund-policy, reconciliation, transfer, and chargeback tables.

The available ledger account model can support authoritative balance queries only after a merchant balance service aggregates and exposes available, pending, reserved, and currency-specific figures with an explicit account model. Existing ledger entries must not be presented as external bank balances without that service.

## Missing or unsupported business capabilities

The following requested areas do not have implemented operational APIs or portal workflows:

- Multi-currency account and statement ledger views.
- Available, pending, reserved, and payout balance APIs.
- Hosted checkout and customer-facing payment verification experience.
- Payment links, QR collection, and merchant payment-method configuration.
- Invoice, recurring billing, subscription, and customer billing models.
- Customer profiles and customer-level financial history APIs.
- Beneficiary and scheduled/bulk transfer models.
- Branch and business-profile management APIs.
- International beneficiary, FX quote, conversion, and country-method configuration.
- Financial intelligence warehouse/reporting APIs.
- Accounting, commerce, banking, and third-party integrations.
- Merchant MFA/session lifecycle, business verification, compliance cases, and support tickets.
- SDK downloads and a complete developer documentation experience.

The current transaction record has a customer reference, but this is not an implemented customer domain.

## Broken or duplicative surfaces

- The existing overview uses a dashboard-centered layout and a fixed sidebar rather than a distinct daily financial workspace.
- Navigation is organized around API implementation groups instead of business jobs.
- Supported currencies are currently a hardcoded transaction/filter list and must not imply provider or account support.
- The existing demo is isolated, but should remain clearly marked as demo data and not become the merchant user's live navigation.
- The platform admin console must never be included in merchant navigation or scopes.
- Checkout does not exist and must be built as a separate route/application boundary.

## Phase implementation plan

### Phase 1: Audit and architecture

- Complete this document.
- Define ERA Business, ERA Developers, ERA Checkout, and ERA Admin boundaries.
- Add route and navigation capability configuration.
- Keep unsupported capabilities hidden or marked unavailable.

### Phase 2: ERA Business design system and shell

- Replace the generic dashboard shell with a business-oriented navigation hierarchy.
- Add business/merchant context, environment state, permissions, and responsive navigation.
- Establish a navy, white, neutral, and emerald/teal visual system.
- Preserve shared loading, empty, error, confirmation, and status components.

### Phase 3: Core live workflows

- Home: use existing summary and recent transaction data; omit balances and forecasts until APIs exist.
- Accounts: show explicit unavailable state until balance and statement APIs exist.
- Transactions: retain and improve live filtering and details.
- Accept Payments: preserve payment method support only as reported by authorized configuration; do not add unsupported methods.
- Refunds, transfers, settlements, reconciliation, and disputes: retain existing workflows and improve operational hierarchy.

### Phase 4: Missing business workflows

- Build APIs and database models before invoice, customer, beneficiary, branch, recurring billing, approval, and payout surfaces.
- Add idempotency and audit requirements to every mutating financial workflow.
- Require sensitive-operation confirmations and role-based approvals.

### Phase 5: International and financial intelligence

- Introduce country, currency, provider-capability, and compliance configuration only after backend support exists.
- Build FX only after an authorized provider and executable quote/settlement workflow exist.
- Build report/export APIs instead of calculating unsupported live claims in the browser.

### Phase 6: Developer, security, and integrations

- Separate developer navigation and dashboard while retaining API-key and webhook APIs.
- Add API request logs and documentation only from authoritative sources.
- Build security settings around existing session and audit capabilities.
- Represent integrations as unavailable or configured, never as operational without provider records.

### Phase 7: ERA Checkout

- Create an independent customer-facing route and API contract.
- Require merchant identity, amount, currency, method configuration, transaction status, verification, and idempotency from backend services.
- Never show provider credentials or administration routes.

### Phase 8: Verification

- Portal and API permission tests.
- Merchant isolation tests.
- Responsive and keyboard checks.
- Loading, error, empty, confirmation, and duplicate-submission tests.
- Existing engine and integration suites.
- Security review of all routes and mutations.

## Acceptance boundaries

This redesign will be considered functionally complete only where the corresponding backend and database capability exists. Demo state and UI previews may exist in development, but no demo financial action is allowed to imply a live transfer, payment, payout, invoice, or balance.
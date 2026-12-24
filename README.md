# ERA — Unified Payment Engine

ERA is a payment platform under active development to normalize payments across
cards, bank transfers, mobile money, USSD, QR, tap-to-pay, POS, settlements,
fraud detection, and multi-country routing. It is not yet production-certified.

## Product Vision

ERA's goal is to become a secure, provider-neutral payment platform that learns
from the strongest capabilities of established providers such as Stripe,
Adyen, PayPal, Flutterwave, Paystack, and Hubtel: simple developer APIs,
reliable payment routing, useful local payment methods, clear transaction
visibility, and strong operational and security controls. This is a product
direction, not a claim that ERA currently matches their feature set, scale,
coverage, certifications, or performance. ERA will implement its own
integrations and workflows against documented provider contracts.

The long-term product should make efficiency measurable, not assumed. For each
supported market and payment flow, ERA must measure authorization success,
latency percentiles, availability, end-to-end payment and payout correctness,
reconciliation differences, and total processing cost. Routing or optimization
changes should be based on those measurements and tested against provider
sandboxes before a controlled live rollout.

Security and financial correctness are prerequisites: scoped credentials,
least-privilege access, protected secrets, auditable changes, idempotent
operations, resilient processing, and reconciliation against provider or bank
evidence. ERA's ledger is an internal accounting record; it does not mean ERA
holds customer funds. Actual custody and payouts require contracted, licensed
financial partners and the applicable regulatory approvals.

This direction is technically achievable as a phased payment orchestration
platform, but not by combining every provider's products in one step. ERA must
select launch markets and methods, integrate and certify providers one at a
time, close financial and security gaps, and prove performance through
repeatable tests. It must not claim parity with established providers or
production readiness before that evidence exists.

### User-Centered Experience Principles

- **Business owners:** show the exact onboarding requirements, review state,
  enabled payment methods, and actions they are authorized to take.
- **Finance teams:** distinguish payment capture, ERA ledger entries,
  settlement batches, and confirmed external payouts. Show provider references
  and reconciliation exceptions rather than implying funds are available.
- **Developers:** make environment, key permissions, provider capabilities,
  API examples, webhook delivery, and errors visible and actionable.
- **Operations and support:** surface dependency and provider health, request
  correlation, stuck work, and auditable recovery actions with role-based access.
- **All users:** connect each action to the appropriate API and engine result.
  Show loading, empty, blocked, success, and failure states from real responses;
  never substitute demo values in an authenticated workspace.

### No Silent Defaults

The UI must not guess a business type, environment, provider, currency,
financial limit, refund rule, payout destination, or API permission when that
choice changes behavior or moves money. Load existing configuration from ERA,
require a deliberate choice when it is absent, and explain what setup is needed.
Use explicit states such as “not configured,” “unavailable,” and “not
confirmed”; do not turn missing data into zero, sandbox, success, or a paid
status. Safe defaults may be used only when their behavior is documented,
least-privilege, and does not silently select a merchant's business or payment
configuration.

The end-user redesign will be delivered in stages: (1) identity, business
onboarding, and configuration readiness; (2) a first verified sandbox payment
and developer quickstart; (3) finance workflows backed by provider evidence,
ledger, and payout confirmation; (4) team, permissions, risk, and support
workflows; and (5) measured performance, reliability, accessibility, and
market-by-market production launch. A screen is considered operational only
when its backend contract, authorization, engine behavior, error handling, and
tests are implemented—not merely because the UI is present.

## Architecture

See [docs/era-architecture.md](docs/era-architecture.md) for the full system
design, payment flow, core boundaries, reliability, security, and API surface.
See [docs/roadmap.md](docs/roadmap.md) for completed work, active hardening,
planned phases, and delivery exit criteria.

## Delivery Status and Remaining Work

Phases 1–4 are implemented milestones. Phases 5–10 remain in progress; the
TypeScript SDK is an initial client baseline, not yet published. The separate
Merchant Portal now connects its overview, transactions, refunds, refund
settings, settlement records, transfers, disputes, API-key, and webhook workflows
to merchant-scoped APIs. It is not production-ready; see
[docs/merchant-portal.md](docs/merchant-portal.md) for its API readiness matrix,
authentication configuration, and limitations.
Phase 10 now has CI dependency/OpenAPI checks and a synthetic database restore test, but
there is no production approval, provider certification, or pilot sign-off.

### Implemented Foundation

- TypeScript engine, REST API, worker, and initial TypeScript SDK baseline.
- PostgreSQL persistence with Redis-backed rate limiting and Kafka-based
  background processing.
- Payment state machine, idempotency support, sandbox card adapter, Stripe
  adapter, and MTN MoMo adapter. Adapter code and local configuration do not
  constitute provider sandbox certification or live production verification.
- Payment, verification, capture, refund, transfer, chargeback, webhook,
  reconciliation, and settlement-record API workflows.
- Double-entry ledger posting with atomicity for a ledger posting batch;
  transaction, ledger, settlement, and outbox work is not yet atomic end to end.
- Merchant-scoped merchant and customer wallet accounts with exact minor-unit
  ledger balances and idempotent same-currency internal transfers. These
  accounts are not custody: external funding, withdrawals, FX conversion, and
  ERA-unit issuance are not enabled. Customer self-service authentication is
  also not yet available.
- Direct balance adjustment and merchant-controlled payout status routes are
  disabled; balances and payout outcomes must come from verified financial
  processing.
- Merchant-scoped, permission-limited API keys with hashed storage, lifecycle
  operations, one-time secret display, and audit events.
- Recent portal hardening removes preselected refund rules, business types, and
  API-key scopes, and reports developer environment/readiness from API data.
- Explicit configuration values can be supplied for developer environments,
  rate limits, API-key scopes, checkout methods/expiry, and invoice quantities.
  Existing v1 API defaults remain for compatibility; removing them requires a
  separately versioned API contract.
- Settlement processing honors each batch's schedule and atomically records
  the payout-ready notification in the transactional outbox. This does not
  confirm that an external payout occurred.
- Merchant reconciliation can verify payment status and amounts against the
  configured provider and records evidence provenance; this is not payout
  confirmation.
- A merchant portal foundation connected to several merchant-scoped APIs.

The named providers in the vision are examples, not current ERA integrations.
The current provider wiring is documented in
[packages/api/src/lib/di.ts](packages/api/src/lib/di.ts). ERA does not currently
have integrations for PayPal, Adyen, Flutterwave, Paystack, or Hubtel.

Before a production launch, the main remaining work is:

- Certify real provider integrations and routing for a deliberately narrow
  launch scope.
- Make ledger updates atomic and immutable, and require verified payout and
  reconciliation outcomes.
- Configure and review the portal identity-provider policy, resolve unknown
  refund outcomes through an audited workflow, and complete security,
  accessibility, and end-to-end testing.
- Complete merchant risk and dispute operations, observability, security and
  compliance reviews, and production recovery runbooks.
- Validate the launch through integration, contract, load, recovery, and pilot
  testing.

See the [delivery roadmap](docs/roadmap.md) for details and phase exit criteria.

## Monorepo Structure

```
packages/
  engine/   @era/engine   — Transaction state machine, orchestrator, domain model,
                              idempotency layer, PostgreSQL repositories
  api/      @era/api      — Express REST surface (payments, verify, capture, refund)
  worker/   @era/worker   — Retry, reconciliation, settlement, webhook consumers
  sdk/      @era/sdk      — Initial TypeScript client for payment lifecycle endpoints
apps/
  merchant-portal/        — React/TypeScript merchant portal foundation
```

## Requirements

- Node.js >= 20.19
- PostgreSQL 16
- Redis 7
- Kafka 3 (Bitnami image)

## Quick Start (Docker Compose)

```bash
# Development infrastructure
npm install
docker compose up -d postgres redis kafka migrate
npm run build
npm run dev
```

Host-run API processes connect to the Compose Kafka broker at
`localhost:29092`; containers use the internal `kafka:9092` listener.

For the local container stack:

```bash
cp .env.example .env
# Set local bootstrap and test-mode Stripe credentials if needed.
docker compose up --build
```

Docker Compose and `.env.example` are for isolated local/test use only, not a
production deployment. See the [production readiness procedures](docs/production-readiness.md)
for release gates and operational runbooks; ERA has not been approved for live
payment processing.

Services expose:
- API: `http://localhost:8080`
- Liveness: `GET /health`
- Readiness: `GET /ready`

### Runtime Modes

- Development and tests use sandbox adapters; production never enables
  simulated payment methods, regardless of sandbox flags.
- Production startup requires `STRIPE_API_KEY` for the configured card flow.
- Sandbox API authentication requires `ERA_ALLOW_SANDBOX_AUTH=true` and is
  disabled in production.
- `ERA_BOOTSTRAP_API_KEY` creates or updates the initial database-backed API key
  and merchant on startup.
- Authenticated merchants can create, list, rotate, and revoke scoped keys with
  the `/api-keys` endpoints. A newly issued key is returned only once.
- Each response includes an `x-request-id`; API-key lifecycle audit events store
  the same identifier as `correlation_id` for log-to-audit tracing.
- Production API requests are limited per API key (or source IP before
  authentication), with a default of 120 requests per API key and 600 per IP
  per minute. Configure these with `API_RATE_LIMIT_PER_MINUTE` and
  `API_RATE_LIMIT_PER_IP_PER_MINUTE`.
- `STRIPE_WEBHOOK_SECRET` enables HMAC verification for
  `POST /webhooks/providers/stripe`.
- Stripe API calls time out after 10 seconds by default; configure
  `STRIPE_TIMEOUT_MS` to change this positive-integer timeout.
- Stripe routing allows USD only by default. Configure
  `STRIPE_SUPPORTED_CURRENCIES` as a comma-separated allowlist only for
  currencies and flows confirmed for your Stripe account.
- `GET /providers/health` requires an API key with `operations:read` and
  reports each configured route's rolling outcomes and circuit-breaker state.
- Webhook endpoint secrets are returned only when created. Webhook delivery
  history is available at `GET /webhooks/:id/deliveries`; failed or dead
  deliveries can be replayed at `POST /webhooks/deliveries/:id/replay`.
- Verify `X-Era-Signature` as `sha256=<hex>` using HMAC-SHA256 over the exact
  raw request body and the endpoint secret. Compare signatures in constant
  time; the delivery worker retries failures up to five times.

### Recommended API Surface

| Endpoint | Purpose |
|---|---|
| `POST /payments/initiate` | Start a payment (idempotent) |
| `POST /payments/verify` | Verify a payment against provider state |
| `POST /payments/:id/capture` | Capture an authorized payment |
| `POST /payments/:id/refund` | Refund a payment |
| `GET /payments/:id` | Retrieve normalized transaction state |
| `POST /transfers/create` | Create a transfer |
| `POST /transfers/verify` | Verify a transfer |
| `POST /chargebacks/create` | Record or initiate a chargeback |
| `GET /health` | Health check |
| `GET /providers/health` | Provider routing health (requires `operations:read`) |
| `GET /webhooks/:id/deliveries` | List delivery history (requires `webhooks:read`) |
| `POST /webhooks/deliveries/:id/replay` | Replay a failed/dead delivery (requires `webhooks:write`) |

Payment initiation and transfer creation use idempotency keys. Idempotency
coverage for all mutations remains part of the planned financial-workflow work.

## Scripts

| Script | Purpose |
|---|---|
| `npm run build` | Build all packages (TypeScript) |
| `npm run dev` | Start all packages in watch mode |
| `npm run start` | Start all packages (production build) |
| `npm run test` | Run tests across all packages |
| `npm run lint` | Lint all packages |

## Core Guarantees

- **Idempotency support**: payment initiation and transfer creation use
  idempotency keys; coverage for all mutations is still in progress
- **Durable state**: transactions persisted to PostgreSQL before provider contact
- **Closed state machine**: only explicitly permitted transitions; invalid moves rejected
- **Double-entry ledger**: every capture/refund is a balanced ledger pair
- **Event-driven**: webhooks, retries, reconciliation, and settlement consume
  durable events independently

## License

MIT

# ERA — Unified Payment Engine

ERA is a payment platform under active development to normalize payments across
cards, bank transfers, mobile money, USSD, QR, tap-to-pay, POS, settlements,
fraud detection, and multi-country routing. It is not yet production-certified.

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

- **Exactly-once semantics**: idempotency keys on every mutating endpoint
- **Durable state**: transactions persisted to PostgreSQL before provider contact
- **Closed state machine**: only explicitly permitted transitions; invalid moves rejected
- **Double-entry ledger**: every capture/refund is a balanced ledger pair
- **Event-driven**: webhooks, retries, reconciliation, and settlement consume
  durable events independently

## License

MIT

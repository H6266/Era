# ERA — Unified Payment Engine

ERA is a production-grade payment platform that normalizes payments across cards,
bank transfers, mobile money, USSD, QR, tap-to-pay, POS, settlements, fraud
detection, and multi-country routing.

## Architecture

See [docs/era-architecture.md](docs/era-architecture.md) for the full system
design, payment flow, core boundaries, reliability, security, and API surface.
See [docs/roadmap.md](docs/roadmap.md) for completed work, active hardening,
planned phases, and delivery exit criteria.

## Monorepo Structure

```
packages/
  engine/   @era/engine   — Transaction state machine, orchestrator, domain model,
                              idempotency layer, PostgreSQL repositories
  api/      @era/api      — Express REST surface (payments, verify, capture, refund)
  worker/   @era/worker   — Retry, reconciliation, settlement, webhook consumers
```

## Requirements

- Node.js >= 20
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

For a complete container stack:

```bash
cp .env.example .env
# Set ERA_BOOTSTRAP_API_KEY and STRIPE_API_KEY for a real provider deployment.
docker compose up --build
```

Services expose:
- API: `http://localhost:8080`
- Liveness: `GET /health`
- Readiness: `GET /ready`

### Runtime Modes

- Development and tests use the sandbox providers unless `NODE_ENV=production`.
- Production cards require `STRIPE_API_KEY`.
- Sandbox providers and sandbox API authentication require explicit
  `ERA_ALLOW_SANDBOX_PROVIDERS=true` and `ERA_ALLOW_SANDBOX_AUTH=true`.
- `ERA_BOOTSTRAP_API_KEY` creates or updates the initial database-backed API key
  and merchant on startup.
- `STRIPE_WEBHOOK_SECRET` enables HMAC verification for
  `POST /webhooks/providers/stripe`.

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

All mutating endpoints accept an idempotency key.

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

# ERA — Unified Payment Engine

ERA is a production-grade payment platform that normalizes payments across cards,
bank transfers, mobile money, USSD, QR, tap-to-pay, POS, settlements, fraud
detection, and multi-country routing.

## Architecture

See [docs/era-architecture.md](docs/era-architecture.md) for the full system
design, payment flow, core boundaries, reliability, security, and API surface.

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
# 1. Install dependencies
npm install

# 2. Start infrastructure (Postgres, Redis, Kafka)
docker compose up -d postgres redis kafka

# 3. Initialize the database
psql "$DATABASE_URL" -f packages/engine/src/schema.sql

# 4. Build all packages
npm run build

# 5. Run everything
npm run dev
```

Services expose:
- API: `http://localhost:8080`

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

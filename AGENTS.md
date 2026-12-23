# ERA — Agent Context

## Project structure

Monorepo (npm workspaces) at `/workspaces/Era`. Workspaces: `apps/*`, `packages/*`.

| Workspace | Purpose |
|-----------|---------|
| `packages/api` | Express gateway — REST API v1, auth, OIDC, webhooks, security, observability |
| `packages/engine` | Payment core — state machine, ledger, routing, adapters (Stripe, MTN MoMo, sandbox), idempotency, outbox |
| `packages/worker` | Background job worker |
| `packages/sdk` | TypeScript client for all v1 API modules |
| `apps/merchant-portal` | React 19 + Vite merchant dashboard |

Compiled output goes to `dist/` in each package. Source is TypeScript in `src/`.

## Key commands (run from repo root)

```
npm run build        # turbo run build — tsc compile all packages to dist/
npm run lint         # turbo run lint — tsc --noEmit on all packages
npm test             # turbo run test — runs compiled dist/__tests__/*.test.js
npm run db:migrate   # Apply checksummed SQL migrations from packages/engine/migrations/
npm run load-test    # node scripts/load-test.js
npm run chaos-test   # node scripts/chaos-test.js
```

Per-package scripts (e.g. `packages/api`):
- `npm run build` — `tsc`
- `npm start` — `node dist/index.js`
- `npm test` — runs `dist/__tests__/api.test.js`, `platform-admin.test.js`, `phase3.test.js`, `production-safety.test.js`
- `npm run test:rate-limit` — rate-limit test with env overrides
- `npm run test:production-safety` — production-safety test with env overrides

Tests are **not** a test framework — each `src/__tests__/*.test.ts` is a standalone `main()` async function compiled to `dist/__tests__/*.test.js` and run with `node`. They use raw `fetch` against an in-memory Express server (`createServer(app)` on port 0) and a direct `pg.Pool` to `DATABASE_URL`.

## Test environment requirements

Tests need live backing services (CI provides them via Docker Compose/GitHub service containers):

- `DATABASE_URL` — PostgreSQL (schema applied via `db:migrate`)
- `REDIS_URL` — Redis (rate limiting and idempotency)
- `KAFKA_BROKERS` — Kafka (outbox, webhook delivery)
- `ERA_ALLOW_SANDBOX_AUTH=true` — allows sandbox auth in tests
- `ERA_SESSION_SECRET` (32+ chars) + `ERA_PORTAL_ORIGIN` — required for portal session creation (auth stages 3-5)
- `NODE_ENV` — set to `development` for localhost portal origin; `production` enforces https + secure cookies

No Docker/Postgres/Redis/Kafka is available in this environment, so integration tests cannot be run locally. They run in CI.

Database migrations are numbered SQL files in `packages/engine/migrations/` and are applied transactionally by `packages/engine/scripts/migrate.mjs`. Each service process uses one configured PostgreSQL pool. `ERA_DB_POOL_MAX`, `ERA_DB_IDLE_TIMEOUT_MS`, and `ERA_DB_CONNECTION_TIMEOUT_MS` control pool limits and timeouts. Do not edit applied migration files.

## CI (`.github/workflows/ci.yml`)

Jobs: `lint` (tsc --noEmit + OpenAPI validate), `security` (npm audit), `test` (postgres:16 + redis:7 + kafka services, migration upgrade, build, tests, backup/restore), `build` (Docker images for api + worker).

Test env: `DATABASE_URL=postgres://era:era@localhost:5432/era`, `REDIS_URL=redis://localhost:6379`, `KAFKA_BROKERS=localhost:9092`, `ERA_ALLOW_SANDBOX_AUTH=true`.

## Auth implementation stages (complete)

- Stage 1-2: Email/password registration + OTP login/signup, email verification (`/v1/auth/register`, `/login`, `/verify-otp`, `/verify-email`, `/resend-otp`)
- Stage 3: Password reset (request/confirm), session management (CRUD/revoke-all), MFA TOTP enroll/verify/remove, phone verification, recovery codes, login history (`/v1/auth/password-reset-*`, `/v1/auth/sessions*`, `/v1/auth/mfa/*`, `/v1/auth/phone/*`)
- Stage 4: Real email/SMS delivery via `lib/email.ts` (nodemailer SMTP) and `lib/sms.ts`, dev-mode logs instead of sending, honest "not configured" errors in production
- Stage 5: Business onboarding & membership (`packages/api/src/lib/business-onboarding.ts`, `routes/business-onboarding.ts`) — business profiles, KYB state machine (NOT_STARTED→IN_PROGRESS→SUBMITTED→UNDER_REVIEW→APPROVED/REJECTED), KYB documents (10MB cap, MIME validation), invitations (SHA-256 tokens, 72h TTL), onboarding status aggregator. Routes: `/v1/businesses/*`, `/v1/auth/onboarding-status`.

## Production certification

`docs/production-certification-checklist.md` — 10-category checklist + sign-off table. Not yet signed off. `docs/disaster-recovery.md` — SEV levels + 9 scenarios.

## OpenAPI

`docs/openapi.yaml` — OpenAPI 3.0.3 spec covering all v1 endpoints. CI validates with `@redocly/cli` and checks backward compatibility with `oasdiff`.

## Notes

- `npm ci` installs the locked dependency tree without legacy peer-dependency overrides
- All 6 packages pass `tsc --noEmit` and `turbo run lint`
- Keep this file updated when structure or commands change

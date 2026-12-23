# Phase 2 Financial Integrity Report

## Implemented

- Added migration `0003_phase2_financial_integrity.sql` for append-only ledger metadata,
  posting references, balance projections, settlement lifecycle states, payout
  confirmation states, reconciliation evidence fields, outbox claims, and scoped
  idempotency metadata.
- Added a shared `withPgTransaction` unit-of-work helper and exported it from the
  engine package.
- Ledger repository postings now run in a PostgreSQL transaction and include a
  posting reference.
- Payment and transfer idempotency records are scoped with merchant and operation
  metadata. Transfer and payment keys are prefixed by merchant and operation.
- Settlement batches are claimed atomically before processing. Amount, currency,
  item, merchant, fee, and validity mismatches move batches to
  `reconciliation_required`; valid batches move to `settled`, not `paid`.
- Reconciliation worker records now wait for independent provider evidence instead
  of copying ERA transaction status and amount into matched records.
- Outbox records support processing claims, claim ownership, retry timestamps,
  and `FOR UPDATE SKIP LOCKED` claiming.
- Payout lifecycle states distinguish payout initiation, processing, completion,
  and paid confirmation. The repository cannot mark an open settlement batch paid.
- Added a financial audit event table and merchant/transaction indexes.
- Added a PostgreSQL transaction/unit-of-work implementation for capture, refund,
  and transfer finalization.
- Wired the unit of work into the payment orchestrator and API dependency setup.
- Added atomic payout creation and balance reservation, payout state transitions,
  and authoritative confirmation/provider-reference requirements.
- Added settlement item uniqueness, balance rebuild SQL, and Phase 2 CI migration
  verification.

## Validation

- Full workspace lint passed.
- API and worker builds passed.
- Engine tests passed, including ledger balance, refund policy, reconciliation,
  settlement, outbox DLQ, routing, and chargeback tests.
- `git diff --check` passed.
- PostgreSQL-backed API tests could not run because PostgreSQL was unavailable
  at `127.0.0.1:5432`.

## Remaining work

- Run migration `0003` against PostgreSQL and verify upgrade and rollback/failure
  behavior.
- Exercise concurrent payment, refund, transfer, and settlement claims with a
  live database.
- Add external provider payout confirmation ingestion and reconciliation.
- Backfill and validate merchant foreign keys only after verifying existing data.
- Run EXPLAIN ANALYZE and add any measured high-volume indexes.

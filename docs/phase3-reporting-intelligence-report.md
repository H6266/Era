# Phase 3 Reporting and Data Intelligence Report

## Implemented

- Added migration `0004_reporting_read_models.sql` for daily reporting projections,
  report download tokens, reporting audit events, and reporting indexes.
- Added a PostgreSQL reporting refresh function that rebuilds merchant and
  currency-specific daily metrics from authoritative transaction, refund,
  transfer, payout, settlement, and reconciliation records.
- Added merchant-scoped dashboard data with currency and date filters, totals,
  balances, trends, fees, and reconciliation exceptions.
- Added dashboard API routes at `/v1/dashboard` and
  `/v1/reporting/dashboard`.
- Added report creation for transaction, refund, payout, settlement, and balance
  reports.
- Added generated CSV reports with merchant-scoped data, escaped fields, status,
  row count, expiry, and downloadable links.
- Added 15-minute report download tokens, merchant-scoped validation, download
  auditing, and expired-link rejection.
- Added CI checks for reporting tables and the reporting refresh function.

## Validation

- Full workspace lint passed.
- API and worker builds passed.
- Engine tests passed.
- `git diff --check` passed.
- PostgreSQL-backed reporting and dashboard tests could not run because
  PostgreSQL was unavailable locally.

## Remaining operations

- Run migration `0004` on PostgreSQL and verify the refresh function.
- Load representative data and run `EXPLAIN ANALYZE` on dashboard/report queries.
- Exercise CSV generation and download expiry against a live database.
- Add scheduled read-model refresh and monitoring where operational scale
  requires it.

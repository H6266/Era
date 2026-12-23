# Data integrity

PostgreSQL remains authoritative for operational and financial records.

## Monetary values and currencies

- Persist monetary amounts as integer minor units (`BIGINT` in the SQL schema);
  do not use floating-point values for database arithmetic.
- The engine's supported list (USD, EUR, GBP, NGN, GHS, KES, UGX, and ZAR) and
  minor-unit precision are defined in `packages/engine/src/types.ts`. UGX is
  zero-decimal; API currency validation uses the same list.
- Keep currency with every amount. Never aggregate amounts of different
  currencies without an explicit conversion and exchange-rate record.
- A merchant balance is unique by merchant and currency. Migration
  `0002_multi_currency_balances.sql` removes only the obsolete
  single-merchant uniqueness; it does not delete balances.

## Database writes

- Repository SQL uses parameterized values.
- API repositories in one process share one PostgreSQL pool. The worker has its
  own pool in its separate process.
- PostgreSQL repository failures propagate to the caller; the PostgreSQL
  repository layer has no in-memory fallback.
- Migrations are checksum-tracked and transactional. Never edit a migration
  after it has been applied.

## Remaining work

The existing schema and code still require a broader review of merchant
foreign-key coverage, atomicity across all financial workflows, immutable ledger
posting behavior, settlement confirmation, independent reconciliation evidence,
and tenant-scope tests. These are not claimed as completed by the Phase 1
foundation changes.

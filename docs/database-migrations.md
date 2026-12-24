# Database migrations

Use the versioned migration runner for all new database installations and
upgrades:

```bash
DATABASE_URL=postgres://era:era@localhost:5432/era npm run db:migrate
```

The runner reads numbered SQL files from `packages/engine/migrations/` in
lexical order. Each migration runs in a PostgreSQL transaction and is recorded
in `schema_migrations` with its version, filename, SHA-256 checksum, and
application timestamp. A previously applied migration is skipped; a filename
or checksum change for an applied version stops the run. Add a new numbered
migration instead of changing historical SQL.

`0001_baseline.sql` is a snapshot of the pre-migration schema. Its DDL is
idempotent and can be replayed safely by the runner to adopt an existing ERA
database without deleting its records. `0002_multi_currency_balances.sql`
removes the old single-currency-per-merchant uniqueness and ensures the
merchant/currency unique index. Migration failures roll back the current
migration and stop the process.

`0006_wallet_ledger_foundation.sql` adds merchant-scoped merchant/customer
wallet accounts and immutable, same-currency internal transfers. Wallet balances
are derived from ledger entries; this migration does not add funding,
withdrawal, FX-conversion, or ERA-unit issuance capabilities.

The former `schema.sql` remains available as a schema reference and for
compatibility with existing tooling; `npm run db:migrate` is the supported
initialization and upgrade path. Docker Compose and CI use the migration runner.

## Adding a migration

1. Select the next zero-padded numeric version and descriptive filename.
2. Make the SQL safe for existing rows; do not drop or rewrite customer data.
3. Use a transaction-compatible migration and include any required data checks.
4. Do not edit an applied migration.
5. Run the migration twice against a disposable PostgreSQL database and verify
   both the data upgrade and the `schema_migrations` record.

The runner uses a PostgreSQL advisory lock to prevent concurrent migration
processes from applying the same version at once.

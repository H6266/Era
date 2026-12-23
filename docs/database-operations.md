# Database operations

## Connection pools

Each service process creates a PostgreSQL pool from `DATABASE_URL`. API
repositories and the platform-admin router share the API pool; the worker uses
one pool for its database work. The default pool maximum is 5 connections per
process.

Optional environment settings:

| Variable | Default | Meaning |
| --- | ---: | --- |
| `ERA_DB_POOL_MAX` | `5` | Maximum connections in the process pool |
| `ERA_DB_IDLE_TIMEOUT_MS` | `30000` | Time before an idle connection is closed |
| `ERA_DB_CONNECTION_TIMEOUT_MS` | `3000` | Time allowed to establish a connection |

Values must be positive integers. Include all API and worker process replicas
when sizing PostgreSQL's connection limit.

## Schema deployment

Run `npm run db:migrate` with the target `DATABASE_URL` before starting an
application version that depends on a migration. Docker Compose runs the same
numbered migrations before starting API and worker services. A migration error
stops startup rather than reporting a successful schema deployment.

## Backups and recovery

Use PostgreSQL-native backup and restore procedures described in
[`disaster-recovery.md`](./disaster-recovery.md). Validate restores in a
separate database before treating backups as usable. Do not test migrations or
restore operations against a production database without an approved change
procedure.

Pool utilization dashboards, slow-query monitoring, data-retention automation,
and a tested production restore schedule remain operational follow-up work.

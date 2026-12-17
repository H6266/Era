# Production Readiness and Operations

ERA is not approved for production launch. This document provides a release
checklist and operational procedures; it is not evidence that an exercise,
certification, or sign-off has occurred. The deployment provider, launch
market, provider contracts, recovery objectives, and reliability targets have
not yet been selected.

## Readiness Gate

Before a pilot, record and approve:

- Launch countries, currencies, payment methods, providers, and transaction
  limits.
- Availability, latency, payment-success, reconciliation, and payout
  correctness targets; define the measurement window and alert thresholds.
- Recovery point and recovery time objectives, backup retention, and data
  deletion requirements.
- Engineering, operations, security, compliance, and business owners for the
  production readiness review.
- Provider sandbox certification and the specific production credentials and
  webhook setup required for the selected flows.

Do not treat passing CI as provider certification, a compliance assessment, or
approval to process live payments.

## Deployment Preconditions

- Use the production platform's secret manager for database, Redis, Kafka,
  provider, and bootstrap credentials. Do not copy `.env.example` values to
  production or store real secrets in Git, CI logs, or container images.
- Terminate TLS at a controlled ingress or load balancer. Restrict PostgreSQL,
  Redis, and Kafka to private networks; allow only the API and worker identities
  that need them.
- Run the API and worker as non-root. Use separate, least-privilege database
  identities for application access and schema migration where the deployment
  platform supports them.
- Restrict operator access. The current API does not yet have the separate
  operator identity model described in the roadmap; operational endpoints
  must not be exposed as a substitute for one.
- The Merchant Portal provides connected merchant summary, transaction,
  refund-request, refund-policy, settlement-record, transfer, dispute, API-key,
  and webhook pages. Production
  authentication still requires a reviewed identity-provider policy, MFA,
  configured secrets, provisioned memberships, and security testing. Unknown
  refund outcomes require a future audited verification/resolution workflow. This is not an
  operator identity model and does not authorize an Operations Centre.
- Pin and record the exact application image digests and deployment
  configuration. Keep a known-good prior image available for rollback.
- Review the migration against a production-like copy and confirm that the
  migration is compatible with the intended rollback window. `schema.sql` is
  idempotent initialization/migration input, not a reversible migration plan.

Docker Compose is for isolated local and test use only. Its database and
service credentials are examples, it does not configure production TLS or
managed secrets, and its topology is not a production deployment.

## Release and Rollback

1. Confirm the readiness gate, provider status, backup freshness, image digest,
   migration review, and on-call coverage.
2. Take or verify a recoverable database backup before schema changes. Record
   the backup identifier and restore verification.
3. Apply the reviewed migration using the deployment's migration identity.
   Stop if it fails; do not start an application version that requires a
   partially applied migration.
4. Deploy the recorded image using the platform's canary or limited-rollout
   mechanism. Check liveness, readiness, provider connectivity, queue lag,
   webhook failures, transaction outcomes, and reconciliation results.
5. Continue rollout only when the approved thresholds remain satisfied for the
   agreed observation window. Record the owner and evidence.
6. On regression, stop rollout and route traffic back to the last known-good
   image. Do not reverse database changes by editing tables or manually
   modifying ledger entries. If the schema is not backward-compatible, pause
   writes and use the approved recovery plan.

The repository does not yet provide a production deployment platform or
automated application rollback. Configure those controls in the selected
hosting environment before launch.

## PostgreSQL Backup and Restore Drill

Production backups must use an approved encrypted backup destination, access
policy, and retention schedule. Supply connection strings through the platform's
secret injection mechanism; do not print them or place them in command history.
Use a restricted runner and a protected backup path:

```sh
set -eu
umask 077
pg_dump --format=custom --no-owner --file="$BACKUP_FILE" "$DATABASE_URL"
pg_restore --list "$BACKUP_FILE"
```

For a restore drill, restore to a new isolated database, never over the live
database:

```sh
pg_restore --no-owner --exit-on-error \
  --dbname="$RESTORE_DATABASE_URL" "$BACKUP_FILE"
```

Then verify schema constraints and triggers, compare transaction and ledger
counts and totals against the backup's recorded checks, run reconciliation
against the provider/bank source, and record elapsed restore time and data-loss
window. Keep the restored database isolated until the drill is approved and
the data is securely removed. The CI workflow tests dump/restore mechanics on
an ephemeral, synthetic database; it does not replace a production restore
drill or prove a recovery objective.

## Incident Procedures

### Provider outage or ambiguous payment result

1. Page the on-call owner and record the incident start time, affected
   provider, launch flows, and deployment version.
2. Stop increasing traffic to the affected provider. Use the approved ingress
   or provider-routing control; do not switch to a simulated provider in
   production.
3. Do not retry an ambiguous create/capture/refund unless the provider's
   idempotency contract and transaction state have been verified.
4. Compare ERA transaction identifiers and provider references with the
   provider's authoritative status. Preserve request IDs and sanitized
   evidence.
5. Resume traffic only after provider health and transaction reconciliation
   meet the approved criteria; document affected transactions and customer
   communications.

### Ledger, reconciliation, settlement, or payout discrepancy

1. Notify operations and finance. Pause affected payouts using the
   deployment's control plane until balances and ownership are confirmed.
2. Preserve source reports, transaction/provider references, and audit
   records. Do not update or delete ledger rows; ledger writes are intended to
   be append-only.
3. Reconcile from authoritative provider/bank data and use the reviewed
   resolution workflow. Escalate unexplained differences to finance and
   security.
4. Resume payouts only after independent verification and documented approval.

### Webhook delivery failure

1. Inspect endpoint delivery history, response status, attempt count, and
   request correlation. Do not expose endpoint secrets or signatures in
   tickets or logs.
2. Confirm the merchant endpoint and signing secret are active and validate
   the raw-body HMAC before replay.
3. Replay only the failed/dead delivery after confirming the downstream
   operation is idempotent. Verify the replay outcome and avoid unbounded
   replay loops.

### Suspected credential exposure

1. Notify security and the incident commander; restrict access to affected
   systems and preserve audit evidence.
2. Revoke or rotate the exposed credential in the owning provider or secret
   manager, then update the protected runtime secret and verify dependent
   services.
3. Review access and transaction activity for the exposure window. Do not put
   the credential in the incident record.
4. Close only after security approves rotation, impact review, and follow-up
   actions.

## Exercise Record

Record each release, incident, and recovery exercise outside this source file
in the approved operational system:

| Date | Exercise/release | Owner | RPO/RTO result | Evidence | Follow-up |
|---|---|---|---|---|---|
| Not run | Production backup restore | Unassigned | Not established | None | Select hosting and recovery objectives |
| Not run | Provider outage and rollback | Unassigned | Not established | None | Select provider and pilot scope |
| Not run | Launch-topology load/soak and disaster recovery | Unassigned | Not established | None | Select topology, traffic profile, and reliability targets |
| Not run | Security/compliance review | Unassigned | Not established | None | Assign qualified reviewers |

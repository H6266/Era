# ERA Disaster Recovery Runbook

This runbook documents disaster recovery procedures for the ERA payment API
platform. It supplements `docs/production-readiness.md` and is intended for
on-call engineers during a declared incident.

## Severity Levels

| SEV | Definition | Response Time | Page |
|-----|------------|---------------|------|
| SEV-1 | Complete payment outage, data loss, or security breach | < 15 min | Yes |
| SEV-2 | Degraded payments, high error rate, provider outage | < 30 min | Yes |
| SEV-3 | Minor degradation, non-payment features affected | < 2 h | No |

## On-Call Responsibilities

- Acknowledge incidents within the response time target
- Open an incident record with start time, affected services, and blast radius
- Coordinate with engineering, operations, and finance owners
- Post status updates at least every 30 minutes during an active incident
- Record the incident in the exercise record after resolution

## Runbook Scenarios

### 1. Complete API Outage (SEV-1)

**Symptoms:** `/health` and `/ready` return 503 or connection refused; all API requests fail.

**Immediate actions:**
1. Verify the load balancer / ingress is routing to healthy API instances.
2. Check API process status: `systemctl status era-api` or container equivalent.
3. Check recent deployments — roll back to the last known-good image if a new deploy correlates with the outage.
4. Verify database connectivity: `pg_isready` or `psql "$DATABASE_URL" -c "SELECT 1"`.

**If database is down:**
1. Check the PostgreSQL primary instance status.
2. If using managed failover, confirm a standby has been promoted.
3. Restore from the latest backup to a new database (never overwrite the live database):
   ```sh
   pg_restore --no-owner --exit-on-error --dbname="$RESTORE_DB_URL" "$BACKUP_FILE"
   ```
4. Update the API's `DATABASE_URL` to point to the restored database.
5. Restart API instances.

**If the issue is in the API code:**
1. Roll back to the previous container image.
2. Verify `/health` and `/ready` return 200.
3. Resume traffic gradually.

### 2. Database Connection Failure (SEV-1/SEV-2)

**Symptoms:** API returns 503 on `/ready`; payment operations fail with database errors.

**Actions:**
1. Check PostgreSQL logs for connection exhaustion or errors.
2. Verify `DATABASE_URL` is correct and credentials are valid.
3. Check connection pool usage — if exhausted, scale API instances or increase `maxConnections`.
4. If read replicas are available, verify read traffic is routed correctly.
5. For prolonged outage, initiate restore from backup (see scenario 1).

### 3. Redis Unavailable (SEV-2)

**Symptoms:** Rate limiting fails open or closed depending on configuration; idempotency may be affected.

**Actions:**
1. Check Redis instance status: `redis-cli ping`.
2. If Redis is down but the API uses it only for rate limiting, the API continues operating with reduced protection.
3. Restart Redis or fail over to a replica.
4. Verify rate limiting is functioning after recovery.

### 4. Kafka Unavailable (SEV-2)

**Symptoms:** Outbox events are not published to Kafka; webhook deliveries may be delayed.

**Actions:**
1. Check Kafka broker status.
2. Outbox entries persist in PostgreSQL and are retried by the worker.
3. Once Kafka is restored, the worker resumes publishing.
4. Monitor the outbox DLQ for accumulated undelivered events.

### 5. Provider Outage or Ambiguous Payment Result (SEV-2)

**Symptoms:** Payments to a specific provider fail or time out; refund outcomes are unknown.

**Actions:**
1. Page the on-call owner and record the incident.
2. Stop routing new traffic to the affected provider via the ingress or routing control.
3. Do **not** retry ambiguous create/capture/refund operations until the provider's idempotency contract and transaction state have been verified.
4. Compare ERA transaction IDs and provider references with the provider's authoritative status.
5. Resume traffic only after provider health and transaction reconciliation meet approved criteria.
6. Document affected transactions and customer communications.

### 6. Ledger or Reconciliation Discrepancy (SEV-2)

**Symptoms:** Settlement balances don't match provider reports; ledger entries are out of balance.

**Actions:**
1. Notify operations and finance.
2. Pause affected payouts until balances are confirmed.
3. Preserve source reports, transaction/provider references, and audit records.
4. Do **not** update or delete ledger rows — ledger writes are append-only.
5. Reconcile from authoritative provider/bank data using the review workflow.
6. Escalate unexplained differences to finance and security.
7. Resume payouts only after independent verification and documented approval.

### 7. Webhook Delivery Failure (SEV-3)

**Symptoms:** Merchant webhook endpoints report failed or dead deliveries.

**Actions:**
1. Inspect endpoint delivery history, response status, attempt count, and request correlation.
2. Confirm the merchant endpoint and signing secret are active.
3. Validate the raw-body HMAC before replay.
4. Replay only failed/dead deliveries after confirming the downstream operation is idempotent.
5. Avoid unbounded replay loops.

### 8. Suspected Credential Exposure (SEV-1)

**Symptoms:** API key, database credential, or provider secret may be compromised.

**Actions:**
1. Notify security and the incident commander.
2. Restrict access to affected systems; preserve audit evidence.
3. Revoke or rotate the exposed credential in the owning provider or secret manager.
4. Update the protected runtime secret and verify dependent services.
5. Review access and transaction activity for the exposure window.
6. Do **not** put the credential in the incident record.
7. Close only after security approves rotation, impact review, and follow-up actions.

### 9. Data Corruption or Loss (SEV-1)

**Symptoms:** Ledger entries are missing, transaction states are invalid, or financial records don't reconcile.

**Actions:**
1. **Stop all write traffic** immediately.
2. Take a filesystem-level snapshot or `pg_dump` of the current state for forensic analysis.
3. Restore from the latest known-good backup to an isolated database.
4. Verify the restored database: schema constraints, transaction counts, ledger balances.
5. Run reconciliation against provider/bank source data.
6. Determine the data-loss window and RPO impact.
7. Resume writes only after the restored database is verified and approved.

## Backup and Restore

**Backup (run on a schedule, e.g. daily):**
```sh
set -eu
umask 077
BACKUP_FILE="/backups/era-$(date +%Y%m%d-%H%M%S).dump"
pg_dump --format=custom --no-owner --file="$BACKUP_FILE" "$DATABASE_URL"
pg_restore --list "$BACKUP_FILE" > /dev/null  # verify dump is valid
```

**Restore drill (never over the live database):**
```sh
pg_restore --no-owner --exit-on-error \
  --dbname="$RESTORE_DATABASE_URL" "$BACKUP_FILE"
```
Then verify: schema constraints, transaction/ledger counts, reconciliation against provider source, elapsed restore time, data-loss window.

## Rollback Procedure

1. Stop the rollout and route traffic back to the last known-good image.
2. Do **not** reverse database changes by editing tables or manually modifying ledger entries.
3. If the schema is not backward-compatible, pause writes and use the approved recovery plan.
4. Record the rollback decision, owner, and evidence.

## Incident Closure

After every incident:
1. Record the incident in the exercise record (date, type, owner, RPO/RTO result, evidence, follow-up).
2. Conduct a blameless postmortem within 5 business days.
3. Update this runbook if procedures were found lacking.
4. Verify alerting and monitoring covered the incident; adjust thresholds if needed.

## Contact Escalation

| Role | Contact | When |
|------|---------|------|
| On-call engineer | PagerDuty / Slack #on-call | All incidents |
| Engineering lead | Engineering on-call | SEV-1, SEV-2 |
| Finance lead | Finance on-call | Ledger/reconciliation/payout issues |
| Security lead | Security on-call | Credential exposure, suspected breach |
| Provider support | Provider portal/phone | Provider outage scenarios |

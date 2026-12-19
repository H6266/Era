# ERA Production Certification Checklist

This checklist must be completed and signed off by engineering, operations,
security, and business owners before ERA processes live payments.

Passing CI or local tests is **not** production certification. This checklist
documents the required evidence and approvals.

---

## 1. Launch Scope Selection

- [ ] Launch countries selected and documented
- [ ] Launch currencies selected (e.g., GHS, NGN, KES, UGX, ZAR)
- [ ] Launch payment methods selected (cards, mobile_money, bank_transfer, etc.)
- [ ] Launch providers selected and contracted
- [ ] Transaction limits defined per payment method and currency
- [ ] First provider integration tested against official sandbox

---

## 2. Security Controls

- [ ] API keys stored as SHA-256 hashes, never plaintext
- [ ] API key rotation enforced (`max_age_days`, `rotation_required`)
- [ ] IP allowlisting configured (`ERA_IP_ALLOWLIST_ENABLED`)
- [ ] Webhook signature verification implemented (Stripe, MTN MoMo)
- [ ] CSRF protection on all mutating portal operations
- [ ] Sensitive headers redacted in logs (`x-api-key`, `authorization`, `cookie`, etc.)
- [ ] Rate limiting configured per API key and per IP
- [ ] Audit logging enabled for all mutating operations (`api_audit_events`)
- [ ] No secrets in Git, CI logs, or container images
- [ ] Secret manager configured for database, Redis, Kafka, and provider credentials

---

## 3. Observability & SRE

- [ ] OpenTelemetry tracing initialized (`OTEL_EXPORTER_OTLP_ENDPOINT` configured)
- [ ] Prometheus metrics endpoint exposed (`/metrics`)
- [ ] Key metrics instrumented: HTTP requests, duration, errors, DB queries
- [ ] `/health` endpoint checks database connectivity
- [ ] `/ready` endpoint checks database + Redis connectivity
- [ ] Alerting thresholds defined for: payment failures, queue lag, webhook failures, reconciliation mismatches, settlement delays
- [ ] Structured logging with redaction of sensitive fields

---

## 4. Data Protection & Recovery

- [ ] Encrypted database backups scheduled with retention policy
- [ ] Backup restore drill completed and RPO/RTO measured
- [ ] Database restricted to private network; only API/worker identities can access
- [ ] API and worker run as non-root
- [ ] Least-privilege database identities for application access
- [ ] Schema migration reviewed against production-like copy
- [ ] Rollback plan documented and tested

---

## 5. Provider Integration

- [ ] Provider sandbox certification obtained for each launch payment method
- [ ] Provider production credentials configured in secret manager
- [ ] Provider webhook endpoints configured and signature verification tested
- [ ] Idempotency verified: duplicate requests do not create duplicate provider operations
- [ ] Provider outage handling: fail-closed behavior verified
- [ ] Circuit breakers configured per provider

---

## 6. Financial Correctness

- [ ] Double-entry ledger balances by currency
- [ ] Ledger entries are append-only; no updates or deletes
- [ ] Refund amounts capped at remaining transaction balance
- [ ] Chargeback amounts capped at remaining merchant-funded balance
- [ ] Reconciliation detects missing, duplicate, amount, status, and reference mismatches
- [ ] Settlement not marked paid until payout confirmation received
- [ ] Atomicity across transaction state, ledger postings, and outbox events

---

## 7. Access Control

- [ ] Merchant-scoped API key access (x-merchant-id enforcement)
- [ ] Role-based access control (owner, admin, developer, finance, viewer)
- [ ] Scope-based API key permissions
- [ ] Separate operator identity model (not using merchant scopes for operations)
- [ ] MFA required for operator/portal access
- [ ] Session timeout configured (8 hours default)

---

## 8. Testing & Validation

- [ ] Load test completed against launch topology (see `scripts/load-test.js`)
- [ ] Chaos engineering tests passed (see `scripts/chaos-test.js`)
- [ ] Provider outage exercise completed
- [ ] Backup/restore exercise completed
- [ ] Incident response exercise completed
- [ ] OpenAPI spec validated (`docs/openapi.yaml`)
- [ ] SDK tested against launch API surface

---

## 9. Operational Readiness

- [ ] On-call rotation established and documented
- [ ] Incident response procedures documented and exercised
- [ ] Disaster recovery runbook reviewed (`docs/disaster-recovery.md`)
- [ ] Runbook contacts and escalation paths confirmed
- [ ] Dashboards configured for key SLOs
- [ ] Alert routing configured to on-call

---

## 10. Sign-offs

| Role | Name | Signature | Date |
|------|------|-----------|------|
| Engineering | | | |
| Operations | | | |
| Security | | | |
| Compliance | | | |
| Business | | | |
| Provider | | | |

---

## Notes

- Do not treat passing CI as provider certification or compliance approval.
- The deployment provider, launch market, provider contracts, recovery objectives,
  and reliability targets must be selected before this checklist can be completed.
- Record each release, incident, and recovery exercise in the approved operational
  system outside this file.

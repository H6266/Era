# ERA Product and Engineering Roadmap

This roadmap records the work already present in the repository and proposes
the remaining delivery phases. Phase 1–4 names follow the existing commit
history. Phase 5 is the current hardening effort; later phases are proposed
milestones, not previously approved delivery dates.

## Status at a Glance

| Phase | Focus | Status |
|---|---|---|
| 1 | Repository foundation | Complete |
| 2 | Payment core and sandbox | Complete |
| 3 | Reliable financial workflows | Complete as an implementation milestone; production operations remain |
| 4 | API surface and Stripe adapter | Complete as an implementation milestone; live provider certification remains |
| 5 | Runtime, authentication, and security hardening | In progress |
| 6 | Real provider integrations and routing | In progress |
| 7 | Ledger, settlement, payouts, and reconciliation | In progress |
| 8 | Merchant operations and financial risk controls | In progress |
| 9 | Developer experience and operational visibility | In progress |
| 10 | Production readiness and launch | In progress |

“Complete” means the phase's initial code milestone exists; it does not mean
the platform is production-certified or that every feature in the architecture
document is implemented.

## Completed Work

### Phase 1 — Repository foundation

- Established the TypeScript monorepo and the engine, API, and worker packages.
- Added PostgreSQL, Redis, and Kafka development infrastructure.
- Added the initial transaction state machine, build, and test workflows.

### Phase 2 — Payment core and sandbox

- Added the payment orchestrator, idempotency handling, and sandbox card adapter.
- Added the initial payment API and authentication scaffolding.
- Added core transaction and ledger persistence.

### Phase 3 — Reliable financial workflows

- Added the outbox, webhook delivery, retry scheduling, reconciliation records,
  settlement batches, refund policies, transfers, and chargebacks.
- Added worker consumers and tests for key lifecycle and failure paths.

### Phase 4 — API surface and Stripe adapter

- Added the expanded payment, transfer, chargeback, and operations API surface.
- Added a Stripe adapter and OpenAPI specification.

### Phase 5 — Runtime and security hardening (in progress)

Implemented so far:

- Added merchant/API-key tables, hashed-key lookup, scopes, and bootstrap-key
  setup, plus create/list/rotate/revoke endpoints and an API-key audit trail.
- Added scope enforcement across API operations, per-key and per-IP rate
  limits backed by Redis, and production fail-closed repository fallback
  behavior.
- Added generated request IDs to HTTP responses and request logs, and persisted
  those IDs with API-key lifecycle audit events.
- Prevented sandbox authentication and simulated payment adapters from
  enabling payment success in production; unsupported methods return 503.
- Added Stripe runtime configuration and an explicit sandbox-provider mode.
- Added merchant ownership checks for payment, settlement, transfer,
  chargeback, and reconciliation operations.
- Added Stripe webhook signature verification and a provider webhook route.
- Added readiness checks, Compose database migration and Kafka topic
  initialization, and rebuilt container definitions.
- Verified workspace builds, engine and worker tests, API key lifecycle
  integration coverage, production-mode per-key rate limiting and sandbox
  rejection, both API integration suites, API image build, Compose
  configuration, and schema migration. Fixed PostgreSQL refund-policy field
  mapping so create, read, and update responses match the API contract.

Still required to finish this phase:

- Extend request/audit correlation to financial and operational audit events.
  Existing API integration tests cover database-backed authentication, key
  lifecycle, and cross-merchant denials.
- Add a separate, least-privilege operator identity model for operational
  reconciliation and dead-letter access; API scopes currently provide the
  initial boundary.
- Confirm production persistence failures are logged and surfaced without
  switching writes to volatile memory.
- Validate startup, shutdown, migrations, backup/restore, and failure recovery
  in repeatable container/integration tests.

## Planned Work

### Phase 6 — Real provider integrations and routing

**Goal:** Replace simulated channel success with provider-backed payment
execution.

Launch market selected: Ghana (GHS). The requested provider and non-card
method scope is currently “all,” which is not a finite integration list, and
sandbox credentials are not yet available. Define the first provider/method
pair and configure sandbox credentials before claiming verified provider flows.

The Stripe adapter now has a configurable request timeout, normalized
provider errors, and tested payment/capture/refund status mapping. Local
contract tests verify idempotency, error sanitization, and timeout behavior;
they do not replace official sandbox verification.

Implemented in this routing slice:

- Replaced the fixed channel lookup with method/currency-capability routing,
  priority ordering, provider result samples, and per-provider circuit
  breakers with cooldown and a single half-open probe.
- Wired the selected adapter through initiate, verify, capture, and refund.
- Added an authenticated `GET /providers/health` endpoint requiring
  `operations:read`; unsupported or temporarily unhealthy routes return 503.
- Stripe routing defaults to USD only. Set `STRIPE_SUPPORTED_CURRENCIES` to a
  comma-separated allowlist only after confirming support for the specific
  Stripe account and payment flow.

Scope:

- Choose initial launch countries, currencies, payment methods, and provider
  partners; keep the first launch deliberately narrow.
- Implement provider adapters from documented provider contracts, starting
  with the launch card provider and one non-card method.
- Implement provider configuration, credential rotation, webhook setup,
  timeout handling, idempotency propagation, and normalized error mapping.
- Expand the capability-aware routing rules with reviewed, provider-specific
  configuration and launch-specific health policies.
- Remove production availability of stub adapters and test each provider
  against its official sandbox. Production now fails closed for unconfigured
  methods; real provider coverage still requires the selected integration
  list and sandbox credentials.

Exit criteria:

- Each launch payment method has at least one certified sandbox integration
  with initiate, verify, capture/refund where supported, and webhook coverage.
- Duplicate requests do not create duplicate provider operations.
- Provider outages and malformed responses result in safe, observable
  transaction states; no stub can report a real successful payment.

### Phase 7 — Ledger, settlement, payouts, and reconciliation

**Goal:** Make financial state durable, balanced, and auditable from provider
event through merchant payout.

Implemented in the initial Phase 7 slice:

- Capture and refund ledger lines are submitted as one posting batch, checked
  for valid positive integer amounts and balanced totals per currency, and
  inserted in a single PostgreSQL transaction.
- A failed database posting rolls back the full batch; development fallback
  stores also validate before appending any entries.
- Database checks reject invalid one-sided entries, and triggers reject ledger
  updates, deletes, and truncation.

Remaining scope:

- Extend atomicity across transaction state, ledger postings, settlements, and
  outbox events; current atomicity is limited to the ledger batch itself.
- Add durable idempotency keys to capture/refund postings and provider calls.
- Replace zero-fee assumptions with explicit fee and net-settlement calculation.
- Replace “mark settled” behavior with provider/bank payout integration and
  verified payout state transitions.
- Reconcile against provider reports or APIs, retain source references, and
  provide safe mismatch resolution and replay.
- Implement actual retry semantics with bounded attempts, backoff, and
  provider-aware idempotency; retries must not simply relabel or reconcile a
  transaction.

Exit criteria:

- Financial operations are atomic and replay-safe under process crashes.
- Ledger debits and credits balance by currency and cannot be silently edited.
- A settlement is not marked paid until payout confirmation is received.
- Reconciliation detects missing, duplicate, amount, status, and reference
  mismatches and records resolution history.

### Phase 8 — Merchant operations and financial risk controls

**Goal:** Provide safe, operational merchant and dispute management.

Implemented in the initial Phase 8 slice:

- Chargeback creation now checks merchant ownership, currency, chargeable
  transaction state, and positive whole-minor-unit amounts.
- The requested dispute amount is capped at the remaining merchant-funded
  balance computed from that transaction's ledger entries; an active prior
  chargeback blocks another dispute, with a database uniqueness guard against
  concurrent duplicate submissions.
- Added focused tests for partial refunds, over-balance requests, invalid
  currency/amounts, and duplicate active chargebacks.

Scope:

- Add merchant onboarding/configuration and scoped API-key administration.
- Add configurable fraud decisions, velocity limits, allow/deny lists, and
  review/challenge flows, with auditable rule outcomes.
- Complete chargeback evidence, deadlines, provider submission, and outcome
  handling.
- Add configurable refund, settlement, and payout policies with authorization
  controls.
- Review data retention, encryption, access controls, and applicable PCI DSS,
  privacy, and regional regulatory obligations with qualified specialists.

Exit criteria:

- Merchant and operator actions are permissioned, attributable, and audited.
- Risk decisions and policy changes can be explained and tested.
- Cardholder data handling is explicitly assessed; ERA does not store sensitive
  card data unless a reviewed, compliant design requires it.
- Chargeback and payout state is driven by verified external outcomes.

### Phase 9 — Developer experience and operational visibility

**Goal:** Make ERA integrable and operable without direct database access.

An initial TypeScript client for payment lifecycle endpoints now exists in
`packages/sdk`; publishing, broader API coverage, and a complete merchant
integration journey remain planned.

Implemented in the initial Phase 9 slice:

- Events subscribed to by active webhook endpoints now create durable delivery
  records linked to their outbox event; uniqueness prevents duplicate delivery
  rows for the same endpoint and event.
- Merchants can list endpoint delivery history and replay failed/dead deliveries.
  Each replay is a new, linked delivery row and repeated replay requests are
  idempotent.
- Endpoint signing secrets and delivery signatures are omitted from read APIs.
  README and OpenAPI document the HMAC signing format and replay endpoints.

Scope:

- Publish versioned, accurate OpenAPI docs and API migration/versioning policy.
- Complete and publish the first supported SDK (recommended: TypeScript/Node).
- Add merchant-facing webhook delivery history, replay controls, and signing
  guidance.
- Add metrics, structured redacted logs, distributed tracing, dashboards,
  alerts, and service-level indicators.
- Add operational tools for transaction lookup, reconciliation, settlements,
  and dead-letter review with role-based access.

Exit criteria:

- A new merchant can complete a sandbox payment using only the public docs and
  supported SDK.
- Operators can trace a payment across API, provider, event, ledger, and payout
  without exposing credentials or sensitive payment data.
- Alerts cover payment failures, queue lag, webhook failures, reconciliation
  mismatches, and settlement delays.

### Phase 10 — Production readiness and launch

**Goal:** Demonstrate that the selected launch scope is safe and supportable.

Implemented in the repository readiness slice:

- CI now runs dependency auditing, OpenAPI linting, repeatable schema
  initialization, workspace checks/tests, and API/worker container builds on
  pull requests.
- API and worker images run as a non-root user and prune development
  dependencies from the runtime image.
- The Compose development/test topology binds host ports to loopback and is
  explicitly documented as unsuitable for production.
- CI exercises PostgreSQL dump/restore mechanics against an isolated
  synthetic database. Operational release, incident, and recovery procedures
  are documented in `docs/production-readiness.md`.

These are engineering controls, not production approval. The production
readiness review, provider certification, recovery exercises, reliability
targets, and pilot still require a selected launch scope and accountable
owners.

Still required before launch:

- Select the launch topology and extend integration/contract checks to it;
  run load, soak, provider-outage, and recovery exercises against that
  topology. CI's disposable-database restore check is not a production drill.
- Configure and verify the production secret manager, TLS/network boundaries,
  least-privilege service identities, backup retention, restore objectives,
  and data-retention controls.
- Assign on-call owners and review/exercise the documented incident, rollback,
  provider outage, and disaster recovery procedures.
- Agree on launch SLOs and financial correctness targets with accountable
  owners, then run a limited pilot and resolve launch-blocking defects.
- Obtain engineering, operations, security, compliance, provider, and
  business sign-off before processing live payments.

Exit criteria:

- Production readiness review is signed off by engineering, operations,
  security, and business owners.
- Backup restore and incident exercises meet documented recovery objectives.
- Launch-specific security/compliance review and provider certification are
  complete.
- Pilot meets agreed availability, latency, success-rate, reconciliation, and
  payout correctness targets.

## Recommended Immediate Order

1. Finish Phase 5: key lifecycle, scope completeness, rate limiting, and
   fail-closed persistence behavior.
2. Select the first country, provider, and payment method for Phase 6; do not
   integrate every channel before proving one complete provider flow.
3. Implement Phase 7 financial atomicity and real reconciliation/payout
   confirmation before production money movement.
4. Work through Phases 8–10 against the launch scope, expanding integrations
   only after safety and operational exit criteria pass.

## Out of Scope Until Separately Approved

- Supporting every country, currency, and payment channel at initial launch.
- Claiming regulatory certification or production readiness based only on
  passing local tests.
- Building a full merchant dashboard or multiple language SDKs before the
  launch integration and financial controls are stable.

## Merchant Portal Workstream

The separate React/TypeScript Merchant Portal is documented in
`docs/merchant-portal.md`. Its current connected slice includes OIDC/session
authentication, merchant summary, transaction search and details, guarded
refund submission, API-key lifecycle management, and webhook management.
Remaining portal work includes production identity-provider configuration,
an audited workflow for resolving unknown provider refund outcomes, complete
reconciliation APIs, verified external payout and settlement line-item data,
and security, accessibility, and end-to-end testing. Refund settings, transfer
records, dispute records, and settlement batches are now connected where the
supporting API and merchant scopes exist.
Operations Centre access remains blocked on a separate staff identity and
authorization model. This workstream does not change the production-readiness
status above.
The portal frontend now uses shared layout and design-system components, scoped
navigation, semantic accessible page structure, responsive mobile navigation,
readable financial tables, route-level code splitting, and consistent status
and state components.

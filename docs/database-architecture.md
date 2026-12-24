# Database architecture

PostgreSQL is ERA's operational source of truth. The API and worker use separate
connection pools because they are separate processes; repositories within each
process share that process's pool. Financial records, merchant data, identity
data, and audit records remain in the existing schema. Reporting is currently
backed by operational report jobs and a refreshable daily aggregate; there is
no separate warehouse or independently validated analytics system.

## Logical ownership

| Owner | Responsibilities |
| --- | --- |
| API | Merchant and portal identity, onboarding/KYB, developer accounts and API keys, customers, invoices, reports, and authenticated request handling |
| Engine (used by the API) | Payment lifecycle, ledger, refunds, transfers, settlement records, idempotency, reconciliation records, webhooks, and outbox persistence |
| Worker | Processes settlement, reconciliation, webhook, and outbox work; PostgreSQL remains authoritative |

These are logical ownership boundaries, not separate schemas or databases.

## Data domains

- **Financial/operational:** `transactions`, `ledger_entries`, `refunds`,
  `transfers`, `payouts`, `merchant_balances`, `settlement_batches`,
  `settlement_batch_items`, `wallet_accounts`, `wallet_transfers`,
  `reconciliation_records`, and
  `idempotency_records`.
- **Event delivery:** `outbox`, `outbox_dlq`, `webhook_endpoints`, and
  `webhook_deliveries`.
- **Merchant and business:** `merchants`, `business_profiles`,
  `kyb_applications`, `kyb_documents`, `portal_invitations`, `customers`,
  `customer_payment_methods`, `checkout_sessions`, `payment_links`, `invoices`,
  and `invoice_items`.
- **Identity and security:** portal users, credentials, identities, sessions,
  MFA/recovery/verification records, platform-admin sessions, API keys,
  allowlists, and audit events.
- **Developer services:** developers, tiers, projects, environments, developer
  API keys, and developer API-key audit events.
- **Reporting:** `reports` stores report-job records, and `reporting_daily`
  stores refreshable daily aggregates. Download tokens and audit events are
  tracked separately. These are operational reporting tables, not a separate
  warehouse or independently validated analytics system.

Personal and business-verification information is stored in identity,
customer, merchant, and KYB records. API-key hashes, session/token hashes,
authentication challenge material, and audit records are security-sensitive.
KYB documents and webhook signing secrets require appropriately restricted
access. Do not copy their values into logs.

## Key relationships

- A merchant owns transactions, balances, refunds, settlements, transfers,
  payouts, wallets, customers, invoices, reports, and developer-facing resources.
- A customer wallet is scoped to its owning merchant. Wallet transfers require
  two active same-currency accounts in that tenant and post a balanced,
  idempotent journal pair with an outbox event.
- A transaction may be referenced by ledger entries, refunds, settlement items,
  chargebacks, and reconciliation records.
- A settlement batch groups settlement items; webhook deliveries reference
  endpoints and, when available, an outbox event.
- Portal users connect to merchants through memberships. Business profiles and
  KYB records are merchant-scoped.
- Developer projects group environments and developer API keys.

## Currency and financial amounts

Financial amounts are represented in integer minor units, and currency precision
is defined in `packages/engine/src/types.ts` (including zero-decimal UGX).
The supported list includes USD, EUR, GBP, NGN, GHS, KES, UGX, and ZAR. A balance is identified by
`(merchant_id, currency)`. The schema migration removes the conflicting
single-column uniqueness on `merchant_id`.

Wallet account balances are exact minor-unit strings derived from immutable
ledger entries. This foundation supports internal same-currency transfers only;
it does not represent custody, provider/bank funding, withdrawals, FX conversion,
or an issued ERA currency. Those capabilities require separate backing,
operational, and regulatory controls.

This architecture describes implemented foundations, not production
certification. Tenant-query auditing, financial lifecycle hardening,
independent reconciliation evidence, and a validated analytics warehouse remain
separate work.

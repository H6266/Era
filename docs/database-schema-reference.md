# Database schema reference

The versioned SQL migrations in `packages/engine/migrations/` are the canonical
deployment path. `packages/engine/src/schema.sql` remains a schema reference;
the immutable `0001_baseline.sql` records its migration-era baseline.

## Tables by domain

The current schema contains 67 tables:

| Domain | Tables |
| --- | --- |
| Merchant core | `merchants` |
| Portal identity and authentication | `portal_users`, `portal_user_identities`, `portal_user_credentials`, `merchant_portal_memberships`, `merchant_portal_sessions`, `portal_onboarding_sessions`, `portal_oidc_requests`, `portal_signup_requests`, `portal_auth_events`, `portal_recovery_tokens`, `portal_mfa_methods`, `portal_recovery_codes`, `portal_login_history`, `portal_mfa_challenges`, `portal_webauthn_registration_challenges`, `email_verification_tokens`, `phone_verification_tokens`, `otp_tokens`, `portal_auth_rate_limits` |
| Portal, admin, and API security | `merchant_portal_audit_events`, `platform_admin_oidc_requests`, `platform_admin_sessions`, `platform_admin_audit_events`, `portal_membership_provisioning_audit`, `api_keys`, `api_key_audit_events`, `ip_allowlist`, `api_audit_events` |
| Payments and accounting | `transactions`, `ledger_entries`, `refunds`, `transfers`, `chargebacks`, `merchant_balances`, `settlement_batches`, `settlement_batch_items`, `payouts`, `wallet_accounts`, `wallet_transfers`, `refund_policies`, `reconciliation_records`, `idempotency_records` |
| Reliable event delivery | `outbox`, `outbox_dlq`, `webhook_endpoints`, `webhook_deliveries` |
| Merchant commerce | `customers`, `customer_payment_methods`, `checkout_sessions`, `payment_links`, `invoices`, `invoice_items` |
| Developer platform | `developer_tiers`, `developers`, `developer_projects`, `project_environments`, `developer_api_keys`, `developer_api_key_audit_events` |
| Business verification | `business_profiles`, `kyb_applications`, `kyb_documents`, `portal_invitations` |
| Reporting | `reports`, `reporting_daily`, `report_download_tokens`, `reporting_audit_events` |

## Important constraints and references

- `merchants.id` is the root tenant identity.
- `merchant_balances` references `merchants` and has a unique key on
  `(merchant_id, currency)`.
- Wallet accounts are merchant-scoped; customer-owned wallets reference a
  customer in the same merchant tenant. Wallet transfer postings reference both
  wallet accounts and the immutable transfer record.
- Portal memberships and merchant portal sessions reference merchants.
- Ledger entries reference transactions; settlement items reference their batch.
- Webhook deliveries reference their endpoint and may reference an outbox event
  and a prior delivery when replayed.
- Developer API keys belong to projects/environments; customer payment methods
  belong to customers.

This is a domain-level guide, not a generated column-by-column catalog. Refer to
the SQL file for exact types, defaults, checks, indexes, and foreign-key actions.
Some merchant-owned tables still need a systematic foreign-key and tenant-scope
audit.

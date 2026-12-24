-- ERA Payment Engine — Database Schema
-- Run against PostgreSQL before starting services.

CREATE TABLE IF NOT EXISTS merchants (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('active','suspended','closed')) DEFAULT 'active',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS portal_users (
  id UUID PRIMARY KEY,
  issuer TEXT NOT NULL,
  subject TEXT NOT NULL,
  email TEXT NOT NULL,
  display_name TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('active', 'suspended')) DEFAULT 'active',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (issuer, subject)
);

CREATE TABLE IF NOT EXISTS portal_user_identities (
  id UUID PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES portal_users(id) ON DELETE CASCADE,
  provider TEXT NOT NULL DEFAULT 'custom'
    CHECK (provider IN ('google', 'apple', 'microsoft', 'custom', 'password')),
  issuer TEXT NOT NULL,
  subject TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (issuer, subject)
);

INSERT INTO portal_user_identities (id, user_id, issuer, subject)
SELECT gen_random_uuid(), id, issuer, subject
FROM portal_users
ON CONFLICT (issuer, subject) DO NOTHING;

ALTER TABLE portal_user_identities
  ADD COLUMN IF NOT EXISTS provider TEXT;
UPDATE portal_user_identities
SET provider = CASE
  WHEN issuer = 'https://accounts.google.com' THEN 'google'
  WHEN issuer = 'https://appleid.apple.com' THEN 'apple'
  WHEN issuer LIKE 'https://login.microsoftonline.com/%/v2.0' THEN 'microsoft'
  WHEN issuer = 'era' THEN 'password'
  ELSE 'custom'
END
WHERE provider IS NULL OR provider = 'custom';
ALTER TABLE portal_user_identities
  ALTER COLUMN provider SET DEFAULT 'custom';
ALTER TABLE portal_user_identities
  ALTER COLUMN provider SET NOT NULL;
ALTER TABLE portal_user_identities
  DROP CONSTRAINT IF EXISTS portal_user_identities_provider_check;
ALTER TABLE portal_user_identities
  ADD CONSTRAINT portal_user_identities_provider_check
  CHECK (provider IN ('google', 'apple', 'microsoft', 'custom', 'password'));

CREATE INDEX IF NOT EXISTS idx_portal_user_identities_user
  ON portal_user_identities (user_id);

CREATE TABLE IF NOT EXISTS merchant_portal_memberships (
  id UUID PRIMARY KEY,
  user_id UUID REFERENCES portal_users(id) ON DELETE SET NULL,
  merchant_id TEXT NOT NULL REFERENCES merchants(id) ON DELETE CASCADE,
  invited_email TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('owner', 'admin', 'developer', 'finance', 'viewer', 'operator', 'auditor')),
  status TEXT NOT NULL CHECK (status IN ('active', 'suspended')) DEFAULT 'active',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (merchant_id, invited_email)
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_portal_membership_email
  ON merchant_portal_memberships (merchant_id, LOWER(invited_email));
CREATE INDEX IF NOT EXISTS idx_portal_membership_user
  ON merchant_portal_memberships (user_id, status);

CREATE TABLE IF NOT EXISTS merchant_portal_sessions (
  id UUID PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  user_id UUID NOT NULL REFERENCES portal_users(id) ON DELETE CASCADE,
  selected_merchant_id TEXT NOT NULL REFERENCES merchants(id) ON DELETE CASCADE,
  auth_provider TEXT NOT NULL DEFAULT 'custom'
    CHECK (auth_provider IN ('google', 'apple', 'microsoft', 'custom', 'password')),
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ip_address INET,
  user_agent TEXT
);

ALTER TABLE merchant_portal_sessions
  ADD COLUMN IF NOT EXISTS auth_provider TEXT NOT NULL DEFAULT 'custom';

ALTER TABLE merchant_portal_sessions
  DROP CONSTRAINT IF EXISTS merchant_portal_sessions_auth_provider_check;
ALTER TABLE merchant_portal_sessions
  ADD CONSTRAINT merchant_portal_sessions_auth_provider_check
  CHECK (auth_provider IN ('google', 'apple', 'microsoft', 'custom', 'password'));
ALTER TABLE merchant_portal_sessions
  ADD COLUMN IF NOT EXISTS ip_address INET;
ALTER TABLE merchant_portal_sessions
  ADD COLUMN IF NOT EXISTS user_agent TEXT;

ALTER TABLE merchant_portal_memberships
  DROP CONSTRAINT IF EXISTS merchant_portal_memberships_role_check;
ALTER TABLE merchant_portal_memberships
  ADD CONSTRAINT merchant_portal_memberships_role_check
  CHECK (role IN ('owner', 'admin', 'developer', 'finance', 'viewer', 'operator', 'auditor'));

CREATE INDEX IF NOT EXISTS idx_portal_sessions_expiry
  ON merchant_portal_sessions (expires_at);

-- Short-lived, restricted sessions for verified users completing onboarding.
CREATE TABLE IF NOT EXISTS portal_onboarding_sessions (
  id UUID PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  user_id UUID NOT NULL REFERENCES portal_users(id) ON DELETE CASCADE,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_portal_onboarding_sessions_user_expiry
  ON portal_onboarding_sessions (user_id, expires_at);

CREATE TABLE IF NOT EXISTS merchant_portal_audit_events (
  id UUID PRIMARY KEY,
  user_id UUID,
  merchant_id TEXT REFERENCES merchants(id) ON DELETE SET NULL,
  action TEXT NOT NULL CHECK (action IN ('login', 'logout', 'merchant_selected')),
  request_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_portal_audit_merchant_created
  ON merchant_portal_audit_events (merchant_id, created_at DESC);

CREATE TABLE IF NOT EXISTS portal_oidc_requests (
  state_hash TEXT PRIMARY KEY,
  nonce TEXT NOT NULL,
  pkce_verifier TEXT NOT NULL,
  provider TEXT NOT NULL DEFAULT 'custom'
    CHECK (provider IN ('google', 'apple', 'microsoft', 'custom')),
  intent TEXT NOT NULL DEFAULT 'login'
    CHECK (intent IN ('login', 'signup', 'link')),
  link_user_id UUID REFERENCES portal_users(id) ON DELETE CASCADE,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE portal_oidc_requests
  ADD COLUMN IF NOT EXISTS provider TEXT NOT NULL DEFAULT 'custom';
ALTER TABLE portal_oidc_requests
  ADD COLUMN IF NOT EXISTS intent TEXT NOT NULL DEFAULT 'login';
ALTER TABLE portal_oidc_requests
  ADD COLUMN IF NOT EXISTS link_user_id UUID REFERENCES portal_users(id) ON DELETE CASCADE;
ALTER TABLE portal_oidc_requests
  DROP CONSTRAINT IF EXISTS portal_oidc_requests_provider_check;
ALTER TABLE portal_oidc_requests
  ADD CONSTRAINT portal_oidc_requests_provider_check
  CHECK (provider IN ('google', 'apple', 'microsoft', 'custom'));
ALTER TABLE portal_oidc_requests
  DROP CONSTRAINT IF EXISTS portal_oidc_requests_intent_check;
ALTER TABLE portal_oidc_requests
  ADD CONSTRAINT portal_oidc_requests_intent_check
  CHECK (intent IN ('login', 'signup', 'link'));

CREATE INDEX IF NOT EXISTS idx_portal_oidc_requests_expiry
  ON portal_oidc_requests (expires_at);

CREATE TABLE IF NOT EXISTS portal_signup_requests (
  id UUID PRIMARY KEY,
  email TEXT NOT NULL,
  display_name TEXT NOT NULL,
  provider TEXT NOT NULL CHECK (provider IN ('google', 'apple', 'custom')),
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'approved', 'rejected')),
  request_id TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_portal_signup_requests_pending_email
  ON portal_signup_requests (LOWER(email))
  WHERE status = 'pending';

CREATE TABLE IF NOT EXISTS portal_auth_events (
  id UUID PRIMARY KEY,
  user_id UUID REFERENCES portal_users(id) ON DELETE SET NULL,
  email_hash TEXT,
  provider TEXT NOT NULL CHECK (provider IN ('google', 'apple', 'microsoft', 'custom', 'password')),
  event TEXT NOT NULL CHECK (event IN (
    'login_started', 'login_succeeded', 'login_denied', 'signup_requested', 'logout'
  )),
  outcome TEXT NOT NULL CHECK (outcome IN ('started', 'success', 'denied', 'pending')),
  reason_code TEXT,
  request_id TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE portal_auth_events
  DROP CONSTRAINT IF EXISTS portal_auth_events_provider_check;
ALTER TABLE portal_auth_events
  ADD CONSTRAINT portal_auth_events_provider_check
  CHECK (provider IN ('google', 'apple', 'microsoft', 'custom', 'password'));
ALTER TABLE portal_auth_events
  DROP CONSTRAINT IF EXISTS portal_auth_events_event_check;
ALTER TABLE portal_auth_events
  ADD CONSTRAINT portal_auth_events_event_check
  CHECK (event IN (
    'login_started', 'login_succeeded', 'login_denied', 'signup_requested', 'logout',
    'identity_linked', 'identity_unlinked', 'mfa_enrolled', 'mfa_method_removed',
    'recovery_codes_generated'
  ));

CREATE INDEX IF NOT EXISTS idx_portal_auth_events_user_created
  ON portal_auth_events (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_portal_auth_events_email_created
  ON portal_auth_events (email_hash, created_at DESC);

-- Password recovery tokens (single-use, time-limited)
CREATE TABLE IF NOT EXISTS portal_recovery_tokens (
  id UUID PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES portal_users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  email TEXT NOT NULL,
  email_hash TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  used_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_portal_recovery_tokens_active
  ON portal_recovery_tokens (user_id, expires_at) WHERE used_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_portal_recovery_tokens_token
  ON portal_recovery_tokens (token_hash);
CREATE INDEX IF NOT EXISTS idx_portal_recovery_tokens_expires
  ON portal_recovery_tokens (expires_at);

-- Multi-factor authentication methods
CREATE TABLE IF NOT EXISTS portal_mfa_methods (
  id UUID PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES portal_users(id) ON DELETE CASCADE,
  method_type TEXT NOT NULL CHECK (method_type IN ('totp', 'webauthn', 'sms')),
  name TEXT NOT NULL,
  secret_hash TEXT,
  secret_ciphertext TEXT,
  credential_id TEXT,
  public_key TEXT,
  credential_counter BIGINT NOT NULL DEFAULT 0,
  credential_transports JSONB NOT NULL DEFAULT '[]'::jsonb,
  credential_device_type TEXT,
  credential_backed_up BOOLEAN NOT NULL DEFAULT FALSE,
  is_verified BOOLEAN NOT NULL DEFAULT FALSE,
  is_primary BOOLEAN NOT NULL DEFAULT FALSE,
  last_used_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE portal_mfa_methods
  ADD COLUMN IF NOT EXISTS secret_ciphertext TEXT;
ALTER TABLE portal_mfa_methods
  ADD COLUMN IF NOT EXISTS credential_counter BIGINT NOT NULL DEFAULT 0;
ALTER TABLE portal_mfa_methods
  ADD COLUMN IF NOT EXISTS credential_transports JSONB NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE portal_mfa_methods
  ADD COLUMN IF NOT EXISTS credential_device_type TEXT;
ALTER TABLE portal_mfa_methods
  ADD COLUMN IF NOT EXISTS credential_backed_up BOOLEAN NOT NULL DEFAULT FALSE;
CREATE UNIQUE INDEX IF NOT EXISTS idx_portal_mfa_credential_id
  ON portal_mfa_methods (credential_id) WHERE credential_id IS NOT NULL;
UPDATE portal_mfa_methods
SET is_verified = FALSE, is_primary = FALSE, secret_hash = NULL, updated_at = NOW()
WHERE method_type = 'totp' AND secret_ciphertext IS NULL
  AND (secret_hash IS NOT NULL OR is_verified = TRUE OR is_primary = TRUE);

CREATE INDEX IF NOT EXISTS idx_portal_mfa_methods_user
  ON portal_mfa_methods (user_id, is_verified);
CREATE UNIQUE INDEX IF NOT EXISTS idx_portal_mfa_methods_primary
  ON portal_mfa_methods (user_id) WHERE is_primary = TRUE;

-- Recovery codes (hashed, single-use)
CREATE TABLE IF NOT EXISTS portal_recovery_codes (
  id UUID PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES portal_users(id) ON DELETE CASCADE,
  code_hash TEXT NOT NULL,
  used_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_portal_recovery_codes_user
  ON portal_recovery_codes (user_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_portal_recovery_codes_hash
  ON portal_recovery_codes (code_hash);

-- Login history for security monitoring
CREATE TABLE IF NOT EXISTS portal_login_history (
  id UUID PRIMARY KEY,
  user_id UUID REFERENCES portal_users(id) ON DELETE SET NULL,
  email TEXT,
  ip_address TEXT,
  user_agent TEXT,
  success BOOLEAN NOT NULL,
  failure_reason TEXT,
  mfa_required BOOLEAN NOT NULL DEFAULT FALSE,
  mfa_completed BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_portal_login_history_user_created
  ON portal_login_history (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_portal_login_history_email_created
  ON portal_login_history (email, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_portal_login_history_created
  ON portal_login_history (created_at DESC);

CREATE TABLE IF NOT EXISTS portal_mfa_challenges (
  id UUID PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  user_id UUID NOT NULL REFERENCES portal_users(id) ON DELETE CASCADE,
  selected_merchant_id TEXT REFERENCES merchants(id) ON DELETE CASCADE,
  auth_provider TEXT NOT NULL CHECK (auth_provider IN ('google', 'apple', 'microsoft', 'custom', 'password')),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  webauthn_challenge TEXT,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE portal_mfa_challenges
  ADD COLUMN IF NOT EXISTS webauthn_challenge TEXT;
ALTER TABLE portal_mfa_challenges
  DROP CONSTRAINT IF EXISTS portal_mfa_challenges_auth_provider_check;
ALTER TABLE portal_mfa_challenges
  ADD CONSTRAINT portal_mfa_challenges_auth_provider_check
  CHECK (auth_provider IN ('google', 'apple', 'microsoft', 'custom', 'password'));
CREATE INDEX IF NOT EXISTS idx_portal_mfa_challenges_expiry
  ON portal_mfa_challenges (expires_at);

CREATE TABLE IF NOT EXISTS portal_webauthn_registration_challenges (
  id UUID PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES portal_users(id) ON DELETE CASCADE,
  session_id UUID NOT NULL REFERENCES merchant_portal_sessions(id) ON DELETE CASCADE,
  challenge TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_portal_webauthn_registration_challenges_expiry
  ON portal_webauthn_registration_challenges (expires_at);

CREATE TABLE IF NOT EXISTS platform_admin_oidc_requests (
  state_hash TEXT PRIMARY KEY,
  nonce TEXT NOT NULL,
  pkce_verifier TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_platform_admin_oidc_requests_expiry
  ON platform_admin_oidc_requests (expires_at);

CREATE TABLE IF NOT EXISTS platform_admin_sessions (
  id UUID PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  email TEXT NOT NULL,
  display_name TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_platform_admin_sessions_expiry
  ON platform_admin_sessions (expires_at);

CREATE TABLE IF NOT EXISTS platform_admin_audit_events (
  id UUID PRIMARY KEY,
  actor_email TEXT,
  action TEXT NOT NULL,
  target_type TEXT NOT NULL,
  target_id TEXT NOT NULL,
  details JSONB NOT NULL DEFAULT '{}'::JSONB,
  request_id TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_platform_admin_audit_created
  ON platform_admin_audit_events (created_at DESC);

CREATE TABLE IF NOT EXISTS portal_membership_provisioning_audit (
  id UUID PRIMARY KEY,
  actor_email TEXT NOT NULL,
  merchant_id TEXT NOT NULL,
  invited_email TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('owner', 'admin', 'developer', 'finance', 'viewer')),
  environment TEXT NOT NULL CHECK (environment IN ('sandbox', 'live')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_portal_membership_provisioning_audit_created
  ON portal_membership_provisioning_audit (created_at DESC);

CREATE TABLE IF NOT EXISTS api_keys (
  id TEXT PRIMARY KEY,
  merchant_id TEXT NOT NULL REFERENCES merchants(id) ON DELETE CASCADE,
  key_hash TEXT NOT NULL UNIQUE,
  key_prefix TEXT NOT NULL,
  name TEXT NOT NULL,
  scopes TEXT[] NOT NULL DEFAULT ARRAY[
    'payments:write','payments:read','refunds:read','refunds:write',
    'webhooks:write','webhooks:read','policies:write','policies:read',
    'transfers:write','transfers:read','chargebacks:write',
    'reconciliation:write','reconciliation:read','settlements:read',
    'operations:read','operations:write','api_keys:read','api_keys:write'
  ]::TEXT[],
  status TEXT NOT NULL CHECK (status IN ('active','revoked','expired')) DEFAULT 'active',
  expires_at TIMESTAMPTZ,
  last_used_at TIMESTAMPTZ,
  max_age_days INTEGER,
  rotation_required BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_api_keys_merchant ON api_keys(merchant_id);
CREATE INDEX IF NOT EXISTS idx_api_keys_hash_status ON api_keys(key_hash, status);

ALTER TABLE api_keys ALTER COLUMN scopes SET DEFAULT ARRAY[
  'payments:write','payments:read','refunds:read','refunds:write',
  'webhooks:write','webhooks:read','policies:write','policies:read',
  'transfers:write','transfers:read','chargebacks:write',
  'reconciliation:write','reconciliation:read','settlements:read',
  'operations:read','operations:write','api_keys:read','api_keys:write'
]::TEXT[];

CREATE TABLE IF NOT EXISTS api_key_audit_events (
  id TEXT PRIMARY KEY,
  merchant_id TEXT NOT NULL REFERENCES merchants(id) ON DELETE CASCADE,
  api_key_id TEXT NOT NULL REFERENCES api_keys(id) ON DELETE CASCADE,
  actor_api_key_id TEXT,
  actor_user_id UUID,
  action TEXT NOT NULL CHECK (action IN ('created','rotated','revoked')),
  correlation_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE api_key_audit_events
  ALTER COLUMN actor_api_key_id DROP NOT NULL;
ALTER TABLE api_key_audit_events
  ADD COLUMN IF NOT EXISTS actor_user_id UUID;
ALTER TABLE api_key_audit_events
  ADD COLUMN IF NOT EXISTS correlation_id TEXT;

CREATE INDEX IF NOT EXISTS idx_api_key_audit_merchant_created
  ON api_key_audit_events(merchant_id, created_at DESC);

CREATE TABLE IF NOT EXISTS transactions (
  id TEXT PRIMARY KEY,
  merchant_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN (
    'pending','authorized','captured','settled','failed',
    'refunded','partially_refunded','chargebacked','cancelled'
  )),
  amount BIGINT NOT NULL,
  currency TEXT NOT NULL,
  channel TEXT NOT NULL,
  provider TEXT NOT NULL,
  provider_reference TEXT,
  customer_id TEXT,
  description TEXT,
  metadata JSONB,
  return_url TEXT,
  callback_url TEXT,
  requires_redirect BOOLEAN NOT NULL DEFAULT FALSE,
  redirect_url TEXT,
  authorized_at TIMESTAMPTZ,
  captured_at TIMESTAMPTZ,
  settled_at TIMESTAMPTZ,
  failure_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_transactions_merchant ON transactions(merchant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_transactions_status ON transactions(status);
CREATE INDEX IF NOT EXISTS idx_transactions_provider_ref ON transactions(provider_reference);

CREATE TABLE IF NOT EXISTS ledger_entries (
  id TEXT PRIMARY KEY,
  transaction_id TEXT NOT NULL,
  account TEXT NOT NULL,
  credit BIGINT NOT NULL DEFAULT 0,
  debit BIGINT NOT NULL DEFAULT 0,
  currency TEXT NOT NULL,
  reference TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT ledger_entries_amounts_valid CHECK (
    credit >= 0 AND debit >= 0 AND
    ((credit > 0 AND debit = 0) OR (debit > 0 AND credit = 0))
  )
);

CREATE INDEX IF NOT EXISTS idx_ledger_transaction ON ledger_entries(transaction_id);
CREATE INDEX IF NOT EXISTS idx_ledger_account ON ledger_entries(account);

CREATE TABLE IF NOT EXISTS refunds (
  id UUID PRIMARY KEY,
  merchant_id TEXT NOT NULL REFERENCES merchants(id) ON DELETE CASCADE,
  transaction_id TEXT NOT NULL REFERENCES transactions(id) ON DELETE CASCADE,
  idempotency_key_hash TEXT NOT NULL,
  amount BIGINT NOT NULL CHECK (amount > 0),
  currency TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('processing', 'completed', 'unknown', 'failed')),
  provider_reference TEXT,
  result JSONB,
  last_error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (merchant_id, idempotency_key_hash)
);

CREATE INDEX IF NOT EXISTS idx_refunds_merchant_created
  ON refunds (merchant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_refunds_transaction_status
  ON refunds (transaction_id, status);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'ledger_entries_amounts_valid'
      AND conrelid = 'ledger_entries'::regclass
  ) THEN
    ALTER TABLE ledger_entries
      ADD CONSTRAINT ledger_entries_amounts_valid CHECK (
        credit >= 0 AND debit >= 0 AND
        ((credit > 0 AND debit = 0) OR (debit > 0 AND credit = 0))
      ) NOT VALID;
  END IF;
END $$;

ALTER TABLE ledger_entries VALIDATE CONSTRAINT ledger_entries_amounts_valid;

CREATE OR REPLACE FUNCTION reject_ledger_entry_mutation()
RETURNS TRIGGER AS $$
BEGIN
  RAISE EXCEPTION 'ledger entries are append-only';
  RETURN OLD;
END;
$$ LANGUAGE plpgsql;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgname = 'trg_ledger_entries_immutable'
      AND tgrelid = 'ledger_entries'::regclass
      AND NOT tgisinternal
  ) THEN
    CREATE TRIGGER trg_ledger_entries_immutable
      BEFORE UPDATE OR DELETE ON ledger_entries
      FOR EACH ROW EXECUTE FUNCTION reject_ledger_entry_mutation();
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgname = 'trg_ledger_entries_no_truncate'
      AND tgrelid = 'ledger_entries'::regclass
      AND NOT tgisinternal
  ) THEN
    CREATE TRIGGER trg_ledger_entries_no_truncate
      BEFORE TRUNCATE ON ledger_entries
      FOR EACH STATEMENT EXECUTE FUNCTION reject_ledger_entry_mutation();
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS settlement_batches (
  id TEXT PRIMARY KEY,
  merchant_id TEXT NOT NULL,
  currency TEXT NOT NULL,
  total_amount BIGINT NOT NULL,
  transaction_count INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL CHECK (status IN ('open','settled','paid')) DEFAULT 'open',
  settlement_type TEXT NOT NULL CHECK (settlement_type IN ('t1', 'instant', 'split')) DEFAULT 't1',
  schedule_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  paid_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_settlement_merchant ON settlement_batches(merchant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_settlement_schedule ON settlement_batches(schedule_at, status);

-- Settlement batch items for split settlements
CREATE TABLE IF NOT EXISTS settlement_batch_items (
  id TEXT PRIMARY KEY,
  batch_id TEXT NOT NULL REFERENCES settlement_batches(id) ON DELETE CASCADE,
  transaction_id TEXT NOT NULL,
  merchant_id TEXT NOT NULL,
  amount BIGINT NOT NULL,
  currency TEXT NOT NULL,
  net_amount BIGINT NOT NULL, -- amount after fees
  fee_amount BIGINT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_settlement_items_batch ON settlement_batch_items(batch_id);
CREATE INDEX IF NOT EXISTS idx_settlement_items_transaction ON settlement_batch_items(transaction_id);

-- Durable, database-authoritative idempotency records. Redis may cache locks,
-- but financial operations must never rely on an in-memory or Redis fallback.
CREATE TABLE IF NOT EXISTS idempotency_records (
  key TEXT PRIMARY KEY,
  payload_hash TEXT,
  status TEXT NOT NULL,
  result JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL
);

ALTER TABLE idempotency_records ADD COLUMN IF NOT EXISTS payload_hash TEXT;
ALTER TABLE idempotency_records ADD COLUMN IF NOT EXISTS status TEXT;
ALTER TABLE idempotency_records ADD COLUMN IF NOT EXISTS result JSONB;
ALTER TABLE idempotency_records ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ;
ALTER TABLE idempotency_records ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ;

UPDATE idempotency_records
SET status = 'pending'
WHERE status IS NULL;

UPDATE idempotency_records
SET created_at = NOW()
WHERE created_at IS NULL;

UPDATE idempotency_records
SET expires_at = NOW() + INTERVAL '7 days'
WHERE expires_at IS NULL;

ALTER TABLE idempotency_records ALTER COLUMN status SET NOT NULL;
ALTER TABLE idempotency_records ALTER COLUMN status SET DEFAULT 'pending';
ALTER TABLE idempotency_records ALTER COLUMN created_at SET NOT NULL;
ALTER TABLE idempotency_records ALTER COLUMN created_at SET DEFAULT NOW();
ALTER TABLE idempotency_records ALTER COLUMN expires_at SET NOT NULL;

CREATE INDEX IF NOT EXISTS idx_idempotency_records_expires
  ON idempotency_records(expires_at);

-- Transactional outbox for durable event publication. Events are written to
-- this table in the same transaction as the state change they describe, then
-- published to Kafka by the outbox publisher worker.
CREATE TABLE IF NOT EXISTS outbox (
  id TEXT PRIMARY KEY,
  topic TEXT NOT NULL,
  payload JSONB NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending','published','failed')) DEFAULT 'pending',
  attempts INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  published_at TIMESTAMPTZ,
  error TEXT
);

CREATE INDEX IF NOT EXISTS idx_outbox_status_topic ON outbox(status, topic);
CREATE INDEX IF NOT EXISTS idx_outbox_created_at ON outbox(created_at ASC);

-- Dead letter queue for outbox entries that exceed max retries
CREATE TABLE IF NOT EXISTS outbox_dlq (
  id TEXT PRIMARY KEY,
  original_outbox_id TEXT NOT NULL,
  topic TEXT NOT NULL,
  payload JSONB NOT NULL,
  attempts INTEGER NOT NULL,
  last_error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  moved_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_outbox_dlq_created ON outbox_dlq(moved_at DESC);

-- Webhook endpoints for merchant webhook delivery
CREATE TABLE IF NOT EXISTS webhook_endpoints (
  id TEXT PRIMARY KEY,
  merchant_id TEXT NOT NULL,
  url TEXT NOT NULL,
  secret TEXT NOT NULL, -- HMAC signing secret
  events TEXT[] NOT NULL, -- array of event types to subscribe to
  active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_webhook_merchant ON webhook_endpoints(merchant_id);

-- Webhook delivery attempts with retry logic
CREATE TABLE IF NOT EXISTS webhook_deliveries (
  id TEXT PRIMARY KEY,
  endpoint_id TEXT NOT NULL REFERENCES webhook_endpoints(id) ON DELETE CASCADE,
  event_type TEXT NOT NULL,
  payload JSONB NOT NULL,
  signature TEXT NOT NULL, -- HMAC-SHA256 signature
  status TEXT NOT NULL CHECK (status IN ('pending','delivered','failed','dead')) DEFAULT 'pending',
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  response_code INTEGER,
  response_body TEXT,
  scheduled_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  source_event_id TEXT REFERENCES outbox(id) ON DELETE CASCADE,
  replay_of_id TEXT REFERENCES webhook_deliveries(id) ON DELETE CASCADE,
  delivered_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE webhook_deliveries
  ADD COLUMN IF NOT EXISTS source_event_id TEXT;

ALTER TABLE webhook_deliveries
  ADD COLUMN IF NOT EXISTS replay_of_id TEXT;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'webhook_deliveries_source_event_id_fkey'
      AND conrelid = 'webhook_deliveries'::regclass
  ) THEN
    ALTER TABLE webhook_deliveries
      ADD CONSTRAINT webhook_deliveries_source_event_id_fkey
      FOREIGN KEY (source_event_id) REFERENCES outbox(id) ON DELETE CASCADE;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'webhook_deliveries_replay_of_id_fkey'
      AND conrelid = 'webhook_deliveries'::regclass
  ) THEN
    ALTER TABLE webhook_deliveries
      ADD CONSTRAINT webhook_deliveries_replay_of_id_fkey
      FOREIGN KEY (replay_of_id) REFERENCES webhook_deliveries(id) ON DELETE CASCADE;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_webhook_deliveries_scheduled ON webhook_deliveries(scheduled_at, status);
CREATE INDEX IF NOT EXISTS idx_webhook_deliveries_endpoint ON webhook_deliveries(endpoint_id, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_webhook_delivery_source_event
  ON webhook_deliveries(endpoint_id, source_event_id) WHERE source_event_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_webhook_delivery_single_replay
  ON webhook_deliveries(replay_of_id) WHERE replay_of_id IS NOT NULL;

-- Merchant refund limits and policies
CREATE TABLE IF NOT EXISTS refund_policies (
  id TEXT PRIMARY KEY,
  merchant_id TEXT NOT NULL UNIQUE,
  max_refund_percentage INTEGER NOT NULL DEFAULT 100, -- max % of original amount that can be refunded
  max_refund_amount BIGINT, -- absolute cap in minor units (optional)
  allow_partial_refunds BOOLEAN NOT NULL DEFAULT TRUE,
  refund_window_days INTEGER NOT NULL DEFAULT 180, -- days after capture to allow refund
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_refund_policy_merchant ON refund_policies(merchant_id);

-- Reconciliation records for financial audit
CREATE TABLE IF NOT EXISTS reconciliation_records (
  id TEXT PRIMARY KEY,
  transaction_id TEXT NOT NULL,
  expected_status TEXT NOT NULL,
  actual_status TEXT NOT NULL,
  expected_amount BIGINT NOT NULL,
  actual_amount BIGINT NOT NULL,
  expected_provider_ref TEXT,
  actual_provider_ref TEXT,
  status TEXT NOT NULL CHECK (status IN ('matched','mismatched','resolved','ignored')) DEFAULT 'mismatched',
  resolved_by TEXT,
  resolved_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_reconciliation_txn ON reconciliation_records(transaction_id);
CREATE INDEX IF NOT EXISTS idx_reconciliation_status ON reconciliation_records(status);

-- Transfers for P2P and merchant payouts
CREATE TABLE IF NOT EXISTS transfers (
  id TEXT PRIMARY KEY,
  merchant_id TEXT NOT NULL,
  source_account TEXT NOT NULL, -- ERA account to debit
  destination_account TEXT NOT NULL, -- ERA account to credit
  amount BIGINT NOT NULL,
  currency TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending','authorized','completed','failed','cancelled')) DEFAULT 'pending',
  provider TEXT,
  provider_reference TEXT,
  description TEXT,
  metadata JSONB,
  idempotency_key TEXT UNIQUE,
  failure_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_transfers_merchant ON transfers(merchant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_transfers_status ON transfers(status);
CREATE INDEX IF NOT EXISTS idx_transfers_idempotency ON transfers(idempotency_key);

-- Chargebacks for dispute handling
CREATE TABLE IF NOT EXISTS chargebacks (
  id TEXT PRIMARY KEY,
  transaction_id TEXT NOT NULL REFERENCES transactions(id) ON DELETE CASCADE,
  merchant_id TEXT NOT NULL,
  amount BIGINT NOT NULL,
  currency TEXT NOT NULL,
  reason TEXT NOT NULL, -- fraud, not_received, duplicate, etc.
  status TEXT NOT NULL CHECK (status IN ('pending','accepted','contested','won','lost','cancelled')) DEFAULT 'pending',
  provider TEXT,
  provider_reference TEXT,
  evidence JSONB, -- submitted evidence for contesting
  evidence_submitted_at TIMESTAMPTZ,
  resolved_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_chargebacks_transaction ON chargebacks(transaction_id);
CREATE INDEX IF NOT EXISTS idx_chargebacks_merchant ON chargebacks(merchant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_chargebacks_status ON chargebacks(status);
CREATE UNIQUE INDEX IF NOT EXISTS idx_chargebacks_one_active_per_transaction
  ON chargebacks(transaction_id)
  WHERE status IN ('pending', 'accepted', 'contested');

-- Developer platform: third-party developers building on ERA's API
-- Developers are separate from merchants; they create projects and environments
-- to integrate with ERA's payment APIs.

CREATE TABLE IF NOT EXISTS developer_tiers (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  rate_limit_per_minute INTEGER NOT NULL DEFAULT 100,
  max_projects INTEGER NOT NULL DEFAULT 5,
  max_api_keys_per_project INTEGER NOT NULL DEFAULT 10,
  features JSONB NOT NULL DEFAULT '[]'::JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_developer_tiers_name ON developer_tiers(name);

INSERT INTO developer_tiers (id, name, rate_limit_per_minute, max_projects, max_api_keys_per_project, features)
VALUES
  ('starter', 'Starter', 100, 3, 5, '["payments:read","payments:write","refunds:read","webhooks:read"]'::JSONB),
  ('growth', 'Growth', 1000, 10, 20, '["payments:read","payments:write","refunds:read","refunds:write","transfers:read","transfers:write","webhooks:read","webhooks:write","reconciliation:read"]'::JSONB),
  ('enterprise', 'Enterprise', 10000, 100, 100, '["*"]'::JSONB)
ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS developers (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('active', 'suspended', 'pending')) DEFAULT 'pending',
  tier_id TEXT NOT NULL REFERENCES developer_tiers(id) DEFAULT 'starter',
  email_verified BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_developers_email ON developers(email);
CREATE INDEX IF NOT EXISTS idx_developers_status ON developers(status);

CREATE TABLE IF NOT EXISTS developer_projects (
  id TEXT PRIMARY KEY,
  developer_id TEXT NOT NULL REFERENCES developers(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  description TEXT,
  status TEXT NOT NULL CHECK (status IN ('active', 'suspended', 'deleted')) DEFAULT 'active',
  environment_preference TEXT CHECK (environment_preference IN ('sandbox', 'live', 'both')) DEFAULT 'sandbox',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_developer_projects_developer ON developer_projects(developer_id);
CREATE INDEX IF NOT EXISTS idx_developer_projects_status ON developer_projects(status);

CREATE TABLE IF NOT EXISTS project_environments (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES developer_projects(id) ON DELETE CASCADE,
  environment TEXT NOT NULL CHECK (environment IN ('sandbox', 'live')),
  status TEXT NOT NULL CHECK (status IN ('active', 'suspended')) DEFAULT 'active',
  rate_limit_per_minute INTEGER NOT NULL DEFAULT 100,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (project_id, environment)
);

CREATE INDEX IF NOT EXISTS idx_project_environments_project ON project_environments(project_id);
CREATE INDEX IF NOT EXISTS idx_project_environments_env ON project_environments(environment);

CREATE TABLE IF NOT EXISTS developer_api_keys (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES developer_projects(id) ON DELETE CASCADE,
  environment TEXT NOT NULL CHECK (environment IN ('sandbox', 'live')),
  key_hash TEXT NOT NULL UNIQUE,
  key_prefix TEXT NOT NULL,
  name TEXT NOT NULL,
  scopes TEXT[] NOT NULL DEFAULT ARRAY['payments:read', 'payments:write']::TEXT[],
  status TEXT NOT NULL CHECK (status IN ('active', 'revoked', 'expired')) DEFAULT 'active',
  expires_at TIMESTAMPTZ,
  last_used_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_developer_api_keys_project ON developer_api_keys(project_id);
CREATE INDEX IF NOT EXISTS idx_developer_api_keys_hash_status ON developer_api_keys(key_hash, status);

CREATE TABLE IF NOT EXISTS developer_api_key_audit_events (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES developer_projects(id) ON DELETE CASCADE,
  api_key_id TEXT NOT NULL REFERENCES developer_api_keys(id) ON DELETE CASCADE,
  actor_developer_id TEXT NOT NULL REFERENCES developers(id) ON DELETE CASCADE,
  action TEXT NOT NULL CHECK (action IN ('created', 'rotated', 'revoked')),
  correlation_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_developer_api_key_audit_project ON developer_api_key_audit_events(project_id, created_at DESC);

-- Missing modules: customers, checkout sessions, payment links, payouts, balances, invoices, reports

CREATE TABLE IF NOT EXISTS customers (
  id TEXT PRIMARY KEY,
  merchant_id TEXT NOT NULL REFERENCES merchants(id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  name TEXT,
  phone TEXT,
  metadata JSONB NOT NULL DEFAULT '{}'::JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_customers_merchant ON customers(merchant_id);
CREATE INDEX IF NOT EXISTS idx_customers_email ON customers(merchant_id, email);

CREATE TABLE IF NOT EXISTS customer_payment_methods (
  id TEXT PRIMARY KEY,
  customer_id TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  merchant_id TEXT NOT NULL REFERENCES merchants(id) ON DELETE CASCADE,
  type TEXT NOT NULL CHECK (type IN ('card', 'bank_account', 'mobile_money', 'ussd', 'qr', 'tap')),
  provider_reference TEXT NOT NULL,
  is_default BOOLEAN NOT NULL DEFAULT FALSE,
  metadata JSONB NOT NULL DEFAULT '{}'::JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_customer_payment_methods_customer ON customer_payment_methods(customer_id);
CREATE INDEX IF NOT EXISTS idx_customer_payment_methods_merchant ON customer_payment_methods(merchant_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_customer_payment_methods_default
  ON customer_payment_methods(customer_id)
  WHERE is_default = TRUE;

CREATE TABLE IF NOT EXISTS checkout_sessions (
  id TEXT PRIMARY KEY,
  merchant_id TEXT NOT NULL REFERENCES merchants(id) ON DELETE CASCADE,
  customer_id TEXT REFERENCES customers(id) ON DELETE SET NULL,
  amount BIGINT NOT NULL CHECK (amount > 0),
  currency TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('open', 'completed', 'expired', 'canceled')) DEFAULT 'open',
  payment_method_types TEXT[] NOT NULL DEFAULT ARRAY['card', 'mobile_money']::TEXT[],
  success_url TEXT,
  cancel_url TEXT,
  customer_email TEXT,
  metadata JSONB NOT NULL DEFAULT '{}'::JSONB,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_checkout_sessions_merchant ON checkout_sessions(merchant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_checkout_sessions_status ON checkout_sessions(status);
CREATE INDEX IF NOT EXISTS idx_checkout_sessions_customer ON checkout_sessions(customer_id);

CREATE TABLE IF NOT EXISTS payment_links (
  id TEXT PRIMARY KEY,
  merchant_id TEXT NOT NULL REFERENCES merchants(id) ON DELETE CASCADE,
  customer_id TEXT REFERENCES customers(id) ON DELETE SET NULL,
  amount BIGINT CHECK (amount > 0),
  currency TEXT,
  status TEXT NOT NULL CHECK (status IN ('active', 'disabled', 'expired')) DEFAULT 'active',
  title TEXT NOT NULL,
  description TEXT,
  checkout_session_id TEXT REFERENCES checkout_sessions(id) ON DELETE SET NULL,
  max_uses INTEGER,
  current_uses INTEGER NOT NULL DEFAULT 0,
  expires_at TIMESTAMPTZ,
  metadata JSONB NOT NULL DEFAULT '{}'::JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_payment_links_merchant ON payment_links(merchant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_payment_links_status ON payment_links(status);

CREATE TABLE IF NOT EXISTS payouts (
  id TEXT PRIMARY KEY,
  merchant_id TEXT NOT NULL REFERENCES merchants(id) ON DELETE CASCADE,
  destination_account TEXT NOT NULL,
  destination_type TEXT NOT NULL CHECK (destination_type IN ('bank_account', 'mobile_money', 'card')),
  amount BIGINT NOT NULL CHECK (amount > 0),
  currency TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'authorized', 'completed', 'failed', 'canceled')) DEFAULT 'pending',
  provider TEXT,
  provider_reference TEXT,
  failure_reason TEXT,
  metadata JSONB NOT NULL DEFAULT '{}'::JSONB,
  idempotency_key TEXT UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_payouts_merchant ON payouts(merchant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_payouts_status ON payouts(status);
CREATE INDEX IF NOT EXISTS idx_payouts_idempotency ON payouts(idempotency_key);

CREATE TABLE IF NOT EXISTS merchant_balances (
  id TEXT PRIMARY KEY,
  merchant_id TEXT NOT NULL REFERENCES merchants(id) ON DELETE CASCADE,
  currency TEXT NOT NULL,
  available BIGINT NOT NULL DEFAULT 0,
  pending BIGINT NOT NULL DEFAULT 0,
  reserved BIGINT NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (merchant_id, currency)
);

CREATE INDEX IF NOT EXISTS idx_merchant_balances_merchant_currency ON merchant_balances(merchant_id, currency);

CREATE TABLE IF NOT EXISTS invoices (
  id TEXT PRIMARY KEY,
  merchant_id TEXT NOT NULL REFERENCES merchants(id) ON DELETE CASCADE,
  customer_id TEXT REFERENCES customers(id) ON DELETE SET NULL,
  status TEXT NOT NULL CHECK (status IN ('draft', 'open', 'paid', 'void', 'uncollectible')) DEFAULT 'draft',
  currency TEXT NOT NULL,
  amount BIGINT NOT NULL CHECK (amount > 0),
  amount_paid BIGINT NOT NULL DEFAULT 0,
  amount_remaining BIGINT NOT NULL DEFAULT 0,
  due_at TIMESTAMPTZ,
  paid_at TIMESTAMPTZ,
  metadata JSONB NOT NULL DEFAULT '{}'::JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_invoices_merchant ON invoices(merchant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_invoices_status ON invoices(status);
CREATE INDEX IF NOT EXISTS idx_invoices_customer ON invoices(customer_id);

CREATE TABLE IF NOT EXISTS invoice_items (
  id TEXT PRIMARY KEY,
  invoice_id TEXT NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
  description TEXT NOT NULL,
  quantity INTEGER NOT NULL DEFAULT 1,
  unit_amount BIGINT NOT NULL,
  amount BIGINT NOT NULL,
  currency TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_invoice_items_invoice ON invoice_items(invoice_id);

CREATE TABLE IF NOT EXISTS reports (
  id TEXT PRIMARY KEY,
  merchant_id TEXT NOT NULL REFERENCES merchants(id) ON DELETE CASCADE,
  type TEXT NOT NULL CHECK (type IN ('settlement', 'transaction', 'refund', 'payout', 'balance')),
  status TEXT NOT NULL CHECK (status IN ('pending', 'completed', 'failed')) DEFAULT 'pending',
  parameters JSONB NOT NULL DEFAULT '{}'::JSONB,
  url TEXT,
  expires_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_reports_merchant ON reports(merchant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_reports_status ON reports(status);
ALTER TABLE reports
  ADD COLUMN IF NOT EXISTS download_token_hash TEXT,
  ADD COLUMN IF NOT EXISTS row_count INTEGER,
  ADD COLUMN IF NOT EXISTS failure_reason TEXT,
  ADD COLUMN IF NOT EXISTS format TEXT;

CREATE TABLE IF NOT EXISTS reporting_daily (
  merchant_id TEXT NOT NULL REFERENCES merchants(id) ON DELETE CASCADE,
  currency TEXT NOT NULL,
  business_date DATE NOT NULL,
  transaction_count INTEGER NOT NULL DEFAULT 0,
  successful_volume BIGINT NOT NULL DEFAULT 0,
  failed_volume BIGINT NOT NULL DEFAULT 0,
  pending_volume BIGINT NOT NULL DEFAULT 0,
  refund_count INTEGER NOT NULL DEFAULT 0,
  refund_volume BIGINT NOT NULL DEFAULT 0,
  transfer_count INTEGER NOT NULL DEFAULT 0,
  transfer_volume BIGINT NOT NULL DEFAULT 0,
  payout_count INTEGER NOT NULL DEFAULT 0,
  payout_volume BIGINT NOT NULL DEFAULT 0,
  fee_volume BIGINT NOT NULL DEFAULT 0,
  reconciliation_exception_count INTEGER NOT NULL DEFAULT 0,
  rebuilt_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (merchant_id, currency, business_date)
);

CREATE INDEX IF NOT EXISTS idx_reporting_daily_merchant_date
  ON reporting_daily(merchant_id, business_date DESC);

CREATE TABLE IF NOT EXISTS report_download_tokens (
  id TEXT PRIMARY KEY,
  report_id TEXT NOT NULL REFERENCES reports(id) ON DELETE CASCADE,
  merchant_id TEXT NOT NULL REFERENCES merchants(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TIMESTAMPTZ NOT NULL,
  downloaded_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS reporting_audit_events (
  id TEXT PRIMARY KEY,
  merchant_id TEXT NOT NULL REFERENCES merchants(id) ON DELETE CASCADE,
  actor_type TEXT NOT NULL,
  actor_id TEXT,
  report_id TEXT,
  operation TEXT NOT NULL,
  parameters JSONB NOT NULL DEFAULT '{}'::JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- IP allowlist per merchant for restricting API access
CREATE TABLE IF NOT EXISTS ip_allowlist (
  id TEXT PRIMARY KEY,
  merchant_id TEXT NOT NULL REFERENCES merchants(id) ON DELETE CASCADE,
  ip_address TEXT NOT NULL,
  note TEXT,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_ip_allowlist_merchant ON ip_allowlist(merchant_id, active);
CREATE INDEX IF NOT EXISTS idx_ip_allowlist_ip ON ip_allowlist(ip_address);

-- General audit log for all mutating API operations
CREATE TABLE IF NOT EXISTS api_audit_events (
  id TEXT PRIMARY KEY,
  merchant_id TEXT NOT NULL REFERENCES merchants(id) ON DELETE CASCADE,
  actor_api_key_id TEXT,
  actor_user_id UUID,
  action TEXT NOT NULL,
  resource_type TEXT NOT NULL,
  resource_id TEXT,
  request_id TEXT NOT NULL,
  ip_address TEXT,
  user_agent TEXT,
  metadata JSONB NOT NULL DEFAULT '{}'::JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_api_audit_merchant_created ON api_audit_events(merchant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_api_audit_resource ON api_audit_events(resource_type, resource_id);
CREATE INDEX IF NOT EXISTS idx_api_audit_action ON api_audit_events(action, created_at DESC);

-- Password-based user credentials for email/password authentication
CREATE TABLE IF NOT EXISTS portal_user_credentials (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  email_hash TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  password_salt TEXT NOT NULL,
  display_name TEXT,
  country_code CHAR(2),
  terms_accepted_at TIMESTAMPTZ,
  terms_policy_version TEXT,
  privacy_accepted_at TIMESTAMPTZ,
  privacy_policy_version TEXT,
  email_verified BOOLEAN NOT NULL DEFAULT FALSE,
  phone TEXT,
  phone_hash TEXT,
  phone_verified BOOLEAN NOT NULL DEFAULT FALSE,
  status TEXT NOT NULL CHECK (status IN ('active', 'suspended', 'deleted')) DEFAULT 'active',
  failed_login_attempts INTEGER NOT NULL DEFAULT 0,
  locked_until TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE portal_user_credentials
  ADD COLUMN IF NOT EXISTS display_name TEXT,
  ADD COLUMN IF NOT EXISTS country_code CHAR(2),
  ADD COLUMN IF NOT EXISTS terms_accepted_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS terms_policy_version TEXT,
  ADD COLUMN IF NOT EXISTS privacy_accepted_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS privacy_policy_version TEXT;

CREATE INDEX IF NOT EXISTS idx_portal_user_credentials_email ON portal_user_credentials(email);
CREATE INDEX IF NOT EXISTS idx_portal_user_credentials_email_hash ON portal_user_credentials(email_hash);
CREATE INDEX IF NOT EXISTS idx_portal_user_credentials_phone ON portal_user_credentials(phone);
CREATE INDEX IF NOT EXISTS idx_portal_user_credentials_phone_hash ON portal_user_credentials(phone_hash);

-- Email verification tokens
CREATE TABLE IF NOT EXISTS email_verification_tokens (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  email_hash TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TIMESTAMPTZ NOT NULL,
  used_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_email_verification_tokens_email ON email_verification_tokens(email);
CREATE INDEX IF NOT EXISTS idx_email_verification_tokens_token ON email_verification_tokens(token_hash);
CREATE INDEX IF NOT EXISTS idx_email_verification_tokens_expires ON email_verification_tokens(expires_at);

-- Phone verification tokens
CREATE TABLE IF NOT EXISTS phone_verification_tokens (
  id TEXT PRIMARY KEY,
  phone TEXT NOT NULL,
  phone_hash TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  purpose TEXT NOT NULL CHECK (purpose IN ('login', 'signup', 'password_reset', 'phone_add')),
  expires_at TIMESTAMPTZ NOT NULL,
  used_at TIMESTAMPTZ,
  attempts INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 5,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE phone_verification_tokens
  DROP CONSTRAINT IF EXISTS phone_verification_tokens_purpose_check;
ALTER TABLE phone_verification_tokens
  ADD CONSTRAINT phone_verification_tokens_purpose_check
  CHECK (purpose IN ('login', 'signup', 'password_reset', 'phone_add'));

CREATE INDEX IF NOT EXISTS idx_phone_verification_tokens_phone ON phone_verification_tokens(phone);
CREATE INDEX IF NOT EXISTS idx_phone_verification_tokens_token ON phone_verification_tokens(token_hash);
CREATE INDEX IF NOT EXISTS idx_phone_verification_tokens_expires ON phone_verification_tokens(expires_at);

-- OTP (one-time password) tokens for login and verification
CREATE TABLE IF NOT EXISTS otp_tokens (
  id TEXT PRIMARY KEY,
  email TEXT,
  email_hash TEXT,
  phone TEXT,
  phone_hash TEXT,
  token_hash TEXT NOT NULL UNIQUE,
  purpose TEXT NOT NULL CHECK (purpose IN ('login', 'signup', 'password_reset', 'email_change', 'phone_verify')),
  expires_at TIMESTAMPTZ NOT NULL,
  used_at TIMESTAMPTZ,
  attempts INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 5,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE otp_tokens
  DROP CONSTRAINT IF EXISTS otp_tokens_purpose_check;
ALTER TABLE otp_tokens
  ADD CONSTRAINT otp_tokens_purpose_check
  CHECK (purpose IN ('login', 'signup', 'password_reset', 'email_change', 'phone_verify', 'phone_add'));

CREATE INDEX IF NOT EXISTS idx_otp_tokens_email ON otp_tokens(email);
CREATE INDEX IF NOT EXISTS idx_otp_tokens_token ON otp_tokens(token_hash);
CREATE INDEX IF NOT EXISTS idx_otp_tokens_expires ON otp_tokens(expires_at);
CREATE INDEX IF NOT EXISTS idx_otp_tokens_phone ON otp_tokens(phone);

CREATE TABLE IF NOT EXISTS portal_auth_rate_limits (
  bucket_hash TEXT NOT NULL,
  purpose TEXT NOT NULL,
  window_started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  request_count INTEGER NOT NULL DEFAULT 0,
  last_requested_at TIMESTAMPTZ,
  PRIMARY KEY (bucket_hash, purpose)
);

CREATE INDEX IF NOT EXISTS idx_portal_auth_rate_limits_window
  ON portal_auth_rate_limits (window_started_at);

-- Business profiles — extended merchant information for KYB/onboarding
CREATE TABLE IF NOT EXISTS business_profiles (
  id TEXT PRIMARY KEY,
  merchant_id TEXT NOT NULL REFERENCES merchants(id) ON DELETE CASCADE,
  legal_name TEXT NOT NULL,
  trading_name TEXT,
  country TEXT NOT NULL,
  business_type TEXT NOT NULL CHECK (business_type IN (
    'registered_company', 'sole_proprietor', 'freelancer', 'partnership', 'other'
  )),
  industry TEXT,
  registration_number TEXT,
  tax_identification_number TEXT,
  registered_address_line1 TEXT,
  registered_address_line2 TEXT,
  registered_address_city TEXT,
  registered_address_state TEXT,
  registered_address_postal_code TEXT,
  registered_address_country TEXT,
  operating_address_line1 TEXT,
  operating_address_line2 TEXT,
  operating_address_city TEXT,
  operating_address_state TEXT,
  operating_address_postal_code TEXT,
  operating_address_country TEXT,
  website TEXT,
  contact_email TEXT,
  contact_phone TEXT,
  registration_date DATE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_business_profiles_merchant ON business_profiles(merchant_id);
CREATE INDEX IF NOT EXISTS idx_business_profiles_country ON business_profiles(country);
CREATE INDEX IF NOT EXISTS idx_business_profiles_type ON business_profiles(business_type);

-- KYB (Know Your Business) applications — verification state machine
CREATE TABLE IF NOT EXISTS kyb_applications (
  id TEXT PRIMARY KEY,
  merchant_id TEXT NOT NULL REFERENCES merchants(id) ON DELETE CASCADE,
  user_id UUID REFERENCES portal_users(id) ON DELETE SET NULL,
  status TEXT NOT NULL CHECK (status IN (
    'NOT_STARTED', 'IN_PROGRESS', 'SUBMITTED', 'UNDER_REVIEW',
    'ADDITIONAL_INFORMATION_REQUIRED', 'APPROVED', 'REJECTED', 'EXPIRED', 'SUSPENDED'
  )) DEFAULT 'NOT_STARTED',
  submitted_at TIMESTAMPTZ,
  reviewed_at TIMESTAMPTZ,
  reviewed_by TEXT,
  rejection_reason TEXT,
  additional_info_requested_at TIMESTAMPTZ,
  expires_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_kyb_applications_merchant ON kyb_applications(merchant_id);
CREATE INDEX IF NOT EXISTS idx_kyb_applications_status ON kyb_applications(status);
CREATE INDEX IF NOT EXISTS idx_kyb_applications_updated ON kyb_applications(updated_at DESC);

-- KYB documents — references to securely stored verification documents
CREATE TABLE IF NOT EXISTS kyb_documents (
  id TEXT PRIMARY KEY,
  kyb_application_id TEXT NOT NULL REFERENCES kyb_applications(id) ON DELETE CASCADE,
  merchant_id TEXT NOT NULL REFERENCES merchants(id) ON DELETE CASCADE,
  document_type TEXT NOT NULL CHECK (document_type IN (
    'certificate_of_incorporation', 'business_registration', 'tax_identification',
    'proof_of_address', 'government_id', 'beneficial_ownership', 'authorization_letter', 'other'
  )),
  document_name TEXT NOT NULL,
  storage_key TEXT NOT NULL,
  content_type TEXT NOT NULL,
  size_bytes BIGINT NOT NULL,
  sha256 TEXT NOT NULL,
  expiry_date DATE,
  status TEXT NOT NULL CHECK (status IN ('uploaded', 'under_review', 'accepted', 'rejected')) DEFAULT 'uploaded',
  review_notes TEXT,
  uploaded_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  reviewed_at TIMESTAMPTZ,
  reviewed_by TEXT
);

CREATE INDEX IF NOT EXISTS idx_kyb_documents_application ON kyb_documents(kyb_application_id);
CREATE INDEX IF NOT EXISTS idx_kyb_documents_merchant ON kyb_documents(merchant_id);
CREATE INDEX IF NOT EXISTS idx_kyb_documents_status ON kyb_documents(status);

-- Portal invitations — secure single-use invitation tokens for team members
CREATE TABLE IF NOT EXISTS portal_invitations (
  id TEXT PRIMARY KEY,
  merchant_id TEXT NOT NULL REFERENCES merchants(id) ON DELETE CASCADE,
  invited_by UUID REFERENCES portal_users(id) ON DELETE SET NULL,
  invited_email TEXT NOT NULL,
  invited_email_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('owner', 'admin', 'developer', 'finance', 'viewer')),
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TIMESTAMPTZ NOT NULL,
  accepted_at TIMESTAMPTZ,
  accepted_by UUID REFERENCES portal_users(id) ON DELETE SET NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'accepted', 'revoked', 'expired')) DEFAULT 'pending',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_portal_invitations_merchant ON portal_invitations(merchant_id, status);
CREATE INDEX IF NOT EXISTS idx_portal_invitations_email ON portal_invitations(invited_email_hash);
CREATE INDEX IF NOT EXISTS idx_portal_invitations_token ON portal_invitations(token_hash);
CREATE INDEX IF NOT EXISTS idx_portal_invitations_expires ON portal_invitations(expires_at);

-- Phase 2 financial integrity additions.
ALTER TABLE ledger_entries
  ADD COLUMN IF NOT EXISTS posting_reference TEXT,
  ADD COLUMN IF NOT EXISTS merchant_id TEXT,
  ADD COLUMN IF NOT EXISTS reversal_of TEXT;

UPDATE ledger_entries SET posting_reference = 'ledger:' || id WHERE posting_reference IS NULL;
ALTER TABLE ledger_entries ALTER COLUMN posting_reference SET NOT NULL;
DROP INDEX IF EXISTS idx_ledger_entries_posting_reference;
CREATE UNIQUE INDEX IF NOT EXISTS idx_ledger_entries_posting_reference
  ON ledger_entries(posting_reference);

ALTER TABLE merchant_balances
  ADD COLUMN IF NOT EXISTS settled BIGINT NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS payable BIGINT NOT NULL DEFAULT 0;

ALTER TABLE settlement_batches
  ADD COLUMN IF NOT EXISTS payout_provider TEXT,
  ADD COLUMN IF NOT EXISTS payout_provider_reference TEXT,
  ADD COLUMN IF NOT EXISTS processing_started_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS reconciliation_required_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

ALTER TABLE reconciliation_records
  ADD COLUMN IF NOT EXISTS evidence_source TEXT,
  ADD COLUMN IF NOT EXISTS evidence_reference TEXT,
  ADD COLUMN IF NOT EXISTS evidence_ingested_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS currency TEXT,
  ADD COLUMN IF NOT EXISTS actual_currency TEXT,
  ADD COLUMN IF NOT EXISTS reconciliation_type TEXT,
  ALTER COLUMN actual_status DROP NOT NULL,
  ALTER COLUMN actual_amount DROP NOT NULL,
  ALTER COLUMN expected_status DROP NOT NULL,
  ALTER COLUMN expected_amount DROP NOT NULL;

ALTER TABLE outbox
  ADD COLUMN IF NOT EXISTS correlation_id TEXT,
  ADD COLUMN IF NOT EXISTS claimed_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS claimed_by TEXT,
  ADD COLUMN IF NOT EXISTS next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

ALTER TABLE idempotency_records
  ADD COLUMN IF NOT EXISTS merchant_id TEXT,
  ADD COLUMN IF NOT EXISTS operation TEXT,
  ADD COLUMN IF NOT EXISTS claimed_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_outbox_claim
  ON outbox(status, next_attempt_at, created_at);
CREATE UNIQUE INDEX IF NOT EXISTS idx_outbox_dlq_original
  ON outbox_dlq(original_outbox_id);
CREATE INDEX IF NOT EXISTS idx_idempotency_records_merchant_operation
  ON idempotency_records(merchant_id, operation);
CREATE UNIQUE INDEX IF NOT EXISTS idx_settlement_items_one_transaction
  ON settlement_batch_items(transaction_id);

ALTER TABLE settlement_batches DROP CONSTRAINT IF EXISTS settlement_batches_status_check;
ALTER TABLE settlement_batches ADD CONSTRAINT settlement_batches_status_check
  CHECK (status IN (
    'open','processing','settled','payout_initiated','paid',
    'failed','reconciliation_required'
  ));

ALTER TABLE reconciliation_records DROP CONSTRAINT IF EXISTS reconciliation_records_status_check;
ALTER TABLE reconciliation_records ADD CONSTRAINT reconciliation_records_status_check
  CHECK (status IN ('pending_evidence','matched','mismatched','resolved','ignored'));

ALTER TABLE outbox DROP CONSTRAINT IF EXISTS outbox_status_check;
ALTER TABLE outbox ADD CONSTRAINT outbox_status_check
  CHECK (status IN ('pending','processing','published','failed'));

-- Wallet accounts are ledger-backed. Funding and redemption require separate,
-- verified provider workflows and are intentionally not implemented here.
CREATE UNIQUE INDEX IF NOT EXISTS idx_customers_id_merchant_unique
  ON customers(id, merchant_id);

CREATE TABLE IF NOT EXISTS wallet_accounts (
  id TEXT PRIMARY KEY,
  merchant_id TEXT NOT NULL REFERENCES merchants(id) ON DELETE RESTRICT,
  owner_type TEXT NOT NULL CHECK (owner_type IN ('merchant', 'customer')),
  customer_id TEXT,
  currency TEXT NOT NULL CHECK (currency IN ('USD', 'EUR', 'GBP', 'NGN', 'GHS', 'KES', 'UGX', 'ZAR')),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'frozen', 'closed')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT wallet_accounts_owner_valid CHECK (
    (owner_type = 'merchant' AND customer_id IS NULL) OR
    (owner_type = 'customer' AND customer_id IS NOT NULL)
  ),
  CONSTRAINT wallet_accounts_customer_merchant_fkey
    FOREIGN KEY (customer_id, merchant_id)
    REFERENCES customers(id, merchant_id)
    ON DELETE RESTRICT,
  CONSTRAINT wallet_accounts_id_merchant_currency_unique
    UNIQUE (id, merchant_id, currency)
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_wallet_accounts_merchant_currency
  ON wallet_accounts(merchant_id, currency)
  WHERE owner_type = 'merchant';
CREATE UNIQUE INDEX IF NOT EXISTS idx_wallet_accounts_customer_currency
  ON wallet_accounts(merchant_id, customer_id, currency)
  WHERE owner_type = 'customer';
CREATE INDEX IF NOT EXISTS idx_wallet_accounts_merchant
  ON wallet_accounts(merchant_id, created_at DESC);

CREATE TABLE IF NOT EXISTS wallet_transfers (
  id TEXT PRIMARY KEY,
  merchant_id TEXT NOT NULL REFERENCES merchants(id) ON DELETE RESTRICT,
  source_wallet_id TEXT NOT NULL,
  destination_wallet_id TEXT NOT NULL,
  amount BIGINT NOT NULL CHECK (amount > 0),
  currency TEXT NOT NULL CHECK (currency IN ('USD', 'EUR', 'GBP', 'NGN', 'GHS', 'KES', 'UGX', 'ZAR')),
  idempotency_key_hash TEXT NOT NULL CHECK (length(idempotency_key_hash) = 64),
  payload_hash TEXT NOT NULL CHECK (length(payload_hash) = 64),
  status TEXT NOT NULL DEFAULT 'posted' CHECK (status = 'posted'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT wallet_transfers_distinct_wallets CHECK (source_wallet_id <> destination_wallet_id),
  CONSTRAINT wallet_transfers_idempotency_unique UNIQUE (merchant_id, idempotency_key_hash),
  CONSTRAINT wallet_transfers_source_wallet_fkey
    FOREIGN KEY (source_wallet_id, merchant_id, currency)
    REFERENCES wallet_accounts(id, merchant_id, currency)
    ON DELETE RESTRICT,
  CONSTRAINT wallet_transfers_destination_wallet_fkey
    FOREIGN KEY (destination_wallet_id, merchant_id, currency)
    REFERENCES wallet_accounts(id, merchant_id, currency)
    ON DELETE RESTRICT,
  CONSTRAINT wallet_transfers_id_merchant_currency_unique
    UNIQUE (id, merchant_id, currency)
);

CREATE INDEX IF NOT EXISTS idx_wallet_transfers_merchant_created
  ON wallet_transfers(merchant_id, created_at DESC);

ALTER TABLE ledger_entries
  ADD COLUMN IF NOT EXISTS wallet_id TEXT,
  ADD COLUMN IF NOT EXISTS wallet_transfer_id TEXT;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'ledger_entries_wallet_account_fkey'
      AND conrelid = 'ledger_entries'::regclass
  ) THEN
    ALTER TABLE ledger_entries
      ADD CONSTRAINT ledger_entries_wallet_account_fkey
      FOREIGN KEY (wallet_id, merchant_id, currency)
      REFERENCES wallet_accounts(id, merchant_id, currency)
      ON DELETE RESTRICT;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'ledger_entries_wallet_transfer_fkey'
      AND conrelid = 'ledger_entries'::regclass
  ) THEN
    ALTER TABLE ledger_entries
      ADD CONSTRAINT ledger_entries_wallet_transfer_fkey
      FOREIGN KEY (wallet_transfer_id, merchant_id, currency)
      REFERENCES wallet_transfers(id, merchant_id, currency)
      ON DELETE RESTRICT;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_ledger_entries_wallet
  ON ledger_entries(wallet_id, currency, created_at)
  WHERE wallet_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_ledger_entries_wallet_transfer
  ON ledger_entries(wallet_transfer_id)
  WHERE wallet_transfer_id IS NOT NULL;

CREATE OR REPLACE FUNCTION validate_wallet_ledger_entry()
RETURNS TRIGGER AS $$
DECLARE
  v_transfer wallet_transfers%ROWTYPE;
BEGIN
  IF NEW.wallet_id IS NULL AND NEW.wallet_transfer_id IS NULL THEN
    RETURN NEW;
  END IF;

  IF NEW.wallet_id IS NULL OR NEW.account <> ('wallet:' || NEW.wallet_id) THEN
    RAISE EXCEPTION 'Wallet ledger entry must identify its wallet account'
      USING ERRCODE = '23514';
  END IF;

  IF NEW.wallet_transfer_id IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT * INTO v_transfer
  FROM wallet_transfers
  WHERE id = NEW.wallet_transfer_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Wallet transfer not found: %', NEW.wallet_transfer_id
      USING ERRCODE = '23503';
  END IF;

  IF NEW.wallet_id = v_transfer.source_wallet_id THEN
    IF NEW.debit <> v_transfer.amount OR NEW.credit <> 0 THEN
      RAISE EXCEPTION 'Wallet source posting does not match transfer amount'
        USING ERRCODE = '23514';
    END IF;
  ELSIF NEW.wallet_id = v_transfer.destination_wallet_id THEN
    IF NEW.credit <> v_transfer.amount OR NEW.debit <> 0 THEN
      RAISE EXCEPTION 'Wallet destination posting does not match transfer amount'
        USING ERRCODE = '23514';
    END IF;
  ELSE
    RAISE EXCEPTION 'Wallet transfer posting references an unrelated wallet'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_ledger_entries_wallet_validate ON ledger_entries;
CREATE TRIGGER trg_ledger_entries_wallet_validate
  BEFORE INSERT ON ledger_entries
  FOR EACH ROW EXECUTE FUNCTION validate_wallet_ledger_entry();

CREATE OR REPLACE FUNCTION reject_wallet_transfer_mutation()
RETURNS TRIGGER AS $$
BEGIN
  RAISE EXCEPTION 'Wallet transfers are immutable'
    USING ERRCODE = '55000';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_wallet_transfers_immutable ON wallet_transfers;
CREATE TRIGGER trg_wallet_transfers_immutable
  BEFORE UPDATE OR DELETE ON wallet_transfers
  FOR EACH ROW EXECUTE FUNCTION reject_wallet_transfer_mutation();

CREATE OR REPLACE FUNCTION validate_wallet_transfer_postings()
RETURNS TRIGGER AS $$
DECLARE
  v_count BIGINT;
  v_source_count BIGINT;
  v_destination_count BIGINT;
BEGIN
  SELECT COUNT(*),
         COUNT(*) FILTER (
           WHERE wallet_id = NEW.source_wallet_id AND debit = NEW.amount AND credit = 0
         ),
         COUNT(*) FILTER (
           WHERE wallet_id = NEW.destination_wallet_id AND credit = NEW.amount AND debit = 0
         )
  INTO v_count, v_source_count, v_destination_count
  FROM ledger_entries
  WHERE wallet_transfer_id = NEW.id;

  IF v_count <> 2 OR v_source_count <> 1 OR v_destination_count <> 1 THEN
    RAISE EXCEPTION 'Wallet transfer % must have exactly two balanced wallet postings', NEW.id
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_wallet_transfers_postings_complete ON wallet_transfers;
CREATE CONSTRAINT TRIGGER trg_wallet_transfers_postings_complete
  AFTER INSERT ON wallet_transfers
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION validate_wallet_transfer_postings();

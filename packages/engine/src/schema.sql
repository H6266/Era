-- ERA Payment Engine — Database Schema
-- Run against PostgreSQL before starting services.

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
  CONSTRAINT ledger_not_both_zero CHECK (credit > 0 OR debit > 0)
);

CREATE INDEX IF NOT EXISTS idx_ledger_transaction ON ledger_entries(transaction_id);
CREATE INDEX IF NOT EXISTS idx_ledger_account ON ledger_entries(account);

CREATE TABLE IF NOT EXISTS settlement_batches (
  id TEXT PRIMARY KEY,
  merchant_id TEXT NOT NULL,
  currency TEXT NOT NULL,
  total_amount BIGINT NOT NULL,
  transaction_count INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL CHECK (status IN ('open','settled','paid')) DEFAULT 'open',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  paid_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_settlement_merchant ON settlement_batches(merchant_id, created_at DESC);

-- Idempotency records live in Redis (see idempotency.ts). This table is a
-- durable fallback if you prefer PostgreSQL-backed idempotency.
CREATE TABLE IF NOT EXISTS idempotency_records (
  key TEXT PRIMARY KEY,
  status TEXT NOT NULL,
  result JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL
);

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

ALTER TABLE ledger_entries
  ADD COLUMN IF NOT EXISTS posting_reference TEXT,
  ADD COLUMN IF NOT EXISTS merchant_id TEXT,
  ADD COLUMN IF NOT EXISTS reversal_of TEXT;

UPDATE ledger_entries
SET posting_reference = 'ledger:' || id
WHERE posting_reference IS NULL;

UPDATE ledger_entries ledger
SET merchant_id = transaction.merchant_id
FROM transactions transaction
WHERE ledger.transaction_id = transaction.id
  AND ledger.merchant_id IS NULL;

ALTER TABLE ledger_entries
  ALTER COLUMN posting_reference SET NOT NULL;

DROP INDEX IF EXISTS idx_ledger_entries_posting_reference;
CREATE UNIQUE INDEX IF NOT EXISTS idx_ledger_entries_posting_reference
  ON ledger_entries(posting_reference);

ALTER TABLE ledger_entries
  DROP CONSTRAINT IF EXISTS ledger_entries_reversal_of_fkey;
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'ledger_entries_reversal_of_fkey'
      AND conrelid = 'ledger_entries'::regclass
  ) THEN
    ALTER TABLE ledger_entries
      ADD CONSTRAINT ledger_entries_reversal_of_fkey
      FOREIGN KEY (reversal_of) REFERENCES ledger_entries(id);
  END IF;
END $$;
CREATE OR REPLACE FUNCTION rebuild_merchant_balance(
  p_merchant_id TEXT,
  p_currency TEXT
)
RETURNS TABLE (
  available BIGINT,
  pending BIGINT,
  reserved BIGINT,
  settled BIGINT,
  payable BIGINT
) LANGUAGE plpgsql AS $$
DECLARE
  v_available BIGINT;
  v_pending BIGINT;
BEGIN
  SELECT COALESCE(SUM(CASE WHEN credit > 0 THEN credit ELSE 0 END), 0)
         - COALESCE(SUM(CASE WHEN debit > 0 THEN debit ELSE 0 END), 0)
  INTO v_available
  FROM ledger_entries
  WHERE merchant_id = p_merchant_id AND currency = p_currency;

  v_pending := COALESCE((
    SELECT SUM(net_amount)
    FROM settlement_batch_items
    WHERE merchant_id = p_merchant_id AND currency = p_currency
  ), 0);

  INSERT INTO merchant_balances
    (id, merchant_id, currency, available, pending, reserved, settled, payable)
  VALUES
    ('balance:' || p_merchant_id || ':' || p_currency, p_merchant_id, p_currency,
     GREATEST(v_available, 0), GREATEST(v_pending, 0), 0, 0, 0)
  ON CONFLICT (merchant_id, currency) DO UPDATE
  SET available = GREATEST(EXCLUDED.available, 0),
      pending = GREATEST(EXCLUDED.pending, 0),
      updated_at = NOW();

  RETURN QUERY
  SELECT mb.available, mb.pending, mb.reserved, mb.settled, mb.payable
  FROM merchant_balances mb
  WHERE mb.merchant_id = p_merchant_id AND mb.currency = p_currency;
END;
$$;

ALTER TABLE merchant_balances
  ADD COLUMN IF NOT EXISTS settled BIGINT NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS payable BIGINT NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS available BIGINT;

ALTER TABLE merchant_balances
  ALTER COLUMN available SET DEFAULT 0;
UPDATE merchant_balances SET available = 0 WHERE available IS NULL;
ALTER TABLE merchant_balances ALTER COLUMN available SET NOT NULL;

ALTER TABLE merchant_balances
  DROP CONSTRAINT IF EXISTS merchant_balances_nonnegative;
ALTER TABLE merchant_balances
  ADD CONSTRAINT merchant_balances_nonnegative
  CHECK (available >= 0 AND pending >= 0 AND reserved >= 0 AND settled >= 0 AND payable >= 0)
  NOT VALID;

ALTER TABLE settlement_batches
  DROP CONSTRAINT IF EXISTS settlement_batches_status_check;
ALTER TABLE settlement_batches
  ADD CONSTRAINT settlement_batches_status_check
  CHECK (status IN (
    'open','processing','settled','payout_initiated','paid',
    'failed','reconciliation_required'
  ));

ALTER TABLE settlement_batches
  ADD COLUMN IF NOT EXISTS payout_provider TEXT,
  ADD COLUMN IF NOT EXISTS payout_provider_reference TEXT,
  ADD COLUMN IF NOT EXISTS processing_started_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS reconciliation_required_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

ALTER TABLE settlement_batch_items
  ADD COLUMN IF NOT EXISTS provider_reference TEXT;

ALTER TABLE payouts
  DROP CONSTRAINT IF EXISTS payouts_status_check;
ALTER TABLE payouts
  ADD CONSTRAINT payouts_status_check
  CHECK (status IN (
    'pending','authorized','processing','payout_initiated',
    'completed','paid','failed','canceled','cancelled'
  ));

ALTER TABLE payouts
  ADD COLUMN IF NOT EXISTS payout_provider TEXT,
  ADD COLUMN IF NOT EXISTS confirmed_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS failure_reason TEXT;

ALTER TABLE reconciliation_records
  ADD COLUMN IF NOT EXISTS evidence_source TEXT,
  ADD COLUMN IF NOT EXISTS evidence_reference TEXT,
  ADD COLUMN IF NOT EXISTS evidence_ingested_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS currency TEXT,
  ADD COLUMN IF NOT EXISTS reconciliation_type TEXT;

ALTER TABLE reconciliation_records
  ALTER COLUMN actual_status DROP NOT NULL,
  ALTER COLUMN actual_amount DROP NOT NULL,
  ALTER COLUMN expected_status DROP NOT NULL,
  ALTER COLUMN expected_amount DROP NOT NULL;

ALTER TABLE reconciliation_records
  DROP CONSTRAINT IF EXISTS reconciliation_records_status_check;
ALTER TABLE reconciliation_records
  ADD CONSTRAINT reconciliation_records_status_check
  CHECK (status IN (
    'pending_evidence','matched','mismatched','resolved','ignored'
  ));

ALTER TABLE reconciliation_records
  ADD CONSTRAINT reconciliation_records_independent_evidence_check
  CHECK (
    evidence_source IS NULL OR
    (evidence_source <> '' AND evidence_ingested_at IS NOT NULL)
  ) NOT VALID;

ALTER TABLE outbox
  ADD COLUMN IF NOT EXISTS correlation_id TEXT,
  ADD COLUMN IF NOT EXISTS claimed_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS claimed_by TEXT,
  ADD COLUMN IF NOT EXISTS next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

ALTER TABLE outbox
  DROP CONSTRAINT IF EXISTS outbox_status_check;
ALTER TABLE outbox
  ADD CONSTRAINT outbox_status_check
  CHECK (status IN ('pending','processing','published','failed'));

CREATE INDEX IF NOT EXISTS idx_outbox_claim
  ON outbox(status, next_attempt_at, created_at);

CREATE UNIQUE INDEX IF NOT EXISTS idx_outbox_dlq_original
  ON outbox_dlq(original_outbox_id);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_index
    WHERE indrelid = 'settlement_batch_items'::regclass
      AND indisunique
      AND indexprs IS NULL
  ) AND NOT EXISTS (
    SELECT transaction_id
    FROM settlement_batch_items
    GROUP BY transaction_id
    HAVING COUNT(*) > 1
  ) THEN
    CREATE UNIQUE INDEX idx_settlement_items_one_transaction
      ON settlement_batch_items(transaction_id);
  END IF;
END $$;

ALTER TABLE idempotency_records
  ADD COLUMN IF NOT EXISTS merchant_id TEXT,
  ADD COLUMN IF NOT EXISTS operation TEXT,
  ADD COLUMN IF NOT EXISTS claimed_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_idempotency_records_merchant_operation
  ON idempotency_records(merchant_id, operation);

ALTER TABLE transfers
  ADD COLUMN IF NOT EXISTS completed_at TIMESTAMPTZ;
ALTER TABLE transfers DROP CONSTRAINT IF EXISTS transfers_amount_positive;
ALTER TABLE transfers
  ADD CONSTRAINT transfers_amount_positive CHECK (amount > 0) NOT VALID;

ALTER TABLE refunds DROP CONSTRAINT IF EXISTS refunds_amount_positive;
ALTER TABLE refunds
  ADD CONSTRAINT refunds_amount_positive CHECK (amount > 0) NOT VALID;

ALTER TABLE ledger_entries
  ADD CONSTRAINT ledger_entries_no_negative_amounts
  CHECK (credit >= 0 AND debit >= 0 AND credit + debit > 0)
  NOT VALID;

CREATE TABLE IF NOT EXISTS financial_audit_events (
  id TEXT PRIMARY KEY,
  merchant_id TEXT,
  actor_type TEXT NOT NULL,
  actor_id TEXT,
  operation TEXT NOT NULL,
  transaction_id TEXT,
  reference_id TEXT,
  correlation_id TEXT,
  before_state JSONB,
  after_state JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_financial_audit_merchant_created
  ON financial_audit_events(merchant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_financial_audit_transaction
  ON financial_audit_events(transaction_id, created_at DESC);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'settlement_batches_merchant_fkey'
      AND conrelid = 'settlement_batches'::regclass
  ) THEN
    ALTER TABLE settlement_batches
      ADD CONSTRAINT settlement_batches_merchant_fkey
      FOREIGN KEY (merchant_id) REFERENCES merchants(id) ON DELETE RESTRICT NOT VALID;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'settlement_batch_items_transaction_fkey'
      AND conrelid = 'settlement_batch_items'::regclass
  ) THEN
    ALTER TABLE settlement_batch_items
      ADD CONSTRAINT settlement_batch_items_transaction_fkey
      FOREIGN KEY (transaction_id) REFERENCES transactions(id) ON DELETE RESTRICT NOT VALID;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'reconciliation_records_transaction_fkey'
      AND conrelid = 'reconciliation_records'::regclass
  ) THEN
    ALTER TABLE reconciliation_records
      ADD CONSTRAINT reconciliation_records_transaction_fkey
      FOREIGN KEY (transaction_id) REFERENCES transactions(id) ON DELETE RESTRICT NOT VALID;
  END IF;
END $$;

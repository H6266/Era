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
  PRIMARY KEY (merchant_id, currency, business_date),
  CHECK (
    transaction_count >= 0 AND
    successful_volume >= 0 AND
    failed_volume >= 0 AND
    pending_volume >= 0 AND
    refund_count >= 0 AND
    refund_volume >= 0 AND
    transfer_count >= 0 AND
    transfer_volume >= 0 AND
    payout_count >= 0 AND
    payout_volume >= 0 AND
    fee_volume >= 0 AND
    reconciliation_exception_count >= 0
  )
);

CREATE INDEX IF NOT EXISTS idx_reporting_daily_merchant_date
  ON reporting_daily(merchant_id, business_date DESC);
CREATE INDEX IF NOT EXISTS idx_reporting_daily_currency_date
  ON reporting_daily(merchant_id, currency, business_date DESC);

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

CREATE INDEX IF NOT EXISTS idx_reporting_audit_merchant_created
  ON reporting_audit_events(merchant_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_transactions_merchant_currency_created_status
  ON transactions(merchant_id, currency, created_at DESC, status);
CREATE INDEX IF NOT EXISTS idx_refunds_merchant_currency_created
  ON refunds(merchant_id, currency, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_transfers_merchant_currency_created
  ON transfers(merchant_id, currency, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_payouts_merchant_currency_created
  ON payouts(merchant_id, currency, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_reconciliation_status_created
  ON reconciliation_records(status, created_at DESC);

ALTER TABLE reports
  ADD COLUMN IF NOT EXISTS download_token_hash TEXT,
  ADD COLUMN IF NOT EXISTS row_count INTEGER,
  ADD COLUMN IF NOT EXISTS failure_reason TEXT,
  ADD COLUMN IF NOT EXISTS format TEXT;

CREATE OR REPLACE FUNCTION refresh_reporting_daily(
  p_merchant_id TEXT,
  p_currency TEXT DEFAULT NULL,
  p_business_date DATE DEFAULT NULL
)
RETURNS INTEGER
LANGUAGE plpgsql AS $$
DECLARE
  v_rows INTEGER;
BEGIN
  IF p_business_date IS NULL THEN
    DELETE FROM reporting_daily
    WHERE merchant_id = p_merchant_id
      AND (p_currency IS NULL OR currency = p_currency);
  ELSE
    DELETE FROM reporting_daily
    WHERE merchant_id = p_merchant_id
      AND (p_currency IS NULL OR currency = p_currency)
      AND business_date = p_business_date;
  END IF;

  INSERT INTO reporting_daily (
    merchant_id, currency, business_date,
    transaction_count, successful_volume, failed_volume, pending_volume,
    refund_count, refund_volume, transfer_count, transfer_volume,
    payout_count, payout_volume, fee_volume, reconciliation_exception_count
  )
  WITH transaction_metrics AS (
    SELECT
      merchant_id,
      currency,
      (created_at AT TIME ZONE 'UTC')::DATE AS business_date,
      COUNT(*)::INTEGER AS transaction_count,
      COALESCE(SUM(amount) FILTER (
        WHERE status IN ('captured','settled','refunded','partially_refunded')
      ), 0)::BIGINT AS successful_volume,
      COALESCE(SUM(amount) FILTER (WHERE status = 'failed'), 0)::BIGINT AS failed_volume,
      COALESCE(SUM(amount) FILTER (
        WHERE status IN ('pending','authorized')
      ), 0)::BIGINT AS pending_volume
    FROM transactions
    WHERE merchant_id = p_merchant_id
      AND (p_currency IS NULL OR currency = p_currency)
      AND (p_business_date IS NULL OR (created_at AT TIME ZONE 'UTC')::DATE = p_business_date)
    GROUP BY merchant_id, currency, (created_at AT TIME ZONE 'UTC')::DATE
  ),
  refund_metrics AS (
    SELECT
      merchant_id,
      currency,
      (created_at AT TIME ZONE 'UTC')::DATE AS business_date,
      COUNT(*)::INTEGER AS refund_count,
      COALESCE(SUM(amount), 0)::BIGINT AS refund_volume
    FROM refunds
    WHERE merchant_id = p_merchant_id
      AND (p_currency IS NULL OR currency = p_currency)
      AND (p_business_date IS NULL OR (created_at AT TIME ZONE 'UTC')::DATE = p_business_date)
    GROUP BY merchant_id, currency, (created_at AT TIME ZONE 'UTC')::DATE
  ),
  transfer_metrics AS (
    SELECT
      merchant_id,
      currency,
      (created_at AT TIME ZONE 'UTC')::DATE AS business_date,
      COUNT(*)::INTEGER AS transfer_count,
      COALESCE(SUM(amount), 0)::BIGINT AS transfer_volume
    FROM transfers
    WHERE merchant_id = p_merchant_id
      AND (p_currency IS NULL OR currency = p_currency)
      AND (p_business_date IS NULL OR (created_at AT TIME ZONE 'UTC')::DATE = p_business_date)
    GROUP BY merchant_id, currency, (created_at AT TIME ZONE 'UTC')::DATE
  ),
  payout_metrics AS (
    SELECT
      merchant_id,
      currency,
      (created_at AT TIME ZONE 'UTC')::DATE AS business_date,
      COUNT(*)::INTEGER AS payout_count,
      COALESCE(SUM(amount), 0)::BIGINT AS payout_volume
    FROM payouts
    WHERE merchant_id = p_merchant_id
      AND (p_currency IS NULL OR currency = p_currency)
      AND (p_business_date IS NULL OR (created_at AT TIME ZONE 'UTC')::DATE = p_business_date)
    GROUP BY merchant_id, currency, (created_at AT TIME ZONE 'UTC')::DATE
  ),
  reconciliation_metrics AS (
    SELECT
      t.merchant_id,
      t.currency,
      (rr.created_at AT TIME ZONE 'UTC')::DATE AS business_date,
      COUNT(*)::INTEGER AS reconciliation_exception_count
    FROM reconciliation_records rr
    JOIN transactions t ON t.id = rr.transaction_id
    WHERE t.merchant_id = p_merchant_id
      AND (p_currency IS NULL OR t.currency = p_currency)
      AND (p_business_date IS NULL OR (rr.created_at AT TIME ZONE 'UTC')::DATE = p_business_date)
      AND rr.status IN ('mismatched','pending_evidence')
    GROUP BY t.merchant_id, t.currency, (rr.created_at AT TIME ZONE 'UTC')::DATE
  ),
  fee_metrics AS (
    SELECT
      sb.merchant_id,
      sb.currency,
      (sbi.created_at AT TIME ZONE 'UTC')::DATE AS business_date,
      COALESCE(SUM(sbi.fee_amount), 0)::BIGINT AS fee_volume
    FROM settlement_batch_items sbi
    JOIN settlement_batches sb ON sb.id = sbi.batch_id
    WHERE sb.merchant_id = p_merchant_id
      AND (p_currency IS NULL OR sb.currency = p_currency)
      AND (p_business_date IS NULL OR (sbi.created_at AT TIME ZONE 'UTC')::DATE = p_business_date)
    GROUP BY sb.merchant_id, sb.currency, (sbi.created_at AT TIME ZONE 'UTC')::DATE
  ),
  dates AS (
    SELECT merchant_id, currency, business_date FROM transaction_metrics
    UNION SELECT merchant_id, currency, business_date FROM refund_metrics
    UNION SELECT merchant_id, currency, business_date FROM transfer_metrics
    UNION SELECT merchant_id, currency, business_date FROM payout_metrics
    UNION SELECT merchant_id, currency, business_date FROM reconciliation_metrics
    UNION SELECT merchant_id, currency, business_date FROM fee_metrics
  )
  SELECT
    d.merchant_id,
    d.currency,
    d.business_date,
    COALESCE(t.transaction_count, 0),
    COALESCE(t.successful_volume, 0),
    COALESCE(t.failed_volume, 0),
    COALESCE(t.pending_volume, 0),
    COALESCE(r.refund_count, 0),
    COALESCE(r.refund_volume, 0),
    COALESCE(x.transfer_count, 0),
    COALESCE(x.transfer_volume, 0),
    COALESCE(p.payout_count, 0),
    COALESCE(p.payout_volume, 0),
    COALESCE(f.fee_volume, 0),
    COALESCE(q.reconciliation_exception_count, 0)
  FROM dates d
  LEFT JOIN transaction_metrics t
    ON t.merchant_id = d.merchant_id AND t.currency = d.currency AND t.business_date = d.business_date
  LEFT JOIN refund_metrics r
    ON r.merchant_id = d.merchant_id AND r.currency = d.currency AND r.business_date = d.business_date
  LEFT JOIN transfer_metrics x
    ON x.merchant_id = d.merchant_id AND x.currency = d.currency AND x.business_date = d.business_date
  LEFT JOIN payout_metrics p
    ON p.merchant_id = d.merchant_id AND p.currency = d.currency AND p.business_date = d.business_date
  LEFT JOIN reconciliation_metrics q
    ON q.merchant_id = d.merchant_id AND q.currency = d.currency AND q.business_date = d.business_date
  LEFT JOIN fee_metrics f
    ON f.merchant_id = d.merchant_id AND f.currency = d.currency AND f.business_date = d.business_date;

  GET DIAGNOSTICS v_rows = ROW_COUNT;
  RETURN v_rows;
END;
$$;

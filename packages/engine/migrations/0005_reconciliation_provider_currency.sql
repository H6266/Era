ALTER TABLE reconciliation_records
  ADD COLUMN IF NOT EXISTS actual_currency TEXT;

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

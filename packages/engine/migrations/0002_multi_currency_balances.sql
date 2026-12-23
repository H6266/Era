DO $$
DECLARE
  unique_constraint RECORD;
  has_merchant_currency_unique BOOLEAN;
BEGIN
  FOR unique_constraint IN
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = 'merchant_balances'::regclass
      AND contype = 'u'
      AND conkey = ARRAY[(
        SELECT attnum
        FROM pg_attribute
        WHERE attrelid = 'merchant_balances'::regclass
          AND attname = 'merchant_id'
          AND NOT attisdropped
      )]::smallint[]
  LOOP
    EXECUTE format('ALTER TABLE merchant_balances DROP CONSTRAINT %I', unique_constraint.conname);
  END LOOP;

  SELECT EXISTS (
    SELECT 1
    FROM pg_index index_data
    WHERE index_data.indrelid = 'merchant_balances'::regclass
      AND index_data.indisunique
      AND index_data.indnkeyatts = 2
      AND index_data.indkey[0] = (
        SELECT attnum
        FROM pg_attribute
        WHERE attrelid = 'merchant_balances'::regclass
          AND attname = 'merchant_id'
          AND NOT attisdropped
      )
      AND index_data.indkey[1] = (
        SELECT attnum
        FROM pg_attribute
        WHERE attrelid = 'merchant_balances'::regclass
          AND attname = 'currency'
          AND NOT attisdropped
      )
  ) INTO has_merchant_currency_unique;

  IF NOT has_merchant_currency_unique THEN
    EXECUTE 'CREATE UNIQUE INDEX idx_merchant_balances_merchant_currency_unique ON merchant_balances (merchant_id, currency)';
  END IF;
END $$;

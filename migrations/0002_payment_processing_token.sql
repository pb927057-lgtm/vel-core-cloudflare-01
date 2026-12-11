-- VEL 0.1 - Guardado de idempotencia para transacciones D1.
-- Permite proteger las escrituras dependientes de un pago frente a webhooks concurrentes.
ALTER TABLE processed_payments ADD COLUMN processing_token TEXT;

CREATE INDEX IF NOT EXISTS idx_processed_payments_processing_token
  ON processed_payments(processing_token);

ALTER TABLE payment_webhook_events ADD COLUMN processing_token TEXT;

CREATE INDEX IF NOT EXISTS idx_payment_webhook_events_processing_token
  ON payment_webhook_events(processing_token);

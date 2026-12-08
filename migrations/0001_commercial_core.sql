-- VEL 0.1 - Esquema comercial inicial para Cloudflare D1.
-- Solo estructura. No copia datos ni cambia Firebase, Mercado Pago o producción.
-- El UID de Firebase Auth se conserva como clave de identidad.

PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS vel_subscribers (
  uid TEXT PRIMARY KEY NOT NULL,
  version INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL CHECK (status IN ('pendiente_pago','activo','en_gracia','suspendido','vencido','cancelado')),
  plan TEXT,
  fecha_alta TEXT,
  vence_el TEXT,
  modalidad_comercial TEXT CHECK (modalidad_comercial IS NULL OR modalidad_comercial IN ('manual_30d','preapproval')),
  mp_preapproval_id TEXT,
  mp_preference_id TEXT,
  mp_external_reference TEXT,
  mp_payer_id TEXT,
  ultimo_pago_id TEXT,
  ultima_tarifa_consultada REAL,
  ultima_solicitud_pago_el TEXT,
  fecha_ultimo_pago TEXT,
  fecha_proximo_pago TEXT,
  fecha_inicio_gracia TEXT,
  precio_contratado REAL,
  moneda TEXT,
  cancelado_el TEXT,
  baja_solicitada_el TEXT,
  alta_completada_el TEXT,
  ultimo_reembolso_el TEXT,
  ultimo_motivo_reversion TEXT,
  ultima_actualizacion TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE INDEX IF NOT EXISTS idx_vel_subscribers_status ON vel_subscribers(status);
CREATE INDEX IF NOT EXISTS idx_vel_subscribers_expiration ON vel_subscribers(vence_el);
CREATE INDEX IF NOT EXISTS idx_vel_subscribers_mp_preapproval ON vel_subscribers(mp_preapproval_id);

-- Solo preferencias Checkout Pro manuales. Preapproval histórico no crea estas preferencias.
CREATE TABLE IF NOT EXISTS payment_preferences (
  preference_id TEXT PRIMARY KEY NOT NULL,
  uid TEXT NOT NULL,
  amount REAL NOT NULL CHECK (amount > 0),
  currency_id TEXT NOT NULL CHECK (length(currency_id) = 3),
  is_historical_price INTEGER NOT NULL DEFAULT 0 CHECK (is_historical_price IN (0,1)),
  commercial_modality TEXT NOT NULL DEFAULT 'manual_30d' CHECK (commercial_modality = 'manual_30d'),
  status TEXT NOT NULL CHECK (status IN ('created','paid','reverted')),
  created_at TEXT NOT NULL,
  payment_id TEXT,
  updated_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_payment_preferences_uid ON payment_preferences(uid);
CREATE INDEX IF NOT EXISTS idx_payment_preferences_status ON payment_preferences(status);

-- payment_id es la clave de idempotencia del webhook Checkout Pro.
-- Una preferencia solo puede acreditar un pago, incluso si ese pago se revierte.
CREATE TABLE IF NOT EXISTS processed_payments (
  payment_id TEXT PRIMARY KEY NOT NULL,
  uid TEXT NOT NULL,
  preference_id TEXT,
  status TEXT NOT NULL CHECK (status IN ('approved','reverted')),
  reverted INTEGER NOT NULL DEFAULT 0 CHECK (reverted IN (0,1)),
  revert_reason TEXT,
  reverted_at TEXT,
  transaction_amount_refunded REAL NOT NULL DEFAULT 0,
  net_amount REAL,
  granted_days INTEGER NOT NULL DEFAULT 0 CHECK (granted_days >= 0),
  payment_method_id TEXT,
  payment_type_id TEXT,
  transaction_amount REAL NOT NULL,
  currency_id TEXT NOT NULL CHECK (length(currency_id) = 3),
  date_approved TEXT NOT NULL,
  applied_at TEXT,
  previous_vence_el TEXT,
  new_vence_el TEXT NOT NULL,
  processed_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_processed_payments_uid ON processed_payments(uid);
CREATE UNIQUE INDEX IF NOT EXISTS idx_processed_payments_preference
  ON processed_payments(preference_id)
  WHERE preference_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_processed_payments_date ON processed_payments(date_approved);

CREATE TABLE IF NOT EXISTS commercial_pricing (
  singleton_id INTEGER PRIMARY KEY CHECK (singleton_id = 1),
  amount REAL NOT NULL CHECK (amount > 0),
  currency TEXT NOT NULL CHECK (length(currency) = 3),
  periodicity TEXT NOT NULL DEFAULT 'mensual' CHECK (periodicity = 'mensual'),
  updated_at TEXT NOT NULL,
  updated_by TEXT,
  change_reason TEXT
);
CREATE TABLE IF NOT EXISTS commercial_pricing_history (
  id TEXT PRIMARY KEY NOT NULL,
  amount REAL NOT NULL CHECK (amount > 0),
  currency TEXT NOT NULL CHECK (length(currency) = 3),
  periodicity TEXT NOT NULL DEFAULT 'mensual' CHECK (periodicity = 'mensual'),
  updated_at TEXT NOT NULL,
  updated_by TEXT,
  change_reason TEXT,
  timestamp TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_commercial_pricing_history_updated_at
  ON commercial_pricing_history(updated_at DESC);

-- Firestore: suscriptores/{uid}/historial_contratos/{version}.
CREATE TABLE IF NOT EXISTS contract_acceptances (
  uid TEXT NOT NULL,
  contract_version TEXT NOT NULL,
  contract_url TEXT NOT NULL,
  accepted INTEGER NOT NULL DEFAULT 1 CHECK (accepted IN (0,1)),
  accepted_at TEXT NOT NULL,
  acceptance_method TEXT,
  PRIMARY KEY (uid, contract_version)
);

-- Incluye eventos del webhook histórico Preapproval (Firestore: webhook_events/{eventId}).
CREATE TABLE IF NOT EXISTS payment_webhook_events (
  event_id TEXT PRIMARY KEY NOT NULL,
  received_at TEXT NOT NULL,
  event_type TEXT NOT NULL,
  action TEXT,
  resource_id TEXT NOT NULL,
  processed INTEGER NOT NULL DEFAULT 0 CHECK (processed IN (0,1)),
  resolved_status TEXT,
  external_reference TEXT
);
CREATE INDEX IF NOT EXISTS idx_payment_webhook_events_resource ON payment_webhook_events(resource_id);

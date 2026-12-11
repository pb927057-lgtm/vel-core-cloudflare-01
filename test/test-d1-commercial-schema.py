#!/usr/bin/env python3
"""Validate the VEL commercial D1 migration against SQLite's D1-compatible SQL subset."""
import sqlite3
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
MIGRATIONS = [ROOT / "migrations" / "0001_commercial_core.sql", ROOT / "migrations" / "0002_payment_processing_token.sql"]


class CommercialSchemaTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.db = sqlite3.connect(":memory:")
        cls.db.execute("PRAGMA foreign_keys = ON")
        for migration in MIGRATIONS:
            cls.db.executescript(migration.read_text(encoding="utf-8"))

    @classmethod
    def tearDownClass(cls):
        cls.db.close()

    def test_expected_tables_and_indexes_exist(self):
        tables = {r[0] for r in self.db.execute(
            "SELECT name FROM sqlite_master WHERE type='table'"
        )}
        expected = {
            "vel_subscribers", "payment_preferences", "processed_payments",
            "commercial_pricing", "commercial_pricing_history",
            "contract_acceptances", "payment_webhook_events",
        }
        self.assertTrue(expected.issubset(tables))
        indexes = {r[0] for r in self.db.execute(
            "SELECT name FROM sqlite_master WHERE type='index'"
        )}
        self.assertIn("idx_vel_subscribers_mp_preapproval", indexes)
        self.assertIn("idx_processed_payments_uid", indexes)
        self.assertIn("idx_processed_payments_processing_token", indexes)
        self.assertIn("idx_payment_webhook_events_processing_token", indexes)
        payment_columns = {r[1] for r in self.db.execute("PRAGMA table_info(processed_payments)")}
        event_columns = {r[1] for r in self.db.execute("PRAGMA table_info(payment_webhook_events)")}
        self.assertIn("processing_token", payment_columns)
        self.assertIn("processing_token", event_columns)
        self.assertIn("idx_processed_payments_processing_token", indexes)
        columns = {r[1] for r in self.db.execute("PRAGMA table_info(processed_payments)")}
        self.assertIn("processing_token", columns)
        self.assertIn("idx_processed_payments_preference", indexes)
        self.assertIn("idx_commercial_pricing_history_updated_at", indexes)
        self.assertIn("idx_payment_webhook_events_resource", indexes)

    def test_manual_checkout_and_historical_preapproval_are_distinct(self):
        self.db.execute("""
          INSERT INTO vel_subscribers
          (uid,status,modalidad_comercial,mp_preapproval_id,vence_el)
          VALUES ('firebase-uid','activo','manual_30d',NULL,'2027-01-01T00:00:00Z')
        """)
        self.db.execute("""
          INSERT INTO vel_subscribers
          (uid,status,modalidad_comercial,mp_preapproval_id)
          VALUES ('legacy-uid','activo','preapproval','preapproval-123')
        """)
        version = self.db.execute(
            "SELECT version FROM vel_subscribers WHERE uid='firebase-uid'"
        ).fetchone()[0]
        self.assertEqual(version, 0)

        self.db.execute("""
          INSERT INTO payment_preferences
          (preference_id,uid,amount,currency_id,is_historical_price,
           commercial_modality,status,created_at)
          VALUES ('pref-1','firebase-uid',500,'ARS',0,'manual_30d',
                  'created','2026-12-08T00:00:00Z')
        """)
        with self.assertRaises(sqlite3.IntegrityError):
            self.db.execute("""
              INSERT INTO payment_preferences
              (preference_id,uid,amount,currency_id,is_historical_price,
               commercial_modality,status,created_at)
              VALUES ('pref-invalid','legacy-uid',500,'ARS',0,'preapproval',
                      'created','2026-12-08T00:00:00Z')
            """)

    def test_payment_id_is_idempotency_key_and_reversals_are_supported(self):
        values = (
            "mp-payment-1", "firebase-uid", "pref-1", "approved", 0,
            0, 30, "visa", "credit_card", 500, "ARS",
            "2026-12-08T00:00:00Z", "2026-12-08T00:00:01Z",
            None, "2027-01-07T00:00:00Z", "2026-12-08T00:00:01Z"
        )
        sql = """
          INSERT INTO processed_payments
          (payment_id,uid,preference_id,status,reverted,
           transaction_amount_refunded,granted_days,payment_method_id,
           payment_type_id,transaction_amount,currency_id,date_approved,
           applied_at,previous_vence_el,new_vence_el,processed_at)
          VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
        """
        self.db.execute(sql, values)
        with self.assertRaises(sqlite3.IntegrityError):
            self.db.execute(sql, values)
        self.db.execute("""
          UPDATE processed_payments
          SET status='reverted', reverted=1, revert_reason='refunded',
              reverted_at='2026-12-09T00:00:00Z', granted_days=0
          WHERE payment_id='mp-payment-1'
        """)
        row = self.db.execute(
            "SELECT status,reverted,granted_days FROM processed_payments WHERE payment_id=?",
            ("mp-payment-1",)
        ).fetchone()
        self.assertEqual(row, ("reverted", 1, 0))

        # La reversión no libera la preferencia para acreditar un segundo pago.
        second_payment = list(values)
        second_payment[0] = "mp-payment-2"
        with self.assertRaises(sqlite3.IntegrityError):
            self.db.execute(sql, tuple(second_payment))

    def test_contract_versions_and_webhook_event_ids_are_preserved(self):
        self.db.execute("""
          INSERT INTO contract_acceptances
          (uid,contract_version,contract_url,accepted,accepted_at,acceptance_method)
          VALUES ('firebase-uid','1.1','https://example.test/1.1',1,
                  '2026-01-01T00:00:00Z','web')
        """)
        self.db.execute("""
          INSERT INTO contract_acceptances
          (uid,contract_version,contract_url,accepted,accepted_at,acceptance_method)
          VALUES ('firebase-uid','1.2','https://example.test/1.2',1,
                  '2026-12-01T00:00:00Z','web')
        """)
        self.db.execute("""
          INSERT INTO payment_webhook_events
          (event_id,received_at,event_type,action,resource_id,processed,resolved_status)
          VALUES ('evt-1','2026-12-08T00:00:00Z','subscription_preapproval',
                  'updated','preapproval-123',1,'cancelled')
        """)
        self.assertEqual(self.db.execute(
            "SELECT COUNT(*) FROM contract_acceptances WHERE uid='firebase-uid'"
        ).fetchone()[0], 2)
        with self.assertRaises(sqlite3.IntegrityError):
            self.db.execute("""
              INSERT INTO payment_webhook_events
              (event_id,received_at,event_type,resource_id)
              VALUES ('evt-1','2026-12-08T00:00:01Z','subscription_preapproval',
                      'preapproval-123')
            """)

    def test_pricing_singleton_and_history(self):
        self.db.execute("""
          INSERT INTO commercial_pricing
          (singleton_id,amount,currency,periodicity,updated_at)
          VALUES (1,500,'ARS','mensual','2026-12-08T00:00:00Z')
        """)
        with self.assertRaises(sqlite3.IntegrityError):
            self.db.execute("""
              INSERT INTO commercial_pricing
              (singleton_id,amount,currency,periodicity,updated_at)
              VALUES (2,600,'ARS','mensual','2026-12-09T00:00:00Z')
            """)
        self.db.execute("""
          INSERT INTO commercial_pricing_history
          (id,amount,currency,periodicity,updated_at,timestamp)
          VALUES ('price-1',500,'ARS','mensual','2026-12-08T00:00:00Z',
                  '2026-12-08T00:00:00Z')
        """)
        self.assertEqual(self.db.execute(
            "SELECT COUNT(*) FROM commercial_pricing_history"
        ).fetchone()[0], 1)


if __name__ == "__main__":
    unittest.main(verbosity=2)

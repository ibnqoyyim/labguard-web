import unittest
from unittest.mock import patch

from psycopg.conninfo import conninfo_to_dict

import db


class PostgreSQLConfigurationTests(unittest.TestCase):
    def test_connection_string_always_enforces_verified_tls(self):
        with patch.object(
            db,
            "DATABASE_URL",
            "postgresql://test:test@localhost/labguard_test?sslmode=disable",
        ), patch.object(db, "DATABASE_SSLROOTCERT", r"C:\certs\supabase-ca.crt"):
            options = conninfo_to_dict(db._postgres_conninfo())

        self.assertEqual(options["sslmode"], "verify-full")
        self.assertEqual(options["sslrootcert"], r"C:\certs\supabase-ca.crt")
        self.assertEqual(options["connect_timeout"], "10")

    def test_postgres_backend_requires_connection_url(self):
        with patch.object(db, "DATABASE_URL", ""):
            with self.assertRaises(db.DatabaseUnavailableError):
                db._postgres_conninfo()


if __name__ == "__main__":
    unittest.main()

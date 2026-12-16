"""Reset the Sales Tracker tables to the migrated, seeded state before each test run.

It clears only the sales_* tables and re-applies the real migration files, so the tests
always start from the same known state (the User accounts are left as they are)."""
import os
import psycopg

MIG = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", "migrations"))
FILES = [
    "20261216_sales_tracker.sql",
    "20261216_sales_tracker_v2.sql",
    "20261216_sales_tracker_seed.sql",
    "20261216_sales_tracker_assign_roles.sql",
]
TABLES = ("sales_offer, sales_offer_line, sales_meeting, sales_draft, sales_day, sales_template, "
          "sales_pref, sales_customer_product, sales_customer, sales_roles, sales_product, sales_settings")


def reset(database_url):
    url = database_url.replace("postgresql+psycopg://", "postgresql://", 1)
    with psycopg.connect(url, autocommit=True) as conn:
        # The tracker migration only creates tables if missing, so it is safe on a blank test database.
        for name in FILES[:2]:   # schema (create-if-missing), then clear the data
            with open(os.path.join(MIG, name), encoding="utf-8") as fh:
                conn.execute(fh.read())
        conn.execute(f"TRUNCATE {TABLES} CASCADE")
        for name in FILES[:1]:   # restores the default sales_settings row that the truncate removed
            with open(os.path.join(MIG, name), encoding="utf-8") as fh:
                conn.execute(fh.read())
        for name in FILES[2:]:
            with open(os.path.join(MIG, name), encoding="utf-8") as fh:
                conn.execute(fh.read())

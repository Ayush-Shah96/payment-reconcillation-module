#!/usr/bin/env bash
# Runs the Sales Tracker backend tests against a dedicated PostgreSQL test database.
# Usage: SALES_TEST_DATABASE_URL=postgresql+psycopg://USER:PASS@HOST:5432/DB ./run_tests.sh
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
: "${SALES_TEST_DATABASE_URL:?Set SALES_TEST_DATABASE_URL to a dedicated test database}"
cd "$HERE/../.."
python3 tests/sales/test_sales_rules.py | tail -3
python3 tests/sales/test_sales_api.py | tail -3

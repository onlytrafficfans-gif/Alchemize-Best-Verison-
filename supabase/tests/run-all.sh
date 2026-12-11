#!/usr/bin/env bash
# Runs every backend test against a throwaway Postgres. Usage: ADMIN_URL=postgres://user:pass@host:port/postgres bash tests/run-all.sh
# Each suite gets a fresh database so results never depend on leftovers from another suite.
set -euo pipefail
cd "$(dirname "$0")/.."
ADMIN_URL=${ADMIN_URL:?set ADMIN_URL to a superuser connection string for the maintenance database}
BASE=${ADMIN_URL%/*}
fresh() {
  psql "$ADMIN_URL" -qc "drop database if exists t" -c "create database t"
  for f in test_stub.sql migrations/*.sql "$@"; do psql "$BASE/t" -v ON_ERROR_STOP=1 -q -f "$f" >/dev/null; done
}
echo "== SQL credit ledger tests"; fresh tests/credit_system.test.sql
echo "== concurrency tests"; fresh; PSQL="psql $BASE/t" bash tests/concurrency.sh
echo "== edge function tests"; fresh; PGURL="$BASE/t" npm run test:functions
echo "ALL BACKEND TESTS PASSED"

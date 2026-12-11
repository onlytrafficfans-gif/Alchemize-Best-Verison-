#!/usr/bin/env bash
# Fires truly parallel psql sessions at begin_ai_scan. Usage: PSQL="psql <conn args>" bash concurrency.sh
set -euo pipefail
PSQL=${PSQL:-"psql"}
$PSQL -qAt <<'SQL' >/dev/null
delete from auth.users where email like 'conc%';
update public.ai_budget_settings set daily_budget_usd=100, monthly_budget_usd=1000, burst_limit_10min=1000, per_user_hourly_limit=1000, per_user_daily_limit=1000, per_user_concurrent=1000, max_concurrent=1000, scanner_enabled=true;
insert into auth.users (email) values ('conc1@test'), ('conc2@test');
update public.credit_grants set amount=1, remaining=1 where user_id=(select id from auth.users where email='conc1@test') and kind='free_trial';
SQL
U1=$($PSQL -qAt -c "select id from auth.users where email='conc1@test'")
U2=$($PSQL -qAt -c "select id from auth.users where email='conc2@test'")
tmp=$(mktemp -d)
# 25 parallel requests, distinct keys, user has exactly 1 credit
for i in $(seq 1 25); do ( $PSQL -qAt -c "select public.begin_ai_scan('$U1','conc-distinct-$i-xxxx','food_photo')->>'status'" > $tmp/a$i ) & done; wait
OK=$(cat $tmp/a* | grep -c '^ok$' || true)
echo "distinct keys, 1 credit: ok=$OK (expected 1)"; [ "$OK" = 1 ] || { echo FAIL; exit 1; }
BAL=$($PSQL -qAt -c "select (public._wallet_json('$U1')->>'available')::int")
[ "$BAL" = 0 ] || { echo "FAIL balance $BAL"; exit 1; }
# same idempotency key, 20 parallel, user has 5 credits
for i in $(seq 1 20); do ( $PSQL -qAt -c "select public.begin_ai_scan('$U2','conc-same-key-0001','food_photo')->>'status'" > $tmp/b$i ) & done; wait
OK=$(cat $tmp/b* | grep -c '^ok$' || true); INP=$(cat $tmp/b* | grep -c '^in_progress$' || true)
echo "same key x20: ok=$OK in_progress=$INP (expected 1 / 19)"; [ "$OK" = 1 ] && [ "$INP" = 19 ] || { echo FAIL; exit 1; }
BAL=$($PSQL -qAt -c "select (public._wallet_json('$U2')->>'available')::int")
[ "$BAL" = 4 ] || { echo "FAIL balance $BAL"; exit 1; }
# 40 parallel complete/fail attempts on one request: exactly one settles
RID=$($PSQL -qAt -c "select (public.begin_ai_scan('$U2','conc-settle-key-01','food_photo')->>'request_id')")
for i in $(seq 1 20); do ( $PSQL -qAt -c "select public.complete_ai_scan('$RID','{}','m',1,1,0.001,false,1)->>'status'" > $tmp/c$i ) & ( $PSQL -qAt -c "select public.fail_ai_scan('$RID','x')->>'status'" > $tmp/d$i ) & done; wait
SET=$(cat $tmp/c* $tmp/d* | grep -c '^ok$' || true)
echo "40 racing settle calls: settled=$SET (expected 1)"; [ "$SET" = 1 ] || { echo FAIL; exit 1; }
SUM=$($PSQL -qAt -c "select (public._wallet_json('$U2')->>'available')::int + (public._wallet_json('$U2')->>'total_consumed')::int + (public._wallet_json('$U2')->>'reserved_credits')::int")
[ "$SUM" = 5 ] || { echo "FAIL conservation: $SUM"; exit 1; }
echo "credit conservation holds (available + consumed + reserved = 5)"; echo "CONCURRENCY OK"

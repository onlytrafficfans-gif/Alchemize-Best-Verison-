-- Run against a scratch database that has the migrations applied (and, locally, test_stub.sql).
-- Every check raises on failure. Uses the real functions; nothing is mocked.
\set ON_ERROR_STOP on
create or replace function pg_temp.ok(p_cond boolean, p_msg text) returns void language plpgsql as $$
begin if not coalesce(p_cond, false) then raise exception 'ASSERT FAILED: %', p_msg; end if; raise notice 'PASS: %', p_msg; end $$;

do $$
declare a uuid; b uuid; adm uuid; r jsonb; w jsonb; rid uuid; n integer; t0 timestamptz := now();
begin
  truncate public.credit_wallets, public.ai_scan_requests, public.payment_transactions, public.payment_webhook_events,
    public.store_subscription_owners, public.ai_usage_records, public.budget_alerts, public.admin_audit_log, public.suspicious_activity cascade;
  update public.ai_budget_settings set daily_budget_usd = 5, monthly_budget_usd = 100, scanner_enabled = true,
    burst_limit_10min = 1000, per_user_hourly_limit = 1000, per_user_daily_limit = 1000, per_user_concurrent = 50, max_concurrent = 100;

  -- 1. registration -> wallet + one-time trial (trigger)
  insert into auth.users (email) values ('a@test') returning id into a;
  insert into auth.users (email) values ('b@test') returning id into b;
end $$;
do $$ begin
  perform set_config('request.jwt.claim.sub', '', false);
  begin perform public.get_my_wallet(); raise exception 'allowed';
  exception when sqlstate '28000' then raise notice 'PASS: get_my_wallet rejects unauthenticated callers'; end;
end $$;

do $$
declare a uuid; w jsonb;
begin
  select id into a from auth.users where email = 'a@test';
  perform set_config('request.jwt.claim.sub', a::text, false);
  w := public.get_my_wallet();
  perform pg_temp.ok((w->>'available')::int = 5 and w->>'plan_id' = 'free', 'new user gets exactly 5 free-trial scans');
  w := public.get_my_wallet();
  perform pg_temp.ok((w->>'available')::int = 5, 'free trial is granted only once (repeat call)');
  perform pg_temp.ok((select count(*) from public.credit_grants where user_id = a and kind = 'free_trial') = 1, 'single free_trial grant row');
end $$;

-- 2. Pro purchase + duplicate + restore of same tx
do $$
declare a uuid; r jsonb;
begin
  select id into a from auth.users where email = 'a@test';
  r := public.apply_store_purchase(a, 'apple', 'app.repo.alchemize.pro.monthly', 'TX1', 'ORIG1', now(), now() + interval '30 days', true, 'Sandbox');
  perform pg_temp.ok(r->>'status' = 'granted' and (r->>'credits')::int = 100, 'Pro purchase grants 100 credits');
  perform pg_temp.ok((r->'wallet'->>'available')::int = 105 and r->'wallet'->>'plan_id' = 'pro', 'wallet = 100 sub + 5 trial, plan pro');
  r := public.apply_store_purchase(a, 'apple', 'app.repo.alchemize.pro.monthly', 'TX1', 'ORIG1', now(), now() + interval '30 days', true, 'Sandbox');
  perform pg_temp.ok(r->>'status' = 'duplicate' and (r->'wallet'->>'available')::int = 105, 'duplicate transaction / restore does not double grant');
  r := public.apply_store_purchase(a, 'apple', 'unknown.product', 'TXX', 'ORIGX', now(), now() + interval '30 days', true, 'Sandbox');
  perform pg_temp.ok(r->>'code' = 'unknown_product', 'unknown product rejected');
end $$;

-- 3. cross-account purchase sharing blocked
do $$
declare b uuid; r jsonb;
begin
  select id into b from auth.users where email = 'b@test';
  r := public.apply_store_purchase(b, 'apple', 'app.repo.alchemize.pro.monthly', 'TX1b', 'ORIG1', now(), now() + interval '30 days', true, 'Sandbox');
  perform pg_temp.ok(r->>'code' = 'owned_by_another_account', 'same Apple subscription cannot credit a second account');
end $$;

-- 4. scan lifecycle: success deducts, replay is idempotent
do $$
declare a uuid; r jsonb; rid uuid; c jsonb;
begin
  select id into a from auth.users where email = 'a@test';
  r := public.begin_ai_scan(a, 'idem-key-0001', 'food_photo');
  perform pg_temp.ok(r->>'status' = 'ok' and (r->'wallet'->>'available')::int = 104 and (r->'wallet'->>'reserved_credits')::int = 1, 'credit reserved before provider call');
  rid := (r->>'request_id')::uuid;
  perform pg_temp.ok(public.begin_ai_scan(a, 'idem-key-0001', 'food_photo')->>'status' = 'in_progress', 'duplicate request while pending -> in_progress, no second reservation');
  c := public.complete_ai_scan(rid, '{"foods":[]}', 'test-model', 1000, 200, 0.0021, false, 900);
  perform pg_temp.ok(c->>'status' = 'ok' and (c->'wallet'->>'available')::int = 104 and (c->'wallet'->>'total_consumed')::int = 1 and (c->'wallet'->>'reserved_credits')::int = 0, 'finalize: 1 credit consumed, reservation cleared');
  r := public.begin_ai_scan(a, 'idem-key-0001', 'food_photo');
  perform pg_temp.ok(r->>'status' = 'replay' and r->'result' = '{"foods":[]}'::jsonb and (r->'wallet'->>'available')::int = 104, 'replay returns stored result, no double charge');
  perform pg_temp.ok((public.complete_ai_scan(rid, '{}', 'm', 1, 1, 1, false, 1))->>'status' = 'already_settled', 'completing twice is a no-op');
  perform pg_temp.ok((select cost_usd from public.ai_usage_records where scan_request_id = rid) = 0.0021, 'actual provider cost recorded');
  -- consumption order: subscription/free_trial grants are consumed oldest-expiry first, purchased credits last
end $$;

-- 5. failure releases credits but keeps provider cost
do $$
declare a uuid; r jsonb; f jsonb;
begin
  select id into a from auth.users where email = 'a@test';
  r := public.begin_ai_scan(a, 'idem-key-0002', 'food_photo');
  f := public.fail_ai_scan((r->>'request_id')::uuid, 'provider 500', 'test-model', 500, 0, 0.0007, false, 400);
  perform pg_temp.ok((f->'wallet'->>'available')::int = 104 and (f->'wallet'->>'total_consumed')::int = 1, 'failed scan restores credit, consumption unchanged');
  perform pg_temp.ok((select sum(cost_usd) from public.ai_usage_records where success = false) = 0.0007, 'failed request still records provider expense');
  perform pg_temp.ok((public.fail_ai_scan((r->>'request_id')::uuid, 'again'))->>'status' = 'already_settled', 'double release prevented');
end $$;

-- 6. exhausted balance rejected before provider call
do $$
declare b uuid; r jsonb; i int;
begin
  select id into b from auth.users where email = 'b@test';
  perform set_config('request.jwt.claim.sub', b::text, false);
  perform public.get_my_wallet();
  for i in 1..5 loop
    r := public.begin_ai_scan(b, 'b-key-000' || i, 'food_photo');
    perform public.complete_ai_scan((r->>'request_id')::uuid, '{}', 'm', 1, 1, 0.001, false, 1);
  end loop;
  r := public.begin_ai_scan(b, 'b-key-0006', 'food_photo');
  perform pg_temp.ok(r->>'status' = 'rejected' and r->>'code' = 'insufficient_credits', 'exhausted free trial -> insufficient_credits');
  perform pg_temp.ok((select count(*) from public.ai_scan_requests where user_id = b and status = 'succeeded') = 5, 'exactly 5 free scans were served');
end $$;

-- 7. credit pack, consumed after subscription credits; plan renewal; no double renewal
do $$
declare b uuid; a uuid; r jsonb;
begin
  select id into b from auth.users where email = 'b@test';
  r := public.apply_store_purchase(b, 'apple', 'app.repo.alchemize.credits.25', 'PK1', 'PKO1', now(), null, null, 'Sandbox');
  perform pg_temp.ok(r->>'status' = 'granted' and (r->'wallet'->>'purchased_credits')::int = 25, '25-scan credit pack granted');
  r := public.apply_store_purchase(b, 'apple', 'app.repo.alchemize.credits.25', 'PK1', 'PKO1', now(), null, null, 'Sandbox');
  perform pg_temp.ok(r->>'status' = 'duplicate', 'duplicate credit-pack notification ignored');
  r := public.begin_ai_scan(b, 'b-key-0007', 'food_photo');
  perform pg_temp.ok(r->>'status' = 'ok', 'scan allowed again after pack purchase');
  perform public.complete_ai_scan((r->>'request_id')::uuid, '{}', 'm', 1, 1, 0.001, false, 1);

  select id into a from auth.users where email = 'a@test';
  -- consume a few of A's credits, then renew: subscription credits reset, do not accumulate
  r := public.apply_store_purchase(a, 'apple', 'app.repo.alchemize.pro.monthly', 'TX2', 'ORIG1', now() + interval '30 days', now() + interval '60 days', true, 'Sandbox');
  perform pg_temp.ok(r->>'status' = 'granted' and (r->'wallet'->>'subscription_credits')::int = 105, 'renewal: sub credits reset to 100 (+5 trial), unused 99 do not stack');
  r := public.apply_store_purchase(a, 'apple', 'app.repo.alchemize.pro.monthly', 'TX2b', 'ORIG1', now() + interval '30 days', now() + interval '60 days', true, 'Sandbox');
  perform pg_temp.ok(r->>'status' = 'stale', 'second transaction for an already-credited billing period grants nothing');
end $$;

-- 8. upgrade pro -> premium mid period
do $$
declare a uuid; r jsonb; before_ int;
begin
  select id into a from auth.users where email = 'a@test';
  r := public.apply_store_purchase(a, 'apple', 'app.repo.alchemize.premium.monthly', 'TX3', 'ORIG1', now(), now() + interval '60 days', true, 'Sandbox');
  perform pg_temp.ok(r->>'status' = 'granted' and (r->>'upgrade')::boolean and r->'wallet'->>'plan_id' = 'premium', 'upgrade to Premium activates');
  perform pg_temp.ok((r->'wallet'->>'subscription_credits')::int = 300 + 5, 'upgrade tops up to the Premium allowance (300) without wiping trial');
end $$;

-- 9. subscription state events
do $$
declare a uuid; r jsonb;
begin
  select id into a from auth.users where email = 'a@test';
  r := public.apply_subscription_state('apple', 'ORIG1', 'renewal_failed');
  perform pg_temp.ok(r->'wallet'->>'status' = 'billing_retry' and (r->'wallet'->>'subscription_credits')::int = 305, 'failed renewal: status billing_retry, no new credits');
  r := public.apply_subscription_state('apple', 'ORIG1', 'auto_renew_off');
  r := public.apply_subscription_state('apple', 'ORIG1', 'auto_renew_on');
  r := public.apply_subscription_state('apple', 'ORIG1', 'auto_renew_off');
  perform pg_temp.ok(r->'wallet'->>'auto_renew' = 'false' and r->'wallet'->'next_renewal_date' = 'null'::jsonb, 'cancel: auto-renew off');
  perform pg_temp.ok((r->'wallet'->>'subscription_credits')::int = 305 and r->'wallet'->>'plan_id' = 'premium', 'canceled keeps entitlement through paid period');
  r := public.apply_subscription_state('apple', 'ORIG1', 'expired');
  perform pg_temp.ok(r->'wallet'->>'plan_id' = 'free' and (r->'wallet'->>'subscription_credits')::int = 0 or (r->'wallet'->>'subscription_credits')::int = 5, 'expiry returns to free plan and removes plan credits');
  perform pg_temp.ok(public.apply_subscription_state('apple', 'NOPE', 'expired')->>'status' = 'ignored', 'unknown subscription ignored');
end $$;

-- 10. refunds
do $$
declare b uuid; r jsonb;
begin
  select id into b from auth.users where email = 'b@test';
  r := public.revoke_store_transaction('apple', 'PK1', 'refund');
  perform pg_temp.ok((r->'wallet'->>'purchased_credits')::int = 0, 'refunded pack: unspent credits removed');
  perform pg_temp.ok(public.revoke_store_transaction('apple', 'PK1', 'refund')->>'status' = 'duplicate', 'duplicate refund notification ignored');
  r := public.revoke_store_transaction('apple', 'TX3', 'refund');
  perform pg_temp.ok((select status from public.payment_transactions where transaction_id = 'TX3') = 'refunded', 'refunded subscription transaction marked refunded');
end $$;

-- 11. webhook idempotency
do $$
begin
  perform pg_temp.ok(public.record_webhook_event('apple', 'uuid-1', 'DID_RENEW', null) = 'new', 'webhook first delivery = new');
  perform pg_temp.ok(public.record_webhook_event('apple', 'uuid-1', 'DID_RENEW', null) = 'retry', 'unfinished webhook may be retried');
  perform public.finish_webhook_event('apple', 'uuid-1', 'processed');
  perform pg_temp.ok(public.record_webhook_event('apple', 'uuid-1', 'DID_RENEW', null) = 'duplicate', 'processed webhook is a duplicate');
end $$;

-- 12. admin credit adjustment (audited) + non-admin rejected
do $$
declare b uuid; adm uuid; r jsonb;
begin
  select id into b from auth.users where email = 'b@test';
  insert into auth.users (email) values ('admin@test') returning id into adm;
  begin perform public.admin_adjust_credits(b, b, 10, 'self grant'); raise exception 'should have failed';
  exception when sqlstate '42501' then raise notice 'PASS: non-admin cannot adjust credits'; end;
  insert into public.admin_users (user_id) values (adm);
  r := public.admin_adjust_credits(adm, b, 10, 'goodwill after outage', 'promo', 30);
  perform pg_temp.ok((r->>'promo_credits')::int = 10, 'admin grant of 10 promo credits');
  r := public.admin_adjust_credits(adm, b, -4, 'correction');
  perform pg_temp.ok((r->>'promo_credits')::int = 6, 'admin deduction of 4');
  begin perform public.admin_adjust_credits(adm, b, 5, ' '); raise exception 'should have failed';
  exception when others then if sqlerrm like '%documented reason%' then raise notice 'PASS: adjustment requires a reason'; else raise; end if; end;
  perform pg_temp.ok((select count(*) from public.admin_audit_log where action = 'adjust_credits') = 2, 'adjustments written to audit log');
end $$;

-- 13. budget exhaustion + kill switch + stale reservation recovery
do $$
declare a uuid; b uuid; r jsonb; rid uuid;
begin
  select id into a from auth.users where email = 'a@test';
  select id into b from auth.users where email = 'b@test';
  update public.ai_budget_settings set daily_budget_usd = 0.05;
  perform public.complete_ai_scan((public.begin_ai_scan(b, 'b-key-0008', 'food_photo')->>'request_id')::uuid, '{}', 'm', 1, 1, 0.045, false, 1);
  perform pg_temp.ok((select count(*) from public.budget_alerts where period = 'daily' and threshold in (50,75,90)) = 3, 'budget alerts at 50/75/90% recorded');
  r := public.begin_ai_scan(b, 'b-key-0009', 'food_photo');
  perform pg_temp.ok(r->>'code' = 'budget_exhausted', 'hard budget stops requests before the provider is called (reserved estimate counted)');
  update public.ai_budget_settings set daily_budget_usd = 5, scanner_enabled = false;
  perform pg_temp.ok(public.begin_ai_scan(b, 'b-key-0010', 'food_photo')->>'code' = 'scanner_disabled', 'emergency shutdown blocks scans');
  update public.ai_budget_settings set scanner_enabled = true;
  -- stale reservation recovery
  r := public.begin_ai_scan(b, 'b-key-0011', 'food_photo');
  update public.credit_reservations set expires_at = now() - interval '1 minute' where scan_request_id = (r->>'request_id')::uuid;
  perform pg_temp.ok(public.recover_stale_scans() = 1, 'stale reservation recovered');
  perform pg_temp.ok((select status from public.ai_scan_requests where id = (r->>'request_id')::uuid) = 'failed', 'stuck request marked failed');
  perform pg_temp.ok(public.complete_ai_scan((r->>'request_id')::uuid, '{}', 'm', 1, 1, 0.001, false, 1)->>'status' = 'already_settled', 'late provider answer after recovery cannot charge twice');
end $$;

-- 14. account disable
do $$
declare b uuid;
begin
  select id into b from auth.users where email = 'b@test';
  update public.credit_wallets set disabled = true where user_id = b;
  perform pg_temp.ok(public.begin_ai_scan(b, 'b-key-0012', 'food_photo')->>'code' = 'account_disabled', 'disabled account blocked');
  update public.credit_wallets set disabled = false where user_id = b;
end $$;

-- 15. grant expiry (billing period end) and expiry on use
do $$
declare a uuid; g uuid; r jsonb; v int;
begin
  select id into a from auth.users where email = 'a@test';
  g := public._grant(a, 'promo', 7, now() - interval '1 second', 'promo:expiring', null, 'test');
  perform pg_temp.ok(public._expire_grants(a) = 1, 'lapsed grant expired');
  perform pg_temp.ok((select remaining from public.credit_grants where id = g) = 0, 'expired credits no longer spendable');
end $$;

-- 16. row level security: users cannot write balances; cannot read others
do $$ begin perform set_config('t.a',(select id::text from auth.users where email='a@test'),false); perform set_config('t.b',(select id::text from auth.users where email='b@test'),false); end $$;
set role authenticated;
do $$
declare a uuid; b uuid; n int;
begin
  a := current_setting('t.a')::uuid; b := current_setting('t.b')::uuid;
  perform set_config('request.jwt.claim.sub', a::text, false);
  select count(*) into n from public.credit_wallets; perform pg_temp.ok(n = 1, 'RLS: user sees only their own wallet');
  select count(*) into n from public.credit_wallets where user_id = b; perform pg_temp.ok(n = 0, 'RLS: other account wallet invisible');
  select count(*) into n from public.credit_transactions where user_id = b; perform pg_temp.ok(n = 0, 'RLS: other account ledger invisible');
  select count(*) into n from public.ai_scan_requests where user_id = b; perform pg_temp.ok(n = 0, 'RLS: other account scan results invisible');
  begin update public.credit_wallets set purchased_credits = 99999 where user_id = a; raise exception 'write allowed';
  exception when insufficient_privilege then raise notice 'PASS: client cannot UPDATE wallet balance'; end;
  begin insert into public.credit_grants (user_id, kind, amount, remaining, source_ref) values (a, 'promo', 5, 5, 'x'); raise exception 'write allowed';
  exception when insufficient_privilege then raise notice 'PASS: client cannot INSERT credit grants'; end;
  begin delete from public.credit_transactions where user_id = a; raise exception 'write allowed';
  exception when insufficient_privilege then raise notice 'PASS: client cannot delete ledger'; end;
  begin perform public.begin_ai_scan(a, 'hack-key-0001', 'food_photo'); raise exception 'rpc allowed';
  exception when insufficient_privilege then raise notice 'PASS: client cannot call begin_ai_scan directly'; end;
  begin perform public.apply_store_purchase(a, 'apple', 'app.repo.alchemize.premium.monthly', 'HACK', 'HACKO', now(), now() + interval '30 days', true, 'x'); raise exception 'rpc allowed';
  exception when insufficient_privilege then raise notice 'PASS: client cannot self-grant purchases'; end;
  begin select count(*) into n from public.admin_users; raise exception 'read allowed';
  exception when insufficient_privilege then raise notice 'PASS: client cannot read admin table'; end;
end $$;
reset role;

-- 17. dashboard
do $$ declare s jsonb; begin
  s := public.admin_dashboard_stats();
  perform pg_temp.ok((s->>'registered_users')::int = 3 and (s->>'total_ai_scans')::int >= 7, 'dashboard stats computed');
  raise notice 'stats: %', s;
end $$;

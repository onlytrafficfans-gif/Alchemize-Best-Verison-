-- Alchemize AI credit system, part 2: atomic credit / payment functions.
-- Every function is SECURITY DEFINER with a pinned search_path and is executable by service_role only,
-- except get_my_wallet() which derives the user from auth.uid().

-- ================================================================ internal helpers
create or replace function public._refresh_wallet(p_user uuid) returns void
language sql security definer set search_path = public, pg_temp as $$
  update public.credit_wallets w set
    subscription_credits = coalesce((select sum(remaining) from public.credit_grants g
        where g.user_id = p_user and g.kind in ('free_trial','subscription') and not g.revoked
          and (g.expires_at is null or g.expires_at > now())), 0),
    promo_credits = coalesce((select sum(remaining) from public.credit_grants g
        where g.user_id = p_user and g.kind in ('promo','adjustment','restore') and not g.revoked
          and (g.expires_at is null or g.expires_at > now())), 0),
    purchased_credits = coalesce((select sum(remaining) from public.credit_grants g
        where g.user_id = p_user and g.kind = 'purchase' and not g.revoked
          and (g.expires_at is null or g.expires_at > now())), 0),
    reserved_credits = coalesce((select sum(amount) from public.credit_reservations r
        where r.user_id = p_user and r.status = 'reserved'), 0),
    next_renewal_date = case when w.auto_renew and w.current_period_end > now() then w.current_period_end end,
    updated_at = now()
  where w.user_id = p_user;
$$;

create or replace function public._ensure_wallet(p_user uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_trial integer; v_gid uuid;
begin
  insert into public.credit_wallets (user_id) values (p_user) on conflict (user_id) do nothing;
  select one_time_credits into v_trial from public.subscription_plans where id = 'free';
  if coalesce(v_trial, 0) > 0 then
    insert into public.credit_grants (user_id, kind, amount, remaining, source_ref, plan_id)
    values (p_user, 'free_trial', v_trial, v_trial, 'free_trial:' || p_user, 'free')
    on conflict (source_ref) do nothing returning id into v_gid;
    if v_gid is not null then
      insert into public.credit_transactions (user_id, type, amount, grant_id, reason)
      values (p_user, 'grant', v_trial, v_gid, 'free trial (one time)');
      perform public._refresh_wallet(p_user);
    end if;
  end if;
end $$;

create or replace function public._grant(p_user uuid, p_kind text, p_amount integer, p_expires timestamptz,
  p_source text, p_plan text, p_reason text) returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_id uuid;
begin
  if p_amount <= 0 then return null; end if;
  insert into public.credit_grants (user_id, kind, amount, remaining, expires_at, source_ref, plan_id)
  values (p_user, p_kind, p_amount, p_amount, p_expires, p_source, p_plan)
  on conflict (source_ref) do nothing returning id into v_id;
  if v_id is not null then
    insert into public.credit_transactions (user_id, type, amount, grant_id, reason)
    values (p_user, 'grant', p_amount, v_id, p_reason);
  end if;
  return v_id;
end $$;

-- Expires lapsed grants (one user, or everyone when null). Returns number of grants expired.
create or replace function public._expire_grants(p_user uuid default null) returns integer
language plpgsql security definer set search_path = public, pg_temp as $$
declare r record; n integer := 0;
begin
  for r in select id, user_id, remaining from public.credit_grants
           where remaining > 0 and not revoked and expires_at is not null and expires_at <= now()
             and (p_user is null or user_id = p_user)
           for update skip locked
  loop
    update public.credit_grants set remaining = 0 where id = r.id;
    insert into public.credit_transactions (user_id, type, amount, grant_id, reason)
    values (r.user_id, 'expire', -r.remaining, r.id, 'credits expired');
    perform public._refresh_wallet(r.user_id);
    n := n + 1;
  end loop;
  return n;
end $$;

create or replace function public._available_credits(p_user uuid) returns integer
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(sum(remaining), 0)::integer from public.credit_grants
  where user_id = p_user and not revoked and (expires_at is null or expires_at > now());
$$;

create or replace function public._wallet_json(p_user uuid) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object(
    'plan_id', w.plan_id, 'plan_name', p.name, 'status', w.subscription_status,
    'monthly_allowance', p.monthly_credits,
    'subscription_credits', w.subscription_credits, 'promo_credits', w.promo_credits,
    'purchased_credits', w.purchased_credits, 'reserved_credits', w.reserved_credits,
    'available', w.subscription_credits + w.promo_credits + w.purchased_credits,
    'total_consumed', w.total_consumed, 'auto_renew', w.auto_renew,
    'current_period_start', w.current_period_start, 'current_period_end', w.current_period_end,
    'next_renewal_date', w.next_renewal_date, 'disabled', w.disabled)
  from public.credit_wallets w join public.subscription_plans p on p.id = w.plan_id
  where w.user_id = p_user;
$$;

create or replace function public._ai_spend(p_since timestamptz) returns numeric
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(sum(cost_usd), 0) from public.ai_usage_records where created_at >= p_since;
$$;

create or replace function public._check_budget_alerts() returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare s public.ai_budget_settings; d_start timestamptz; m_start timestamptz; d numeric; m numeric; t integer;
begin
  select * into s from public.ai_budget_settings where id = 1;
  d_start := date_trunc('day', now() at time zone 'utc') at time zone 'utc';
  m_start := date_trunc('month', now() at time zone 'utc') at time zone 'utc';
  d := public._ai_spend(d_start); m := public._ai_spend(m_start);
  foreach t in array array[50,75,90,100] loop
    if s.daily_budget_usd > 0 and d >= s.daily_budget_usd * t / 100 then
      insert into public.budget_alerts (period, period_key, threshold, spent_usd, budget_usd)
      values ('daily', to_char(d_start at time zone 'utc','YYYY-MM-DD'), t, d, s.daily_budget_usd) on conflict do nothing;
    end if;
    if s.monthly_budget_usd > 0 and m >= s.monthly_budget_usd * t / 100 then
      insert into public.budget_alerts (period, period_key, threshold, spent_usd, budget_usd)
      values ('monthly', to_char(m_start at time zone 'utc','YYYY-MM'), t, m, s.monthly_budget_usd) on conflict do nothing;
    end if;
  end loop;
end $$;

-- ================================================================ client-facing
create or replace function public.get_my_wallet() returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_uid uuid := auth.uid();
begin
  if v_uid is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  perform pg_advisory_xact_lock(hashtextextended(v_uid::text, 0));
  perform public._ensure_wallet(v_uid);
  perform public._expire_grants(v_uid);
  perform public._refresh_wallet(v_uid);
  return public._wallet_json(v_uid);
end $$;

-- ================================================================ AI scan workflow
create or replace function public._reject(p_user uuid, p_feature text, p_code text, p_msg text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  insert into public.ai_scan_requests (user_id, idempotency_key, feature, status, reject_code, error)
  values (p_user, 'rej:' || gen_random_uuid(), coalesce(p_feature, 'unknown'), 'rejected', p_code, p_msg);
  return jsonb_build_object('status', 'rejected', 'code', p_code, 'message', p_msg, 'wallet', public._wallet_json(p_user));
end $$;

create or replace function public.begin_ai_scan(p_user uuid, p_idem text, p_feature text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  s public.ai_budget_settings; f public.ai_feature_costs; pl public.subscription_plans; w public.credit_wallets;
  ex public.ai_scan_requests; v_req uuid; v_res uuid; v_need integer; v_left integer; v_take integer;
  g record; v_alloc jsonb := '[]'::jsonb; d_start timestamptz; m_start timestamptz;
  v_pending_est numeric; v_cnt integer;
begin
  if p_idem is null or length(p_idem) < 8 or length(p_idem) > 128 then
    return jsonb_build_object('status','rejected','code','bad_request','message','A valid idempotency key is required.');
  end if;
  perform pg_advisory_xact_lock(hashtextextended(p_user::text, 0));

  select * into ex from public.ai_scan_requests where user_id = p_user and idempotency_key = p_idem;
  if found then
    return jsonb_build_object('status', case when ex.status = 'pending' then 'in_progress' else 'replay' end,
      'request_id', ex.id, 'request_status', ex.status, 'result', ex.result, 'code', ex.reject_code,
      'wallet', public._wallet_json(p_user));
  end if;

  perform public._ensure_wallet(p_user);
  perform public._expire_grants(p_user);
  select * into w from public.credit_wallets where user_id = p_user;
  if w.disabled then
    return public._reject(p_user, p_feature, 'account_disabled', 'This account cannot use AI features.');
  end if;

  select * into f from public.ai_feature_costs where feature = p_feature;
  if not found or not f.is_enabled then
    return public._reject(p_user, p_feature, 'feature_unavailable', 'This AI feature is not available.');
  end if;
  select * into pl from public.subscription_plans where id = w.plan_id;

  -- serialise budget accounting
  select * into s from public.ai_budget_settings where id = 1 for update;
  if not s.scanner_enabled then
    return public._reject(p_user, p_feature, 'scanner_disabled', coalesce(s.scanner_disabled_reason, 'AI scanner is temporarily unavailable.'));
  end if;

  -- per-user limits (rejected requests do not count)
  select count(*) into v_cnt from public.ai_scan_requests where user_id = p_user and status = 'pending';
  if v_cnt >= s.per_user_concurrent then
    return public._reject(p_user, p_feature, 'too_many_in_flight', 'Please wait for your current scan to finish.');
  end if;
  select count(*) into v_cnt from public.ai_scan_requests
    where user_id = p_user and created_at > now() - interval '10 minutes';   -- includes rejected: abuse signal
  if v_cnt >= s.burst_limit_10min then
    if not exists (select 1 from public.suspicious_activity where user_id = p_user and kind = 'burst' and created_at > now() - interval '1 hour') then
      insert into public.suspicious_activity (user_id, kind, details) values (p_user, 'burst', jsonb_build_object('requests_10min', v_cnt));
    end if;
    return public._reject(p_user, p_feature, 'rate_limited', 'Too many requests. Please wait a few minutes.');
  end if;
  select count(*) into v_cnt from public.ai_scan_requests
    where user_id = p_user and status in ('pending','succeeded') and created_at > now() - interval '1 hour';
  if v_cnt >= s.per_user_hourly_limit then
    return public._reject(p_user, p_feature, 'rate_limited', 'Hourly scan limit reached. Please try again later.');
  end if;
  select count(*) into v_cnt from public.ai_scan_requests
    where user_id = p_user and status in ('pending','succeeded') and created_at > now() - interval '24 hours';
  if v_cnt >= least(s.per_user_daily_limit, coalesce(pl.daily_scan_limit, s.per_user_daily_limit)) then
    return public._reject(p_user, p_feature, 'daily_limit', 'Daily scan limit reached. Please try again tomorrow.');
  end if;

  -- global limits
  select count(*) into v_cnt from public.ai_scan_requests where status = 'pending';
  if v_cnt >= s.max_concurrent then
    return public._reject(p_user, p_feature, 'busy', 'The AI service is busy. Please try again in a moment.');
  end if;
  d_start := date_trunc('day', now() at time zone 'utc') at time zone 'utc';
  m_start := date_trunc('month', now() at time zone 'utc') at time zone 'utc';
  select coalesce(sum(est_cost_usd), 0) into v_pending_est from public.ai_scan_requests where status = 'pending';
  if public._ai_spend(d_start) + v_pending_est + f.est_cost_usd > s.daily_budget_usd
     or public._ai_spend(m_start) + v_pending_est + f.est_cost_usd > s.monthly_budget_usd then
    return public._reject(p_user, p_feature, 'budget_exhausted', 'AI scanning is temporarily unavailable. Please try again later.');
  end if;

  -- credits
  v_need := f.credits;
  if public._available_credits(p_user) < v_need then
    return public._reject(p_user, p_feature, 'insufficient_credits', 'You do not have enough scan credits.');
  end if;

  insert into public.ai_scan_requests (user_id, idempotency_key, feature, credits, est_cost_usd, status)
  values (p_user, p_idem, p_feature, v_need, f.est_cost_usd, 'pending') returning id into v_req;
  insert into public.credit_reservations (user_id, scan_request_id, amount, expires_at)
  values (p_user, v_req, v_need, now() + make_interval(mins => s.reservation_ttl_minutes)) returning id into v_res;

  v_left := v_need;
  for g in select id, remaining from public.credit_grants
           where user_id = p_user and remaining > 0 and not revoked and (expires_at is null or expires_at > now())
           order by case kind when 'free_trial' then 1 when 'subscription' then 1 when 'restore' then 2
                              when 'promo' then 2 when 'adjustment' then 2 else 3 end,
                    expires_at nulls last, created_at
           for update
  loop
    exit when v_left <= 0;
    v_take := least(g.remaining, v_left);
    update public.credit_grants set remaining = remaining - v_take where id = g.id;
    insert into public.credit_transactions (user_id, type, amount, grant_id, reservation_id, reason)
    values (p_user, 'reserve', -v_take, g.id, v_res, 'scan ' || p_feature);
    v_alloc := v_alloc || jsonb_build_object('grant_id', g.id, 'amount', v_take);
    v_left := v_left - v_take;
  end loop;
  if v_left > 0 then raise exception 'credit reservation shortfall'; end if;
  update public.credit_reservations set allocations = v_alloc where id = v_res;
  perform public._refresh_wallet(p_user);
  return jsonb_build_object('status','ok','request_id',v_req,'reservation_id',v_res,'credits',v_need,
    'wallet', public._wallet_json(p_user));
end $$;

create or replace function public._insert_usage(p_req uuid, p_user uuid, p_model text, p_in integer, p_out integer,
  p_cost numeric, p_est boolean, p_ok boolean, p_latency integer) returns void
language sql security definer set search_path = public, pg_temp as $$
  insert into public.ai_usage_records (scan_request_id, user_id, model, input_tokens, output_tokens, cost_usd, cost_estimated, success, latency_ms)
  select p_req, p_user, p_model, coalesce(p_in,0), coalesce(p_out,0), coalesce(p_cost,0), coalesce(p_est,false), p_ok, p_latency
  where p_model is not null;
$$;

create or replace function public.complete_ai_scan(p_request uuid, p_result jsonb, p_model text, p_in integer,
  p_out integer, p_cost numeric, p_est boolean, p_latency integer) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare r public.ai_scan_requests; v_credits integer;
begin
  select * into r from public.ai_scan_requests where id = p_request for update;
  if not found then raise exception 'unknown scan request'; end if;
  perform pg_advisory_xact_lock(hashtextextended(r.user_id::text, 0));
  if r.status <> 'pending' then
    return jsonb_build_object('status','already_settled','request_status',r.status,'wallet',public._wallet_json(r.user_id));
  end if;
  update public.credit_reservations set status = 'finalized', settled_at = now()
    where scan_request_id = p_request and status = 'reserved' returning amount into v_credits;
  if v_credits is null then   -- reservation was recovered (timeout) before the provider answered; record the spend, do not double charge
    update public.ai_scan_requests set status = 'failed', error = 'reservation expired', completed_at = now() where id = p_request;
    perform public._insert_usage(p_request, r.user_id, p_model, p_in, p_out, p_cost, p_est, false, p_latency);
    perform public._check_budget_alerts();
    return jsonb_build_object('status','reservation_lost','wallet',public._wallet_json(r.user_id));
  end if;
  insert into public.credit_transactions (user_id, type, amount, reservation_id, reason)
  select user_id, 'finalize', 0, id, 'scan ' || r.feature from public.credit_reservations where scan_request_id = p_request;
  update public.credit_wallets set total_consumed = total_consumed + v_credits where user_id = r.user_id;
  update public.ai_scan_requests set status = 'succeeded', result = p_result, completed_at = now() where id = p_request;
  perform public._insert_usage(p_request, r.user_id, p_model, p_in, p_out, p_cost, p_est, true, p_latency);
  perform public._check_budget_alerts();
  perform public._refresh_wallet(r.user_id);
  return jsonb_build_object('status','ok','wallet',public._wallet_json(r.user_id));
end $$;

create or replace function public.fail_ai_scan(p_request uuid, p_error text, p_model text default null, p_in integer default 0,
  p_out integer default 0, p_cost numeric default 0, p_est boolean default false, p_latency integer default null) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare r public.ai_scan_requests; res public.credit_reservations; a jsonb; g public.credit_grants; v_amt integer;
begin
  select * into r from public.ai_scan_requests where id = p_request for update;
  if not found then raise exception 'unknown scan request'; end if;
  perform pg_advisory_xact_lock(hashtextextended(r.user_id::text, 0));
  if r.status <> 'pending' then
    return jsonb_build_object('status','already_settled','request_status',r.status,'wallet',public._wallet_json(r.user_id));
  end if;
  select * into res from public.credit_reservations where scan_request_id = p_request and status = 'reserved' for update;
  if found then
    for a in select * from jsonb_array_elements(res.allocations) loop
      v_amt := (a->>'amount')::integer;
      select * into g from public.credit_grants where id = (a->>'grant_id')::uuid for update;
      if g.revoked then
        null;                                   -- refunded/revoked meanwhile: nothing to give back
      elsif g.expires_at is not null and g.expires_at <= now() then
        perform public._grant(r.user_id, 'restore', v_amt, now() + interval '7 days', 'restore:' || res.id || ':' || g.id, g.plan_id, 'credit restored after failed scan');
      else
        update public.credit_grants set remaining = remaining + v_amt where id = g.id;
      end if;
      insert into public.credit_transactions (user_id, type, amount, grant_id, reservation_id, reason)
      values (r.user_id, 'release', v_amt, g.id, res.id, 'scan failed: credits released');
    end loop;
    update public.credit_reservations set status = 'released', settled_at = now() where id = res.id;
  end if;
  update public.ai_scan_requests set status = 'failed', error = left(p_error, 500), completed_at = now() where id = p_request;
  perform public._insert_usage(p_request, r.user_id, p_model, p_in, p_out, p_cost, p_est, false, p_latency);
  perform public._check_budget_alerts();
  perform public._refresh_wallet(r.user_id);
  return jsonb_build_object('status','ok','wallet',public._wallet_json(r.user_id));
end $$;

-- Releases reservations whose request never completed (crashed worker / timeout). Run by cron and by the maintenance function.
create or replace function public.recover_stale_scans() returns integer
language plpgsql security definer set search_path = public, pg_temp as $$
declare r record; n integer := 0;
begin
  for r in select scan_request_id from public.credit_reservations
           where status = 'reserved' and expires_at < now() and scan_request_id is not null
  loop
    perform public.fail_ai_scan(r.scan_request_id, 'timed out; reservation recovered');
    n := n + 1;
  end loop;
  return n;
end $$;

create or replace function public.maintenance_tick() returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare a integer; b integer;
begin
  a := public.recover_stale_scans();
  b := public._expire_grants(null);
  update public.credit_wallets w set subscription_status = 'expired', plan_id = 'free', auto_renew = false
    where w.plan_id <> 'free' and w.current_period_end is not null and w.current_period_end < now() - interval '3 days'
      and w.subscription_status in ('active','canceled','billing_retry','grace');
  return jsonb_build_object('recovered', a, 'expired_grants', b);
end $$;

-- ================================================================ payments
create or replace function public.record_webhook_event(p_provider text, p_event text, p_type text, p_subtype text) returns text
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_id bigint; v_status text;
begin
  insert into public.payment_webhook_events (provider, event_id, event_type, subtype)
  values (p_provider, p_event, p_type, p_subtype) on conflict do nothing returning id into v_id;
  if v_id is not null then return 'new'; end if;
  select status into v_status from public.payment_webhook_events where provider = p_provider and event_id = p_event;
  return case when v_status in ('processed','ignored') then 'duplicate' else 'retry' end;
end $$;

create or replace function public.finish_webhook_event(p_provider text, p_event text, p_status text, p_error text default null) returns void
language sql security definer set search_path = public, pg_temp as $$
  update public.payment_webhook_events set status = p_status, error = left(p_error, 500), processed_at = now()
  where provider = p_provider and event_id = p_event;
$$;

-- Applies a verified store purchase (subscription period or credit pack). Idempotent per store transaction id.
create or replace function public.apply_store_purchase(p_user uuid, p_provider text, p_product_id text, p_tx text, p_orig text,
  p_purchased timestamptz, p_expires timestamptz, p_auto_renew boolean, p_env text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  pl public.subscription_plans; pk public.credit_packages; w public.credit_wallets; v_owner uuid; v_ins uuid;
  v_amount integer; v_consumed integer; v_expires timestamptz; v_old record; v_gid uuid; v_oldrank integer; v_upgrade boolean := false;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_user::text, 0));
  select * into pl from public.subscription_plans where apple_product_id = p_product_id and p_provider = 'apple';
  if not found then
    select * into pk from public.credit_packages where apple_product_id = p_product_id and p_provider = 'apple';
    if not found then return jsonb_build_object('status','rejected','code','unknown_product'); end if;
  end if;

  perform public._ensure_wallet(p_user);
  if p_orig is not null then
    insert into public.store_subscription_owners (provider, original_transaction_id, user_id)
    values (p_provider, p_orig, p_user) on conflict do nothing;
    select user_id into v_owner from public.store_subscription_owners where provider = p_provider and original_transaction_id = p_orig;
    if v_owner <> p_user then
      return jsonb_build_object('status','rejected','code','owned_by_another_account');
    end if;
  end if;

  insert into public.payment_transactions (user_id, provider, transaction_id, original_transaction_id, product_id, kind,
      plan_id, package_id, price_cents, purchased_at, expires_at, environment)
  values (p_user, p_provider, p_tx, p_orig, p_product_id, case when pl.id is not null then 'subscription' else 'credit_pack' end,
      pl.id, pk.id, coalesce(pl.price_cents, pk.price_cents), p_purchased, p_expires, p_env)
  on conflict (provider, transaction_id) do nothing returning id into v_ins;
  if v_ins is null then
    return jsonb_build_object('status','duplicate','wallet',public._wallet_json(p_user));
  end if;

  -- ---- credit pack
  if pk.id is not null then
    perform public._grant(p_user, 'purchase', pk.credits, null, 'pack:' || p_tx, null, 'purchased ' || pk.name);
    perform public._refresh_wallet(p_user);
    return jsonb_build_object('status','granted','kind','credit_pack','credits',pk.credits,'wallet',public._wallet_json(p_user));
  end if;

  -- ---- subscription
  select * into w from public.credit_wallets where user_id = p_user for update;
  if p_expires is null or p_expires <= now() then
    return jsonb_build_object('status','stale','reason','period already ended','wallet',public._wallet_json(p_user));
  end if;
  select rank into v_oldrank from public.subscription_plans where id = w.plan_id;
  v_upgrade := w.subscription_status in ('active','canceled','grace') and w.current_period_end > now() and pl.rank > coalesce(v_oldrank, 0);
  if not (w.current_period_end is null or p_expires > w.current_period_end or v_upgrade) then
    return jsonb_build_object('status','stale','reason','period already credited','wallet',public._wallet_json(p_user));
  end if;

  v_amount := pl.monthly_credits;
  select coalesce(sum(amount - remaining), 0) into v_consumed from public.credit_grants
    where user_id = p_user and kind = 'subscription' and not revoked and plan_id = w.plan_id and expires_at = w.current_period_end;
  if v_upgrade then v_amount := greatest(pl.monthly_credits - v_consumed, 0); end if;

  for v_old in select id, remaining from public.credit_grants
               where user_id = p_user and kind = 'subscription' and remaining > 0 and not revoked for update loop
    update public.credit_grants set remaining = 0 where id = v_old.id;
    insert into public.credit_transactions (user_id, type, amount, grant_id, reason)
    values (p_user, 'expire', -v_old.remaining, v_old.id, case when v_upgrade then 'replaced by upgrade' else 'billing period ended' end);
  end loop;

  v_expires := case when pl.credit_expiry_days is not null then p_purchased + make_interval(days => pl.credit_expiry_days) else p_expires end;
  perform public._grant(p_user, 'subscription', v_amount, v_expires, 'sub:' || p_tx, pl.id, 'subscription ' || pl.name);
  update public.credit_wallets set plan_id = pl.id, subscription_status = 'active', auto_renew = coalesce(p_auto_renew, true),
    current_period_start = p_purchased, current_period_end = p_expires, updated_at = now() where user_id = p_user;
  perform public._refresh_wallet(p_user);
  return jsonb_build_object('status','granted','kind','subscription','plan',pl.id,'credits',v_amount,'upgrade',v_upgrade,'wallet',public._wallet_json(p_user));
end $$;

create or replace function public.apply_subscription_state(p_provider text, p_orig text, p_event text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_user uuid; w public.credit_wallets; v_old record;
begin
  select user_id into v_user from public.store_subscription_owners where provider = p_provider and original_transaction_id = p_orig;
  if v_user is null then return jsonb_build_object('status','ignored','reason','unknown subscription'); end if;
  perform pg_advisory_xact_lock(hashtextextended(v_user::text, 0));
  select * into w from public.credit_wallets where user_id = v_user for update;
  if w.plan_id = 'free' and p_event <> 'auto_renew_off' then
    return jsonb_build_object('status','ignored','reason','no paid plan');
  end if;
  if p_event = 'renewal_failed' then
    update public.credit_wallets set subscription_status = 'billing_retry', updated_at = now() where user_id = v_user;
  elsif p_event = 'grace' then
    update public.credit_wallets set subscription_status = 'grace', updated_at = now() where user_id = v_user;
  elsif p_event = 'auto_renew_off' then
    update public.credit_wallets set auto_renew = false,
      subscription_status = case when subscription_status = 'active' then 'canceled' else subscription_status end, updated_at = now()
      where user_id = v_user;
  elsif p_event = 'auto_renew_on' then
    update public.credit_wallets set auto_renew = true,
      subscription_status = case when subscription_status = 'canceled' and current_period_end > now() then 'active' else subscription_status end,
      updated_at = now() where user_id = v_user;
  elsif p_event = 'expired' then
    for v_old in select id, remaining from public.credit_grants where user_id = v_user and kind = 'subscription' and remaining > 0 and not revoked for update loop
      update public.credit_grants set remaining = 0 where id = v_old.id;
      insert into public.credit_transactions (user_id, type, amount, grant_id, reason) values (v_user, 'expire', -v_old.remaining, v_old.id, 'subscription expired');
    end loop;
    update public.credit_wallets set plan_id = 'free', subscription_status = 'expired', auto_renew = false, updated_at = now() where user_id = v_user;
  else
    return jsonb_build_object('status','ignored','reason','unknown event');
  end if;
  perform public._refresh_wallet(v_user);
  return jsonb_build_object('status','ok','user_id',v_user,'wallet',public._wallet_json(v_user));
end $$;

-- Refund / revocation: removes the credits that transaction granted (whatever is still unspent).
create or replace function public.revoke_store_transaction(p_provider text, p_tx text, p_reason text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare t public.payment_transactions; g public.credit_grants; w public.credit_wallets;
begin
  select * into t from public.payment_transactions where provider = p_provider and transaction_id = p_tx for update;
  if not found then return jsonb_build_object('status','ignored','reason','unknown transaction'); end if;
  perform pg_advisory_xact_lock(hashtextextended(t.user_id::text, 0));
  if t.status <> 'verified' then return jsonb_build_object('status','duplicate'); end if;
  update public.payment_transactions set status = case when p_reason = 'refund' then 'refunded' else 'revoked' end where id = t.id;
  select * into g from public.credit_grants where source_ref = case t.kind when 'subscription' then 'sub:' else 'pack:' end || p_tx for update;
  if found and not g.revoked then
    update public.credit_grants set revoked = true, remaining = 0 where id = g.id;
    if g.remaining > 0 then
      insert into public.credit_transactions (user_id, type, amount, grant_id, reason)
      values (t.user_id, 'refund', -g.remaining, g.id, p_reason);
    end if;
  end if;
  if t.kind = 'subscription' then
    select * into w from public.credit_wallets where user_id = t.user_id for update;
    if w.current_period_end = t.expires_at then
      update public.credit_wallets set plan_id = 'free', subscription_status = 'refunded', auto_renew = false, updated_at = now() where user_id = t.user_id;
    end if;
  end if;
  perform public._refresh_wallet(t.user_id);
  return jsonb_build_object('status','ok','user_id',t.user_id,'wallet',public._wallet_json(t.user_id));
end $$;

-- ================================================================ admin
create or replace function public.admin_adjust_credits(p_admin uuid, p_user uuid, p_amount integer, p_reason text,
  p_kind text default 'adjustment', p_expires_days integer default null) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_left integer; g record; v_take integer;
begin
  if not exists (select 1 from public.admin_users where user_id = p_admin) then raise exception 'not an administrator' using errcode = '42501'; end if;
  if p_reason is null or length(trim(p_reason)) < 3 then raise exception 'a documented reason is required'; end if;
  if p_amount = 0 then raise exception 'amount must not be zero'; end if;
  if p_kind not in ('adjustment','promo') then raise exception 'invalid kind'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_user::text, 0));
  perform public._ensure_wallet(p_user);
  if p_amount > 0 then
    perform public._grant(p_user, p_kind, p_amount, case when p_expires_days is not null then now() + make_interval(days => p_expires_days) end,
      'adj:' || gen_random_uuid(), null, 'admin: ' || p_reason);
  else
    if public._available_credits(p_user) < -p_amount then raise exception 'user has fewer credits than the requested deduction'; end if;
    v_left := -p_amount;
    for g in select id, remaining from public.credit_grants where user_id = p_user and remaining > 0 and not revoked
             and (expires_at is null or expires_at > now()) order by expires_at nulls last, created_at for update loop
      exit when v_left <= 0;
      v_take := least(g.remaining, v_left);
      update public.credit_grants set remaining = remaining - v_take where id = g.id;
      insert into public.credit_transactions (user_id, type, amount, grant_id, reason) values (p_user, 'adjust', -v_take, g.id, 'admin: ' || p_reason);
      v_left := v_left - v_take;
    end loop;
  end if;
  perform public._refresh_wallet(p_user);
  insert into public.admin_audit_log (admin_id, action, target_user, details)
  values (p_admin, 'adjust_credits', p_user, jsonb_build_object('amount', p_amount, 'reason', p_reason, 'kind', p_kind));
  return public._wallet_json(p_user);
end $$;

create or replace function public.admin_dashboard_stats() returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare s public.ai_budget_settings; d_start timestamptz; m_start timestamptz; d numeric; m numeric;
  v_rev_m bigint; v_scans bigint; v_cost numeric; v_ok bigint;
begin
  select * into s from public.ai_budget_settings where id = 1;
  d_start := date_trunc('day', now() at time zone 'utc') at time zone 'utc';
  m_start := date_trunc('month', now() at time zone 'utc') at time zone 'utc';
  d := public._ai_spend(d_start); m := public._ai_spend(m_start);
  select coalesce(sum(price_cents),0) into v_rev_m from public.payment_transactions where status = 'verified' and created_at >= m_start;
  select count(*) into v_scans from public.ai_scan_requests where status = 'succeeded';
  select coalesce(sum(cost_usd),0), count(*) into v_cost, v_ok from public.ai_usage_records where success;
  return jsonb_build_object(
    'registered_users', (select count(*) from auth.users),
    'active_subscribers', (select count(*) from public.credit_wallets where plan_id <> 'free' and subscription_status in ('active','canceled','grace') and current_period_end > now()),
    'subscription_revenue_month_usd', v_rev_m / 100.0,
    'subscription_revenue_total_usd', (select coalesce(sum(price_cents),0) from public.payment_transactions where status = 'verified') / 100.0,
    'total_ai_scans', v_scans,
    'available_credits_total', (select coalesce(sum(subscription_credits + promo_credits + purchased_credits),0) from public.credit_wallets),
    'openai_spend_today_usd', d, 'openai_spend_month_usd', m,
    'avg_cost_per_scan_usd', case when v_ok > 0 then round(v_cost / v_ok, 6) else 0 end,
    'daily_budget_usd', s.daily_budget_usd, 'monthly_budget_usd', s.monthly_budget_usd,
    'remaining_daily_budget_usd', greatest(s.daily_budget_usd - d, 0), 'remaining_monthly_budget_usd', greatest(s.monthly_budget_usd - m, 0),
    'renewals_next_30d', (select count(*) from public.credit_wallets where auto_renew and current_period_end between now() and now() + interval '30 days'),
    'failed_payments', (select count(*) from public.credit_wallets where subscription_status = 'billing_retry'),
    'refunds', (select count(*) from public.payment_transactions where status = 'refunded'),
    'suspicious_events_7d', (select count(*) from public.suspicious_activity where created_at > now() - interval '7 days'),
    'est_contribution_margin_month_usd', round((v_rev_m / 100.0) * (1 - s.platform_fee_pct / 100.0) - m, 2),
    'platform_fee_pct_assumed', s.platform_fee_pct,
    'scanner_enabled', s.scanner_enabled);
end $$;

-- ================================================================ signup hook + privileges
create or replace function public._on_auth_user_created() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  begin perform public._ensure_wallet(new.id);
  exception when others then raise warning 'alchemize wallet creation failed for %: %', new.id, sqlerrm;  -- never block sign-up
  end;
  return new;
end $$;
drop trigger if exists alchemize_wallet_on_signup on auth.users;
create trigger alchemize_wallet_on_signup after insert on auth.users for each row execute function public._on_auth_user_created();

do $$
declare f record;
begin
  for f in select p.oid::regprocedure as sig, p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
           where n.nspname = 'public' and (p.proname like '\_%' or p.proname in ('begin_ai_scan','complete_ai_scan','fail_ai_scan',
             'recover_stale_scans','maintenance_tick','record_webhook_event','finish_webhook_event','apply_store_purchase',
             'apply_subscription_state','revoke_store_transaction','admin_adjust_credits','admin_dashboard_stats','get_my_wallet'))
  loop
    execute format('revoke all on function %s from public, anon, authenticated', f.sig);
    execute format('grant execute on function %s to service_role', f.sig);
  end loop;
end $$;
grant execute on function public.get_my_wallet() to authenticated;

create or replace function public.ai_spend_summary() returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object(
    'daily', public._ai_spend(date_trunc('day', now() at time zone 'utc') at time zone 'utc'),
    'monthly', public._ai_spend(date_trunc('month', now() at time zone 'utc') at time zone 'utc'),
    'pending_est', (select coalesce(sum(est_cost_usd),0) from public.ai_scan_requests where status = 'pending'));
$$;
revoke all on function public.ai_spend_summary() from public, anon, authenticated;
grant execute on function public.ai_spend_summary() to service_role;

create or replace function public.get_wallet_for(p_user uuid) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform pg_advisory_xact_lock(hashtextextended(p_user::text, 0));
  perform public._ensure_wallet(p_user); perform public._expire_grants(p_user); perform public._refresh_wallet(p_user);
  return public._wallet_json(p_user);
end $$;
revoke all on function public.get_wallet_for(uuid) from public, anon, authenticated;
grant execute on function public.get_wallet_for(uuid) to service_role;

create or replace function public.lookup_store_owner(p_provider text, p_orig text) returns uuid
language sql stable security definer set search_path = public, pg_temp as $$
  select user_id from public.store_subscription_owners where provider = p_provider and original_transaction_id = p_orig;
$$;
revoke all on function public.lookup_store_owner(text, text) from public, anon, authenticated;
grant execute on function public.lookup_store_owner(text, text) to service_role;

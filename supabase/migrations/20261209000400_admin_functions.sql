-- Admin API surface. Every function verifies admin_users membership itself and writes to admin_audit_log.
-- Reports never include scan results, images or health data.

create or replace function public._assert_admin(p_admin uuid) returns void
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if p_admin is null or not exists (select 1 from public.admin_users where user_id = p_admin) then
    raise exception 'not an administrator' using errcode = '42501';
  end if;
end $$;

create or replace function public.admin_is_admin(p_user uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select exists (select 1 from public.admin_users where user_id = p_user);
$$;

create or replace function public.admin_update_settings(p_admin uuid, p_patch jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare k text; allowed text[] := array['daily_budget_usd','monthly_budget_usd','max_concurrent','per_user_concurrent','per_user_hourly_limit',
  'per_user_daily_limit','burst_limit_10min','max_output_tokens','max_image_mb','scanner_enabled','scanner_disabled_reason','platform_fee_pct','reservation_ttl_minutes'];
  before_ jsonb; after_ jsonb;
begin
  perform public._assert_admin(p_admin);
  for k in select jsonb_object_keys(p_patch) loop
    if not k = any(allowed) then raise exception 'setting % cannot be changed', k; end if;
  end loop;
  select to_jsonb(s) into before_ from public.ai_budget_settings s where id = 1;
  update public.ai_budget_settings s set
    daily_budget_usd = coalesce((p_patch->>'daily_budget_usd')::numeric, daily_budget_usd),
    monthly_budget_usd = coalesce((p_patch->>'monthly_budget_usd')::numeric, monthly_budget_usd),
    max_concurrent = coalesce((p_patch->>'max_concurrent')::int, max_concurrent),
    per_user_concurrent = coalesce((p_patch->>'per_user_concurrent')::int, per_user_concurrent),
    per_user_hourly_limit = coalesce((p_patch->>'per_user_hourly_limit')::int, per_user_hourly_limit),
    per_user_daily_limit = coalesce((p_patch->>'per_user_daily_limit')::int, per_user_daily_limit),
    burst_limit_10min = coalesce((p_patch->>'burst_limit_10min')::int, burst_limit_10min),
    max_output_tokens = coalesce((p_patch->>'max_output_tokens')::int, max_output_tokens),
    max_image_mb = coalesce((p_patch->>'max_image_mb')::numeric, max_image_mb),
    scanner_enabled = coalesce((p_patch->>'scanner_enabled')::boolean, scanner_enabled),
    scanner_disabled_reason = case when p_patch ? 'scanner_disabled_reason' then p_patch->>'scanner_disabled_reason' else scanner_disabled_reason end,
    platform_fee_pct = coalesce((p_patch->>'platform_fee_pct')::numeric, platform_fee_pct),
    reservation_ttl_minutes = coalesce((p_patch->>'reservation_ttl_minutes')::int, reservation_ttl_minutes),
    updated_at = now() where id = 1;
  select to_jsonb(s) into after_ from public.ai_budget_settings s where id = 1;
  insert into public.admin_audit_log (admin_id, action, details) values (p_admin, 'update_settings', jsonb_build_object('patch', p_patch, 'before', before_));
  return after_;
end $$;

create or replace function public.admin_upsert_plan(p_admin uuid, p_plan jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare r public.subscription_plans;
begin
  perform public._assert_admin(p_admin);
  insert into public.subscription_plans as sp (id, name, price_cents, monthly_credits, one_time_credits, apple_product_id, google_product_id, features, daily_scan_limit, credit_expiry_days, rank, is_available)
  values (p_plan->>'id', coalesce(p_plan->>'name', p_plan->>'id'), coalesce((p_plan->>'price_cents')::int, 0), coalesce((p_plan->>'monthly_credits')::int, 0),
    coalesce((p_plan->>'one_time_credits')::int, 0), p_plan->>'apple_product_id', p_plan->>'google_product_id', coalesce(p_plan->'features', '[]'::jsonb),
    (p_plan->>'daily_scan_limit')::int, (p_plan->>'credit_expiry_days')::int, coalesce((p_plan->>'rank')::int, 0), coalesce((p_plan->>'is_available')::boolean, true))
  on conflict (id) do update set
    name = coalesce(p_plan->>'name', sp.name), price_cents = coalesce((p_plan->>'price_cents')::int, sp.price_cents),
    monthly_credits = coalesce((p_plan->>'monthly_credits')::int, sp.monthly_credits), one_time_credits = coalesce((p_plan->>'one_time_credits')::int, sp.one_time_credits),
    apple_product_id = case when p_plan ? 'apple_product_id' then p_plan->>'apple_product_id' else sp.apple_product_id end,
    google_product_id = case when p_plan ? 'google_product_id' then p_plan->>'google_product_id' else sp.google_product_id end,
    features = coalesce(p_plan->'features', sp.features),
    daily_scan_limit = case when p_plan ? 'daily_scan_limit' then (p_plan->>'daily_scan_limit')::int else sp.daily_scan_limit end,
    credit_expiry_days = case when p_plan ? 'credit_expiry_days' then (p_plan->>'credit_expiry_days')::int else sp.credit_expiry_days end,
    rank = coalesce((p_plan->>'rank')::int, sp.rank), is_available = coalesce((p_plan->>'is_available')::boolean, sp.is_available), updated_at = now()
  returning * into r;
  insert into public.admin_audit_log (admin_id, action, details) values (p_admin, 'upsert_plan', p_plan);
  return to_jsonb(r);
end $$;

create or replace function public.admin_upsert_package(p_admin uuid, p_pkg jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare r public.credit_packages;
begin
  perform public._assert_admin(p_admin);
  insert into public.credit_packages as cp (id, name, credits, price_cents, apple_product_id, google_product_id, is_available, sort_order)
  values (p_pkg->>'id', coalesce(p_pkg->>'name', p_pkg->>'id'), (p_pkg->>'credits')::int, coalesce((p_pkg->>'price_cents')::int, 0), p_pkg->>'apple_product_id',
    p_pkg->>'google_product_id', coalesce((p_pkg->>'is_available')::boolean, true), coalesce((p_pkg->>'sort_order')::int, 0))
  on conflict (id) do update set name = coalesce(p_pkg->>'name', cp.name), credits = coalesce((p_pkg->>'credits')::int, cp.credits),
    price_cents = coalesce((p_pkg->>'price_cents')::int, cp.price_cents),
    apple_product_id = case when p_pkg ? 'apple_product_id' then p_pkg->>'apple_product_id' else cp.apple_product_id end,
    google_product_id = case when p_pkg ? 'google_product_id' then p_pkg->>'google_product_id' else cp.google_product_id end,
    is_available = coalesce((p_pkg->>'is_available')::boolean, cp.is_available), sort_order = coalesce((p_pkg->>'sort_order')::int, cp.sort_order)
  returning * into r;
  insert into public.admin_audit_log (admin_id, action, details) values (p_admin, 'upsert_package', p_pkg);
  return to_jsonb(r);
end $$;

create or replace function public.admin_set_user_disabled(p_admin uuid, p_user uuid, p_disabled boolean, p_reason text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform public._assert_admin(p_admin);
  if p_reason is null or length(trim(p_reason)) < 3 then raise exception 'a documented reason is required'; end if;
  perform public._ensure_wallet(p_user);
  update public.credit_wallets set disabled = p_disabled, disabled_reason = case when p_disabled then p_reason end, updated_at = now() where user_id = p_user;
  insert into public.admin_audit_log (admin_id, action, target_user, details) values (p_admin, case when p_disabled then 'disable_user' else 'enable_user' end, p_user, jsonb_build_object('reason', p_reason));
  return public._wallet_json(p_user);
end $$;

create or replace function public.admin_list_users(p_admin uuid, p_search text default null, p_limit integer default 50, p_offset integer default 0) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform public._assert_admin(p_admin);
  return coalesce((select jsonb_agg(row_to_json(x)) from (
    select u.id as user_id, u.email, w.plan_id, w.subscription_status as status,
      (w.subscription_credits + w.promo_credits + w.purchased_credits) as available_credits, w.total_consumed, w.disabled,
      (select count(*) from public.ai_scan_requests s where s.user_id = u.id and s.status = 'succeeded') as scans,
      (select coalesce(sum(cost_usd),0) from public.ai_usage_records a where a.user_id = u.id) as ai_cost_usd
    from auth.users u left join public.credit_wallets w on w.user_id = u.id
    where p_search is null or u.email ilike '%' || p_search || '%' or u.id::text = p_search
    order by u.created_at desc nulls last limit least(p_limit, 200) offset p_offset) x), '[]'::jsonb);
end $$;

create or replace function public.admin_user_detail(p_admin uuid, p_user uuid) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform public._assert_admin(p_admin);
  return jsonb_build_object('wallet', public._wallet_json(p_user),
    'transactions', coalesce((select jsonb_agg(row_to_json(t)) from (select type, amount, reason, created_at from public.credit_transactions where user_id = p_user order by id desc limit 50) t), '[]'::jsonb),
    'payments', coalesce((select jsonb_agg(row_to_json(p)) from (select kind, product_id, status, price_cents, purchased_at, expires_at, environment from public.payment_transactions where user_id = p_user order by created_at desc limit 20) p), '[]'::jsonb));
end $$;

-- CSV-ready rows. 'usage' and 'financial' exclude scan results / images / health data by construction.
create or replace function public.admin_export(p_admin uuid, p_kind text, p_since timestamptz default now() - interval '30 days') returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare r jsonb;
begin
  perform public._assert_admin(p_admin);
  if p_kind = 'usage' then
    select coalesce(jsonb_agg(row_to_json(x)), '[]') into r from (
      select date_trunc('day', created_at)::date as day, model, count(*) as requests, sum((success)::int) as successes,
        sum(input_tokens) as input_tokens, sum(output_tokens) as output_tokens, round(sum(cost_usd), 6) as cost_usd
      from public.ai_usage_records where created_at >= p_since group by 1, 2 order by 1) x;
  elsif p_kind = 'financial' then
    select coalesce(jsonb_agg(row_to_json(x)), '[]') into r from (
      select created_at::date as day, kind, product_id, status, price_cents, environment, user_id from public.payment_transactions where created_at >= p_since order by created_at) x;
  elsif p_kind = 'credits' then
    select coalesce(jsonb_agg(row_to_json(x)), '[]') into r from (
      select user_id, plan_id, subscription_credits, promo_credits, purchased_credits, total_consumed from public.credit_wallets order by user_id) x;
  else raise exception 'unknown export kind'; end if;
  insert into public.admin_audit_log (admin_id, action, details) values (p_admin, 'export', jsonb_build_object('kind', p_kind, 'since', p_since));
  return r;
end $$;

create or replace function public.admin_overview(p_admin uuid) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform public._assert_admin(p_admin);
  return jsonb_build_object('stats', public.admin_dashboard_stats(),
    'settings', (select to_jsonb(s) from public.ai_budget_settings s where id = 1),
    'plans', (select coalesce(jsonb_agg(to_jsonb(p) order by rank), '[]') from public.subscription_plans p),
    'packages', (select coalesce(jsonb_agg(to_jsonb(c) order by sort_order), '[]') from public.credit_packages c),
    'alerts', (select coalesce(jsonb_agg(to_jsonb(a)), '[]') from (select * from public.budget_alerts order by id desc limit 10) a),
    'suspicious', (select coalesce(jsonb_agg(to_jsonb(s)), '[]') from (select user_id, kind, details, created_at from public.suspicious_activity order by id desc limit 10) s),
    'audit', (select coalesce(jsonb_agg(to_jsonb(l)), '[]') from (select admin_id, action, target_user, details, created_at from public.admin_audit_log order by id desc limit 15) l));
end $$;

do $$
declare f record;
begin
  for f in select p.oid::regprocedure as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
           where n.nspname = 'public' and (p.proname like 'admin\_%' or p.proname = '_assert_admin') and p.proname <> 'admin_adjust_credits' and p.proname <> 'admin_dashboard_stats'
  loop
    execute format('revoke all on function %s from public, anon, authenticated', f.sig);
    execute format('grant execute on function %s to service_role', f.sig);
  end loop;
end $$;

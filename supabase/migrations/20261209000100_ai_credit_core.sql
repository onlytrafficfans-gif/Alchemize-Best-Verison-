-- Alchemize AI credit system, part 1: schema, constraints, RLS.
-- Additive only: no existing table is altered or dropped. Rollback: supabase/rollbacks/20261209000100_down.sql
-- All balances are written exclusively by SECURITY DEFINER functions (part 2) that only service_role can execute.

create extension if not exists pgcrypto;

-- ---------------------------------------------------------------- configuration
create table if not exists public.subscription_plans (
  id text primary key,                      -- 'free' | 'pro' | 'premium' | any admin-defined id
  name text not null,
  price_cents integer not null default 0 check (price_cents >= 0),   -- display/reporting only; real price lives in the store
  monthly_credits integer not null default 0 check (monthly_credits >= 0),
  one_time_credits integer not null default 0 check (one_time_credits >= 0),  -- free tier trial grant
  apple_product_id text unique,
  google_product_id text unique,
  features jsonb not null default '[]'::jsonb,
  daily_scan_limit integer check (daily_scan_limit is null or daily_scan_limit > 0),
  credit_expiry_days integer check (credit_expiry_days is null or credit_expiry_days > 0), -- null = end of billing period
  rank integer not null default 0,           -- higher = bigger plan (upgrade vs downgrade)
  is_available boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.credit_packages (
  id text primary key,
  name text not null,
  credits integer not null check (credits > 0),
  price_cents integer not null default 0 check (price_cents >= 0),
  apple_product_id text unique,
  google_product_id text unique,
  is_available boolean not null default true,
  sort_order integer not null default 0,
  created_at timestamptz not null default now()
);

create table if not exists public.ai_feature_costs (
  feature text primary key,                 -- 'food_photo' | 'meal_text' | 'workout_estimate'
  credits integer not null check (credits >= 0),
  est_cost_usd numeric(12,6) not null check (est_cost_usd >= 0),  -- reserved against the budget before the call
  is_enabled boolean not null default true
);

create table if not exists public.ai_model_pricing (
  model text primary key,
  input_usd_per_mtok numeric(12,6) not null check (input_usd_per_mtok >= 0),
  output_usd_per_mtok numeric(12,6) not null check (output_usd_per_mtok >= 0),
  verified_at date,
  source_url text
);

create table if not exists public.ai_budget_settings (
  id integer primary key default 1 check (id = 1),
  daily_budget_usd numeric(12,4) not null default 5,
  monthly_budget_usd numeric(12,4) not null default 100,
  max_concurrent integer not null default 8 check (max_concurrent > 0),
  per_user_concurrent integer not null default 2 check (per_user_concurrent > 0),
  per_user_hourly_limit integer not null default 20 check (per_user_hourly_limit > 0),
  per_user_daily_limit integer not null default 100 check (per_user_daily_limit > 0),
  burst_limit_10min integer not null default 10 check (burst_limit_10min > 0),
  max_output_tokens integer not null default 700 check (max_output_tokens > 0),
  max_image_mb numeric(6,2) not null default 4 check (max_image_mb > 0),
  scanner_enabled boolean not null default true,
  scanner_disabled_reason text,
  platform_fee_pct numeric(5,2) not null default 30 check (platform_fee_pct between 0 and 100),
  reservation_ttl_minutes integer not null default 5 check (reservation_ttl_minutes > 0),
  updated_at timestamptz not null default now()
);
insert into public.ai_budget_settings (id) values (1) on conflict do nothing;

-- ---------------------------------------------------------------- admin
create table if not exists public.admin_users (
  user_id uuid primary key references auth.users (id) on delete cascade,
  role text not null default 'admin' check (role in ('admin','owner')),
  created_at timestamptz not null default now()
);

create table if not exists public.admin_audit_log (
  id bigint generated always as identity primary key,
  admin_id uuid,
  action text not null,
  target_user uuid,
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists admin_audit_log_created_idx on public.admin_audit_log (created_at desc);

-- ---------------------------------------------------------------- wallets / ledger
create table if not exists public.credit_wallets (
  user_id uuid primary key references auth.users (id) on delete cascade,
  plan_id text not null default 'free' references public.subscription_plans (id),
  subscription_status text not null default 'none'
    check (subscription_status in ('none','active','canceled','grace','billing_retry','expired','refunded')),
  auto_renew boolean not null default false,
  current_period_start timestamptz,
  current_period_end timestamptz,
  next_renewal_date timestamptz,
  subscription_credits integer not null default 0 check (subscription_credits >= 0),
  purchased_credits integer not null default 0 check (purchased_credits >= 0),
  promo_credits integer not null default 0 check (promo_credits >= 0),
  reserved_credits integer not null default 0 check (reserved_credits >= 0),
  total_consumed integer not null default 0 check (total_consumed >= 0),
  disabled boolean not null default false,
  disabled_reason text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.credit_grants (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  kind text not null check (kind in ('free_trial','subscription','purchase','promo','adjustment','restore')),
  amount integer not null check (amount > 0),
  remaining integer not null check (remaining >= 0 and remaining <= amount),
  expires_at timestamptz,
  source_ref text not null,                 -- idempotency anchor: 'free_trial:<uid>', 'sub:<txid>', 'pack:<txid>', ...
  plan_id text,
  revoked boolean not null default false,
  created_at timestamptz not null default now(),
  constraint credit_grants_source_ref_key unique (source_ref)
);
create index if not exists credit_grants_user_active_idx on public.credit_grants (user_id, kind, expires_at) where remaining > 0 and not revoked;

create table if not exists public.credit_reservations (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  scan_request_id uuid,
  amount integer not null check (amount >= 0),
  status text not null default 'reserved' check (status in ('reserved','finalized','released','expired')),
  allocations jsonb not null default '[]'::jsonb,   -- [{grant_id, amount}]
  expires_at timestamptz not null,
  created_at timestamptz not null default now(),
  settled_at timestamptz
);
create index if not exists credit_reservations_user_status_idx on public.credit_reservations (user_id, status);
create index if not exists credit_reservations_open_idx on public.credit_reservations (expires_at) where status = 'reserved';

create table if not exists public.credit_transactions (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  type text not null check (type in ('grant','reserve','finalize','release','expire','adjust','refund','revoke')),
  amount integer not null,                  -- signed change to spendable balance (finalize = 0: already held)
  grant_id uuid,
  reservation_id uuid,
  reason text,
  meta jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists credit_transactions_user_idx on public.credit_transactions (user_id, created_at desc);

-- ---------------------------------------------------------------- AI requests / usage
create table if not exists public.ai_scan_requests (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  idempotency_key text not null,
  feature text not null,
  credits integer not null default 0,
  est_cost_usd numeric(12,6) not null default 0,
  status text not null default 'pending' check (status in ('pending','succeeded','failed','rejected')),
  reject_code text,
  error text,
  result jsonb,
  created_at timestamptz not null default now(),
  completed_at timestamptz,
  constraint ai_scan_requests_idem_key unique (user_id, idempotency_key)
);
create index if not exists ai_scan_requests_user_created_idx on public.ai_scan_requests (user_id, created_at desc);
create index if not exists ai_scan_requests_pending_idx on public.ai_scan_requests (created_at) where status = 'pending';

create table if not exists public.ai_usage_records (
  id bigint generated always as identity primary key,
  scan_request_id uuid references public.ai_scan_requests (id) on delete set null,
  user_id uuid references auth.users (id) on delete set null,
  model text not null,
  input_tokens integer not null default 0,
  output_tokens integer not null default 0,
  cost_usd numeric(12,6) not null default 0,
  cost_estimated boolean not null default false,
  success boolean not null,
  latency_ms integer,
  created_at timestamptz not null default now()
);
create index if not exists ai_usage_records_created_idx on public.ai_usage_records (created_at);

create table if not exists public.suspicious_activity (
  id bigint generated always as identity primary key,
  user_id uuid references auth.users (id) on delete cascade,
  kind text not null,
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists suspicious_activity_created_idx on public.suspicious_activity (created_at desc);

create table if not exists public.budget_alerts (
  id bigint generated always as identity primary key,
  period text not null check (period in ('daily','monthly')),
  period_key text not null,
  threshold integer not null check (threshold in (50,75,90,100)),
  spent_usd numeric(12,4) not null,
  budget_usd numeric(12,4) not null,
  created_at timestamptz not null default now(),
  notified_at timestamptz,
  constraint budget_alerts_once unique (period, period_key, threshold)
);

-- ---------------------------------------------------------------- payments
create table if not exists public.payment_transactions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  provider text not null default 'apple' check (provider in ('apple','google','stripe')),
  transaction_id text not null,
  original_transaction_id text,
  product_id text not null,
  kind text not null check (kind in ('subscription','credit_pack')),
  plan_id text,
  package_id text,
  status text not null default 'verified' check (status in ('verified','refunded','revoked')),
  price_cents integer,                      -- catalogue price at purchase time (reporting)
  purchased_at timestamptz,
  expires_at timestamptz,
  environment text,
  created_at timestamptz not null default now(),
  constraint payment_transactions_provider_tx_key unique (provider, transaction_id)
);
create index if not exists payment_transactions_user_idx on public.payment_transactions (user_id, created_at desc);
create index if not exists payment_transactions_orig_idx on public.payment_transactions (provider, original_transaction_id);

create table if not exists public.payment_webhook_events (
  id bigint generated always as identity primary key,
  provider text not null,
  event_id text not null,                   -- Apple notificationUUID
  event_type text,
  subtype text,
  status text not null default 'received' check (status in ('received','processed','ignored','failed')),
  error text,
  received_at timestamptz not null default now(),
  processed_at timestamptz,
  constraint payment_webhook_events_key unique (provider, event_id)
);

-- Maps a store account to an Alchemize user (first verified purchase wins; prevents one purchase serving two accounts).
create table if not exists public.store_subscription_owners (
  provider text not null,
  original_transaction_id text not null,
  user_id uuid not null references auth.users (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (provider, original_transaction_id)
);

-- ---------------------------------------------------------------- RLS
do $$
declare t text;
begin
  foreach t in array array['subscription_plans','credit_packages','ai_feature_costs','ai_model_pricing','ai_budget_settings',
    'admin_users','admin_audit_log','credit_wallets','credit_grants','credit_reservations','credit_transactions',
    'ai_scan_requests','ai_usage_records','suspicious_activity','budget_alerts','payment_transactions',
    'payment_webhook_events','store_subscription_owners']
  loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on table public.%I from public, anon, authenticated', t);
  end loop;
end $$;

-- Authenticated users: read-only on their own rows and on the public catalogue. No insert/update/delete anywhere.
grant select on public.subscription_plans, public.credit_packages to authenticated, anon;
grant select on public.credit_wallets, public.credit_transactions, public.ai_scan_requests, public.credit_grants to authenticated;

drop policy if exists plans_read on public.subscription_plans;
drop policy if exists packages_read on public.credit_packages;
drop policy if exists wallets_read_own on public.credit_wallets;
drop policy if exists tx_read_own on public.credit_transactions;
drop policy if exists scans_read_own on public.ai_scan_requests;
drop policy if exists grants_read_own on public.credit_grants;
create policy plans_read on public.subscription_plans for select to authenticated, anon using (is_available);
create policy packages_read on public.credit_packages for select to authenticated, anon using (is_available);
create policy wallets_read_own on public.credit_wallets for select to authenticated using ((select auth.uid()) = user_id);
create policy tx_read_own on public.credit_transactions for select to authenticated using ((select auth.uid()) = user_id);
create policy scans_read_own on public.ai_scan_requests for select to authenticated using ((select auth.uid()) = user_id);
create policy grants_read_own on public.credit_grants for select to authenticated using ((select auth.uid()) = user_id);

-- ---------------------------------------------------------------- seed (prices are fallback/reporting values; StoreKit supplies the localized charge)
insert into public.subscription_plans (id, name, price_cents, monthly_credits, one_time_credits, features, rank, apple_product_id) values
  ('free',    'Free',    0,    0,   5, '["5 one-time AI scans"]', 0, null),
  ('pro',     'Pro',     1555, 100, 0, '["100 AI scans per month"]', 1, 'app.repo.alchemize.pro.monthly'),
  ('premium', 'Premium', 1999, 300, 0, '["300 AI scans per month"]', 2, 'app.repo.alchemize.premium.monthly')
on conflict (id) do nothing;

insert into public.credit_packages (id, name, credits, price_cents, apple_product_id, sort_order) values
  ('pack_25',  '25 additional scans',  25,  499,  'app.repo.alchemize.credits.25',  1),
  ('pack_50',  '50 additional scans',  50,  899,  'app.repo.alchemize.credits.50',  2),
  ('pack_100', '100 additional scans', 100, 1499, 'app.repo.alchemize.credits.100', 3)
on conflict (id) do nothing;

insert into public.ai_feature_costs (feature, credits, est_cost_usd) values
  ('food_photo', 1, 0.002), ('meal_text', 1, 0.001), ('workout_estimate', 1, 0.001)
on conflict (feature) do nothing;

-- Verified 2026-12-09 against https://platform.openai.com/docs/pricing (Standard tier, per 1M tokens). Adjustable by admins/migrations.
insert into public.ai_model_pricing (model, input_usd_per_mtok, output_usd_per_mtok, verified_at, source_url)
values ('gpt-6-luna', 0.10, 0.50, '2026-12-09', 'https://platform.openai.com/docs/pricing')
on conflict (model) do nothing;

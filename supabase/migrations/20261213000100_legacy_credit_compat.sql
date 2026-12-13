-- Add the fields required by the v2 wallet system to the existing production tables.
-- Preserve existing rows and legacy columns; no balances are reset or discarded.
alter table public.subscription_plans
  add column if not exists google_product_id text unique,
  add column if not exists credit_expiry_days integer,
  add column if not exists created_at timestamptz not null default now(),
  add column if not exists updated_at timestamptz not null default now();

alter table public.credit_packages
  add column if not exists google_product_id text unique,
  add column if not exists created_at timestamptz not null default now();

alter table public.credit_wallets
  add column if not exists auto_renew boolean not null default false,
  add column if not exists current_period_start timestamptz,
  add column if not exists current_period_end timestamptz,
  add column if not exists next_renewal_date timestamptz,
  add column if not exists disabled_reason text,
  add column if not exists created_at timestamptz not null default now();

alter table public.credit_transactions
  add column if not exists grant_id uuid,
  add column if not exists reservation_id uuid,
  add column if not exists meta jsonb not null default '{}'::jsonb;

alter table public.ai_usage_records
  add column if not exists scan_request_id uuid,
  add column if not exists model text not null default 'legacy',
  add column if not exists input_tokens integer not null default 0,
  add column if not exists output_tokens integer not null default 0,
  add column if not exists cost_usd numeric(12,6) not null default 0,
  add column if not exists cost_estimated boolean not null default true,
  add column if not exists success boolean not null default true,
  add column if not exists latency_ms integer;

do $$
begin
  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public'
      and table_name = 'ai_usage_records'
      and column_name = 'feature'
  ) then
    alter table public.ai_usage_records alter column feature drop not null;
  end if;
end $$;

-- Rollback for the AI credit system. Run ONLY after exporting the tables (credit ledger = financial record).
drop function if exists public.admin_dashboard_stats() cascade;
drop table if exists public.store_subscription_owners, public.payment_webhook_events, public.payment_transactions,
  public.budget_alerts, public.suspicious_activity, public.ai_usage_records, public.ai_scan_requests,
  public.credit_transactions, public.credit_reservations, public.credit_grants, public.credit_wallets,
  public.admin_audit_log, public.admin_users, public.ai_budget_settings, public.ai_model_pricing,
  public.ai_feature_costs, public.credit_packages, public.subscription_plans cascade;

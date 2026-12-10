-- Optional: schedule reservation recovery + credit expiry inside Postgres when pg_cron is available.
-- If pg_cron is unavailable, call the `maintenance` edge function every 5 minutes instead (see docs/AI_CREDITS.md).
do $$
begin
  create extension if not exists pg_cron;
  perform cron.unschedule(jobid) from cron.job where jobname = 'alchemize-maintenance';
  perform cron.schedule('alchemize-maintenance', '*/5 * * * *', 'select public.maintenance_tick()');
exception when others then
  raise notice 'pg_cron not enabled (%); use the maintenance edge function', sqlerrm;
end $$;

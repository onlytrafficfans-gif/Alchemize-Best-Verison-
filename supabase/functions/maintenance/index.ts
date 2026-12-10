// Scheduled every ~5 minutes (Supabase Cron / external cron) with header x-cron-secret: recovers stuck reservations,
// expires lapsed credits and delivers budget alerts.
import { env, notifyBudgetAlerts, rpc } from "../_shared/runtime.ts";
import { json } from "../_shared/http.ts";
// deno-lint-ignore no-explicit-any
(globalThis as any).Deno.serve(async (req: Request) => {
  const secret = env("CRON_SECRET");
  if (!secret || req.headers.get("x-cron-secret") !== secret) return json(401, { error: "unauthorized" });
  const result = await rpc("maintenance_tick", {});
  await notifyBudgetAlerts();
  return json(200, result);
});

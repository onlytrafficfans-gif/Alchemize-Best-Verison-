// Deno/Supabase wiring (service-role client). Imported by each function's index.ts only.
import { createClient, type SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";

declare const Deno: { env: { get(k: string): string | undefined } };
export const env = (k: string) => Deno.env.get(k);

let admin: SupabaseClient | null = null;
export function db(): SupabaseClient {
  if (!admin) {
    admin = createClient(env("SUPABASE_URL")!, env("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false, autoRefreshToken: false } });
  }
  return admin;
}
export async function rpc(fn: string, args: Record<string, unknown>) {
  const { data, error } = await db().rpc(fn, args);
  if (error) throw new Error(`${fn}: ${error.message}`);
  return data;
}
export async function getUserId(token: string): Promise<string | null> {
  const { data, error } = await db().auth.getUser(token);
  return error || !data?.user ? null : data.user.id;
}
export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Posts unsent budget alerts (50/75/90/100%) to ADMIN_ALERT_WEBHOOK_URL (Slack/Discord-compatible) and marks them sent. */
export async function notifyBudgetAlerts(): Promise<void> {
  const url = env("ADMIN_ALERT_WEBHOOK_URL");
  const { data } = await db().from("budget_alerts").select("*").is("notified_at", null).order("id").limit(20);
  for (const a of data ?? []) {
    const text = `Alchemize AI budget alert: ${a.threshold}% of the ${a.period} budget used ($${Number(a.spent_usd).toFixed(2)} of $${Number(a.budget_usd).toFixed(2)}).` +
      (a.threshold >= 100 ? " AI scanning is now blocked until the budget is raised or renews." : "");
    if (url) {
      try { const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text, content: text }) }); if (!r.ok) continue; }
      catch { continue; }
    }
    // Without a webhook the alert stays visible in the admin dashboard; mark as notified only once delivered.
    if (url) await db().from("budget_alerts").update({ notified_at: new Date().toISOString() }).eq("id", a.id);
  }
}

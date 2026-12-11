import { handleAiScan } from "./handler.ts";
import { db, env, getUserId, notifyBudgetAlerts, rpc, sleep } from "../_shared/runtime.ts";

// deno-lint-ignore no-explicit-any
(globalThis as any).Deno.serve((req: Request) => handleAiScan(req, {
  rpc, getUserId, env, sleep, now: () => Date.now(), fetchFn: fetch, notifyAlerts: notifyBudgetAlerts,
  getSettings: async () => {
    const { data, error } = await db().from("ai_budget_settings").select("max_output_tokens,max_image_mb").eq("id", 1).single();
    if (error || !data) throw new Error("ai_budget_settings row missing or unreadable");
    return data;
  },
  getModelPrice: async (m: string) => (await db().from("ai_model_pricing").select("input_usd_per_mtok,output_usd_per_mtok").eq("model", m).maybeSingle()).data,
  getEstCost: async (f: string) => Number((await db().from("ai_feature_costs").select("est_cost_usd").eq("feature", f).single()).data?.est_cost_usd ?? 0.01),
}));

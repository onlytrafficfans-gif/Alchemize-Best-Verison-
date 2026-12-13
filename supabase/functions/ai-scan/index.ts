import { createClient } from "npm:@supabase/supabase-js@2";
import { handleAiScan, type ScanDeps } from "./handler.ts";

const url = Deno.env.get("SUPABASE_URL")!;
const anon = Deno.env.get("SUPABASE_ANON_KEY") || Deno.env.get("SUPABASE_PUBLISHABLE_KEY")!;
const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const admin = createClient(url, serviceKey, {
  auth: { persistSession: false, autoRefreshToken: false },
});

const deps: ScanDeps = {
  async rpc(fn, args) {
    const { data, error } = await admin.rpc(fn, args);
    if (error) throw new Error(`RPC ${fn} failed (${error.code ?? "unknown"})`);
    return data;
  },
  async getUserId(token) {
    const client = createClient(url, anon, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data: { user }, error } = await client.auth.getUser(token);
    return error ? null : user?.id ?? null;
  },
  async getSettings() {
    const { data, error } = await admin
      .from("ai_budget_settings")
      .select("max_output_tokens, max_image_mb")
      .eq("id", 1)
      .maybeSingle();
    if (error || !data) throw new Error("AI budget settings are unavailable");
    return {
      max_output_tokens: Number(data.max_output_tokens),
      max_image_mb: Number(data.max_image_mb),
    };
  },
  async getModelPrice(model) {
    const { data, error } = await admin
      .from("ai_model_pricing")
      .select("input_usd_per_mtok, output_usd_per_mtok")
      .eq("model", model)
      .maybeSingle();
    if (error) {
      console.error("[ai-scan] model pricing lookup failed", error.code ?? "unknown");
      return null;
    }
    return data ? {
      input_usd_per_mtok: Number(data.input_usd_per_mtok),
      output_usd_per_mtok: Number(data.output_usd_per_mtok),
    } : null;
  },
  async getEstCost(feature) {
    const { data, error } = await admin
      .from("ai_feature_costs")
      .select("est_cost_usd")
      .eq("feature", feature)
      .maybeSingle();
    if (error || !data) throw new Error("AI feature cost configuration is unavailable");
    return Number(data.est_cost_usd);
  },
  env: (name) => Deno.env.get(name),
  fetchFn: fetch,
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  now: () => Date.now(),
};

Deno.serve(async (req) => {
  try {
    return await handleAiScan(req, deps);
  } catch (error) {
    console.error("[ai-scan] request failed", (error as { code?: string })?.code ?? "unknown");
    return new Response(JSON.stringify({
      error: "AI service is temporarily unavailable.",
      code: "unavailable",
    }), {
      status: 503,
      headers: {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Headers": "authorization, content-type, x-client-info, apikey",
        "Access-Control-Allow-Methods": "POST, OPTIONS",
        "Content-Type": "application/json",
        "Cache-Control": "no-store",
      },
    });
  }
});

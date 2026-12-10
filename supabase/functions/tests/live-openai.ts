// MANUAL live check (not part of CI): real OpenAI call through the real ai-scan handler + real Postgres credit ledger.
// Usage: PGURL=... OPENAI_API_KEY=... OPENAI_MODEL=gpt-6-luna IMAGE=/path/meal.jpg node --import tsx functions/tests/live-openai.ts
import { readFileSync } from "node:fs";
import { handleAiScan } from "../ai-scan/handler.ts";
import { pool, rpc, q, newUser, tokenFor, getUserId, resetSettings, post } from "./harness.ts";

await resetSettings();
await q(`insert into public.ai_model_pricing (model, input_usd_per_mtok, output_usd_per_mtok, verified_at, source_url) values ('gpt-6-luna', 0.10, 0.50, '2026-12-09', 'https://platform.openai.com/docs/pricing') on conflict (model) do nothing`);
const deps = {
  rpc, getUserId, env: (k: string) => process.env[k], fetchFn: fetch, sleep: (ms: number) => new Promise<void>((r) => setTimeout(r, ms)), now: () => Date.now(),
  getSettings: async () => (await q("select max_output_tokens, max_image_mb::float as max_image_mb from public.ai_budget_settings"))[0],
  getModelPrice: async (m: string) => (await q("select input_usd_per_mtok::float as input_usd_per_mtok, output_usd_per_mtok::float as output_usd_per_mtok from public.ai_model_pricing where model=$1", [m]))[0] ?? null,
  getEstCost: async (f: string) => Number((await q("select est_cost_usd from public.ai_feature_costs where feature=$1", [f]))[0].est_cost_usd),
};
const schema = { type: "object", properties: { mealName: { type: "string" }, items: { type: "array", items: { type: "object", properties: { name: { type: "string" }, calories: { type: "number" }, protein: { type: "number" }, carbs: { type: "number" }, fat: { type: "number" } }, required: ["name", "calories"] } }, confidence: { type: "string" } }, required: ["mealName", "items"] };
const u = await newUser("live@test");
const img = readFileSync(process.env.IMAGE!).toString("base64");
const t0 = Date.now();
const res = await handleAiScan(post("http://x", { feature: "food_photo", idempotency_key: "live-key-0001", schema, messages: [{ role: "user", content: [{ type: "text", text: "Identify the foods in this photo and estimate calories and macros (grams) per item." }, { type: "image", image: img }] }] }, tokenFor(u)), deps);
const body: any = await res.json();
console.log("HTTP", res.status, `${Date.now() - t0}ms`);
console.log(JSON.stringify(body, null, 1).slice(0, 1800));
console.log("usage record:", await q("select model, input_tokens, output_tokens, cost_usd, success, cost_estimated from public.ai_usage_records where user_id=$1", [u]));
console.log("wallet:", await rpc("get_wallet_for", { p_user: u }));
await pool.end();

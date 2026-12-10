// POST /functions/v1/ai-scan  — the only path from the app to OpenAI.
// Workflow: authenticate -> eligibility -> validate input -> rate limits -> global budget -> credits -> atomic reserve
//           -> OpenAI -> validate -> finalize credits -> store result -> return result + balance. Failure releases the reservation.
import { bearer, json, readJson, CORS } from "../_shared/http.ts";
import { cleanImage, InputError } from "../_shared/image.ts";
import { callOpenAi, costFromUsage, OpenAiError, type ContentPart, type OpenAiConfig } from "../_shared/openai.ts";

export interface ScanDeps {
  rpc(fn: string, args: Record<string, unknown>): Promise<any>;
  getUserId(token: string): Promise<string | null>;
  getSettings(): Promise<{ max_output_tokens: number; max_image_mb: number }>;
  getModelPrice(model: string): Promise<{ input_usd_per_mtok: number; output_usd_per_mtok: number } | null>;
  getEstCost(feature: string): Promise<number>;
  env(name: string): string | undefined;
  fetchFn: typeof fetch; sleep(ms: number): Promise<void>; now(): number;
  notifyAlerts?(): Promise<void>;
}

const REJECT_STATUS: Record<string, number> = {
  insufficient_credits: 402, rate_limited: 429, daily_limit: 429, too_many_in_flight: 429, busy: 503,
  budget_exhausted: 503, scanner_disabled: 503, account_disabled: 403, feature_unavailable: 400, bad_request: 400,
};
const FEATURES = new Set(["food_photo", "meal_text", "workout_estimate"]);
const MAX_TEXT = 4000;

export async function handleAiScan(req: Request, d: ScanDeps): Promise<Response> {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  if (req.method !== "POST") return json(405, { error: "method not allowed" });

  // 1. authenticate
  const token = bearer(req);
  const userId = token ? await d.getUserId(token) : null;
  if (!userId) return json(401, { error: "Please sign in to use AI features.", code: "unauthenticated" });

  if (d.env("AI_SCANNER_ENABLED") === "false") return json(503, { error: "AI scanner is temporarily unavailable.", code: "scanner_disabled" });
  const apiKeys = [d.env("OPENAI_API_KEY"), d.env("OPENAI_API_KEY_NEXT")].filter((k): k is string => !!k);
  if (!apiKeys.length || !d.env("OPENAI_MODEL")) return json(503, { error: "AI is not configured.", code: "not_configured" });

  let body: any;
  try { body = await readJson(req, 8 * 1024 * 1024); } catch (e) { return json((e as any).status ?? 400, { error: (e as Error).message, code: "bad_request" }); }

  // 3. validate input (before any spend)
  const settings = await d.getSettings();
  const envImg = Number(d.env("AI_MAX_IMAGE_SIZE_MB") ?? Infinity);
  const envTok = Number(d.env("AI_MAX_OUTPUT_TOKENS") ?? Infinity);
  const maxImageBytes = Math.floor(Math.min(settings.max_image_mb, envImg) * 1024 * 1024);
  const maxOutputTokens = Math.min(settings.max_output_tokens, envTok);
  const feature = String(body?.feature ?? "");
  const idem = String(body?.idempotency_key ?? "");
  if (!FEATURES.has(feature)) return json(400, { error: "Unknown AI feature.", code: "bad_request" });
  if (idem.length < 8 || idem.length > 128) return json(400, { error: "idempotency_key is required.", code: "bad_request" });
  if (!body?.schema || typeof body.schema !== "object") return json(400, { error: "schema is required.", code: "bad_request" });
  if (!Array.isArray(body?.messages) || body.messages.length < 1 || body.messages.length > 4) return json(400, { error: "messages are required.", code: "bad_request" });

  const parts: ContentPart[] = []; let images = 0; let textLen = 0;
  try {
    for (const m of body.messages) {
      const content = typeof m?.content === "string" ? [{ type: "text", text: m.content }] : m?.content;
      if (!Array.isArray(content)) throw new InputError("bad_request", "Invalid message");
      for (const p of content) {
        if (p?.type === "text") { textLen += String(p.text ?? "").length; parts.push({ type: "text", text: String(p.text ?? "") }); }
        else if (p?.type === "image") {
          if (feature !== "food_photo" || ++images > 1) throw new InputError("bad_request", "Unexpected image");
          const img = cleanImage(String(p.image ?? ""), maxImageBytes);
          parts.push({ type: "image_url", image_url: { url: img.dataUrl, detail: "low" } });
        } else throw new InputError("bad_request", "Unsupported content");
      }
    }
    if (textLen > MAX_TEXT) throw new InputError("bad_request", "Text is too long");
    if (feature === "food_photo" && images !== 1) throw new InputError("bad_request", "A photo is required");
  } catch (e) {
    if (e instanceof InputError) return json(e.code === "image_too_large" ? 413 : 400, { error: e.message, code: e.code });
    throw e;
  }

  // env ceilings (hard stop independent of DB settings)
  const dailyCap = Number(d.env("AI_DAILY_BUDGET_USD") ?? Infinity), monthlyCap = Number(d.env("AI_MONTHLY_BUDGET_USD") ?? Infinity);
  if (Number.isFinite(dailyCap) || Number.isFinite(monthlyCap)) {
    const sp = await d.rpc("ai_spend_summary", {});
    const est = await d.getEstCost(feature);
    if (Number(sp.daily) + Number(sp.pending_est) + est > dailyCap || Number(sp.monthly) + Number(sp.pending_est) + est > monthlyCap) {
      return json(503, { error: "AI scanning is temporarily unavailable. Please try again later.", code: "budget_exhausted" });
    }
  }

  // 2,4,5,6,7. eligibility, rate limits, budget, credits, atomic reservation (single DB transaction)
  const begin = await d.rpc("begin_ai_scan", { p_user: userId, p_idem: idem, p_feature: feature });
  if (begin.status === "rejected") return json(REJECT_STATUS[begin.code] ?? 400, { error: begin.message, code: begin.code, wallet: begin.wallet });
  if (begin.status === "in_progress") return json(409, { error: "This scan is already being processed.", code: "in_progress", wallet: begin.wallet });
  if (begin.status === "replay") {
    if (begin.request_status === "succeeded") return json(200, { object: begin.result, request_id: begin.request_id, wallet: begin.wallet, replay: true });
    return json(409, { error: "This request already failed. Please retry with a new request.", code: "previous_attempt_failed", wallet: begin.wallet });
  }

  const requestId: string = begin.request_id;
  const cfg: OpenAiConfig = {
    keys: apiKeys, model: d.env("OPENAI_MODEL")!, maxOutputTokens, timeoutMs: Number(d.env("AI_TIMEOUT_MS") ?? 45000),
    maxAttempts: 2, baseUrl: (d.env("OPENAI_BASE_URL") ?? "https://api.openai.com/v1").replace(/\/+$/, ""),
  };
  try {
    // 8. provider call
    const out = await callOpenAi(cfg, parts, body.schema, { fetchFn: d.fetchFn, sleep: d.sleep, now: d.now });
    const price = await d.getModelPrice(out.model) ?? await d.getModelPrice(cfg.model);
    let cost = costFromUsage(price, out.inputTokens, out.outputTokens); let estimated = false;
    if (cost === null) { cost = await d.getEstCost(feature); estimated = true; }
    // 10,11. finalize credits + store result
    const done = await d.rpc("complete_ai_scan", { p_request: requestId, p_result: out.object, p_model: out.model,
      p_in: out.inputTokens, p_out: out.outputTokens, p_cost: cost, p_est: estimated, p_latency: out.latencyMs });
    d.notifyAlerts?.().catch(() => {});
    if (done.status !== "ok") return json(504, { error: "The scan took too long. You were not charged.", code: "reservation_lost", wallet: done.wallet });
    return json(200, { object: out.object, request_id: requestId, wallet: done.wallet });   // 12
  } catch (e) {
    const err = e instanceof OpenAiError ? e : new OpenAiError("provider", (e as Error)?.message ?? "unknown");
    let cost = 0, estimated = false;
    if (err.usage) {
      const price = await d.getModelPrice(err.usage.model) ?? await d.getModelPrice(cfg.model);
      const c = costFromUsage(price, err.usage.inputTokens, err.usage.outputTokens);
      cost = c ?? 0; estimated = c === null;
    }
    const failed = await d.rpc("fail_ai_scan", { p_request: requestId, p_error: `${err.kind}: ${err.message}`.slice(0, 400),
      p_model: err.usage?.model ?? null, p_in: err.usage?.inputTokens ?? 0, p_out: err.usage?.outputTokens ?? 0, p_cost: cost, p_est: estimated, p_latency: err.latencyMs ?? null });
    d.notifyAlerts?.().catch(() => {});
    console.error(`[ai-scan] ${err.kind}: ${err.message}`);   // no images / health data / keys are logged
    const status = err.kind === "rate_limit" ? 429 : err.kind === "timeout" ? 504 : 502;
    return json(status, { error: "The AI service could not complete this scan. You were not charged.", code: `ai_${err.kind}`, wallet: failed.wallet });
  }
}

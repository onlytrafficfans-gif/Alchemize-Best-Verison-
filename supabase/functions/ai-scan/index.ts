import { createClient } from "npm:@supabase/supabase-js@2";

const url = Deno.env.get("SUPABASE_URL")!;
const anon = Deno.env.get("SUPABASE_ANON_KEY") || Deno.env.get("SUPABASE_PUBLISHABLE_KEY")!;
const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { ...cors, "Content-Type": "application/json", "Cache-Control": "no-store" },
});

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
  if (req.method !== "POST") return json({ error: "Method not allowed", code: "bad_request" }, 405);

  const authorization = req.headers.get("Authorization") ?? "";
  const token = authorization.match(/^Bearer\s+(.+)$/i)?.[1]?.trim();
  if (!token) return json({ error: "Please sign in to use AI features.", code: "not_authenticated" }, 401);

  const admin = createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });
  const userClient = createClient(url, anon, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { Authorization: authorization } },
  });
  const { data: { user }, error: authError } = await userClient.auth.getUser(token);
  if (authError || !user) return json({ error: "Please sign in to use AI features.", code: "not_authenticated" }, 401);

  let body: Record<string, unknown>;
  try {
    const raw = await req.text();
    if (new TextEncoder().encode(raw).byteLength > 8 * 1024 * 1024) {
      return json({ error: "Request body is too large", code: "image_too_large" }, 413);
    }
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("invalid body");
    body = parsed as Record<string, unknown>;
  } catch {
    return json({ error: "Invalid JSON body", code: "bad_request" }, 400);
  }

  const feature = body.feature;
  const idem = body.idempotency_key;
  if (typeof feature !== "string" || typeof idem !== "string" || idem.length < 8 || idem.length > 128) {
    return json({ error: "A valid feature and idempotency key are required.", code: "bad_request" }, 400);
  }

  const { data: admission, error: admissionError } = await admin.rpc("begin_ai_scan", {
    p_user: user.id,
    p_idem: idem,
    p_feature: feature,
  });
  if (admissionError) {
    console.error("[ai-scan] admission failed", admissionError.code ?? "unknown");
    return json({ error: "AI service is temporarily unavailable.", code: "unavailable" }, 503);
  }
  if (admission?.status === "replay" && admission?.request_status === "succeeded" && admission?.result) {
    return json({ object: admission.result, wallet: admission.wallet });
  }
  if (admission?.status !== "ok") {
    const status = admission?.status === "in_progress" ? 409
      : admission?.code === "insufficient_credits" ? 402
      : admission?.code === "feature_unavailable" || admission?.code === "account_disabled" ? 403
      : admission?.code === "bad_request" ? 400 : 429;
    return json({ error: admission?.message ?? "AI request was not accepted.", code: admission?.code ?? "unavailable", wallet: admission?.wallet }, status);
  }

  const started = Date.now();
  let upstream: Response;
  try {
    upstream = await fetch(`${url}/functions/v1/alchemize-ai/api/ai/object`, {
      method: "POST",
      headers: {
        Authorization: authorization,
        apikey: anon,
        "x-alchemize-internal-key": serviceKey,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    });
  } catch {
    await admin.rpc("fail_ai_scan", {
      p_request: admission.request_id,
      p_error: "AI provider could not be reached",
      p_latency: Date.now() - started,
    });
    return json({ error: "Could not reach the AI provider.", code: "unavailable" }, 502);
  }

  if (!upstream.ok) {
    const providerBody = await upstream.json().catch(() => ({}));
    await admin.rpc("fail_ai_scan", {
      p_request: admission.request_id,
      p_error: typeof providerBody?.error === "string" ? providerBody.error : `AI provider returned ${upstream.status}`,
      p_latency: Date.now() - started,
    });
    return json({ error: providerBody?.error ?? "The AI provider returned an error.", code: "unavailable" }, upstream.status >= 500 ? 502 : upstream.status);
  }

  const result: unknown = await upstream.json().catch(() => null);
  if (!result || typeof result !== "object" || !("object" in result)) {
    await admin.rpc("fail_ai_scan", {
      p_request: admission.request_id,
      p_error: "AI provider returned an invalid result",
      p_latency: Date.now() - started,
    });
    return json({ error: "The AI returned an invalid result.", code: "invalid_response" }, 502);
  }

  const { data: settlement, error: settleError } = await admin.rpc("complete_ai_scan", {
    p_request: admission.request_id,
    p_result: result.object,
    p_model: Deno.env.get("OPENAI_MODEL") ?? Deno.env.get("AI_MODEL") ?? "gpt-4o-mini",
    p_in: 0,
    p_out: 0,
    p_cost: 0,
    p_est: true,
    p_latency: Date.now() - started,
  });
  if (settleError) {
    console.error("[ai-scan] settlement failed", settleError.code ?? "unknown");
    return json({ error: "The scan completed but could not be finalized. Please refresh your credits.", code: "unavailable" }, 503);
  }
  return json({ object: result.object, wallet: settlement?.wallet ?? admission.wallet });
});

// Centralised, server-side OpenAI client. Never imported by the mobile app.
import { costFromUsage, type ModelPrice } from "./pricing.ts";

export interface OpenAiConfig {
  keys: string[];          // [primary, next]: rotation without redeploy/app update (see docs)
  model: string;
  maxOutputTokens: number;
  timeoutMs: number;
  maxAttempts: number;
  baseUrl: string;
}
export interface OpenAiResult { object: unknown; model: string; inputTokens: number; outputTokens: number; latencyMs: number }
export class OpenAiError extends Error {
  constructor(public kind: "auth" | "rate_limit" | "timeout" | "provider" | "bad_output", msg: string,
    public usage?: { model: string; inputTokens: number; outputTokens: number }, public latencyMs?: number) { super(msg); }
}

const SYSTEM = [
  "You are the estimation engine of the Alchemize wellness app (food, nutrition and workout estimates).",
  "Use only the content provided in the user message. Do not ask questions.",
  "Reply with exactly one JSON object and nothing else. It must validate against this JSON Schema:",
].join("\n");

export type ContentPart = { type: "text"; text: string } | { type: "image_url"; image_url: { url: string; detail?: "low" | "high" | "auto" } };

export async function callOpenAi(cfg: OpenAiConfig, userParts: ContentPart[], schema: unknown,
  deps: { fetchFn: typeof fetch; sleep: (ms: number) => Promise<void>; now: () => number }): Promise<OpenAiResult> {
  const body = {
    model: cfg.model,
    messages: [
      { role: "system", content: `${SYSTEM}\n${JSON.stringify(schema)}` },
      { role: "user", content: userParts },
    ],
    response_format: { type: "json_object" },
    max_completion_tokens: cfg.maxOutputTokens,
  };
  const started = deps.now();
  let lastErr: OpenAiError | null = null;
  let keyIdx = 0;
  for (let attempt = 1; attempt <= cfg.maxAttempts; attempt++) {
    const key = cfg.keys[keyIdx];
    try {
      const res = await deps.fetchFn(`${cfg.baseUrl}/chat/completions`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(cfg.timeoutMs),
      });
      if (res.status === 401 || res.status === 403) {
        // Key rotation: fall through to the next configured key before giving up.
        if (keyIdx + 1 < cfg.keys.length) { keyIdx++; lastErr = new OpenAiError("auth", "primary key rejected"); attempt--; continue; }
        throw new OpenAiError("auth", "OpenAI rejected the server API key");
      }
      if (res.status === 429 || res.status >= 500) {
        const text = await res.text().catch(() => "");
        lastErr = new OpenAiError(res.status === 429 ? "rate_limit" : "provider", `OpenAI ${res.status}: ${text.slice(0, 200)}`);
        if (attempt < cfg.maxAttempts) { await deps.sleep(400 * 2 ** (attempt - 1)); continue; }
        throw lastErr;
      }
      if (!res.ok) throw new OpenAiError("provider", `OpenAI ${res.status}: ${(await res.text().catch(() => "")).slice(0, 300)}`);
      const data = await res.json();
      const latencyMs = deps.now() - started;
      const usage = { model: String(data?.model ?? cfg.model), inputTokens: Number(data?.usage?.prompt_tokens ?? 0), outputTokens: Number(data?.usage?.completion_tokens ?? 0) };
      const content = data?.choices?.[0]?.message?.content;
      if (data?.choices?.[0]?.finish_reason === "length") throw new OpenAiError("bad_output", "response truncated", usage, latencyMs);
      let object: unknown;
      try { object = JSON.parse(String(content ?? "")); } catch { throw new OpenAiError("bad_output", "response was not valid JSON", usage, latencyMs); }
      if (object === null || typeof object !== "object" || Array.isArray(object)) throw new OpenAiError("bad_output", "response was not a JSON object", usage, latencyMs);
      return { object, ...usage, latencyMs };
    } catch (e) {
      if (e instanceof OpenAiError) throw e;
      const timeout = (e as Error)?.name === "TimeoutError" || (e as Error)?.name === "AbortError";
      lastErr = new OpenAiError(timeout ? "timeout" : "provider", timeout ? "OpenAI request timed out" : `network error: ${(e as Error)?.message}`);
      if (attempt < cfg.maxAttempts && !timeout) { await deps.sleep(400 * 2 ** (attempt - 1)); continue; }
      throw lastErr;
    }
  }
  throw lastErr ?? new OpenAiError("provider", "OpenAI call failed");
}

export { costFromUsage };
export type { ModelPrice };

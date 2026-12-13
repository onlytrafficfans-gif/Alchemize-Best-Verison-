import { createClient } from "npm:@supabase/supabase-js@2";

type AiMessageContentPart =
  | { type: "text"; text: string }
  | { type: "image"; image: string };

type AiMessage = {
  role: "user" | "assistant" | "system";
  content: string | AiMessageContentPart[];
};

type JsonObject = Record<string, unknown>;

class HttpError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

const API_KEY = Deno.env.get("AI_API_KEY")?.trim();
const BASE_URL = (Deno.env.get("AI_BASE_URL") || "https://api.openai.com/v1")
  .replace(/\/+$/, "");
const MODEL = Deno.env.get("OPENAI_MODEL") || Deno.env.get("AI_MODEL") || "gpt-4o-mini";
const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, GET, OPTIONS",
};
const MAX_BODY_BYTES = 8 * 1024 * 1024;
const MAX_SCHEMA_BYTES = 100 * 1024;
const MAX_MESSAGES = 4;
const MAX_TEXT_CHARS = 4_000;
const MAX_IMAGE_CHARS = 6 * 1024 * 1024;
const MAX_UPSTREAM_BYTES = 2 * 1024 * 1024;
const encoder = new TextEncoder();

function jsonResponse(
  body: JsonObject,
  status = 200,
  extraHeaders: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
      ...corsHeaders,
      ...extraHeaders,
    },
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function readLimitedBody(req: Request): Promise<string> {
  const contentLength = Number(req.headers.get("content-length") || 0);
  if (Number.isFinite(contentLength) && contentLength > MAX_BODY_BYTES) {
    throw new HttpError(413, "Request body is too large");
  }

  if (
    !req.headers.get("content-type")?.toLowerCase().includes("application/json")
  ) {
    throw new HttpError(415, "Content-Type must be application/json");
  }

  const reader = req.body?.getReader();
  if (!reader) throw new HttpError(400, "Request body is required");

  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    totalBytes += value.byteLength;
    if (totalBytes > MAX_BODY_BYTES) {
      void reader.cancel().catch(() => {});
      throw new HttpError(413, "Request body is too large");
    }
    chunks.push(value);
  }

  const bytes = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

function validatePayload(payload: unknown): {
  messages: AiMessage[];
  schema: JsonObject;
} {
  if (
    !isRecord(payload) || !Array.isArray(payload.messages) ||
    !isRecord(payload.schema)
  ) {
    throw new HttpError(400, "Both messages and schema are required");
  }
  if (payload.messages.length < 1 || payload.messages.length > MAX_MESSAGES) {
    throw new HttpError(400, "The messages list is invalid");
  }
  if (payload.schema.type !== "object") {
    throw new HttpError(400, "The response schema must describe an object");
  }
  if (
    encoder.encode(JSON.stringify(payload.schema)).byteLength > MAX_SCHEMA_BYTES
  ) {
    throw new HttpError(413, "The response schema is too large");
  }

  let totalTextChars = 0;
  let totalImageChars = 0;
  const messages = payload.messages.map((rawMessage): AiMessage => {
    if (
      !isRecord(rawMessage) ||
      !["user", "assistant", "system"].includes(String(rawMessage.role))
    ) {
      throw new HttpError(400, "A message has an invalid role");
    }
    const role = rawMessage.role as AiMessage["role"];
    const content = rawMessage.content;

    if (typeof content === "string") {
      totalTextChars += content.length;
      return { role, content };
    }
    if (!Array.isArray(content) || content.length < 1 || content.length > 8) {
      throw new HttpError(400, "A message has invalid content");
    }

    const parts = content.map((rawPart): AiMessageContentPart => {
      if (!isRecord(rawPart)) {
        throw new HttpError(400, "A content part is invalid");
      }
      if (rawPart.type === "text" && typeof rawPart.text === "string") {
        totalTextChars += rawPart.text.length;
        return { type: "text", text: rawPart.text };
      }
      if (rawPart.type === "image" && typeof rawPart.image === "string") {
        totalImageChars += rawPart.image.length;
        const image = rawPart.image;
        const dataUrlPattern =
          /^data:image\/(jpeg|png|webp|gif);base64,[A-Za-z0-9+/]+={0,2}$/;
        const base64Pattern = /^[A-Za-z0-9+/]+={0,2}$/;
        if (!dataUrlPattern.test(image) && !base64Pattern.test(image)) {
          throw new HttpError(
            400,
            "An image must be base64-encoded image data",
          );
        }
        return { type: "image", image };
      }
      throw new HttpError(400, "A content part has an unsupported type");
    });
    return { role, content: parts };
  });

  if (totalTextChars > MAX_TEXT_CHARS) {
    throw new HttpError(413, "The text content is too large");
  }
  if (totalImageChars > MAX_IMAGE_CHARS) {
    throw new HttpError(413, "The image content is too large");
  }

  return { messages, schema: payload.schema };
}

function toOpenAiContent(content: AiMessage["content"]): unknown {
  if (typeof content === "string") return content;
  return content.map((part) => {
    if (part.type === "image") {
      const image = part.image;
      const url = image.startsWith("data:")
        ? image
        : `data:image/jpeg;base64,${image}`;
      return { type: "image_url", image_url: { url } };
    }
    return { type: "text", text: part.text };
  });
}

function buildMessages(
  messages: AiMessage[],
  schema: JsonObject,
): Array<Record<string, unknown>> {
  const system = [
    "You are a precise assistant for the Alchemize wellness app.",
    "Respond with a single JSON object only — no prose, no markdown fences.",
    "The JSON must validate against this JSON Schema:",
    JSON.stringify(schema),
  ].join("\n");

  return [
    { role: "system", content: system },
    ...messages.map((message) => ({
      role: message.role === "system" ? "user" : message.role,
      content: toOpenAiContent(message.content),
    })),
  ];
}

function parseJsonContent(raw: unknown): unknown {
  const text = String(raw || "").trim();
  try {
    return JSON.parse(text);
  } catch {
    const start = text.indexOf("{");
    const end = text.lastIndexOf("}");
    if (start >= 0 && end > start) {
      return JSON.parse(text.slice(start, end + 1));
    }
    throw new Error("The AI response was not valid JSON");
  }
}

type EdgeContext = {
  userClaims?: { id?: string } | null;
  supabaseAdmin: {
    rpc: (name: string, args?: Record<string, unknown>) => PromiseLike<{
      data: unknown;
      error: { code?: string } | null;
    }>;
  };
};

async function handleRequest(
  req: Request,
  ctx: EdgeContext,
): Promise<Response> {
  const url = new URL(req.url);
  if (req.method === "GET" && url.pathname.endsWith("/health")) {
    return jsonResponse({
      status: "ok",
      configured: Boolean(API_KEY),
      model: MODEL,
    });
  }
  if (req.method !== "POST" || !url.pathname.endsWith("/api/ai/object")) {
    return jsonResponse({ error: "Not found" }, 404);
  }
  if (!API_KEY) {
    return jsonResponse({ error: "AI service is not configured" }, 503);
  }

  let payload: unknown;
  try {
    payload = JSON.parse(await readLimitedBody(req));
  } catch (error) {
    if (error instanceof HttpError) {
      return jsonResponse({ error: error.message }, error.status);
    }
    return jsonResponse({ error: "Invalid JSON body" }, 400);
  }

  let validated: ReturnType<typeof validatePayload>;
  try {
    validated = validatePayload(payload);
  } catch (error) {
    if (error instanceof HttpError) {
      return jsonResponse({ error: error.message }, error.status);
    }
    return jsonResponse({ error: "Invalid AI request" }, 400);
  }

  const userId = ctx.userClaims?.id;
  if (!userId) return jsonResponse({ error: "Unauthorized" }, 401);

  const { data: allowed, error: rateLimitError } = await ctx.supabaseAdmin.rpc(
    "consume_ai_request",
    {
      p_user_id: userId,
    },
  );
  if (rateLimitError) {
    console.error(
      "[AI] Rate-limit check failed",
      rateLimitError.code || "unknown",
    );
    return jsonResponse(
      { error: "AI service is temporarily unavailable" },
      503,
    );
  }
  if (allowed !== true) {
    return jsonResponse(
      { error: "Rate limit exceeded. Try again in one minute." },
      429,
      {
        "Retry-After": "60",
      },
    );
  }

  let upstream: Response;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 60_000);
  try {
    upstream = await fetch(`${BASE_URL}/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${API_KEY}`,
      },
      body: JSON.stringify({
        model: MODEL,
        messages: buildMessages(validated.messages, validated.schema),
        response_format: { type: "json_object" },
        max_completion_tokens: 700,
      }),
      signal: controller.signal,
    });
  } catch {
    return jsonResponse({ error: "Could not reach the AI provider" }, 502);
  } finally {
    clearTimeout(timeout);
  }

  if (!upstream.ok) {
    console.error("[AI] Provider returned status", upstream.status);
    return jsonResponse({ error: "The AI provider returned an error" }, 502);
  }

  try {
    const responseText = await upstream.text();
    if (encoder.encode(responseText).byteLength > MAX_UPSTREAM_BYTES) {
      return jsonResponse({ error: "The AI response was too large" }, 502);
    }
    const data = JSON.parse(responseText);
    const content = data?.choices?.[0]?.message?.content;
    if (typeof content !== "string") {
      throw new Error("Missing response content");
    }
    return jsonResponse({ object: parseJsonContent(content) });
  } catch {
    return jsonResponse({ error: "The AI response could not be parsed" }, 502);
  }
}

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SUPABASE_PUBLIC_KEY = Deno.env.get("SUPABASE_ANON_KEY") ||
  Deno.env.get("SUPABASE_PUBLISHABLE_KEY")!;
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const supabaseAdmin = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: corsHeaders });

  // This provider endpoint is an internal worker. Only ai-scan may reach it, after the
  // authenticated user has passed the server-side credit, subscription, rate, and budget checks.
  if (req.method === "POST" && (!SUPABASE_SERVICE_ROLE_KEY || req.headers.get("x-alchemize-internal-key") !== SUPABASE_SERVICE_ROLE_KEY)) {
    return jsonResponse({ error: "Not found" }, 404);
  }

  const authorization = req.headers.get("Authorization") || "";
  if (!authorization.startsWith("Bearer ")) {
    return jsonResponse({ error: "Unauthorized" }, 401);
  }
  const userClient = createClient(SUPABASE_URL, SUPABASE_PUBLIC_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { Authorization: authorization } },
  });
  const token = authorization.replace(/^Bearer\s+/i, "").trim();
  const { data: { user }, error } = await userClient.auth.getUser(token);
  if (error || !user) return jsonResponse({ error: "Unauthorized" }, 401);

  return handleRequest(req, {
    userClaims: { id: user.id },
    supabaseAdmin,
  });
});

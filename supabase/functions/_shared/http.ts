export const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, content-type, x-client-info, apikey, x-cron-secret",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
export const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });
export function bearer(req: Request): string | null {
  const h = req.headers.get("authorization") ?? "";
  return h.toLowerCase().startsWith("bearer ") ? h.slice(7).trim() : null;
}
export async function readJson(req: Request, maxBytes: number): Promise<any> {
  const len = Number(req.headers.get("content-length") ?? 0);
  if (len > maxBytes) throw Object.assign(new Error("payload too large"), { status: 413 });
  const text = await req.text();
  if (text.length > maxBytes) throw Object.assign(new Error("payload too large"), { status: 413 });
  try { return JSON.parse(text); } catch { throw Object.assign(new Error("invalid JSON"), { status: 400 }); }
}

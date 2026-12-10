// POST /functions/v1/admin-api { action, ...params } — admin identity comes ONLY from the verified JWT; the role check
// happens again inside every SQL function. All mutations are audit-logged by the database functions.
import { bearer, json, readJson, CORS } from "../_shared/http.ts";

export interface AdminDeps { rpc(fn: string, args: Record<string, unknown>): Promise<any>; getUserId(token: string): Promise<string | null>; }

export async function handleAdmin(req: Request, d: AdminDeps): Promise<Response> {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  if (req.method !== "POST") return json(405, { error: "method not allowed" });
  const token = bearer(req); const uid = token ? await d.getUserId(token) : null;
  if (!uid) return json(401, { error: "unauthenticated" });
  let b: any; try { b = await readJson(req, 64 * 1024); } catch (e) { return json((e as any).status ?? 400, { error: (e as Error).message }); }
  const isAdmin = await d.rpc("admin_is_admin", { p_user: uid });
  if (b?.action === "whoami") return json(200, { admin: !!isAdmin });
  if (!isAdmin) return json(403, { error: "forbidden" });
  try {
    switch (b.action) {
      case "overview": return json(200, await d.rpc("admin_overview", { p_admin: uid }));
      case "list_users": return json(200, await d.rpc("admin_list_users", { p_admin: uid, p_search: b.search ?? null, p_limit: b.limit ?? 50, p_offset: b.offset ?? 0 }));
      case "user_detail": return json(200, await d.rpc("admin_user_detail", { p_admin: uid, p_user: b.user_id }));
      case "adjust_credits": return json(200, await d.rpc("admin_adjust_credits", { p_admin: uid, p_user: b.user_id, p_amount: b.amount, p_reason: b.reason, p_kind: b.kind ?? "adjustment", p_expires_days: b.expires_days ?? null }));
      case "update_settings": return json(200, await d.rpc("admin_update_settings", { p_admin: uid, p_patch: b.patch ?? {} }));
      case "set_scanner": return json(200, await d.rpc("admin_update_settings", { p_admin: uid, p_patch: { scanner_enabled: !!b.enabled, scanner_disabled_reason: b.enabled ? null : (b.reason ?? "Disabled by administrator") } }));
      case "upsert_plan": return json(200, await d.rpc("admin_upsert_plan", { p_admin: uid, p_plan: b.plan }));
      case "upsert_package": return json(200, await d.rpc("admin_upsert_package", { p_admin: uid, p_pkg: b.package }));
      case "set_user_disabled": return json(200, await d.rpc("admin_set_user_disabled", { p_admin: uid, p_user: b.user_id, p_disabled: !!b.disabled, p_reason: b.reason }));
      case "export": return json(200, await d.rpc("admin_export", { p_admin: uid, p_kind: b.kind, p_since: b.since ?? undefined }));
      default: return json(400, { error: "unknown action" });
    }
  } catch (e) { return json(400, { error: (e as Error).message }); }
}

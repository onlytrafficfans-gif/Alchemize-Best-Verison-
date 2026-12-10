// POST /functions/v1/iap-verify  { signed_transactions: string[] }
// The app sends StoreKit 2 signed transactions (JWS). Nothing is granted from the client's word: each JWS is verified
// against Apple's certificate chain, bound to this user via appAccountToken, then applied idempotently in the database.
import { bearer, json, readJson, CORS } from "../_shared/http.ts";
import { verifyAppleJws, type AppleTransaction, type VerifyOptions } from "../_shared/apple.ts";

export interface IapDeps {
  rpc(fn: string, args: Record<string, unknown>): Promise<any>;
  getUserId(token: string): Promise<string | null>;
  env(name: string): string | undefined;
  verify?: (jws: string) => AppleTransaction;   // injectable for tests that use a synthetic root
  verifyOptions?: VerifyOptions;
}

export const iso = (ms?: number) => (typeof ms === "number" ? new Date(ms).toISOString() : null);

export async function handleIapVerify(req: Request, d: IapDeps): Promise<Response> {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  if (req.method !== "POST") return json(405, { error: "method not allowed" });
  const token = bearer(req);
  const userId = token ? await d.getUserId(token) : null;
  if (!userId) return json(401, { error: "Please sign in.", code: "unauthenticated" });
  let body: any;
  try { body = await readJson(req, 256 * 1024); } catch (e) { return json((e as any).status ?? 400, { error: (e as Error).message }); }
  const list: unknown = body?.signed_transactions;
  if (!Array.isArray(list) || list.length === 0 || list.length > 50 || !list.every((s) => typeof s === "string")) {
    return json(400, { error: "signed_transactions must be 1-50 JWS strings", code: "bad_request" });
  }
  const bundleId = d.env("APPLE_BUNDLE_ID") ?? "app.repo.alchemize-level-up";
  const allowSandbox = d.env("APPLE_ALLOW_SANDBOX") !== "false";
  const verify = d.verify ?? ((j: string) => verifyAppleJws<AppleTransaction>(j, d.verifyOptions));

  const results: any[] = []; let lastWallet: any = null;
  const txs: AppleTransaction[] = []; 
  for (const jws of list as string[]) {
    try {
      const t = verify(jws);
      if (t.bundleId !== bundleId) throw new Error("wrong bundle id");
      if (t.environment === "Sandbox" && !allowSandbox) throw new Error("sandbox purchases are not accepted");
      if (!t.appAccountToken || t.appAccountToken.toLowerCase() !== userId.toLowerCase()) throw new Error("purchase belongs to another account");
      txs.push(t);
    } catch (e) { results.push({ ok: false, error: (e as Error).message }); }
  }
  txs.sort((a, b) => a.purchaseDate - b.purchaseDate);
  for (const t of txs) {
    try {
      if (t.revocationDate) {
        const r = await d.rpc("revoke_store_transaction", { p_provider: "apple", p_tx: t.transactionId, p_reason: "refund" });
        lastWallet = r.wallet ?? lastWallet; results.push({ ok: true, transaction_id: t.transactionId, status: "revoked" }); continue;
      }
      const r = await d.rpc("apply_store_purchase", { p_user: userId, p_provider: "apple", p_product_id: t.productId, p_tx: t.transactionId,
        p_orig: t.originalTransactionId, p_purchased: iso(t.purchaseDate), p_expires: iso(t.expiresDate), p_auto_renew: true, p_env: t.environment });
      if (r.wallet) lastWallet = r.wallet;
      results.push({ ok: r.status !== "rejected", transaction_id: t.transactionId, status: r.status, code: r.code, credits: r.credits });
    } catch (e) { console.error("[iap-verify]", (e as Error).message); results.push({ ok: false, transaction_id: t.transactionId, error: "could not apply purchase" }); }
  }
  if (!lastWallet) lastWallet = await d.rpc("get_wallet_for", { p_user: userId });
  const anyOk = results.some((r) => r.ok);
  return json(anyOk ? 200 : 422, { results, wallet: lastWallet });
}

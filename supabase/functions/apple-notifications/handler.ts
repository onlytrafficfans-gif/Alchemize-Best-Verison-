// POST /functions/v1/apple-notifications — App Store Server Notifications V2 endpoint (set this URL in App Store Connect).
import { json, readJson, CORS } from "../_shared/http.ts";
import { verifyAppleJws, type AppleNotification, type AppleTransaction, type VerifyOptions } from "../_shared/apple.ts";
import { iso } from "../iap-verify/handler.ts";

export interface NotifDeps {
  rpc(fn: string, args: Record<string, unknown>): Promise<any>;
  env(name: string): string | undefined;
  verifyOptions?: VerifyOptions;
}

export async function handleAppleNotification(req: Request, d: NotifDeps): Promise<Response> {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  if (req.method !== "POST") return json(405, { error: "method not allowed" });
  let body: any;
  try { body = await readJson(req, 512 * 1024); } catch (e) { return json((e as any).status ?? 400, { error: (e as Error).message }); }
  let n: AppleNotification;
  try { n = verifyAppleJws<AppleNotification>(String(body?.signedPayload ?? ""), d.verifyOptions); }
  catch (e) { return json(401, { error: `signature verification failed: ${(e as Error).message}` }); }   // never process unsigned input
  const bundleId = d.env("APPLE_BUNDLE_ID") ?? "app.repo.alchemize-level-up";
  if (n.data?.bundleId && n.data.bundleId !== bundleId) return json(200, { ignored: "other app" });

  const seen = await d.rpc("record_webhook_event", { p_provider: "apple", p_event: n.notificationUUID, p_type: n.notificationType, p_subtype: n.subtype ?? null });
  if (seen === "duplicate") return json(200, { duplicate: true });
  try {
    const tx: AppleTransaction | null = n.data?.signedTransactionInfo ? verifyAppleJws<AppleTransaction>(n.data.signedTransactionInfo, d.verifyOptions) : null;
    let outcome: any = { status: "ignored" };
    const type = n.notificationType, sub = n.subtype ?? "";
    const owner = async (t: AppleTransaction) => t.appAccountToken?.toLowerCase() ?? (await d.rpc("lookup_store_owner", { p_provider: "apple", p_orig: t.originalTransactionId }));

    if (tx && (type === "SUBSCRIBED" || type === "DID_RENEW" || type === "OFFER_REDEEMED" || type === "ONE_TIME_CHARGE" ||
        (type === "DID_CHANGE_RENEWAL_PREF" && sub === "UPGRADE"))) {
      const uid = await owner(tx);
      if (!uid) throw new Error("no account found for this transaction (appAccountToken missing); will reconcile when the app verifies it");
      outcome = await d.rpc("apply_store_purchase", { p_user: uid, p_provider: "apple", p_product_id: tx.productId, p_tx: tx.transactionId,
        p_orig: tx.originalTransactionId, p_purchased: iso(tx.purchaseDate), p_expires: iso(tx.expiresDate), p_auto_renew: true, p_env: tx.environment });
    } else if (tx && type === "DID_FAIL_TO_RENEW") {
      outcome = await d.rpc("apply_subscription_state", { p_provider: "apple", p_orig: tx.originalTransactionId, p_event: sub === "GRACE_PERIOD" ? "grace" : "renewal_failed" });
    } else if (tx && (type === "EXPIRED" || type === "GRACE_PERIOD_EXPIRED")) {
      outcome = await d.rpc("apply_subscription_state", { p_provider: "apple", p_orig: tx.originalTransactionId, p_event: "expired" });
    } else if (tx && type === "DID_CHANGE_RENEWAL_STATUS") {
      outcome = await d.rpc("apply_subscription_state", { p_provider: "apple", p_orig: tx.originalTransactionId, p_event: sub === "AUTO_RENEW_DISABLED" ? "auto_renew_off" : "auto_renew_on" });
    } else if (tx && (type === "REFUND" || type === "REVOKE")) {
      outcome = await d.rpc("revoke_store_transaction", { p_provider: "apple", p_tx: tx.transactionId, p_reason: type === "REFUND" ? "refund" : "revoke" });
    }
    await d.rpc("finish_webhook_event", { p_provider: "apple", p_event: n.notificationUUID, p_status: outcome.status === "ignored" ? "ignored" : "processed", p_error: null });
    return json(200, { ok: true, type, subtype: sub || null, status: outcome.status });
  } catch (e) {
    await d.rpc("finish_webhook_event", { p_provider: "apple", p_event: n.notificationUUID, p_status: "failed", p_error: (e as Error).message }).catch(() => {});
    console.error("[apple-notifications]", n.notificationType, (e as Error).message);
    return json(500, { error: "processing failed" });   // non-2xx makes Apple retry
  }
}

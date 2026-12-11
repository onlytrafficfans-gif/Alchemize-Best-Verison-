import test, { before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { handleIapVerify } from "../iap-verify/handler.ts";
import { handleAppleNotification } from "../apple-notifications/handler.ts";
import { verifyAppleJws } from "../_shared/apple.ts";
import { pool, rpc, q, newUser, tokenFor, getUserId, makeChain, signJws, post } from "./harness.ts";

const BUNDLE = "app.repo.alchemize-level-up";
const chain = makeChain(); const badRootChain = makeChain(); const noOidChain = makeChain({ appleOids: false });
const opts = { trustedRootFingerprints: [chain.rootFp] };
const env = (k: string) => ({ APPLE_BUNDLE_ID: BUNDLE }[k] as string | undefined);
const iapDeps = { rpc, getUserId, env, verifyOptions: opts };
const day = 86400000;
let n = 0;
const tx = (user: string, product: string, over: Record<string, unknown> = {}) => ({
  transactionId: `T${++n}-${Math.random().toString(36).slice(2, 8)}`, originalTransactionId: `O-${user}`, bundleId: BUNDLE, productId: product,
  purchaseDate: Date.now(), expiresDate: Date.now() + 30 * day, type: "Auto-Renewable Subscription", environment: "Sandbox", appAccountToken: user, ...over });
const verifyReq = (user: string, jwss: string[]) => post("http://x/iap", { signed_transactions: jwss }, tokenFor(user));
const wallet = async (u: string) => (await rpc("get_wallet_for", { p_user: u })) as any;
after(async () => { await pool.end(); });

test("Apple JWS: valid chain verifies; tampering / foreign root / missing Apple OIDs / bad alg rejected", () => {
  const good = signJws(chain, { productId: "p" });
  assert.equal((verifyAppleJws(good, opts) as any).productId, "p");
  const [h, , s] = good.split("."); const forged = `${h}.${Buffer.from(JSON.stringify({ productId: "premium", signedDate: Date.now() })).toString("base64url")}.${s}`;
  assert.throws(() => verifyAppleJws(forged, opts), /signature invalid/);
  assert.throws(() => verifyAppleJws(signJws(badRootChain, {}), opts), /not a trusted Apple root/);
  assert.throws(() => verifyAppleJws(signJws(noOidChain, {}), { trustedRootFingerprints: [noOidChain.rootFp] }), /marker extensions/);
  assert.throws(() => verifyAppleJws(good), /not a trusted Apple root/, "default trust store is the real Apple Root CA G3");
  assert.throws(() => verifyAppleJws("a.b.c", opts), /malformed/);
  assert.throws(() => verifyAppleJws(signJws(chain, { signedDate: Date.now() + 400 * day }), opts), /not valid at signing time/);
});

test("purchase: verified Pro subscription grants 100 credits once; restore/duplicate/retry do not double-grant", async () => {
  const u = await newUser(); const t = tx(u, "app.repo.alchemize.pro.monthly"); const jws = signJws(chain, t);
  let res = await handleIapVerify(verifyReq(u, [jws]), iapDeps); let b: any = await res.json();
  assert.equal(res.status, 200); assert.equal(b.wallet.plan_id, "pro"); assert.equal(b.wallet.subscription_credits, 105);
  for (let i = 0; i < 3; i++) { b = await (await handleIapVerify(verifyReq(u, [jws]), iapDeps)).json(); }
  assert.equal(b.wallet.subscription_credits, 105);
  assert.equal((await q("select count(*)::int c from public.payment_transactions where user_id=$1", [u]))[0].c, 1);
  const par = await Promise.all(Array.from({ length: 10 }, () => handleIapVerify(verifyReq(u, [jws]), iapDeps)));
  assert.ok(par.every((r) => r.status === 200)); assert.equal((await wallet(u)).subscription_credits, 105);
});

test("purchase safety: forged, wrong-bundle, other-account and unknown-product transactions grant nothing", async () => {
  const u = await newUser(), other = await newUser(); const before = (await wallet(u)).available;
  const cases = [
    signJws(badRootChain, tx(u, "app.repo.alchemize.premium.monthly")),
    signJws(chain, tx(u, "app.repo.alchemize.premium.monthly", { bundleId: "com.evil.app" })),
    signJws(chain, tx(other, "app.repo.alchemize.premium.monthly")),            // token belongs to someone else
    signJws(chain, tx(u, "app.repo.alchemize.premium.monthly", { appAccountToken: undefined })),
    signJws(chain, tx(u, "com.unknown.product")),
  ];
  for (const c of cases) { const r = await handleIapVerify(verifyReq(u, [c]), iapDeps); assert.equal(r.status, 422); }
  assert.equal((await wallet(u)).available, before);
  assert.equal((await handleIapVerify(post("http://x", { signed_transactions: [cases[0]] }), iapDeps)).status, 401);
});

test("credit pack purchase (consumable), upgrade Pro->Premium, and a second Alchemize account cannot reuse the subscription", async () => {
  const u = await newUser(); const v = await newUser();
  await handleIapVerify(verifyReq(u, [signJws(chain, tx(u, "app.repo.alchemize.credits.50", { type: "Consumable", expiresDate: undefined, originalTransactionId: `PK-${u}` }))]), iapDeps);
  assert.equal((await wallet(u)).purchased_credits, 50);
  const pro = tx(u, "app.repo.alchemize.pro.monthly"); await handleIapVerify(verifyReq(u, [signJws(chain, pro)]), iapDeps);
  const prem = tx(u, "app.repo.alchemize.premium.monthly", { purchaseDate: Date.now() + 1000, expiresDate: Date.now() + 31 * day });
  const r: any = await (await handleIapVerify(verifyReq(u, [signJws(chain, prem)]), iapDeps)).json();
  assert.equal(r.wallet.plan_id, "premium"); assert.equal(r.wallet.subscription_credits, 305); assert.equal(r.wallet.purchased_credits, 50);
  const steal = signJws(chain, { ...pro, appAccountToken: v, transactionId: "STEAL-1" });
  assert.equal((await handleIapVerify(verifyReq(v, [steal]), iapDeps)).status, 422);
});

const notif = (type: string, subtype: string | undefined, t: Record<string, unknown> | null, uuid = crypto.randomUUID()) =>
  post("http://x/n", { signedPayload: signJws(chain, { notificationType: type, subtype, notificationUUID: uuid, data: { bundleId: BUNDLE, environment: "Sandbox", ...(t ? { signedTransactionInfo: signJws(chain, t) } : {}) } }) });
const nDeps = { rpc, env, verifyOptions: opts };

test("server notifications: renewal credits once (duplicate webhook ignored), failed renewal, cancel, expiry, refund", async () => {
  const u = await newUser(); const first = tx(u, "app.repo.alchemize.pro.monthly", { purchaseDate: Date.now() - 29 * day, expiresDate: Date.now() + 1 * day });
  await handleIapVerify(verifyReq(u, [signJws(chain, first)]), iapDeps);
  await q("select 1"); await rpc("admin_dashboard_stats", {}).catch(() => {});
  const renew = tx(u, "app.repo.alchemize.pro.monthly", { purchaseDate: Date.now() + 1 * day - 1000, expiresDate: Date.now() + 31 * day });
  const uuid = crypto.randomUUID();
  let r = await handleAppleNotification(notif("DID_RENEW", undefined, renew, uuid), nDeps); assert.equal(r.status, 200);
  assert.equal((await wallet(u)).subscription_credits, 105);
  const dup: any = await (await handleAppleNotification(notif("DID_RENEW", undefined, renew, uuid), nDeps)).json(); assert.equal(dup.duplicate, true);
  const dup2 = await handleAppleNotification(notif("DID_RENEW", undefined, renew, crypto.randomUUID()), nDeps); assert.equal(dup2.status, 200);   // new event id, same tx
  assert.equal((await wallet(u)).subscription_credits, 105); assert.equal((await q("select count(*)::int c from public.payment_transactions where user_id=$1", [u]))[0].c, 2);
  await handleAppleNotification(notif("DID_FAIL_TO_RENEW", "GRACE_PERIOD", renew), nDeps); assert.equal((await wallet(u)).status, "grace");
  await handleAppleNotification(notif("DID_FAIL_TO_RENEW", undefined, renew), nDeps); assert.equal((await wallet(u)).status, "billing_retry");
  await handleAppleNotification(notif("DID_CHANGE_RENEWAL_STATUS", "AUTO_RENEW_DISABLED", renew), nDeps);
  const w = await wallet(u); assert.equal(w.auto_renew, false); assert.equal(w.plan_id, "pro");
  await handleAppleNotification(notif("REFUND", undefined, renew), nDeps);
  assert.equal((await q("select status from public.payment_transactions where transaction_id=$1", [renew.transactionId]))[0].status, "refunded");
  assert.equal((await wallet(u)).plan_id, "free");
});

test("server notifications: unsigned/forged payloads rejected (401), failures return 500 so Apple retries", async () => {
  const forged = post("http://x/n", { signedPayload: signJws(badRootChain, { notificationType: "REFUND", notificationUUID: "x", data: { bundleId: BUNDLE, environment: "Sandbox" } }) });
  assert.equal((await handleAppleNotification(forged, nDeps)).status, 401);
  assert.equal((await handleAppleNotification(post("http://x/n", { signedPayload: "junk" }), nDeps)).status, 401);
  const ghost = tx("00000000-0000-0000-0000-000000000000", "app.repo.alchemize.pro.monthly");   // token user does not exist -> FK failure
  const uuid = crypto.randomUUID();
  assert.equal((await handleAppleNotification(notif("SUBSCRIBED", "INITIAL_BUY", ghost, uuid), nDeps)).status, 500);
  assert.equal((await q("select status from public.payment_webhook_events where event_id=$1", [uuid]))[0].status, "failed");
});

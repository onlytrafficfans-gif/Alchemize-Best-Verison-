import test, { before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { handleAiScan, type ScanDeps } from "../ai-scan/handler.ts";
import { pool, rpc, q, newUser, tokenFor, getUserId, resetSettings, startFakeOpenAi, post, jpegWithExif, type Fake } from "./harness.ts";

let fake: Fake;
const envBase = (over: Record<string, string> = {}) => (k: string) => ({ OPENAI_API_KEY: "sk-test", OPENAI_MODEL: "fake-model", OPENAI_BASE_URL: fake.url, ...over } as Record<string, string>)[k];
const deps = (over: Record<string, string> = {}): ScanDeps => ({
  rpc, getUserId, env: envBase(over), fetchFn: fetch, sleep: async () => {}, now: () => Date.now(),
  getSettings: async () => (await q("select max_output_tokens, max_image_mb::float as max_image_mb from public.ai_budget_settings"))[0],
  getModelPrice: async (m) => (await q("select input_usd_per_mtok::float as input_usd_per_mtok, output_usd_per_mtok::float as output_usd_per_mtok from public.ai_model_pricing where model=$1", [m]))[0] ?? null,
  getEstCost: async (f) => Number((await q("select est_cost_usd from public.ai_feature_costs where feature=$1", [f]))[0].est_cost_usd),
});
const textReq = (token: string, key: string, feature = "meal_text") =>
  post("http://x/ai-scan", { feature, idempotency_key: key, schema: { type: "object" }, messages: [{ role: "user", content: "a bowl of oatmeal" }] }, token);
const photoReq = (token: string, key: string, b64: string) =>
  post("http://x/ai-scan", { feature: "food_photo", idempotency_key: key, schema: { type: "object" }, messages: [{ role: "user", content: [{ type: "text", text: "what is this" }, { type: "image", image: b64 }] }] }, token);

before(async () => { fake = await startFakeOpenAi(); });
after(async () => { await fake.close(); await pool.end(); });
beforeEach(async () => { await resetSettings(); fake.mode = "ok"; fake.hits = 0; fake.bodies = []; fake.auths = []; });

test("success: real HTTP call, credit deducted, cost computed from token usage, result stored", async () => {
  const u = await newUser();
  const res = await handleAiScan(textReq(tokenFor(u), "key-success-001"), deps());
  assert.equal(res.status, 200);
  const body: any = await res.json();
  assert.equal(body.object.foods[0].name, "apple");
  assert.equal(body.wallet.available, 4);
  assert.equal(body.wallet.total_consumed, 1);
  const [u1] = await q("select cost_usd::float as c, input_tokens, output_tokens, success from public.ai_usage_records where user_id=$1", [u]);
  assert.equal(u1.input_tokens, 1000); assert.ok(Math.abs(u1.c - (1000 * 1 + 200 * 4) / 1e6) < 1e-9); assert.equal(u1.success, true);
  assert.equal(fake.bodies[0].max_completion_tokens, 700);
  assert.equal(fake.auths[0], "Bearer sk-test");
  const [s] = await q("select status, result from public.ai_scan_requests where user_id=$1", [u]); assert.equal(s.status, "succeeded"); assert.ok(s.result.foods);
});

test("unauthenticated and malformed requests never reach the provider", async () => {
  assert.equal((await handleAiScan(textReq("", "key-unauth-0001"), deps())).status, 401);
  const u = await newUser();
  assert.equal((await handleAiScan(post("http://x", { feature: "nope", idempotency_key: "key-bad-feature", schema: {}, messages: [{ role: "user", content: "x" }] }, tokenFor(u)), deps())).status, 400);
  assert.equal((await handleAiScan(textReq(tokenFor(u), "k"), deps())).status, 400);
  assert.equal(fake.hits, 0);
});

test("insufficient credits: rejected with 402 BEFORE contacting OpenAI", async () => {
  const u = await newUser();
  for (let i = 0; i < 5; i++) { const r = await handleAiScan(textReq(tokenFor(u), `key-drain-00${i}`), deps()); assert.equal(r.status, 200, `drain ${i}: ${await r.text()}`); }
  const hitsBefore = fake.hits;
  const res = await handleAiScan(textReq(tokenFor(u), "key-drain-006"), deps());
  assert.equal(res.status, 402); assert.equal(((await res.json()) as any).code, "insufficient_credits");
  assert.equal(fake.hits, hitsBefore, "provider must not be called");
});

test("provider failure: credit released, 502, provider usage recorded as failed, retry succeeds", async () => {
  const u = await newUser(); fake.mode = "500";
  const res = await handleAiScan(textReq(tokenFor(u), "key-fail-0001"), deps());
  assert.equal(res.status, 502);
  const b: any = await res.json(); assert.equal(b.wallet.available, 5); assert.equal(b.wallet.total_consumed, 0); assert.equal(b.wallet.reserved_credits, 0);
  assert.equal(fake.hits, 2, "one controlled retry");
  assert.equal((await q("select status from public.ai_scan_requests where user_id=$1", [u]))[0].status, "failed");
  fake.mode = "ok";
  assert.equal((await handleAiScan(textReq(tokenFor(u), "key-fail-0002"), deps())).status, 200);
});

test("malformed provider output: credits released but token cost still tracked", async () => {
  const u = await newUser(); fake.mode = "badjson";
  const res = await handleAiScan(textReq(tokenFor(u), "key-badjson-01"), deps());
  assert.equal(res.status, 502); assert.equal(((await res.json()) as any).wallet.available, 5);
  const [r] = await q("select cost_usd::float as c, success from public.ai_usage_records where user_id=$1", [u]);
  assert.equal(r.success, false); assert.ok(r.c > 0, "failed-but-billed call is recorded");
});

test("idempotency: same key replays stored result without a second provider call or charge", async () => {
  const u = await newUser();
  await handleAiScan(textReq(tokenFor(u), "key-idem-00001"), deps());
  const hits = fake.hits;
  const again: any = await (await handleAiScan(textReq(tokenFor(u), "key-idem-00001"), deps())).json();
  assert.equal(again.replay, true); assert.equal(again.wallet.available, 4); assert.equal(fake.hits, hits);
});

test("simultaneous scans cannot overspend: 1 credit, 8 parallel requests -> exactly one provider call", async () => {
  const u = await newUser();
  await q("update public.credit_grants set amount=1, remaining=1 where user_id=$1", [u]);
  await q("update public.ai_budget_settings set per_user_concurrent=50");
  const rs = await Promise.all(Array.from({ length: 8 }, (_, i) => handleAiScan(textReq(tokenFor(u), `key-par-0000${i}`), deps())));
  const codes = rs.map((r) => r.status).sort();
  assert.deepEqual(codes, [200, 402, 402, 402, 402, 402, 402, 402]);
  assert.equal(fake.hits, 1);
});

test("photo: EXIF/GPS metadata is stripped before leaving the server; oversize & non-images rejected", async () => {
  const u = await newUser();
  const jpg = jpegWithExif();
  assert.ok(jpg.includes("SECRET-GPS"));
  const res = await handleAiScan(photoReq(tokenFor(u), "key-photo-0001", jpg.toString("base64")), deps());
  assert.equal(res.status, 200);
  const sent = JSON.stringify(fake.bodies[0]);
  const url: string = fake.bodies[0].messages[1].content.find((p: any) => p.type === "image_url").image_url.url;
  assert.ok(url.startsWith("data:image/jpeg;base64,"));
  assert.ok(!Buffer.from(url.split(",")[1], "base64").includes("SECRET-GPS"), "EXIF removed");
  assert.ok(!sent.includes("SECRET-GPS"));
  const hits = fake.hits;
  assert.equal((await handleAiScan(photoReq(tokenFor(u), "key-photo-0002", Buffer.from("hello world, not an image").toString("base64")), deps())).status, 400);
  const big = Buffer.concat([jpg.subarray(0, 2), Buffer.alloc(5 * 1024 * 1024, 1)]);
  assert.equal((await handleAiScan(photoReq(tokenFor(u), "key-photo-0003", big.toString("base64")), deps())).status, 413);
  assert.equal(fake.hits, hits);
  assert.equal((await q("select count(*)::int c from public.ai_scan_requests where user_id=$1 and status='succeeded'", [u]))[0].c, 1);
});

test("global budget: hard stop before provider call; alerts at 50/75/90/100", async () => {
  const u = await newUser(); await q("update public.ai_budget_settings set daily_budget_usd=0.0100, monthly_budget_usd=500");
  await q("delete from public.budget_alerts"); await q("delete from public.ai_usage_records"); await q("update public.ai_feature_costs set est_cost_usd=0.005 where feature='meal_text'");
  // est cost for meal_text is 0.005; actual cost per call 0.0018
  let ok = 0, blocked = 0;
  for (let i = 0; i < 5; i++) { const r = await handleAiScan(textReq(tokenFor(u), `key-budget-00${i}`), deps()); if (r.status === 200) ok++; else if (r.status === 503) blocked++; }
  assert.ok(ok >= 1 && blocked >= 1, `ok=${ok} blocked=${blocked}`);
  const spent = Number((await q("select coalesce(sum(cost_usd),0) s from public.ai_usage_records"))[0].s);
  assert.ok(spent <= 0.0100, `spend ${spent} must not exceed budget`);
  const th = (await q("select threshold from public.budget_alerts where period='daily' order by threshold")).map((r: any) => r.threshold);
  assert.ok(th.includes(50), `alerts recorded: ${th}`);
  const hits = fake.hits; await q("update public.ai_budget_settings set daily_budget_usd=0.0001");
  const res = await handleAiScan(textReq(tokenFor(u), "key-budget-zzz"), deps()); assert.equal(res.status, 503); assert.equal(fake.hits, hits);
});

test("kill switch (DB + env) blocks scanning", async () => {
  const u = await newUser(); await q("update public.ai_budget_settings set scanner_enabled=false");
  assert.equal(((await (await handleAiScan(textReq(tokenFor(u), "key-kill-00001"), deps())).json()) as any).code, "scanner_disabled");
  await q("update public.ai_budget_settings set scanner_enabled=true");
  assert.equal((await handleAiScan(textReq(tokenFor(u), "key-kill-00002"), deps({ AI_SCANNER_ENABLED: "false" }))).status, 503);
  assert.equal(fake.hits, 0);
});

test("API key rotation: rejected primary key falls over to the next key with no app change", async () => {
  const u = await newUser(); fake.mode = "auth_primary_bad";
  const res = await handleAiScan(textReq(tokenFor(u), "key-rotate-0001"), deps({ OPENAI_API_KEY: "sk-old", OPENAI_API_KEY_NEXT: "sk-new" }));
  assert.equal(res.status, 200); assert.deepEqual(fake.auths, ["Bearer sk-old", "Bearer sk-new"]);
});

test("env ceilings (AI_DAILY_BUDGET_USD) are enforced in addition to DB settings", async () => {
  const u = await newUser();
  const res = await handleAiScan(textReq(tokenFor(u), "key-ceil-00001"), deps({ AI_DAILY_BUDGET_USD: "0.001" }));
  assert.equal(res.status, 503); assert.equal(fake.hits, 0);
});

test("cross-account isolation: replaying another user's idempotency key does not leak their result", async () => {
  const a = await newUser(), b = await newUser();
  await handleAiScan(textReq(tokenFor(a), "key-shared-0001"), deps());
  const res: any = await (await handleAiScan(textReq(tokenFor(b), "key-shared-0001"), deps())).json();
  assert.notEqual(res.replay, true); assert.equal(res.wallet.available, 4);
});

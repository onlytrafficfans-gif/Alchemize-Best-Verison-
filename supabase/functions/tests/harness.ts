// Test harness: real Postgres (PGURL), real HTTP to a local stand-in for the OpenAI API, and a synthetic Apple-style
// certificate chain (generated with openssl) used as the trusted root. The code under test is the production handler code.
import pg from "pg";
import http from "node:http";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash, createPrivateKey, sign, X509Certificate } from "node:crypto";

export const pool = new pg.Pool({ connectionString: process.env.PGURL, max: 20 });

export async function rpc(fn: string, args: Record<string, unknown>) {
  const keys = Object.keys(args);
  const sql = `select public.${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(", ")}) as r`;
  const vals = keys.map((k) => (args[k] !== null && typeof args[k] === "object" ? JSON.stringify(args[k]) : args[k]));
  const { rows } = await pool.query(sql, vals);
  return rows[0].r;
}
export const q = async (sql: string, vals: unknown[] = []) => (await pool.query(sql, vals)).rows;

export async function newUser(email = `u${Math.random().toString(36).slice(2)}@test`): Promise<string> {
  const { rows } = await pool.query("insert into auth.users (email) values ($1) returning id", [email]);
  return rows[0].id;
}
export const tokenFor = (id: string) => `tok-${id}`;
export const getUserId = async (t: string) => (t.startsWith("tok-") ? t.slice(4) : null);

export async function resetSettings() {
  await q(`update public.ai_budget_settings set daily_budget_usd=50, monthly_budget_usd=500, max_concurrent=100, per_user_concurrent=3,
    per_user_hourly_limit=1000, per_user_daily_limit=1000, burst_limit_10min=1000, max_output_tokens=700, max_image_mb=4, scanner_enabled=true`);
  await q(`insert into public.ai_model_pricing (model, input_usd_per_mtok, output_usd_per_mtok) values ('fake-model', 1.0, 4.0)
    on conflict (model) do update set input_usd_per_mtok = 1.0, output_usd_per_mtok = 4.0`);
}

// ---- fake OpenAI HTTP server
export interface Fake { url: string; hits: number; bodies: any[]; auths: string[]; mode: string; close(): Promise<void> }
export async function startFakeOpenAi(): Promise<Fake> {
  const f: any = { hits: 0, bodies: [], auths: [], mode: "ok" };
  const srv = http.createServer((req, res) => {
    let raw = ""; req.on("data", (c) => (raw += c));
    req.on("end", () => {
      f.hits++; f.auths.push(String(req.headers.authorization)); try { f.bodies.push(JSON.parse(raw)); } catch { /* ignore */ }
      if (f.mode === "auth_primary_bad" && req.headers.authorization === "Bearer sk-old") { res.writeHead(401).end("{}"); return; }
      if (f.mode === "500") { res.writeHead(500).end("boom"); return; }
      if (f.mode === "429") { res.writeHead(429).end("slow down"); return; }
      if (f.mode === "slow") { setTimeout(() => res.writeHead(200).end("{}"), 3000); return; }
      const content = f.mode === "badjson" ? "not json at all" : JSON.stringify({ foods: [{ name: "apple", calories: 95 }] });
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ model: "fake-model", choices: [{ message: { content }, finish_reason: "stop" }], usage: { prompt_tokens: 1000, completion_tokens: 200 } }));
    });
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  f.url = `http://127.0.0.1:${(srv.address() as any).port}/v1`;
  f.close = () => new Promise<void>((r) => srv.close(() => r()));
  return f as Fake;
}

// ---- synthetic Apple chain
export interface Chain { rootFp: string; leafKeyPem: string; x5c: string[] }
export function makeChain(opts: { appleOids?: boolean } = {}): Chain {
  const d = mkdtempSync(join(tmpdir(), "chain-"));
  const sh = (...a: string[]) => execFileSync("openssl", a, { cwd: d, stdio: "pipe" });
  sh("ecparam", "-name", "secp384r1", "-genkey", "-noout", "-out", "root.key");
  sh("req", "-x509", "-new", "-key", "root.key", "-sha384", "-days", "30", "-subj", "/CN=Test Root", "-out", "root.pem",
    "-addext", "basicConstraints=critical,CA:TRUE");
  sh("ecparam", "-name", "secp384r1", "-genkey", "-noout", "-out", "inter.key");
  sh("req", "-new", "-key", "inter.key", "-subj", "/CN=Test Intermediate", "-out", "inter.csr");
  const oids = opts.appleOids !== false;
  writeFileSync(join(d, "inter.ext"), `basicConstraints=critical,CA:TRUE\n${oids ? "1.2.840.113635.100.6.2.1=ASN1:NULL\n" : ""}`);
  sh("x509", "-req", "-in", "inter.csr", "-CA", "root.pem", "-CAkey", "root.key", "-CAcreateserial", "-days", "20", "-sha384", "-extfile", "inter.ext", "-out", "inter.pem");
  sh("ecparam", "-name", "prime256v1", "-genkey", "-noout", "-out", "leaf.key");
  sh("req", "-new", "-key", "leaf.key", "-subj", "/CN=Test Leaf", "-out", "leaf.csr");
  writeFileSync(join(d, "leaf.ext"), oids ? "1.2.840.113635.100.6.11.1=ASN1:NULL\n" : "basicConstraints=CA:FALSE\n");
  sh("x509", "-req", "-in", "leaf.csr", "-CA", "inter.pem", "-CAkey", "inter.key", "-CAcreateserial", "-days", "10", "-sha256", "-extfile", "leaf.ext", "-out", "leaf.pem");
  const der = (f: string) => new X509Certificate(readFileSync(join(d, f))).raw.toString("base64");
  const root = new X509Certificate(readFileSync(join(d, "root.pem")));
  // leaf key must be PKCS8-compatible for node:crypto
  sh("pkcs8", "-topk8", "-nocrypt", "-in", "leaf.key", "-out", "leaf.p8");
  return { rootFp: createHash("sha256").update(root.raw).digest("hex"), leafKeyPem: readFileSync(join(d, "leaf.p8"), "utf8"), x5c: [der("leaf.pem"), der("inter.pem"), der("root.pem")] };
}
const b64u = (b: Buffer | string) => Buffer.from(b).toString("base64url");
export function signJws(chain: Chain, payload: Record<string, unknown>): string {
  const head = b64u(JSON.stringify({ alg: "ES256", x5c: chain.x5c }));
  const body = b64u(JSON.stringify({ signedDate: Date.now(), ...payload }));
  const sig = sign("sha256", Buffer.from(`${head}.${body}`), { key: createPrivateKey(chain.leafKeyPem), dsaEncoding: "ieee-p1363" });
  return `${head}.${body}.${b64u(sig)}`;
}
export function post(url: string, body: unknown, token?: string): Request {
  return new Request(url, { method: "POST", headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) });
}

// minimal valid JPEG with an EXIF (APP1) segment and GPS-like marker text
export function jpegWithExif(): Buffer {
  const soi = Buffer.from([0xff, 0xd8]);
  const exifBody = Buffer.concat([Buffer.from("Exif\0\0"), Buffer.from("SECRET-GPS-LOCATION-37.7749N")]);
  const app1 = Buffer.concat([Buffer.from([0xff, 0xe1, (exifBody.length + 2) >> 8, (exifBody.length + 2) & 0xff]), exifBody]);
  const app0 = Buffer.from([0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0]);
  const sos = Buffer.from([0xff, 0xda, 0, 8, 1, 1, 0, 0, 0x3f, 0, 0x12, 0x34, 0xff, 0xd9]);
  return Buffer.concat([soi, app0, app1, sos]);
}

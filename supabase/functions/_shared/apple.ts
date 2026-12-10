// Apple App Store JWS (signed transaction / notification) verification.
// Verifies the full x5c certificate chain up to a pinned Apple Root CA G3, certificate validity at signing time,
// Apple's marker OIDs, and the ES256 signature. Runtime-neutral: uses node:crypto (Deno >= 1.40 and Node).
import { X509Certificate, createHash, verify as cryptoVerify } from "node:crypto";
import { Buffer } from "node:buffer";

// Apple Root CA - G3 (https://www.apple.com/certificateauthority/AppleRootCA-G3.cer), SHA-256 fingerprint below.
export const APPLE_ROOT_CA_G3_SHA256 = "63343abfb89a6a03ebb57e9b3f5fa7be7c4f5c756f3017b3a8c488c3653e9179";
const OID_LEAF = "1.2.840.113635.100.6.11.1";   // Mac App Store receipt signing
const OID_INTERMEDIATE = "1.2.840.113635.100.6.2.1"; // WWDR intermediate

export interface VerifyOptions {
  trustedRootFingerprints?: string[];  // lowercase hex sha256 of DER; defaults to Apple Root CA G3
  requireAppleOids?: boolean;          // default true (set false only in tests with a synthetic chain lacking them)
}

const b64u = (s: string) => Buffer.from(s.replace(/-/g, "+").replace(/_/g, "/"), "base64");

function oidDer(oid: string): Buffer {
  const parts = oid.split(".").map(Number);
  const bytes = [parts[0] * 40 + parts[1]];
  for (const p of parts.slice(2)) {
    const stack = [p & 0x7f]; let v = p >> 7;
    while (v > 0) { stack.unshift((v & 0x7f) | 0x80); v >>= 7; }
    bytes.push(...stack);
  }
  return Buffer.from([0x06, bytes.length, ...bytes]);
}
const hasOid = (c: X509Certificate, oid: string) => c.raw.includes(oidDer(oid));

export class AppleJwsError extends Error {}

/** Returns the verified payload. Throws AppleJwsError on any failure. */
export function verifyAppleJws<T = Record<string, unknown>>(jws: string, opts: VerifyOptions = {}): T {
  const parts = typeof jws === "string" ? jws.split(".") : [];
  if (parts.length !== 3) throw new AppleJwsError("malformed JWS");
  let header: { alg?: string; x5c?: string[] }; let payload: Record<string, unknown>;
  try {
    header = JSON.parse(b64u(parts[0]).toString("utf8"));
    payload = JSON.parse(b64u(parts[1]).toString("utf8"));
  } catch { throw new AppleJwsError("malformed JWS"); }
  if (header.alg !== "ES256") throw new AppleJwsError("unsupported algorithm");
  if (!Array.isArray(header.x5c) || header.x5c.length !== 3) throw new AppleJwsError("expected a 3-certificate x5c chain");

  const [leaf, inter, root] = header.x5c.map((c) => new X509Certificate(Buffer.from(c, "base64")));
  const trusted = opts.trustedRootFingerprints ?? [APPLE_ROOT_CA_G3_SHA256];
  const rootFp = createHash("sha256").update(root.raw).digest("hex");
  if (!trusted.includes(rootFp)) throw new AppleJwsError("root certificate is not a trusted Apple root");

  const signedAt = typeof payload.signedDate === "number" ? new Date(payload.signedDate) : new Date();
  for (const c of [leaf, inter, root]) {
    if (signedAt < new Date(c.validFrom) || signedAt > new Date(c.validTo)) throw new AppleJwsError("certificate not valid at signing time");
  }
  if (!root.verify(root.publicKey)) throw new AppleJwsError("root self-signature invalid");
  if (!inter.verify(root.publicKey)) throw new AppleJwsError("intermediate not signed by root");
  if (!leaf.verify(inter.publicKey)) throw new AppleJwsError("leaf not signed by intermediate");
  if (opts.requireAppleOids !== false && (!hasOid(leaf, OID_LEAF) || !hasOid(inter, OID_INTERMEDIATE))) {
    throw new AppleJwsError("certificate chain lacks Apple marker extensions");
  }
  const ok = cryptoVerify("sha256", Buffer.from(`${parts[0]}.${parts[1]}`),
    { key: leaf.publicKey, dsaEncoding: "ieee-p1363" }, b64u(parts[2]));
  if (!ok) throw new AppleJwsError("signature invalid");
  return payload as T;
}

export interface AppleTransaction {
  transactionId: string; originalTransactionId: string; bundleId: string; productId: string;
  purchaseDate: number; expiresDate?: number; type: string; environment: string;
  appAccountToken?: string; revocationDate?: number; revocationReason?: number; signedDate?: number;
}
export interface AppleNotification {
  notificationType: string; subtype?: string; notificationUUID: string; signedDate?: number;
  data?: { bundleId: string; environment: string; signedTransactionInfo?: string; signedRenewalInfo?: string };
}

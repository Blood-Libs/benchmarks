#!/usr/bin/env node
// Deterministic generator + independent Node.js AWS SigV4 oracle for _bench/323-aws-sigv4/fixture.bin.
// Zero Math.random(), zero wall-clock timestamps — byte-for-byte reproducible.

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_PATH = path.join(__dirname, "fixture.bin");

// Deterministic xorshift64* PRNG
let rngState = 0x51a7_4023_c0de_f00dn;
const MASK64 = (1n << 64n) - 1n;
function nextU64() {
  let x = rngState;
  x ^= x >> 12n;
  x = (x ^ ((x << 25n) & MASK64)) & MASK64;
  x ^= x >> 27n;
  rngState = x;
  return (x * 0x2545f4914f6cdd1dn) & MASK64;
}
function nextInt(max) {
  return Number(nextU64() % BigInt(max));
}
function pick(arr) {
  return arr[nextInt(arr.length)];
}

// Binary framing helpers ("ASV4")
class Writer {
  constructor() {
    this.chunks = [];
  }
  u8(v) {
    const b = Buffer.allocUnsafe(1);
    b.writeUInt8(v & 0xff, 0);
    this.chunks.push(b);
  }
  u16(v) {
    const b = Buffer.allocUnsafe(2);
    b.writeUInt16LE(v & 0xffff, 0);
    this.chunks.push(b);
  }
  u32(v) {
    const b = Buffer.allocUnsafe(4);
    b.writeUInt32LE(v >>> 0, 0);
    this.chunks.push(b);
  }
  u64(v) {
    const b = Buffer.allocUnsafe(8);
    b.writeBigUInt64LE(BigInt(v), 0);
    this.chunks.push(b);
  }
  raw(strOrBuf) {
    this.chunks.push(Buffer.isBuffer(strOrBuf) ? strOrBuf : Buffer.from(strOrBuf, "utf8"));
  }
  str16(s) {
    const b = Buffer.from(s, "utf8");
    if (b.length > 0xffff) throw new Error("str16 overflow");
    this.u16(b.length);
    this.chunks.push(b);
  }
  bytes32(strOrBuf) {
    const b = Buffer.isBuffer(strOrBuf) ? strOrBuf : Buffer.from(strOrBuf, "utf8");
    this.u32(b.length);
    this.chunks.push(b);
  }
  finish() {
    return Buffer.concat(this.chunks);
  }
}

const REGIONS = [
  "us-east-1",
  "us-west-2",
  "eu-west-1",
  "eu-central-1",
  "ap-northeast-1",
  "sa-east-1",
];

const AKIDS = [
  "AKIDEXAMPLE00000001",
  "AKIAIOSFODNN7EXAMPLE",
  "ASIAQ3G4X7TESTKEY002",
  "ANOTREALBENCHKEY0003",
];

const SECRETS = [
  "wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY",
  "notrealrnrELgWzOk3IfjzDKtFBhDbyExample01",
  "K7MDENG/bPxRfiCYwJalrXUtnFEMI+BENCHKEY02",
  // >64-byte secret key exercises RFC 2104 SHA-256 pre-hash branch
  "long-secret-key-over-64-bytes-0123456789abcdef0123456789abcdef0123456789XYZ",
];

const TOKENS = [
  "IQoJb3JpZ2luX2VjEC0aCXVzLWVhc3QtMSJHMEUCIQDn7f4mEXAMPLE/Token+01==",
  "AQoDYXdzEPT//////////wEXAMPLEtc764bNrC9SAPBSM22wDOk4x4HIZ8j4FZTw==",
  "FwoGZXIvYXdzEL///////////wEaDF8rT2v4K7MDENG+bPxRfiCYSessionTok03==",
];

const BASE_TS = 1700000000; // 2023-11-14T22:13:20Z

function makeJsonPayload(idx, sizeClass) {
  const itemCount = 3 + (sizeClass % 7) * 3;
  const items = [];
  for (let i = 0; i < itemCount; i++) {
    const id = `ord-${idx}-${i}-${(nextInt(90000) + 10000)}`;
    const price = `${(nextInt(500) + 10)}.${String(nextInt(100)).padStart(2, "0")}`;
    const region = REGIONS[(idx + i) % REGIONS.length];
    items.push(
      `{"id":{"S":"${id}"},"sku":{"S":"SKU-${(idx * 17 + i * 31) % 997}"},"amount":{"N":"${price}"},"region":{"S":"${region}"},"active":{"BOOL":${(i & 1) === 0}}}`
    );
  }
  return `{"TableName":"orders-prod-${idx % 4}","ReturnConsumedCapacity":"TOTAL","RequestItems":[${items.join(",")}]}`;
}

function makeFormPayload(idx) {
  const n = 2 + (idx % 5);
  const parts = [`Action=SendMessageBatch`, `Version=2012-11-05`];
  for (let i = 1; i <= n; i++) {
    parts.push(`SendMessageBatchRequestEntry.${i}.Id=msg_${idx}_${i}`);
    parts.push(
      `SendMessageBatchRequestEntry.${i}.MessageBody=event%3Dorder_created%26seq%3D${idx * 100 + i}%26tag%3D%E1%88%B4`
    );
  }
  return parts.join("&");
}

function generateRequests() {
  const reqs = [];

  // 1. Workload A (56 reqs): S3 Single-Encode + UNSIGNED-PAYLOAD + XAmzSha256
  for (let i = 0; i < 56; i++) {
    const region = REGIONS[i % REGIONS.length];
    const method = i % 3 === 0 ? "PUT" : i % 3 === 1 ? "GET" : "HEAD";
    const bucket = `data-lake-${i % 8}.s3.${region}.amazonaws.com`;
    const key = `/tenants/org-${i % 12}/2026%20Q${(i % 4) + 1}/report%2B${i}%3A%E1%88%B4.parquet`;
    const query = i % 2 === 0 ? `?partNumber=${(i % 10) + 1}&uploadId=u_${i}_A%2BB~1` : "";
    const hasTok = i % 2 === 0;
    const isS3Express = hasTok && i % 6 === 0;
    const flags =
      0x02 | // Single percent encoding
      0x04 | // URI path normalization Disabled
      0x08 | // PayloadChecksumKind::XAmzSha256
      (isS3Express ? 0x20 : 0x00); // Optional x-amz-s3session-token override

    const headers = [
      ["X-Amz-Meta-Author", `  team-${i % 5}\t\tplatform  `],
      ["x-amz-meta-trace", `req-${i}  shard-${i % 9}`],
      ["User-Agent", `aws-sdk-bench/1.8.${i}`], // excluded by default
      ["X-Amzn-Trace-Id", `Root=1-6554-${i}`], // excluded by default
    ];
    if (i % 4 === 0) {
      headers.push(["x-amz-meta-note", ` \u00A0keep-nbsp  part\t${i}  `]);
    }
    if (method === "PUT") {
      headers.push(["Content-Type", "application/octet-stream"]);
      headers.push(["x-amz-storage-class", "STANDARD_IA"]);
    }

    reqs.push({
      flags,
      bodyKind: 1, // UnsignedPayload
      timeUnixSecs: BASE_TS + i * 3713,
      expiresInSecs: 0,
      method,
      uri: `https://${bucket}${key}${query}`,
      region,
      service: "s3",
      akid: AKIDS[i % AKIDS.length],
      secret: SECRETS[i % SECRETS.length],
      token: hasTok ? TOKENS[i % TOKENS.length] : "",
      headers,
      body: Buffer.alloc(0),
    });
  }

  // 2. Workload B (56 reqs): DynamoDB POST JSON with hashed Bytes payload
  for (let i = 0; i < 56; i++) {
    const region = REGIONS[(i + 1) % REGIONS.length];
    const target = i % 2 === 0 ? "DynamoDB_20120810.BatchWriteItem" : "DynamoDB_20120810.PutItem";
    const bodyStr = makeJsonPayload(i, i);
    const hasTok = i % 3 !== 2;
    const headers = [
      ["Content-Type", "application/x-amz-json-1.0"],
      ["X-Amz-Target", target],
      ["Accept-Encoding", "identity"],
      ["X-Custom-Tag", `batch-${i}`],
      ["X-Custom-Tag", `tier-${i % 3}`],
      ["User-Agent", "aws-sdk-rust/1.8.0"], // excluded
    ];
    reqs.push({
      flags: 0x00, // Headers, Double, Normalized, NoHeader, Include
      bodyKind: 0, // Bytes
      timeUnixSecs: BASE_TS + 100000 + i * 5119,
      expiresInSecs: 0,
      method: "POST",
      uri: i % 5 === 0
        ? `https://dynamodb.${region}.amazonaws.com:443/`
        : `https://dynamodb.${region}.amazonaws.com/`,
      region,
      service: "dynamodb",
      akid: AKIDS[(i + 1) % AKIDS.length],
      secret: SECRETS[(i + 1) % SECRETS.length],
      token: hasTok ? TOKENS[(i + 1) % TOKENS.length] : "",
      headers,
      body: Buffer.from(bodyStr, "utf8"),
    });
  }

  // 3. Workload C (44 reqs): SQS / STS complex sorted query params + form body + SessionTokenMode::Exclude
  for (let i = 0; i < 44; i++) {
    const region = REGIONS[(i + 2) % REGIONS.length];
    const isSts = i % 2 === 0;
    const service = isSts ? "sts" : "sqs";
    const excludeToken = isSts; // STS-style SessionTokenMode::Exclude
    const host = isSts
      ? `sts.${region}.amazonaws.com`
      : `sqs.${region}.amazonaws.com`;
    const pathPart = isSts ? "/" : `/123456789012/queue-orders-${i % 6}`;
    // Unsorted query params with UTF-8 %E1%88%B4, '+' spaces, unreserved -._~, duplicate keys, empty values
    const query = `Zeta=val+with+spaces&Alpha=${i}&%E1%88%B4=ethiopian&Alpha=dup_${i % 5}&Empty=&Bare&Unres=-._~09AZaz`;
    const bodyStr = makeFormPayload(i);
    const headers = [
      ["Content-Type", "application/x-www-form-urlencoded; charset=utf-8"],
      ["Content-Length", String(Buffer.byteLength(bodyStr, "utf8"))],
      ["X-Amz-Invocation-Type", "RequestResponse"],
      ["Transfer-Encoding", "chunked"], // excluded
    ];
    reqs.push({
      flags: excludeToken ? 0x10 : 0x00,
      bodyKind: 0, // Bytes
      timeUnixSecs: BASE_TS + 500000 + i * 7919,
      expiresInSecs: 0,
      method: "POST",
      uri: `https://${host}${pathPart}?${query}`,
      region,
      service,
      akid: AKIDS[(i + 2) % AKIDS.length],
      secret: SECRETS[(i + 2) % SECRETS.length],
      token: TOKENS[(i + 2) % TOKENS.length],
      headers,
      body: Buffer.from(bodyStr, "utf8"),
    });
  }

  // 4. Workload D (40 reqs): API Gateway / Lambda double-encoded paths + RFC 3986 path normalization + UTF-8 headers
  for (let i = 0; i < 40; i++) {
    const region = REGIONS[(i + 3) % REGIONS.length];
    const isLambda = i % 2 === 0;
    const service = isLambda ? "lambda" : "execute-api";
    const uri = isLambda
      ? `https://lambda.${region}.amazonaws.com/2015-03-31/functions/arn%3Aaws%3Alambda%3A${region}%3A892717189312%3Afunction%3Aworker-${i}/invocations?Qualifier=v${(i % 9) + 1}`
      : `https://api${i % 7}.execute-api.${region}.amazonaws.com:8443/prod/../v2//tenant/./@connections/JBDvjfGEIAMCERw${i}%3D?b=2&a=1`;
    const bodyStr = isLambda
      ? `{"event":"invoke","seq":${i},"payload":"${"x".repeat(64 + (i % 8) * 32)}"}`
      : "";
    const headers = [
      ["X-Amz-Log-Type", "Tail"],
      ["X-Multi-Val", `v3_${i}`],
      ["X-Multi-Val", `v1_${i}`],
      ["X-Multi-Val", `v2_${i}`],
      ["X-Utf8-Label", `テスト-${i}`],
      ["X-Tab-Header", `  alpha\t\tbeta   gamma\t`],
    ];
    if (bodyStr.length > 0) {
      headers.push(["Content-Type", "application/json"]);
    }
    reqs.push({
      flags: 0x00, // Headers, Double, Normalized, NoHeader, Include
      bodyKind: 0, // Bytes
      timeUnixSecs: BASE_TS + 900000 + i * 6131,
      expiresInSecs: 0,
      method: "POST",
      uri,
      region,
      service,
      akid: AKIDS[(i + 3) % AKIDS.length],
      secret: SECRETS[(i + 3) % SECRETS.length],
      token: i % 3 === 0 ? TOKENS[i % TOKENS.length] : "",
      headers,
      body: Buffer.from(bodyStr, "utf8"),
    });
  }

  // 5. Workload E (40 reqs): Presigned URLs (SignatureLocation::QueryParams)
  for (let i = 0; i < 40; i++) {
    const region = REGIONS[(i + 4) % REGIONS.length];
    const isS3 = i < 20;
    const service = isS3 ? "s3" : "execute-api";
    const method = isS3 && i % 3 === 0 ? "PUT" : "GET";
    const hasTok = i % 2 === 0;
    const excludeTok = !isS3 && hasTok && i % 4 === 0;
    const flags =
      0x01 | // QueryParams
      (isS3 ? 0x02 | 0x04 : 0x00) | // S3: Single + Unnormalized; API GW: Double + Normalized
      (excludeTok ? 0x10 : 0x00);

    const uri = isS3
      ? `https://exports-${i % 5}.s3.${region}.amazonaws.com/archive/2026/file%20${i}.tar.gz?response-content-disposition=attachment%3B%20filename%3Dout_${i}.tar.gz`
      : `https://gw${i % 4}.execute-api.${region}.amazonaws.com/v1/../v2/items/@lookup/${i}%2Fdetail?z=last&a=first&a=dup`;

    const headers = [
      ["x-amz-user-agent", "aws-sdk-rust/1.8.0"], // MUST be excluded during presigning!
      ["x-amz-checksum-mode", "ENABLED"], // MUST be excluded during presigning!
      ["User-Agent", "bench-client/1.0"], // default excluded
    ];
    if (method === "PUT") {
      headers.push(["Content-Type", "application/gzip"]);
    }

    reqs.push({
      flags,
      bodyKind: isS3 ? 1 : 0, // S3 UnsignedPayload, API GW empty Bytes
      timeUnixSecs: BASE_TS + 1500000 + i * 4327,
      expiresInSecs: 300 + (i % 12) * 300,
      method,
      uri,
      region,
      service,
      akid: AKIDS[i % AKIDS.length],
      secret: SECRETS[(i + 2) % SECRETS.length],
      token: hasTok ? TOKENS[i % TOKENS.length] : "",
      headers,
      body: Buffer.alloc(0),
    });
  }

  // 6. Workload F (20 reqs): Precomputed SHA-256 + Streaming Unsigned/Signed Payload Trailers
  for (let i = 0; i < 20; i++) {
    const region = REGIONS[(i + 5) % REGIONS.length];
    const modeSel = i % 3;
    const bodyKind = modeSel === 0 ? 2 : modeSel === 1 ? 3 : 4;
    const body =
      bodyKind === 2
        ? Buffer.from(
            crypto.createHash("sha256").update(`precomputed-chunk-payload-${i}`).digest("hex"),
            "utf8"
          )
        : Buffer.alloc(0);
    const headers = [
      ["Content-Type", "application/octet-stream"],
      ["x-amz-decoded-content-length", String(65536 * (i + 1))],
      ["x-amz-trailer", "x-amz-checksum-crc32"],
    ];
    reqs.push({
      flags: 0x02 | 0x04 | 0x08, // Headers, Single, Disabled norm, XAmzSha256
      bodyKind,
      timeUnixSecs: BASE_TS + 2100000 + i * 8191,
      expiresInSecs: 0,
      method: "PUT",
      uri: `https://streams-${i % 4}.s3.${region}.amazonaws.com/uploads/stream_${i}.bin`,
      region,
      service: "s3",
      akid: AKIDS[(i + 1) % AKIDS.length],
      secret: SECRETS[(i + 3) % SECRETS.length],
      token: i % 2 === 0 ? TOKENS[i % TOKENS.length] : "",
      headers,
      body,
    });
  }

  return reqs;
}

function serializeFixture(reqs) {
  const w = new Writer();
  w.raw("ASV4");
  w.u32(reqs.length);
  for (const r of reqs) {
    w.u8(r.flags);
    w.u8(r.bodyKind);
    w.u64(r.timeUnixSecs);
    w.u32(r.expiresInSecs);
    w.str16(r.method);
    w.str16(r.uri);
    w.str16(r.region);
    w.str16(r.service);
    w.str16(r.akid);
    w.str16(r.secret);
    w.str16(r.token);
    w.u16(r.headers.length);
    for (const [k, v] of r.headers) {
      w.str16(k);
      w.str16(v);
    }
    w.bytes32(r.body);
  }
  return w.finish();
}

// ---------------------------------------------------------------------------
// Independent Node.js AWS SigV4 + FNV-1a 64-bit Oracle (anti-cheat parity check)
// ---------------------------------------------------------------------------
const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;

function mix(h, v) {
  return ((h ^ BigInt(v)) * FNV_PRIME) & MASK64;
}
function foldBytes(h, buf) {
  let acc = h;
  const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf, "utf8");
  for (let i = 0; i < b.length; i++) {
    acc = ((acc ^ BigInt(b[i])) * FNV_PRIME) & MASK64;
  }
  return acc;
}
function isUriUnreserved(b) {
  return (
    (b >= 0x41 && b <= 0x5a) ||
    (b >= 0x61 && b <= 0x7a) ||
    (b >= 0x30 && b <= 0x39) ||
    b === 0x2d ||
    b === 0x2e ||
    b === 0x5f ||
    b === 0x7e
  );
}
function pctEncode(buf, keepSlash) {
  const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf, "utf8");
  let out = "";
  for (let i = 0; i < b.length; i++) {
    const c = b[i];
    if (isUriUnreserved(c) || (keepSlash && c === 0x2f)) {
      out += String.fromCharCode(c);
    } else {
      out += "%" + c.toString(16).toUpperCase().padStart(2, "0");
    }
  }
  return out;
}
function decodeFormComponent(raw) {
  const bytes = [];
  for (let i = 0; i < raw.length; i++) {
    const ch = raw.charCodeAt(i);
    if (ch === 0x2b) {
      bytes.push(0x20);
    } else if (ch === 0x25 && i + 2 < raw.length && /^[0-9a-fA-F]{2}$/.test(raw.slice(i + 1, i + 3))) {
      bytes.push(parseInt(raw.slice(i + 1, i + 3), 16));
      i += 2;
    } else {
      const b = Buffer.from(raw[i], "utf8");
      for (const x of b) bytes.push(x);
    }
  }
  return Buffer.from(bytes).toString("utf8");
}
function normalizePath(p) {
  if (!p) return "/";
  const startsSlash = p.startsWith("/");
  const segs = [];
  for (const seg of p.split("/")) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") {
      segs.pop();
    } else {
      segs.push(seg);
    }
  }
  let res = "/" + segs.join("/");
  const trailing =
    p.endsWith("/") ||
    p.endsWith("/.") ||
    p.endsWith("/./") ||
    p.endsWith("/..") ||
    p.endsWith("/../") ||
    (!startsSlash && (p === "." || p === ".."));
  if (trailing && !res.endsWith("/")) res += "/";
  return res;
}
function trimHeaderVal(v) {
  let s = v.replace(/^[ \t]+|[ \t]+$/g, "");
  return s.replace(/[ \t]+/g, " ");
}
function fmtUtc(ts) {
  const d = new Date(ts * 1000);
  const Y = String(d.getUTCFullYear()).padStart(4, "0");
  const M = String(d.getUTCMonth() + 1).padStart(2, "0");
  const D = String(d.getUTCDate()).padStart(2, "0");
  const h = String(d.getUTCHours()).padStart(2, "0");
  const m = String(d.getUTCMinutes()).padStart(2, "0");
  const s = String(d.getUTCSeconds()).padStart(2, "0");
  return { date: `${Y}${M}${D}`, dt: `${Y}${M}${D}T${h}${m}${s}Z` };
}
function hmac(key, data) {
  return crypto.createHmac("sha256", key).update(data).digest();
}

function oracleSignOne(r) {
  const isQuery = (r.flags & 0x01) !== 0;
  const singleEnc = (r.flags & 0x02) !== 0;
  const noNorm = (r.flags & 0x04) !== 0;
  const addSha256 = (r.flags & 0x08) !== 0;
  const exclTok = (r.flags & 0x10) !== 0;
  const s3Express = (r.flags & 0x20) !== 0 && !isQuery;

  // Manual URI split matching http::Uri (preserves raw path without WHATWG normalization)
  const m = r.uri.match(/^([a-zA-Z][a-zA-Z0-9+.-]*):\/\/([^/?#]*)([^?#]*)(?:\?([^#]*))?$/);
  if (!m) throw new Error(`Bad URI: ${r.uri}`);
  const [, scheme, authority, rawPath0, rawQuery = ""] = m;
  const rawPath = rawPath0 || "/";

  // Default port stripping
  let hostHeader = authority;
  const colonIdx = authority.lastIndexOf(":");
  if (colonIdx !== -1 && !authority.endsWith("]")) {
    const h = authority.slice(0, colonIdx);
    const port = authority.slice(colonIdx + 1);
    if ((scheme === "http" && port === "80") || (scheme === "https" && port === "443")) {
      hostHeader = h;
    }
  }

  let pathStr = noNorm ? rawPath : normalizePath(rawPath);
  if (!singleEnc) pathStr = pctEncode(pathStr, true);

  let payloadHash;
  if (r.bodyKind === 0) {
    payloadHash = crypto.createHash("sha256").update(r.body).digest("hex");
  } else if (r.bodyKind === 1) {
    payloadHash = "UNSIGNED-PAYLOAD";
  } else if (r.bodyKind === 2) {
    payloadHash = r.body.toString("utf8");
  } else if (r.bodyKind === 3) {
    payloadHash = "STREAMING-UNSIGNED-PAYLOAD-TRAILER";
  } else if (r.bodyKind === 4) {
    payloadHash = "STREAMING-AWS4-HMAC-SHA256-PAYLOAD-TRAILER";
  } else {
    throw new Error(`Unknown bodyKind ${r.bodyKind}`);
  }

  const { date, dt } = fmtUtc(r.timeUnixSecs);
  const scope = `${date}/${r.region}/${r.service}/aws4_request`;
  const credential = `${r.akid}/${scope}`;
  const tokHdrName = s3Express ? "x-amz-s3session-token" : "x-amz-security-token";

  // Headers
  const hdrMap = new Map();
  const appendHdr = (k, v) => {
    const lk = k.toLowerCase();
    if (!hdrMap.has(lk)) hdrMap.set(lk, []);
    hdrMap.get(lk).push(v);
  };
  for (const [k, v] of r.headers) {
    appendHdr(k, trimHeaderVal(v));
  }
  if (!hdrMap.has("host")) hdrMap.set("host", [hostHeader]);
  if (!isQuery) {
    hdrMap.set("x-amz-date", [dt]);
    if (r.token) hdrMap.set(tokHdrName, [r.token]);
    if (addSha256) hdrMap.set("x-amz-content-sha256", [payloadHash]);
  }

  const excluded = new Set(["authorization", "user-agent", "x-amzn-trace-id", "transfer-encoding"]);
  if (exclTok) excluded.add(tokHdrName);
  if (isQuery) {
    excluded.add("x-amz-user-agent");
    excluded.add("x-amz-checksum-mode");
  }

  const signedKeys = [...hdrMap.keys()].filter((k) => !excluded.has(k)).sort();
  const signedHeadersStr = signedKeys.join(";");
  const canonHeaders = signedKeys.map((k) => `${k}:${hdrMap.get(k).join(",")}\n`).join("");

  // Query params
  const qPairs = [];
  if (rawQuery.length > 0) {
    for (const seg of rawQuery.split("&")) {
      if (seg.length === 0) continue;
      const eq = seg.indexOf("=");
      const rk = eq === -1 ? seg : seg.slice(0, eq);
      const rv = eq === -1 ? "" : seg.slice(eq + 1);
      qPairs.push([pctEncode(decodeFormComponent(rk), false), pctEncode(decodeFormComponent(rv), false)]);
    }
  }
  if (isQuery) {
    qPairs.push([pctEncode("X-Amz-Date", false), pctEncode(dt, false)]);
    qPairs.push([pctEncode("X-Amz-Expires", false), pctEncode(String(r.expiresInSecs), false)]);
    qPairs.push([pctEncode("X-Amz-Algorithm", false), pctEncode("AWS4-HMAC-SHA256", false)]);
    qPairs.push([pctEncode("X-Amz-Credential", false), pctEncode(credential, false)]);
    qPairs.push([pctEncode("X-Amz-SignedHeaders", false), pctEncode(signedHeadersStr, false)]);
    if (r.token && !exclTok) {
      qPairs.push([pctEncode("X-Amz-Security-Token", false), pctEncode(r.token, false)]);
    }
  }
  qPairs.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0));
  const canonQuery = qPairs.map(([k, v]) => `${k}=${v}`).join("&");

  const creq = `${r.method}\n${pathStr}\n${canonQuery}\n${canonHeaders}\n${signedHeadersStr}\n${payloadHash}`;
  const creqHash = crypto.createHash("sha256").update(creq, "utf8").digest("hex");
  const sts = `AWS4-HMAC-SHA256\n${dt}\n${scope}\n${creqHash}`;

  const kDate = hmac(Buffer.from("AWS4" + r.secret, "utf8"), date);
  const kRegion = hmac(kDate, r.region);
  const kService = hmac(kRegion, r.service);
  const kSigning = hmac(kService, "aws4_request");
  const sig = hmac(kSigning, sts).toString("hex");

  const outHeaders = [];
  const outParams = [];
  if (!isQuery) {
    outHeaders.push(["x-amz-date", dt]);
    outHeaders.push([
      "authorization",
      `AWS4-HMAC-SHA256 Credential=${credential}, SignedHeaders=${signedHeadersStr}, Signature=${sig}`,
    ]);
    if (addSha256) outHeaders.push(["x-amz-content-sha256", payloadHash]);
    if (r.token) outHeaders.push([tokHdrName, r.token]);
  } else {
    outParams.push(["X-Amz-Algorithm", "AWS4-HMAC-SHA256"]);
    outParams.push(["X-Amz-Credential", credential]);
    outParams.push(["X-Amz-Date", dt]);
    outParams.push(["X-Amz-Expires", String(r.expiresInSecs)]);
    outParams.push(["X-Amz-SignedHeaders", signedHeadersStr]);
    outParams.push(["X-Amz-Signature", sig]);
    if (r.token) outParams.push(["X-Amz-Security-Token", r.token]);
  }
  return { isQuery, sig, outHeaders, outParams };
}

function oracleChecksum(reqs) {
  let h = FNV_OFFSET;
  for (const r of reqs) {
    const res = oracleSignOne(r);
    h = foldBytes(mix(h, res.sig.length), res.sig);
    if (!res.isQuery) {
      h = mix(h, 1);
      h = mix(h, res.outHeaders.length);
      for (const [k, v] of res.outHeaders) {
        const kb = Buffer.from(k, "utf8");
        const vb = Buffer.from(v, "utf8");
        h = foldBytes(mix(h, kb.length), kb);
        h = foldBytes(mix(h, vb.length), vb);
      }
    } else {
      h = mix(h, 2);
      h = mix(h, res.outParams.length);
      for (const [k, v] of res.outParams) {
        const kb = Buffer.from(k, "utf8");
        const vb = Buffer.from(v, "utf8");
        h = foldBytes(mix(h, kb.length), kb);
        h = foldBytes(mix(h, vb.length), vb);
      }
    }
  }
  return mix(h, reqs.length);
}

const reqs = generateRequests();
const buf = serializeFixture(reqs);
fs.writeFileSync(OUT_PATH, buf);
const sha256 = crypto.createHash("sha256").update(buf).digest("hex");
const cs = oracleChecksum(reqs);
console.log(`wrote ${OUT_PATH} (${buf.length} bytes, ${reqs.length} requests)`);
console.log(`SHA-256:  ${sha256}`);
console.log(`CHECKSUM: ${cs.toString()}`);

// Also compute smoke checksum for the 6-case inline smoke vector in kernel.blood
const smokeReqs = [
  {
    flags: 0x02 | 0x04 | 0x08 | 0x20,
    bodyKind: 1,
    timeUnixSecs: 1700000000,
    expiresInSecs: 0,
    method: "PUT",
    uri: "https://my-bucket.s3.us-east-1.amazonaws.com/dir/a%20b%2Bc.bin?partNumber=1",
    region: "us-east-1",
    service: "s3",
    akid: "AKIDEXAMPLE",
    secret: "wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY",
    token: "s3-express-tok",
    headers: [
      ["X-Amz-Meta-Note", "  hi\t\tworld  "],
      ["User-Agent", "ignored/1.0"],
    ],
    body: Buffer.alloc(0),
  },
  {
    flags: 0x00,
    bodyKind: 0,
    timeUnixSecs: 1440938160,
    expiresInSecs: 0,
    method: "POST",
    uri: "https://dynamodb.us-east-1.amazonaws.com/",
    region: "us-east-1",
    service: "dynamodb",
    akid: "AKIDEXAMPLE",
    secret: "wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY",
    token: "tok-123",
    headers: [
      ["Content-Type", "application/x-amz-json-1.0"],
      ["X-Amz-Target", "DynamoDB_20120810.GetItem"],
    ],
    body: Buffer.from("{\"TableName\":\"T\"}", "utf8"),
  },
  {
    flags: 0x10,
    bodyKind: 0,
    timeUnixSecs: 1440938160,
    expiresInSecs: 0,
    method: "POST",
    uri: "https://sts.us-east-1.amazonaws.com/?Z=a+b&%E1%88%B4=1&A=2",
    region: "us-east-1",
    service: "sts",
    akid: "AKIDEXAMPLE",
    secret: "wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY",
    token: "excluded-sts-tok",
    headers: [["Content-Type", "application/x-www-form-urlencoded"]],
    body: Buffer.from("Action=GetCallerIdentity", "utf8"),
  },
  {
    flags: 0x00,
    bodyKind: 0,
    timeUnixSecs: 1620747645,
    expiresInSecs: 0,
    method: "POST",
    uri: "https://api.execute-api.us-east-2.amazonaws.com:8443/a/../b//%40c/id%3D",
    region: "us-east-2",
    service: "execute-api",
    akid: "ANOTREAL",
    secret: "notrealrnrELgWzOk3IfjzDKtFBhDby",
    token: "",
    headers: [
      ["X-Utf8", "テスト"],
      ["X-Dup", "v2"],
      ["X-Dup", "v1"],
    ],
    body: Buffer.alloc(0),
  },
  {
    flags: 0x01 | 0x02 | 0x04,
    bodyKind: 1,
    timeUnixSecs: 1700000000,
    expiresInSecs: 900,
    method: "GET",
    uri: "https://my-bucket.s3.us-east-1.amazonaws.com/key%201.csv?b=2&a=1",
    region: "us-east-1",
    service: "s3",
    akid: "AKIDEXAMPLE",
    secret: "wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY",
    token: "presign-tok",
    headers: [
      ["x-amz-user-agent", "skip-in-presign"],
      ["x-amz-checksum-mode", "ENABLED"],
    ],
    body: Buffer.alloc(0),
  },
  {
    flags: 0x02 | 0x04 | 0x08,
    bodyKind: 4,
    timeUnixSecs: 1700000000,
    expiresInSecs: 0,
    method: "PUT",
    uri: "https://my-bucket.s3.us-east-1.amazonaws.com/stream.bin",
    region: "us-east-1",
    service: "s3",
    akid: "AKIDEXAMPLE",
    secret: "wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY",
    token: "",
    headers: [["x-amz-trailer", "x-amz-checksum-crc32"]],
    body: Buffer.alloc(0),
  },
];
console.log(`SMOKE_CS: ${oracleChecksum(smokeReqs).toString()}`);

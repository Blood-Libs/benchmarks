#!/usr/bin/env node
// Deterministic FastCGI 1.0 Specification wire stream fixture generator + independent FNV-1a 64-bit oracle.
// Zero Math.random(), zero wall-clock reads — produces byte-identical fixture.bin on every run.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_PATH = path.join(__dirname, "fixture.bin");

// FastCGI 1.0 constants
const FCGI_VERSION_1 = 1;
const FCGI_BEGIN_REQUEST = 1;
const FCGI_ABORT_REQUEST = 2;
const FCGI_END_REQUEST = 3;
const FCGI_PARAMS = 4;
const FCGI_STDIN = 5;
const FCGI_STDOUT = 6;
const FCGI_STDERR = 7;
const FCGI_DATA = 8;
const FCGI_GET_VALUES = 9;
const FCGI_GET_VALUES_RESULT = 10;
const FCGI_UNKNOWN_TYPE = 11;

const FCGI_RESPONDER = 1;
const FCGI_AUTHORIZER = 2;
const FCGI_FILTER = 3;

const FCGI_KEEP_CONN = 1;

const FCGI_REQUEST_COMPLETE = 0;
const FCGI_CANT_MPX_CONN = 1;
const FCGI_OVERLOADED = 2;
const FCGI_UNKNOWN_ROLE = 3;

// Deterministic Mulberry32 PRNG (fixed seed, zero Math.random())
function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0);
  };
}

const rng = mulberry32(0x2420fc61);
function pick(arr) {
  return arr[rng() % arr.length];
}
function range(lo, hi) {
  return lo + (rng() % (hi - lo + 1));
}
function hexToken(len) {
  const chars = "0123456789abcdef";
  let s = "";
  for (let i = 0; i < len; i++) {
    s += chars[rng() & 15];
  }
  return s;
}

// FastCGI 1.0 Name-Value encoding (§3.4: 1B < 128, 4B >= 128 with MSB 0x80)
function encodeNvLen(len) {
  if (len < 128) {
    return Buffer.from([len]);
  }
  const b = Buffer.alloc(4);
  b.writeUInt32BE((len | 0x80000000) >>> 0, 0);
  return b;
}

function encodeParams(pairs) {
  const parts = [];
  for (const [k, v] of pairs) {
    const kb = Buffer.isBuffer(k) ? k : Buffer.from(k, "utf8");
    const vb = Buffer.isBuffer(v) ? v : Buffer.from(v, "utf8");
    parts.push(encodeNvLen(kb.length), encodeNvLen(vb.length), kb, vb);
  }
  return Buffer.concat(parts);
}

// FastCGI 1.0 Record framing (§3.3: 8B BE header + content + 8-byte alignment zero padding)
function encodeRecord(type, requestId, contentBuf, align8 = true) {
  const content = Buffer.isBuffer(contentBuf) ? contentBuf : Buffer.from(contentBuf);
  if (content.length > 65535) {
    throw new Error(`content exceeds 65535: ${content.length}`);
  }
  const padLen = align8 ? (8 - (content.length & 7)) & 7 : 0;
  const out = Buffer.alloc(8 + content.length + padLen);
  out[0] = FCGI_VERSION_1;
  out[1] = type;
  out.writeUInt16BE(requestId, 2);
  out.writeUInt16BE(content.length, 4);
  out[6] = padLen;
  out[7] = 0;
  content.copy(out, 8);
  return out;
}

function encodeBeginRequest(requestId, role, keepConn) {
  const body = Buffer.alloc(8);
  body.writeUInt16BE(role, 0);
  body[2] = keepConn ? FCGI_KEEP_CONN : 0;
  return encodeRecord(FCGI_BEGIN_REQUEST, requestId, body, true);
}

function encodeEndRequest(requestId, appStatus, protocolStatus) {
  const body = Buffer.alloc(8);
  body.writeUInt32BE(appStatus >>> 0, 0);
  body[4] = protocolStatus;
  return encodeRecord(FCGI_END_REQUEST, requestId, body, true);
}

function encodeUnknownType(unknownType) {
  const body = Buffer.alloc(8);
  body[0] = unknownType;
  return encodeRecord(FCGI_UNKNOWN_TYPE, 0, body, true);
}

const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD"];
const ROUTES = [
  "/api/v2/orders",
  "/api/v2/catalog/items",
  "/api/v2/customers/profile",
  "/api/v2/invoices/export",
  "/api/v2/webhooks/dispatch",
  "/api/v2/analytics/summary",
  "/app/dashboard/metrics",
  "/app/checkout/confirm",
];
const SCRIPTS = [
  "/var/www/app/public/index.php",
  "/var/www/app/api/router.php",
  "/var/www/app/admin/dispatch.php",
  "/var/www/app/worker/filter.php",
];
const HOSTS = [
  "app.example.test",
  "api.example.test",
  "checkout.example.test",
  "static.example.test",
];
const USER_AGENTS = [
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.6778.204 Safari/537.36 EdgeGateway/4.2 FastCGI-Probe/1.0",
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_7_1) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15 EnterpriseClient/9.4",
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0 InternalGatewayService/2.8.11-release",
];

function buildRequestParams(seq, role, method, stdinLen) {
  const host = pick(HOSTS);
  const route = pick(ROUTES);
  const script = pick(SCRIPTS);
  const ua = pick(USER_AGENTS); // > 128 bytes -> exercises 4-byte NV value length
  const sessionTok = hexToken(48);
  const csrfTok = hexToken(36);
  const traceId = hexToken(32);
  // Long HTTP_COOKIE (> 150 bytes -> exercises 4-byte NV value length)
  const cookie = `sid=${sessionTok}; csrf=${csrfTok}; theme=compact; locale=en-US; shard=eu-west-${(seq % 7) + 1}; flags=v2_strict_mpx`;
  // Long QUERY_STRING or AUTHORIZATION header on alternating requests (>= 128 bytes)
  const query =
    seq % 2 === 0
      ? `page=${(seq % 25) + 1}&limit=50&sort=updated_desc&filter=status:active,region:eu-west&cursor=${hexToken(64)}&expand=items,totals,audit`
      : `id=${10000 + seq}&fmt=json&v=2`;

  const pairs = [
    ["REQUEST_METHOD", method],
    ["SCRIPT_FILENAME", script],
    ["SCRIPT_NAME", "/index.php"],
    ["REQUEST_URI", `${route}?${query}`],
    ["DOCUMENT_URI", route],
    ["DOCUMENT_ROOT", "/var/www/app/public"],
    ["QUERY_STRING", query],
    ["SERVER_PROTOCOL", seq % 3 === 0 ? "HTTP/2.0" : "HTTP/1.1"],
    ["REQUEST_SCHEME", "https"],
    ["HTTPS", "on"],
    ["GATEWAY_INTERFACE", "CGI/1.1"],
    ["SERVER_SOFTWARE", "nginx/1.27.3"],
    ["REMOTE_ADDR", `10.24.${(seq >> 4) & 0xff}.${(seq & 0x0f) + 10}`],
    ["REMOTE_PORT", String(30000 + (seq * 73) % 30000)],
    ["SERVER_ADDR", "10.24.0.2"],
    ["SERVER_PORT", "443"],
    ["SERVER_NAME", host],
    ["CONTENT_TYPE", stdinLen > 0 ? "application/json; charset=utf-8" : ""],
    ["CONTENT_LENGTH", String(stdinLen)],
    ["HTTP_HOST", host],
    ["HTTP_USER_AGENT", ua],
    ["HTTP_ACCEPT", "application/json, text/plain;q=0.9, */*;q=0.8"],
    ["HTTP_COOKIE", cookie],
    ["HTTP_X_REQUEST_ID", `req-${seq}-${traceId}`],
  ];

  if (seq % 3 === 0) {
    // 4-byte length Authorization Bearer JWT-shaped token (> 140 bytes)
    pairs.push([
      "HTTP_AUTHORIZATION",
      `Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.${hexToken(64)}.${hexToken(48)}`,
    ]);
  }
  if (role === FCGI_FILTER) {
    pairs.push(["FCGI_DATA_LENGTH", "96"]);
    pairs.push(["FCGI_DATA_LAST_MOD", "1735600000"]);
  }
  return pairs;
}

function buildFixture() {
  const chunks = [];
  let totalRecords = 0;
  let totalRequests = 0;
  let longNvCount = 0;

  function emit(buf) {
    chunks.push(buf);
    totalRecords += 1;
  }

  // 1. Initial management handshake: FCGI_GET_VALUES + FCGI_GET_VALUES_RESULT + FCGI_UNKNOWN_TYPE
  emit(
    encodeRecord(
      FCGI_GET_VALUES,
      0,
      encodeParams([
        ["FCGI_MAX_CONNS", ""],
        ["FCGI_MAX_REQS", ""],
        ["FCGI_MPXS_CONNS", ""],
      ]),
      true,
    ),
  );
  emit(
    encodeRecord(
      FCGI_GET_VALUES_RESULT,
      0,
      encodeParams([
        ["FCGI_MAX_CONNS", "128"],
        ["FCGI_MAX_REQS", "1024"],
        ["FCGI_MPXS_CONNS", "1"],
      ]),
      true,
    ),
  );
  emit(encodeUnknownType(42));

  // 2. 52 multiplexed waves x 4 concurrent request IDs = 208 complete FastCGI transactions
  const WAVES = 52;
  const WAVE_WIDTH = 4;

  for (let wave = 0; wave < WAVES; wave++) {
    // Periodic management probe every 13 waves
    if (wave > 0 && wave % 13 === 0) {
      emit(
        encodeRecord(
          FCGI_GET_VALUES,
          0,
          encodeParams([
            ["FCGI_MAX_CONNS", ""],
            ["FCGI_MPXS_CONNS", ""],
          ]),
          true,
        ),
      );
      emit(
        encodeRecord(
          FCGI_GET_VALUES_RESULT,
          0,
          encodeParams([
            ["FCGI_MAX_CONNS", "128"],
            ["FCGI_MPXS_CONNS", "1"],
          ]),
          true,
        ),
      );
      if (wave === 26) {
        emit(encodeUnknownType(99));
      }
    }

    const batch = [];
    for (let slot = 0; slot < WAVE_WIDTH; slot++) {
      const seq = wave * WAVE_WIDTH + slot;
      const requestId = ((seq * 17 + 1) % 65534) + 1;
      const role =
        seq % 19 === 0
          ? FCGI_FILTER
          : seq % 11 === 0
            ? FCGI_AUTHORIZER
            : FCGI_RESPONDER;
      const method = role === FCGI_AUTHORIZER ? "GET" : pick(METHODS);
      const keepConn = seq % 9 !== 0;
      const hasBody = method === "POST" || method === "PUT" || method === "PATCH";
      const stdinStr = hasBody
        ? JSON.stringify({
            id: 50000 + seq,
            action: method.toLowerCase(),
            tenant: `org-${(seq % 12) + 1}`,
            items: [
              { sku: `SKU-${100 + (seq % 89)}`, qty: (seq % 5) + 1, cents: 1990 + (seq % 7) * 250 },
              { sku: `SKU-${200 + (seq % 53)}`, qty: 1, cents: 4500 },
            ],
            nonce: hexToken(16),
          })
        : "";
      const stdinBuf = Buffer.from(stdinStr, "utf8");
      const params = buildRequestParams(seq, role, method, stdinBuf.length);
      for (const [k, v] of params) {
        if (Buffer.byteLength(k) >= 128) longNvCount++;
        if (Buffer.byteLength(v) >= 128) longNvCount++;
      }
      batch.push({ seq, requestId, role, method, keepConn, stdinBuf, params });
      totalRequests += 1;
    }

    // Interleave BEGIN_REQUEST across all 4 multiplexed requests
    for (const req of batch) {
      emit(encodeBeginRequest(req.requestId, req.role, req.keepConn));
    }

    // Interleave PARAMS (split across 2 PARAMS records with complete NV pairs + empty terminator)
    for (const req of batch) {
      const splitIdx = Math.floor(req.params.length / 2);
      const p1 = encodeParams(req.params.slice(0, splitIdx));
      const p2 = encodeParams(req.params.slice(splitIdx));
      emit(encodeRecord(FCGI_PARAMS, req.requestId, p1, true));
      emit(encodeRecord(FCGI_PARAMS, req.requestId, p2, true));
      emit(encodeRecord(FCGI_PARAMS, req.requestId, Buffer.alloc(0), false));
    }

    // Interleave STDIN (+ DATA for Filter role)
    for (const req of batch) {
      if (req.stdinBuf.length > 0) {
        const mid = Math.floor(req.stdinBuf.length / 2);
        emit(encodeRecord(FCGI_STDIN, req.requestId, req.stdinBuf.subarray(0, mid), true));
        emit(encodeRecord(FCGI_STDIN, req.requestId, req.stdinBuf.subarray(mid), true));
      }
      emit(encodeRecord(FCGI_STDIN, req.requestId, Buffer.alloc(0), false));

      if (req.role === FCGI_FILTER) {
        const filterData = Buffer.from(
          `<!-- template:${req.seq} checksum:${hexToken(24)} mode:strict-filter -->\n<section>ok</section>\n`,
          "utf8",
        );
        emit(encodeRecord(FCGI_DATA, req.requestId, filterData, true));
        emit(encodeRecord(FCGI_DATA, req.requestId, Buffer.alloc(0), false));
      }
    }

    // Interleave responses (STDOUT, optional STDERR, optional ABORT, END_REQUEST)
    for (const req of batch) {
      if (req.seq % 37 === 17) {
        emit(encodeRecord(FCGI_ABORT_REQUEST, req.requestId, Buffer.alloc(0), false));
      }

      const status =
        req.role === FCGI_AUTHORIZER && req.seq % 2 === 0
          ? "200 OK"
          : req.seq % 23 === 0
            ? "503 Service Unavailable"
            : "200 OK";
      const respBody = `{"ok":true,"req":${req.seq},"rid":${req.requestId},"role":${req.role},"token":"${hexToken(20)}"}`;
      const stdoutHdr = Buffer.from(
        `Status: ${status}\r\nContent-Type: application/json\r\nX-Request-Id: ${req.requestId}\r\nContent-Length: ${respBody.length}\r\n\r\n`,
        "utf8",
      );
      const stdoutBody = Buffer.from(respBody, "utf8");
      emit(encodeRecord(FCGI_STDOUT, req.requestId, stdoutHdr, true));
      emit(encodeRecord(FCGI_STDOUT, req.requestId, stdoutBody, true));
      emit(encodeRecord(FCGI_STDOUT, req.requestId, Buffer.alloc(0), false));

      if (req.seq % 5 === 0) {
        const errMsg = Buffer.from(
          `[warn] php-fpm worker=${(req.seq % 8) + 1} req=${req.requestId} slow_query_ms=${range(12, 180)}\n`,
          "utf8",
        );
        emit(encodeRecord(FCGI_STDERR, req.requestId, errMsg, true));
        emit(encodeRecord(FCGI_STDERR, req.requestId, Buffer.alloc(0), false));
      }

      const protoStatus =
        req.seq % 53 === 50
          ? FCGI_OVERLOADED
          : req.seq % 71 === 70
            ? FCGI_CANT_MPX_CONN
            : req.seq % 97 === 96
              ? FCGI_UNKNOWN_ROLE
              : FCGI_REQUEST_COMPLETE;
      const appStatus = protoStatus === FCGI_REQUEST_COMPLETE ? (req.seq % 23 === 0 ? 1 : 0) : 0;
      emit(encodeEndRequest(req.requestId, appStatus, protoStatus));
    }
  }

  return {
    bytes: Buffer.concat(chunks),
    totalRecords,
    totalRequests,
    longNvCount,
  };
}

// Independent JS Wire Oracle implementing the exact FNV-1a 64-bit benchmark checksum
const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const REJECTED = 0xdeadbeefdeadbeefn;
const MASK64 = 0xffffffffffffffffn;

function mix(h, v) {
  return ((h ^ BigInt(v)) * FNV_PRIME) & MASK64;
}

function foldBytes(h, buf) {
  for (let i = 0; i < buf.length; i++) {
    h = ((h ^ BigInt(buf[i])) * FNV_PRIME) & MASK64;
  }
  return h;
}

function foldSlice(h, buf) {
  return foldBytes(mix(h, buf.length), buf);
}

function oracleOneCall(buf) {
  let pos = 0;
  let h = FNV_OFFSET;
  let recordCount = 0;

  while (pos < buf.length) {
    if (buf.length - pos < 8) return REJECTED;
    const version = buf[pos];
    const rtype = buf[pos + 1];
    const requestId = buf.readUInt16BE(pos + 2);
    const contentLen = buf.readUInt16BE(pos + 4);
    const paddingLen = buf[pos + 6];
    if (version !== FCGI_VERSION_1) return REJECTED;
    if (rtype < 1 || rtype > 11) return REJECTED;
    const isMgmt = rtype === 9 || rtype === 10 || rtype === 11;
    if (isMgmt && requestId !== 0) return REJECTED;
    if (!isMgmt && requestId === 0) return REJECTED;

    const total = 8 + contentLen + paddingLen;
    if (buf.length - pos < total) return REJECTED;
    const content = buf.subarray(pos + 8, pos + 8 + contentLen);

    h = mix(h, rtype);
    h = mix(h, requestId);
    h = mix(h, contentLen);
    h = mix(h, paddingLen);

    if (rtype === FCGI_BEGIN_REQUEST) {
      if (content.length !== 8) return REJECTED;
      const role = content.readUInt16BE(0);
      if (role < 1 || role > 3) return REJECTED;
      const keepConn = (content[2] & FCGI_KEEP_CONN) !== 0 ? 1 : 0;
      h = mix(h, 1);
      h = mix(h, role);
      h = mix(h, keepConn);
    } else if (rtype === FCGI_ABORT_REQUEST) {
      if (content.length !== 0) return REJECTED;
      h = mix(h, 2);
    } else if (rtype === FCGI_END_REQUEST) {
      if (content.length !== 8) return REJECTED;
      const appStatus = content.readUInt32BE(0);
      const protoStatus = content[4];
      if (protoStatus > 3) return REJECTED;
      h = mix(h, 3);
      h = mix(h, appStatus);
      h = mix(h, protoStatus);
    } else if (
      rtype === FCGI_PARAMS ||
      rtype === FCGI_GET_VALUES ||
      rtype === FCGI_GET_VALUES_RESULT
    ) {
      h = mix(h, rtype);
      let p = 0;
      let pairCount = 0;
      while (p < content.length) {
        let nameLen;
        if ((content[p] & 0x80) === 0) {
          nameLen = content[p];
          p += 1;
        } else {
          if (content.length - p < 4) return REJECTED;
          nameLen = (content.readUInt32BE(p) & 0x7fffffff) >>> 0;
          p += 4;
        }
        if (p >= content.length) return REJECTED;
        let valLen;
        if ((content[p] & 0x80) === 0) {
          valLen = content[p];
          p += 1;
        } else {
          if (content.length - p < 4) return REJECTED;
          valLen = (content.readUInt32BE(p) & 0x7fffffff) >>> 0;
          p += 4;
        }
        if (content.length - p < nameLen + valLen) return REJECTED;
        const name = content.subarray(p, p + nameLen);
        const val = content.subarray(p + nameLen, p + nameLen + valLen);
        p += nameLen + valLen;
        h = foldSlice(h, name);
        h = foldSlice(h, val);
        pairCount += 1;
      }
      h = mix(h, pairCount);
    } else if (
      rtype === FCGI_STDIN ||
      rtype === FCGI_STDOUT ||
      rtype === FCGI_STDERR ||
      rtype === FCGI_DATA
    ) {
      h = mix(h, rtype);
      h = foldSlice(h, content);
    } else if (rtype === FCGI_UNKNOWN_TYPE) {
      if (content.length !== 8) return REJECTED;
      h = mix(h, 11);
      h = mix(h, content[0]);
    } else {
      return REJECTED;
    }

    pos += total;
    recordCount += 1;
  }

  if (recordCount === 0) return REJECTED;
  h = mix(h, recordCount);
  return h === REJECTED ? (h ^ 1n) : h;
}

const { bytes, totalRecords, totalRequests, longNvCount } = buildFixture();
fs.writeFileSync(OUT_PATH, bytes);
const sha256 = crypto.createHash("sha256").update(bytes).digest("hex");
const checksum = oracleOneCall(bytes);
if (checksum === REJECTED) {
  throw new Error("Oracle rejected generated fixture!");
}

console.log(`Generated ${OUT_PATH}`);
console.log(`  bytes:         ${bytes.length} (${(bytes.length / 1024).toFixed(2)} KiB)`);
console.log(`  records:       ${totalRecords}`);
console.log(`  transactions:  ${totalRequests}`);
console.log(`  long_nv_4byte: ${longNvCount}`);
console.log(`  sha256:        ${sha256}`);
console.log(`  fnv1a_hex:     0x${checksum.toString(16).padStart(16, "0")}`);
console.log(`  fnv1a_dec:     ${checksum.toString(10)}`);

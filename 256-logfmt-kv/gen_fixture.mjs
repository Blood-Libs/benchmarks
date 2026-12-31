#!/usr/bin/env node
// Deterministic multi-line `logfmt` benchmark corpus generator (`fixture.bin`)
// and dual independent FNV-1a 64-bit parity oracles (literal Rust `logfmt 0.0.2`
// state machine + independent standard `go-logfmt` parser).
//
// Zero Math.random(), zero Date/time — running twice produces the exact same SHA-256.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_PATH = path.join(__dirname, "fixture.bin");

const FNV_OFFSET = 0xcbf29ce484222325n;
const FNV_PRIME = 0x0100000001b3n;
const MASK64 = 0xffffffffffffffffn;
const REJECTED = 0xdeadbeefdeadbeefn;

function makeRng(seed) {
  let state = seed >>> 0;
  return function nextU32() {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return (t ^ (t >>> 14)) >>> 0;
  };
}

const rng = makeRng(0x256a9d3f);

function pick(arr) {
  return arr[rng() % arr.length];
}

function randRange(lo, hi) {
  return lo + (rng() % (hi - lo + 1));
}

function hex8(v) {
  return (v >>> 0).toString(16).padStart(8, "0");
}

function formatTs(idx) {
  const secTotal = idx * 3 + (rng() % 3);
  const hh = String(Math.floor(secTotal / 3600) % 24).padStart(2, "0");
  const mm = String(Math.floor((secTotal % 3600) / 60)).padStart(2, "0");
  const ss = String(secTotal % 60).padStart(2, "0");
  const ms = String(rng() % 1000).padStart(3, "0");
  return `2026-12-31T${hh}:${mm}:${ss}.${ms}Z`;
}

function buildCorpus() {
  const svcs = [
    "api-gateway", "checkout-api", "auth-service", "billing-worker",
    "loki-ingester", "ingress-proxy", "edge-cdn", "search-ranker",
  ];
  const methods = ["GET", "POST", "PUT", "PATCH", "DELETE"];
  const hosts = [
    "api.shop.example", "edge.cdn.example", "auth.corp.example",
    "metrics.infra.example", "checkout.store.example",
  ];
  const regions = ["us-east-1", "us-west-2", "eu-central-1", "sa-east-1", "ap-northeast-1"];
  const tags = ["edge-01", "edge-02", "canary-a", "canary-b", "prod-blue", "prod-green"];
  const users = [
    "José Müller", "Renée São-Paulo", "François Dvořák",
    "Łukasz Kowalski", "Søren Lindqvist", "Mónica Alvarez",
  ];
  const pops = ["gru-01", "iad-02", "fra-04", "nrt-01", "lhr-03"];
  const paths = [
    "/api/v2/items?limit=50&sort=desc",
    "/api/v2/orders?status=open&page=3",
    "/v1/search?q=coffee+beans&lang=en",
    "/v2/webhooks/stripe?retry=1",
    "/api/v1/sessions?include=roles",
  ];
  const errCodes = ["E_TIMEOUT", "E_CONN_RESET", "E_RATE_LIMIT", "E_BAD_TOKEN", "E_UPSTREAM_503"];
  const queues = ["invoices", "emails", "webhooks", "thumbnails", "audit-export"];

  const TOTAL_LINES = 1500;
  const chunks = [];

  for (let i = 0; i < TOTAL_LINES; i++) {
    const profile = i % 6;
    const ts = formatTs(i);
    const traceId = hex8(rng());
    const eol = (i % 9 === 0) ? "\r\n" : "\n";
    let line = "";

    if (profile === 0) {
      // Profile 0: Heroku Router / API Gateway (quotes + escapes + flags + trailing empty value)
      const level = (i % 12 === 0) ? "warn" : "info";
      const method = pick(methods);
      const status = (level === "warn") ? 429 : pick([200, 200, 201, 204]);
      const lat = `${randRange(1, 240)}.${String(rng() % 100).padStart(2, "0")}`;
      const bytes = randRange(128, 65536);
      const tail = (i % 2 === 0) ? 'err=""' : "err=";
      line =
        `ts=${ts} level=${level} svc=${pick(svcs)} trace=${traceId} ` +
        `method=${method} path="${pick(paths)}" status=${status} ms=${lat} ` +
        `bytes=${bytes} retryable cached msg="req \\"ok\\" via \\\\gw\\\\ node" ${tail}`;
    } else if (profile === 1) {
      // Profile 1: Kubernetes / Envoy / Caddy ingress with UTF-8 user & quoted host path
      const status = pick([200, 200, 304, 429, 502]);
      const level = status >= 500 ? "error" : (status === 429 ? "warn" : "info");
      const dur = `${randRange(2, 480)}.${String(rng() % 1000).padStart(3, "0")}`;
      const ip3 = randRange(1, 250);
      const ip4 = randRange(2, 250);
      line =
        `ts=${ts} level=${level} svc=ingress host=${pick(hosts)} ` +
        `path="${pick(paths)}" status=${status} ms=${dur} ` +
        `up=10.42.${ip3}.${ip4}:8080 rate_limited ` +
        `msg="hit \\"limit\\" in \\\\edge\\\\ pool" user="${pick(users)}"`;
    } else if (profile === 2) {
      // Profile 2: Prometheus / Grafana Loki / Go slog ingester
      const samples = randRange(512, 32768);
      const bytes = samples * randRange(4, 16);
      const lat = `${randRange(1, 95)}.${String(rng() % 1000).padStart(3, "0")}`;
      const chunkId = `chk-${hex8(rng())}`;
      const tail = (i % 3 === 0) ? 'err=""' : "err=";
      line =
        `ts=${ts} level=info svc=loki chunk=${chunkId} samples=${samples} ` +
        `bytes=${bytes} flushed compactor_ok ` +
        `query="{app=\\"shop\\",env=\\"prod\\"}" ms=${lat} ` +
        `msg="flush \\"done\\" to \\\\s3\\\\ store" ${tail}`;
    } else if (profile === 3) {
      // Profile 3: Auth / DB error events with escaped backslash paths
      const attempt = randRange(1, 5);
      const backoff = `${attempt * 50}.${randRange(0, 9)}`;
      const uid = `u-${randRange(100000, 999999)}`;
      line =
        `ts=${ts} level=error svc=auth trace=${traceId} uid=${uid} ` +
        `zone=${pick(regions)} try=${attempt} backoff_ms=${backoff} timeout ` +
        `msg="key \\"bad\\": \\\\etc\\\\pub.pem" code=${pick(errCodes)} ` +
        `tag=${pick(tags)} err=""`;
    } else if (profile === 4) {
      // Profile 4: Billing / Worker jobs with decimals, flags, and UTF-8 customer names
      const items = randRange(1, 64);
      const total = `${randRange(5, 2500)}.${String(rng() % 100).padStart(2, "0")}`;
      const jobId = `job-${hex8(rng())}`;
      line =
        `ts=${ts} level=info svc=billing queue=${pick(queues)} job=${jobId} ` +
        `items=${items} usd=${total} idempotent dry_run ` +
        `user="${pick(users)}" note="paid \\"ok\\" \\\\hook\\\\ done" zone=${pick(regions)}`;
    } else {
      // Profile 5: Edge CDN metrics with multiple spaces, Unicode key `ƒ=2h3s`, and literal tab in quotes
      const ttl = pick([60, 300, 900, 3600, 86400]);
      const bytes = randRange(1024, 131072);
      const cache = (i % 4 === 0) ? "MISS" : "HIT";
      const dur = `${randRange(1, 9)}h${randRange(1, 59)}s`;
      const tail = (i % 2 === 0) ? 'err=""' : "err=";
      line =
        `ts=${ts}  level=debug  svc=cdn  pop=${pick(pops)}  cache=${cache}  ` +
        `ttl=${ttl}  ƒ=${dur}  r="esc\t"  gzip  tls13  bytes=${bytes}  ` +
        `msg="hit \\"obj\\" \\\\cdn\\\\hero.webp"  ${tail}`;
    }

    chunks.push(line + eol);
  }

  return Buffer.from(chunks.join(""), "utf8");
}

// ---------------------------------------------------------------------------
// Oracle 1: Literal port of Rust `logfmt 0.0.2` (`src/lib.rs` lines 17-79)
// ---------------------------------------------------------------------------
function parseLogfmt002Line(line) {
  let pair = null;
  const pairs = [];
  let buf = "";
  let escape = false;
  let garbage = false;
  let quoted = false;

  const completePair = (b, p) => {
    if (p !== null) {
      return { key: p.key, val: b };
    }
    return { key: b, val: null };
  };

  for (const c of line) {
    if (!quoted && c === " ") {
      if (buf.length > 0) {
        if (!garbage) {
          pairs.push(completePair(buf, pair));
          pair = null;
        }
        buf = "";
      }
      garbage = false;
    } else if (!quoted && c === "=") {
      if (buf.length > 0) {
        pair = { key: buf, val: null };
        buf = "";
      } else {
        garbage = true;
      }
    } else if (quoted && c === "\\") {
      escape = true;
    } else if (c === '"') {
      if (escape) {
        buf += c;
        escape = false;
      } else {
        quoted = !quoted;
      }
    } else {
      if (escape) {
        buf += "\\";
        escape = false;
      }
      buf += c;
    }
  }

  if (!garbage) {
    pairs.push(completePair(buf, pair));
  }
  return pairs;
}

// ---------------------------------------------------------------------------
// Oracle 2: Independent standard `go-logfmt` / strict parser
// ---------------------------------------------------------------------------
function parseStandardLine(line) {
  const pairs = [];
  let i = 0;
  const n = line.length;

  while (i < n) {
    while (i < n && (line[i] === " " || line[i] === "\t")) i++;
    if (i >= n) break;

    const ks = i;
    while (i < n && line[i] !== " " && line[i] !== "\t" && line[i] !== "=") {
      if (line[i] === '"') throw new Error(`unexpected quote in key at ${i}`);
      i++;
    }
    const key = line.slice(ks, i);
    if (key.length === 0) throw new Error(`empty key at ${ks}`);

    if (i >= n || line[i] === " " || line[i] === "\t") {
      pairs.push({ key, val: null });
      continue;
    }
    // Consume '='
    i++;
    if (i >= n || line[i] === " " || line[i] === "\t") {
      pairs.push({ key, val: "" });
      continue;
    }
    if (line[i] === '"') {
      i++;
      let val = "";
      let closed = false;
      while (i < n) {
        const ch = line[i++];
        if (ch === '"') {
          closed = true;
          break;
        }
        if (ch === "\\") {
          if (i >= n) throw new Error("trailing backslash");
          const esc = line[i++];
          if (esc === '"') val += '"';
          else if (esc === "\\") val += "\\";
          else if (esc === "n") val += "\n";
          else if (esc === "r") val += "\r";
          else if (esc === "t") val += "\t";
          else throw new Error(`invalid escape \\${esc}`);
        } else {
          val += ch;
        }
      }
      if (!closed) throw new Error("unterminated quote");
      pairs.push({ key, val });
    } else {
      const vs = i;
      while (i < n && line[i] !== " " && line[i] !== "\t") {
        if (line[i] === '"' || line[i] === "=") throw new Error(`bad char in unquoted value: ${line[i]}`);
        i++;
      }
      pairs.push({ key, val: line.slice(vs, i) });
    }
  }
  return pairs;
}

function mix(h, v) {
  return ((h ^ BigInt(v)) * FNV_PRIME) & MASK64;
}

function foldBytes(h, buf) {
  for (let i = 0; i < buf.length; i++) {
    h = ((h ^ BigInt(buf[i])) * FNV_PRIME) & MASK64;
  }
  return h;
}

function splitRustLines(text) {
  const out = [];
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "\n") {
      const end = (i > start && text[i - 1] === "\r") ? i - 1 : i;
      out.push(text.slice(start, end));
      start = i + 1;
    }
  }
  if (start < text.length) {
    out.push(text.slice(start));
  }
  return out;
}

function foldOracle(buf, parseFn) {
  const text = buf.toString("utf8");
  const lines = splitRustLines(text);
  let h = FNV_OFFSET;
  let lineCount = 0n;
  let totalPairs = 0n;
  let flags = 0;
  let emptyVals = 0;
  let totalKeyBytes = 0;
  let totalValBytes = 0;

  for (const line of lines) {
    if (line.length === 0) continue;
    lineCount += 1n;
    const pairs = parseFn(line);
    for (const p of pairs) {
      const kb = Buffer.from(p.key, "utf8");
      totalKeyBytes += kb.length;
      h = mix(h, kb.length);
      h = foldBytes(h, kb);
      if (p.val !== null) {
        const vb = Buffer.from(p.val, "utf8");
        totalValBytes += vb.length;
        if (vb.length === 0) emptyVals++;
        h = mix(h, 1n);
        h = foldBytes(h, vb);
        h = mix(h, vb.length);
      } else {
        flags++;
        h = mix(h, 0n);
      }
    }
    totalPairs += BigInt(pairs.length);
    h = mix(h, BigInt(pairs.length));
  }

  h = mix(h, lineCount);
  h = mix(h, totalPairs);
  if (h === REJECTED) h ^= 1n;
  return { h, lineCount, totalPairs, flags, emptyVals, totalKeyBytes, totalValBytes };
}

const data = buildCorpus();
fs.writeFileSync(OUT_PATH, data);

const sha256 = crypto.createHash("sha256").update(data).digest("hex");
const r002 = foldOracle(data, parseLogfmt002Line);
const rStd = foldOracle(data, parseStandardLine);

if (r002.h !== rStd.h || r002.totalPairs !== rStd.totalPairs || r002.flags !== rStd.flags || r002.emptyVals !== rStd.emptyVals) {
  console.error("PARITY MISMATCH between logfmt 0.0.2 oracle and standard logfmt oracle!");
  console.error("logfmt 0.0.2:", r002);
  console.error("standard    :", rStd);
  process.exit(1);
}

const hexCs = "0x" + r002.h.toString(16).padStart(16, "0");
console.log(`fixture_path=${OUT_PATH}`);
console.log(`bytes=${data.length} (${(data.length / 1024).toFixed(2)} KiB)`);
console.log(`sha256=${sha256}`);
console.log(`lines=${r002.lineCount} pairs=${r002.totalPairs} flags=${r002.flags} empty_vals=${r002.emptyVals}`);
console.log(`key_bytes=${r002.totalKeyBytes} val_bytes=${r002.totalValBytes}`);
console.log(`checksum_hex=${hexCs}`);
console.log(`checksum_dec=${r002.h.toString(10)}`);

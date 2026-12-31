#!/usr/bin/env node
// Deterministic fixture generator + independent JS wire oracle for 251-grok-patterns.
// Generates _bench/251-grok-patterns/fixture.bin ("GRK1" binary bundle, ~235 KiB):
//   - 36 linear-regex-clean Logstash Grok pattern definitions (100% compatible with
//     grok 2.4.1 `features = ["regex"]` and Blood `grok_patterns`)
//   - 3 production Grok rules:
//       0: ^%{COMBINEDAPACHELOG}$   (HTTP Apache/Nginx combined access log, 11 fields)
//       1: ^%{SYSLOGLINE}$          (Linux RFC 3164 syslog line, 5 fields incl. optional pid)
//       2: ^%{APP_LOG}$             (Structured microservice app log, 8 fields)
//   - 1,200 realistic log lines (400 per rule; 360 matching + 40 malformed/non-matching = 10% miss)
// Uses exclusively RFC 5737 documentation IPs (192.0.2.x, 198.51.100.x, 203.0.113.x)
// and RFC 2606 example domains (example.org, example.com, example.net).

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_PATH = path.join(__dirname, "fixture.bin");

// Deterministic xorshift32 PRNG (no Math.random(), no Date/time).
let rngState = 0x251a7c39 >>> 0;
function nextU32() {
  let x = rngState;
  x ^= (x << 13) >>> 0;
  x ^= x >>> 17;
  x ^= (x << 5) >>> 0;
  rngState = x >>> 0;
  return rngState;
}
function pick(arr) {
  return arr[nextU32() % arr.length];
}
function randRange(lo, hiIncl) {
  return lo + (nextU32() % (hiIncl - lo + 1));
}
function pad2(n) {
  return n < 10 ? "0" + n : String(n);
}
function pad3(n) {
  if (n < 10) return "00" + n;
  if (n < 100) return "0" + n;
  return String(n);
}
function hexByte(n) {
  return n.toString(16).padStart(2, "0");
}
function makeUuid() {
  const b = new Array(16);
  for (let i = 0; i < 16; i++) b[i] = nextU32() & 0xff;
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = b.map(hexByte).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
}
function makeDocIp() {
  const net = nextU32() % 3;
  const host = randRange(1, 254);
  if (net === 0) return `192.0.2.${host}`;
  if (net === 1) return `198.51.100.${host}`;
  return `203.0.113.${host}`;
}

// 36 standard Logstash Grok definitions — 100% linear regex (no lookaround, no atomic groups).
const PATTERN_DEFS = [
  ["USERNAME", "[A-Za-z0-9._-]+"],
  ["USER", "%{USERNAME}"],
  ["INT", "[+-]?[0-9]+"],
  ["POSINT", "[1-9][0-9]*"],
  ["NONNEGINT", "[0-9]+"],
  ["NUMBER", "[+-]?(?:[0-9]+(?:\\.[0-9]+)?|\\.[0-9]+)"],
  ["WORD", "[A-Za-z0-9_]+"],
  ["NOTSPACE", "[^ \\t]+"],
  ["SPACE", "[ \\t]*"],
  ["GREEDYDATA", ".*"],
  ["QUOTEDSTRING", "\"(?:\\\\.|[^\\\\\"])*\""],
  ["QS", "%{QUOTEDSTRING}"],
  ["IPV4", "(?:(?:25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9]?[0-9])\\.){3}(?:25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9]?[0-9])"],
  ["HOSTNAME", "[0-9A-Za-z][0-9A-Za-z-]*(?:\\.[0-9A-Za-z][0-9A-Za-z-]*)*"],
  ["IP", "%{IPV4}"],
  ["IPORHOST", "(?:%{IPV4}|%{HOSTNAME})"],
  ["UUID", "[A-Fa-f0-9]{8}-(?:[A-Fa-f0-9]{4}-){3}[A-Fa-f0-9]{12}"],
  ["MONTH", "(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)"],
  ["MONTHNUM", "(?:0[1-9]|1[0-2])"],
  ["MONTHDAY", "(?:0[1-9]|[12][0-9]|3[01]|[1-9])"],
  ["YEAR", "[0-9]{4}"],
  ["HOUR", "(?:2[0-3]|[01]?[0-9])"],
  ["MINUTE", "[0-5][0-9]"],
  ["SECOND", "(?:[0-5]?[0-9]|60)(?:\\.[0-9]+)?"],
  ["TIME", "%{HOUR}:%{MINUTE}:%{SECOND}"],
  ["ISO8601_TIMEZONE", "(?:Z|[+-]%{HOUR}:?%{MINUTE})"],
  ["TIMESTAMP_ISO8601", "%{YEAR}-%{MONTHNUM}-%{MONTHDAY}[T ]%{HOUR}:%{MINUTE}:%{SECOND}%{ISO8601_TIMEZONE}?"],
  ["HTTPDATE", "%{MONTHDAY}/%{MONTH}/%{YEAR}:%{TIME} %{INT}"],
  ["SYSLOGTIMESTAMP", "%{MONTH} +%{MONTHDAY} %{TIME}"],
  ["PROG", "[A-Za-z0-9_./-]+"],
  ["SYSLOGPROG", "%{PROG:program}(?:\\[%{POSINT:pid}\\])?"],
  ["SYSLOGHOST", "%{IPORHOST}"],
  ["SYSLOGBASE", "%{SYSLOGTIMESTAMP:timestamp} %{SYSLOGHOST:logsource} %{SYSLOGPROG}:"],
  ["LOGLEVEL", "(?:TRACE|DEBUG|INFO|WARN|WARNING|ERROR|CRITICAL|FATAL)"],
  ["HTTPD_COMMONLOG", "%{IPORHOST:clientip} %{USER:ident} %{USER:auth} \\[%{HTTPDATE:timestamp}\\] \"%{WORD:verb} %{NOTSPACE:request} HTTP/%{NUMBER:httpversion}\" %{INT:response:int} (?:%{INT:bytes:int}|-)"],
  ["COMBINEDAPACHELOG", "%{HTTPD_COMMONLOG} %{QS:referrer} %{QS:agent}"],
  ["SYSLOGLINE", "%{SYSLOGBASE} %{GREEDYDATA:message}"],
  ["APP_LOG", "%{TIMESTAMP_ISO8601:ts} \\[%{LOGLEVEL:level}\\] service=%{USERNAME:service} host=%{IP:host_ip} req=%{UUID:request_id} latency=%{NUMBER:latency_ms:float}ms status=%{INT:status:int} msg=%{GREEDYDATA:msg}"],
];

const RULES = [
  {
    pattern: "^%{COMBINEDAPACHELOG}$",
    fields: ["clientip", "ident", "auth", "timestamp", "verb", "request", "httpversion", "response", "bytes", "referrer", "agent"],
  },
  {
    pattern: "^%{SYSLOGLINE}$",
    fields: ["timestamp", "logsource", "program", "pid", "message"],
  },
  {
    pattern: "^%{APP_LOG}$",
    fields: ["ts", "level", "service", "host_ip", "request_id", "latency_ms", "status", "msg"],
  },
];

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const VERBS = ["GET", "POST", "PUT", "DELETE", "PATCH", "HEAD"];
const PATHS = [
  "/api/v2/orders",
  "/api/v2/customers/profile",
  "/api/v2/inventory/sku-4821",
  "/api/v2/payments/authorize",
  "/api/v2/search?q=widget&page=2&limit=50",
  "/static/assets/app.bundle.js",
  "/healthz",
  "/metrics/prometheus",
  "/v1/webhooks/dispatch",
  "/v1/catalog/categories/electronics?sort=price",
];
const HTTP_VERS = ["1.1", "2.0"];
const STATUSES = [200, 200, 200, 201, 204, 301, 304, 400, 401, 403, 404, 429, 500, 502, 503];
const USERS = ["-", "-", "alice", "bob", "ops-bot", "ci_runner", "svc.ingest", "auditor"];
const REFS = [
  "-",
  "https://www.example.org/",
  "https://portal.example.org/dashboard/overview",
  "https://docs.example.com/api/reference/v2",
  "https://status.example.net/incidents/2026",
];
const AGENTS = [
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15",
  "curl/8.7.1",
  "ExampleSDK/2.4.0 (linux-x86_64)",
  "Prometheus/2.54.1",
];
const HOSTS = [
  "web-01.example.org",
  "web-02.example.org",
  "api-gw-01.example.org",
  "db-replica-03.example.net",
  "worker-eu-04.example.com",
  "cache-edge-02.example.org",
];
const PROGS = ["sshd", "systemd", "nginx", "kernel", "cron", "haproxy", "postfix/smtpd", "auditd"];
const SYSLOG_MSGS = [
  "Accepted publickey for deploy from 198.51.100.42 port 51422 ssh2: ED25519 SHA256:examplekeyhash0123456789",
  "Started Session 412 of User ops-runner in slice user-1000.slice on worker cluster east-1",
  "upstream server 203.0.113.18:8443 health check succeeded in 4ms (200 OK, keepalive pool 16/64)",
  "reloaded configuration file /etc/service/config.toml without dropping active client connections",
  "TCP: out of memory -- consider tuning tcp_mem; current socket buffer usage 84% on interface eth0",
  "session closed for user ci_runner after 184 seconds; 12 commands audited to journal stream",
  "completed periodic log rotation and gzip compression for /var/log/service/access.log (saved 68%)",
  "TLS handshake verified client certificate CN=edge-node.example.org issuer=ExampleInternalCA",
];
const LEVELS = ["TRACE", "DEBUG", "INFO", "INFO", "INFO", "WARN", "ERROR", "CRITICAL"];
const SERVICES = ["order-api", "auth-gw", "billing-worker", "search-index", "notify-hub", "ledger-sync"];
const APP_MSGS = [
  "dispatched order batch shard=04 rows=128 retries=0 cache=hit region=us-east-1",
  "validated jwt token audience=api.example.org subject=acct_99412 scopes=read:orders,write:orders",
  "slow query threshold exceeded table=invoices plan=index_scan rows_examined=4820 duration_ms=184.5",
  "published event topic=payments.settled partition=7 offset=9182734 payload_bytes=2048",
  "rate limit window refreshed bucket=tenant_alpha remaining=940 limit=1000 reset_sec=60",
  "upstream circuit breaker state=CLOSED success_rate=99.94% window=300s target=inventory.example.net",
];
const TZS = ["Z", "+00:00", "-07:00", "+02:00", "-03:00"];

function makeApacheLine(idx) {
  // 10% realistic malformed / non-matching lines (every 10th line: idx % 10 === 9).
  if (idx % 10 === 9) {
    const kind = idx % 4;
    if (kind === 0) return `MALFORMED_ACCESS_LINE seq=${idx} missing quotes and timestamp payload=${"x".repeat(48)}`;
    if (kind === 1) return `999.999.999.999 - - [99/BadMon/2026:99:99:99 +0000] "BROKEN" 999 abc "-" "-"`;
    if (kind === 2) return `# nginx worker reload notice at sequence ${idx} (not an access log entry)`;
    return `192.0.2.10 - user [10/Oct/2026:13:55:36 +0000] "TRUNCATED_REQUEST_LINE_WITHOUT_HTTP_VERSION"`;
  }
  const ip = (idx % 5 === 0) ? pick(HOSTS) : makeDocIp();
  const ident = "-";
  const auth = pick(USERS);
  const day = pad2(randRange(1, 28));
  const mon = pick(MONTHS);
  const hh = pad2(randRange(0, 23));
  const mm = pad2(randRange(0, 59));
  const ss = pad2(randRange(0, 59));
  const tz = (idx % 2 === 0) ? "+0000" : "-0700";
  const verb = pick(VERBS);
  const req = `${pick(PATHS)}${idx % 3 === 0 ? `&req=${idx}` : ""}`;
  const ver = pick(HTTP_VERS);
  const status = pick(STATUSES);
  const bytes = status === 204 || status === 304 ? "-" : String(randRange(64, 524288));
  const ref = pick(REFS);
  const agent = pick(AGENTS);
  return `${ip} ${ident} ${auth} [${day}/${mon}/2026:${hh}:${mm}:${ss} ${tz}] "${verb} ${req} HTTP/${ver}" ${status} ${bytes} "${ref}" "${agent}"`;
}

function makeSyslogLine(idx) {
  if (idx % 10 === 9) {
    const kind = idx % 3;
    if (kind === 0) return `--- MARK --- journal heartbeat sequence=${idx} (missing syslog timestamp and program)`;
    if (kind === 1) return `2026/99/99 99:99:99 INVALID_SYSLOG_FORMAT host=unknown msg=dropped packet seq=${idx}`;
    return `    continuation stack line #${idx}: at org.example.daemon.Loop.poll(Loop.java:88)`;
  }
  const mon = pick(MONTHS);
  const d = randRange(1, 28);
  const dayStr = d < 10 ? ` ${d}` : String(d);
  const hh = pad2(randRange(0, 23));
  const mm = pad2(randRange(0, 59));
  const ss = pad2(randRange(0, 59));
  const host = (idx % 4 === 0) ? makeDocIp() : pick(HOSTS);
  const prog = pick(PROGS);
  const hasPid = (idx % 4 !== 0);
  const progPart = hasPid ? `${prog}[${randRange(100, 65000)}]` : prog;
  const msg = `${pick(SYSLOG_MSGS)} [seq=${idx} node=${host}]`;
  return `${mon} ${dayStr} ${hh}:${mm}:${ss} ${host} ${progPart}: ${msg}`;
}

function makeAppLogLine(idx) {
  if (idx % 10 === 9) {
    const kind = idx % 3;
    if (kind === 0) return `{"json_log":true,"seq":${idx},"level":"INFO","msg":"unstructured json line not matching APP_LOG"}`;
    if (kind === 1) return `2026-10-12T08:00:00Z [UNKNOWN_LVL] service=order-api host=not-an-ip req=bad-uuid latency=NaNms`;
    return `stacktrace continuation line ${idx}: caused by connection reset by peer on pool shard-02`;
  }
  const mon = pad2(randRange(1, 12));
  const day = pad2(randRange(1, 28));
  const hh = pad2(randRange(0, 23));
  const mm = pad2(randRange(0, 59));
  const ss = pad2(randRange(0, 59));
  const ms = pad3(randRange(0, 999));
  const tz = pick(TZS);
  const sep = (idx % 3 === 0) ? " " : "T";
  const ts = `2026-${mon}-${day}${sep}${hh}:${mm}:${ss}.${ms}${tz}`;
  const lvl = pick(LEVELS);
  const svc = pick(SERVICES);
  const ip = makeDocIp();
  const uuid = makeUuid();
  const latWhole = randRange(0, 450);
  const latFrac = pad2(randRange(0, 99));
  const status = pick(STATUSES);
  const msg = `${pick(APP_MSGS)} seq=${idx} trace_hop=${randRange(1, 8)}`;
  return `${ts} [${lvl}] service=${svc} host=${ip} req=${uuid} latency=${latWhole}.${latFrac}ms status=${status} msg=${msg}`;
}

// Build 1,200 lines: 400 rule 0, 400 rule 1, 400 rule 2 (interleaved by round-robin for realistic cache behavior).
const lines = [];
for (let i = 0; i < 400; i++) {
  lines.push({ ruleIdx: 0, text: makeApacheLine(i) });
  lines.push({ ruleIdx: 1, text: makeSyslogLine(i) });
  lines.push({ ruleIdx: 2, text: makeAppLogLine(i) });
}

// Serialize "GRK1" binary bundle.
const chunks = [];
function pushU8(v) { const b = Buffer.alloc(1); b.writeUInt8(v, 0); chunks.push(b); }
function pushU16(v) { const b = Buffer.alloc(2); b.writeUInt16LE(v, 0); chunks.push(b); }
function pushU32(v) { const b = Buffer.alloc(4); b.writeUInt32LE(v, 0); chunks.push(b); }
function pushStr16(s) {
  const b = Buffer.from(s, "utf8");
  if (b.length > 65535) throw new Error("string too long");
  pushU16(b.length);
  chunks.push(b);
}

chunks.push(Buffer.from("GRK1", "ascii"));
pushU16(PATTERN_DEFS.length);
pushU16(RULES.length);
pushU32(lines.length);

for (const [name, expr] of PATTERN_DEFS) {
  pushStr16(name);
  pushStr16(expr);
}
for (const r of RULES) {
  pushStr16(r.pattern);
  pushU16(r.fields.length);
  for (const f of r.fields) {
    pushStr16(f);
  }
}
for (const rec of lines) {
  pushU8(rec.ruleIdx);
  pushStr16(rec.text);
}

const bundle = Buffer.concat(chunks);
fs.writeFileSync(OUT_PATH, bundle);
const sha256 = crypto.createHash("sha256").update(bundle).digest("hex");

// Independent JS Grok expander + RegExp oracle computing the exact FNV-1a 64-bit checksum.
const MASK64 = 0xffffffffffffffffn;
const FNV_PRIME = 0x00000100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const REJECTED = 0xdeadbeefdeadbeefn;

function mix(h, v) {
  return ((h ^ BigInt(v)) * FNV_PRIME) & MASK64;
}
function foldBytes(h, buf) {
  for (let i = 0; i < buf.length; i++) {
    h = ((h ^ BigInt(buf[i])) * FNV_PRIME) & MASK64;
  }
  return h;
}

const defMap = new Map(PATTERN_DEFS);
function expandGrokJs(pat, aliasOnly) {
  let idx = 0;
  const aliases = new Map();
  function rec(s, depth) {
    if (depth > 64) throw new Error("cycle");
    return s.replace(/%\{([A-Za-z0-9_]+)(?::([A-Za-z0-9_.\-\[\]]*))?(?::([A-Za-z0-9_.\-\[\]]+))?\}/g, (_m, name, alias) => {
      const def = defMap.get(name);
      if (def === undefined) throw new Error(`missing ${name}`);
      const inner = rec(def, depth + 1);
      const a = alias || "";
      if (aliasOnly && !a) {
        return `(?:${inner})`;
      }
      const gname = `_n_${idx++}`;
      aliases.set(gname, a || name);
      return `(?<${gname}>${inner})`;
    });
  }
  const expanded = rec(pat, 0);
  const re = new RegExp(expanded);
  // Reverse map logical field name -> synthetic group name (last one wins).
  const fieldToSynth = new Map();
  for (const [synth, logical] of aliases.entries()) {
    fieldToSynth.set(logical, synth);
  }
  return { re, fieldToSynth };
}

const compiledJs = RULES.map((r) => ({
  ...expandGrokJs(r.pattern, true),
  fields: r.fields,
}));

let h = FNV_OFFSET;
h = mix(h, PATTERN_DEFS.length);
h = mix(h, RULES.length);
h = mix(h, lines.length);

let matchedLines = 0;
let matchedFields = 0;
const ruleHits = [0, 0, 0];

for (let i = 0; i < lines.length; i++) {
  const { ruleIdx, text } = lines[i];
  h = mix(h, i);
  h = mix(h, ruleIdx);
  const rule = compiledJs[ruleIdx];
  const m = rule.re.exec(text);
  if (m && m.groups) {
    matchedLines++;
    ruleHits[ruleIdx]++;
    h = mix(h, 1);
    for (let fi = 0; fi < rule.fields.length; fi++) {
      const fname = rule.fields[fi];
      const synth = rule.fieldToSynth.get(fname);
      const val = synth !== undefined ? m.groups[synth] : undefined;
      if (val !== undefined) {
        matchedFields++;
        const fb = Buffer.from(fname, "utf8");
        const vb = Buffer.from(val, "utf8");
        h = mix(h, 2);
        h = mix(h, fi);
        h = foldBytes(h, fb);
        h = mix(h, fb.length);
        h = foldBytes(h, vb);
        h = mix(h, vb.length);
      } else {
        h = mix(h, 3);
        h = mix(h, fi);
      }
    }
  } else {
    h = mix(h, 0);
  }
}

h = mix(h, matchedLines);
h = mix(h, matchedFields);
if (h === REJECTED) h ^= 1n;

console.log(`fixture: ${OUT_PATH}`);
console.log(`bytes:   ${bundle.length} (${(bundle.length / 1024).toFixed(2)} KiB)`);
console.log(`sha256:  ${sha256}`);
console.log(`counts:  defs=${PATTERN_DEFS.length} rules=${RULES.length} lines=${lines.length} matched_lines=${matchedLines} (hits=${ruleHits.join("/")}) matched_fields=${matchedFields}`);
console.log(`oracle:  hex=0x${h.toString(16).padStart(16, "0")} dec=${h.toString(10)}`);

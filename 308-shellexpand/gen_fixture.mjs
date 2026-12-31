#!/usr/bin/env node
// Deterministic fixture generator & independent `shellexpand 3.1.2` JS BigInt oracle
// for `_bench/308-shellexpand/fixture.bin`.

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_PATH = path.join(__dirname, "fixture.bin");

// Mulberry32 deterministic PRNG
function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const rng = mulberry32(0x3080cafe);
function pick(arr) {
  return arr[Math.floor(rng() * arr.length)];
}
function randInt(lo, hi) {
  return lo + Math.floor(rng() * (hi - lo + 1));
}

const HOME_DIR = "/home/blood_runner";

// 32 deterministic environment variables (normal values, empty, UTF-8, non-recursive,
// tilde/slash quirks, and 3 error-producing entries).
const RAW_ENV = [
  { k: "APP_ENV", kind: 0, v: "production" },
  { k: "APP_NAME", kind: 0, v: "blood-runner" },
  { k: "BUILD_DIR", kind: 0, v: "/var/cache/build/artifacts/x86_64-unknown-linux-gnu" },
  { k: "CARGO_HOME", kind: 0, v: "/opt/toolchains/rust/cargo" },
  { k: "CDN_URL", kind: 0, v: "https://cdn.example.org/assets/v3" },
  { k: "CONFIG_ROOT", kind: 0, v: "/etc/services/platform/config" },
  { k: "DB_HOST", kind: 0, v: "db-primary.internal.cluster.local" },
  { k: "DB_PORT", kind: 0, v: "5432" },
  { k: "EMPTY_VAR", kind: 0, v: "" },
  { k: "ERR_AUTH", kind: 1, code: 11 },
  { k: "ERR_FORBIDDEN", kind: 1, code: 22 },
  { k: "ERR_SECRET", kind: 1, code: 33 },
  { k: "GREETING", kind: 0, v: "Olá, mundo — 日本語テスト" },
  { k: "HOME", kind: 0, v: "/home/blood_runner" },
  { k: "JAVA_OPTS", kind: 0, v: "-Xms512m -Xmx2048m -XX:+UseG1GC" },
  { k: "LOG_LEVEL", kind: 0, v: "info" },
  { k: "MAX_CONNS", kind: 0, v: "256" },
  { k: "NON_RECURSIVE", kind: 0, v: "$APP_NAME/${DB_HOST:-nope}" },
  { k: "PATH", kind: 0, v: "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin" },
  { k: "REGION", kind: 0, v: "us-east-1" },
  { k: "RELEASE_TAG", kind: 0, v: "v2026.12.31-rc1" },
  { k: "SERVICE_PORT", kind: 0, v: "8443" },
  { k: "SLASH_SUB", kind: 0, v: "/sub/workspace/bin" },
  { k: "TEMP_DIR", kind: 0, v: "/tmp/work" },
  { k: "TILDE_VAL", kind: 0, v: "~" },
  { k: "USER", kind: 0, v: "deploy" },
  { k: "VERSION_1", kind: 0, v: "3.1.2" },
  { k: "WORK_ROOT", kind: 0, v: "/srv/workspaces/prod/cluster-01" },
  { k: "XDG_CACHE_HOME", kind: 0, v: "/var/cache/xdg/deploy" },
  { k: "XDG_CONFIG_HOME", kind: 0, v: "/etc/xdg/deploy" },
  { k: "_PRIVATE_KEY_ID", kind: 0, v: "key_01J9X8Z" },
  { k: "élan", kind: 0, v: "ἐκθυμία" },
];

// Sort strictly by raw UTF-8 bytes so binary search is identical in Rust & Blood.
const ENV_ENTRIES = RAW_ENV.map((e) => ({
  ...e,
  kb: Buffer.from(e.k, "utf8"),
  vb: e.kind === 0 ? Buffer.from(e.v, "utf8") : Buffer.from([e.code]),
})).sort((a, b) => Buffer.compare(a.kb, b.kb));

const ENV_MAP = new Map();
for (const e of ENV_ENTRIES) {
  ENV_MAP.set(e.k, e);
}

// ---------------------------------------------------------------------------
// Independent JS Oracle Matching `shellexpand 3.1.2` (`src/funcs.rs`) Exact Rules
// ---------------------------------------------------------------------------

// Matches Rust `char::is_alphanumeric() || c == '_'` on all characters we generate.
function isValidVarNameChar(cp) {
  if (cp < 128) {
    return (
      (cp >= 0x30 && cp <= 0x39) ||
      (cp >= 0x41 && cp <= 0x5a) ||
      (cp >= 0x61 && cp <= 0x7a) ||
      cp === 0x5f
    );
  }
  const ch = String.fromCodePoint(cp);
  // Unicode Alphabetic or Number (matches Rust char::is_alphanumeric)
  return /[\p{Alphabetic}\p{Number}]/u.test(ch);
}

function oracleTilde(input, homeDir) {
  if (!input.startsWith("~")) return input;
  const rest = input.slice(1);
  // Unix/WASM mode: only "" or starts with "/"
  if (rest.length === 0 || rest.startsWith("/")) {
    return homeDir + rest;
  }
  return input;
}

function oracleEnv(input, strict) {
  const firstIdx = input.indexOf("$");
  if (firstIdx === -1) return { ok: true, value: input };

  let out = "";
  let s = input;
  let nextDollar = firstIdx;

  while (true) {
    out += s.slice(0, nextDollar);
    s = s.slice(nextDollar);
    if (s.length === 0) break;

    const after = s.slice(1);
    const nextCp = after.length > 0 ? after.codePointAt(0) : -1;

    if (nextCp === 0x7b /* '{' */) {
      const closeIdx = s.indexOf("}");
      if (closeIdx !== -1) {
        let defaultVal = null;
        const splitIdx = s.slice(0, closeIdx).indexOf(":-");
        let varEnd = closeIdx;
        if (splitIdx !== -1 && splitIdx !== 2) {
          defaultVal = s.slice(splitIdx + 2, closeIdx);
          varEnd = splitIdx;
        }
        const varName = s.slice(2, varEnd);
        const entry = ENV_MAP.get(varName);
        if (entry && entry.kind === 0) {
          out += entry.v;
        } else if (entry && entry.kind === 1 && strict) {
          if (defaultVal !== null) {
            out += defaultVal;
          } else {
            return { ok: false, varName, code: entry.code };
          }
        } else {
          if (defaultVal !== null) {
            out += defaultVal;
          } else {
            out += s.slice(0, closeIdx + 1);
          }
        }
        s = s.slice(closeIdx + 1);
        const nd = s.indexOf("$");
        nextDollar = nd === -1 ? s.length : nd;
      } else {
        out += s.slice(0, 2);
        s = s.slice(2);
        const nd = s.indexOf("$");
        nextDollar = nd === -1 ? s.length : nd;
      }
    } else if (nextCp !== -1 && isValidVarNameChar(nextCp)) {
      let endIdx = 1;
      while (endIdx < s.length) {
        const cp = s.codePointAt(endIdx);
        if (!isValidVarNameChar(cp)) break;
        endIdx += cp > 0xffff ? 2 : 1;
      }
      const varName = s.slice(1, endIdx);
      const entry = ENV_MAP.get(varName);
      if (entry && entry.kind === 0) {
        out += entry.v;
      } else if (entry && entry.kind === 1 && strict) {
        return { ok: false, varName, code: entry.code };
      } else {
        out += s.slice(0, endIdx);
      }
      s = s.slice(endIdx);
      const nd = s.indexOf("$");
      nextDollar = nd === -1 ? s.length : nd;
    } else {
      out += "$";
      if (nextCp === 0x24 /* '$' */) {
        s = s.slice(2);
      } else {
        s = s.slice(1);
      }
      const nd = s.indexOf("$");
      nextDollar = nd === -1 ? s.length : nd;
    }
  }

  return { ok: true, value: out };
}

function oracleFull(input, homeDir, strict) {
  const er = oracleEnv(input, strict);
  if (!er.ok) return er;
  const s = er.value;
  if (!input.startsWith("~") && s.startsWith("~")) {
    return { ok: true, value: s };
  }
  return { ok: true, value: oracleTilde(s, homeDir) };
}

// ---------------------------------------------------------------------------
// Generate 3,000 Realistic Mixed Records
// ---------------------------------------------------------------------------

const NORMAL_KEYS = ENV_ENTRIES.filter((e) => e.kind === 0).map((e) => e.k);
const ASCII_NORMAL_KEYS = NORMAL_KEYS.filter((k) => /^[\x00-\x7f]+$/.test(k));
const ERR_KEYS = ENV_ENTRIES.filter((e) => e.kind === 1).map((e) => e.k);
const UNSET_KEYS = ["UNSET_A", "MISSING_PORT", "NO_SUCH_DIR", "FALLBACK_HOST", "CUSTOM_FLAG", "OPT_TOKEN"];
const DEFAULTS = ["8080", "localhost", "/var/tmp", "default-val", "", "eu-central-1", "a:-b", "v1.0"];
const SUBDIRS = ["config", "logs", "data", "bin", "cache", "releases", "scripts", "tls", "metrics", "backups"];
const FILES = ["app.toml", "server.yaml", "docker-compose.yml", "nginx.conf", "worker.json", "env.sh", "cert.pem", "index.html"];

const PLAIN_LONG_SAMPLES = [
  "/usr/local/share/applications/production/cluster-01/services/api-gateway/config/routes-v2.yaml",
  "https://registry.internal.example.org/v2/platform/backend-worker/manifests/sha256:9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08",
  "docker run --rm --network host --read-only --tmpfs /tmp:rw,noexec,nosuid,size=256m ghcr.io/org/service:2026.12.31 --workers 8 --bind 0.0.0.0:8080",
  "postgres://readonly_analytics@replica-03.eu-west-1.internal:5432/telemetry?sslmode=verify-full&connect_timeout=5&application_name=nightly_rollup",
  "/opt/observability/opentelemetry-collector/pipelines/traces/batch-processor/segment-00042.parquet",
  "plain-configuration-value-without-dollar-or-tilde-for-fast-simd-pass-check-0123456789abcdefghijklmnopqrstuvwxyz",
];

function genRecord(idx) {
  // First 20 records are pinned edge-case sentinels covering every single semantic rule
  const pinned = [
    "",
    "plain/path/no/expansion",
    "~",
    "~/config/app.toml",
    "~otheruser/docs",
    "middle/~/not-expanded",
    "~\\windows\\path\\stays\\literal",
    "~$SLASH_SUB/tool",
    "~$APP_NAME/literal",
    "~$EMPTY_VAR",
    "$EMPTY_VAR~/no_tilde",
    "$TILDE_VAL/no_tilde",
    "${TILDE_VAL}no_tilde",
    "~/$APP_NAME/${UNSET_A:-42}/$$/end",
    "~/${EMPTY_VAR:-ignored_in_3_1_2}/after",
    "${UNSET_A-single_dash_is_var_name}",
    "${ERR_AUTH:-rescued_default}",
    "~/$ERR_AUTH/boom",
    "with $élan and ${élan} and $NON_RECURSIVE and $🚀!",
    "braced=${}/${:-42}/$$$/$$$$/unclosed=${open/$USER/$",
  ];
  if (idx < pinned.length) return pinned[idx];

  const r = rng();
  if (r < 0.20) {
    // Plain strings (no `$`, no leading `~`), varying lengths 8..220B
    if (rng() < 0.5) {
      return `${pick(PLAIN_LONG_SAMPLES)}/${pick(SUBDIRS)}/${idx}`;
    }
    return `/${pick(SUBDIRS)}/${pick(SUBDIRS)}/${pick(FILES)}?id=${idx}&mode=fast`;
  } else if (r < 0.32) {
    // Tilde-only paths (no `$`)
    const sub = rng();
    if (sub < 0.55) return `~/${pick(SUBDIRS)}/${pick(SUBDIRS)}/${pick(FILES)}`;
    if (sub < 0.70) return "~";
    if (sub < 0.85) return `~user${randInt(1, 99)}/${pick(SUBDIRS)}/${pick(FILES)}`;
    if (sub < 0.93) return `/${pick(SUBDIRS)}/~/${pick(FILES)}`;
    return `~\\${pick(SUBDIRS)}\\${pick(FILES)}`;
  } else if (r < 0.57) {
    // Realistic env configs: $VAR, ${VAR}, ${VAR:-default}, ${VAR-default}, $$ escapes, unclosed
    const k1 = pick(ASCII_NORMAL_KEYS);
    const k2 = pick(ASCII_NORMAL_KEYS);
    const u1 = pick(UNSET_KEYS);
    const d1 = pick(DEFAULTS);
    const sub = rng();
    if (sub < 0.30) {
      return `export URL="https://$DB_HOST:\${${k1}}/${pick(SUBDIRS)}/\${${u1}:-${d1}}"`;
    } else if (sub < 0.55) {
      return `/${pick(SUBDIRS)}/$${k1}/\${${k2}}_svc/price=$$${randInt(10, 999)}/\${${u1}:-${d1}}`;
    } else if (sub < 0.72) {
      return `--opt=\${${u1}-${d1}} --env=$${k1} --tag=\${${k2}} --lit=$$${k1}`;
    } else if (sub < 0.86) {
      return `cmd \${${k1}:-fallback} \${} \${:-99} $${k2} trailing$`;
    } else {
      return `cmd \${${u1}:-${d1}} $_PRIVATE_KEY_ID unclosed=\${partial/$${k1}`;
    }
  } else if (r < 0.72) {
    // Combined tilde + env (including quirks!)
    const k1 = pick(ASCII_NORMAL_KEYS);
    const u1 = pick(UNSET_KEYS);
    const d1 = pick(DEFAULTS);
    const sub = rng();
    if (sub < 0.45) {
      return `~/$${k1}/${pick(SUBDIRS)}/\${${u1}:-${d1}}/${pick(FILES)}`;
    } else if (sub < 0.62) {
      return `~$SLASH_SUB/$${k1}/${pick(FILES)}`;
    } else if (sub < 0.74) {
      return `~$EMPTY_VAR`;
    } else if (sub < 0.86) {
      return `$TILDE_VAL/$${k1}/${pick(SUBDIRS)}`;
    } else {
      return `~other/$${k1}/${pick(FILES)}`;
    }
  } else if (r < 0.82) {
    // Unicode, non-recursive, empty-var, emoji edge cases
    const k1 = pick(ASCII_NORMAL_KEYS);
    const sub = rng();
    if (sub < 0.35) {
      return `greeting="$GREETING" lang=$élan/\${élan}/$${k1}`;
    } else if (sub < 0.65) {
      return `nested=$NON_RECURSIVE empty=\${EMPTY_VAR:-never_used} plain=$EMPTY_VAR/ok`;
    } else {
      return `icon=$🚀/user=$USER/ver=$VERSION_1/val=$élan`;
    }
  } else if (r < 0.92) {
    // Error-triggering records + error-suppressed defaults
    const ek = pick(ERR_KEYS);
    const k1 = pick(ASCII_NORMAL_KEYS);
    const sub = rng();
    if (sub < 0.40) {
      return `~/$${k1}/$${ek}/${pick(FILES)}`;
    } else if (sub < 0.72) {
      return `auth=\${${ek}} host=$DB_HOST:$DB_PORT`;
    } else {
      return `safe=\${${ek}:-anon}/$${k1}/${pick(SUBDIRS)}`;
    }
  } else {
    // Long multi-variable strings (140..340 bytes) crossing multiple SIMD 32B/64B chunks
    const k1 = pick(ASCII_NORMAL_KEYS);
    const k2 = pick(ASCII_NORMAL_KEYS);
    const k3 = pick(ASCII_NORMAL_KEYS);
    const u1 = pick(UNSET_KEYS);
    const d1 = pick(DEFAULTS);
    return `~/$WORK_ROOT/deployments/$APP_ENV/\${${k1}}/${pick(SUBDIRS)}/bin:$PATH:$BUILD_DIR --java="$JAVA_OPTS" --cdn="$CDN_URL/\${${k2}}/\${${u1}:-${d1}}" --key=\${_PRIVATE_KEY_ID} --extra=$$/$${k3}/${pick(FILES)}`;
  }
}

const REC_COUNT = 3000;
const records = [];
for (let i = 0; i < REC_COUNT; i++) {
  records.push(genRecord(i));
}

// ---------------------------------------------------------------------------
// Compute Expected Counts, Max Expanded Length & FNV-1a 64-bit Oracle Checksum
// ---------------------------------------------------------------------------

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

function foldLenBytes(h, buf) {
  return foldBytes(mix(h, buf.length), buf);
}

let h = FNV_OFFSET;
let okCount = 0;
let errCount = 0;
let maxInBytes = 0;
let maxOutBytes = 0;

for (const rec of records) {
  const rb = Buffer.from(rec, "utf8");
  if (rb.length > maxInBytes) maxInBytes = rb.length;

  const rStrict = oracleFull(rec, HOME_DIR, true);
  if (rStrict.ok) {
    okCount++;
    const ob = Buffer.from(rStrict.value, "utf8");
    if (ob.length > maxOutBytes) maxOutBytes = ob.length;
    h = mix(h, 1);
    h = foldLenBytes(h, ob);
  } else {
    errCount++;
    const vb = Buffer.from(rStrict.varName, "utf8");
    h = mix(h, 2);
    h = mix(h, rStrict.code);
    h = foldLenBytes(h, vb);
  }

  const rNoErr = oracleFull(rec, HOME_DIR, false);
  const nb = Buffer.from(rNoErr.value, "utf8");
  if (nb.length > maxOutBytes) maxOutBytes = nb.length;
  h = mix(h, 3);
  h = foldLenBytes(h, nb);
}

h = mix(h, okCount);
h = mix(h, errCount);
if (h === REJECTED) h = h ^ 1n;

// ---------------------------------------------------------------------------
// Serialize Compact `"SHEX"` Binary Bundle
// ---------------------------------------------------------------------------

const homeBuf = Buffer.from(HOME_DIR, "utf8");
const chunks = [];

const hdr = Buffer.alloc(24);
hdr.write("SHEX", 0, 4, "ascii");
hdr.writeUInt32LE(ENV_ENTRIES.length, 4);
hdr.writeUInt32LE(homeBuf.length, 8);
hdr.writeUInt32LE(REC_COUNT, 12);
hdr.writeUInt32LE(okCount, 16);
hdr.writeUInt32LE(errCount, 20);
chunks.push(hdr);
chunks.push(homeBuf);

for (const e of ENV_ENTRIES) {
  const eh = Buffer.alloc(4);
  eh.writeUInt8(e.kind, 0);
  eh.writeUInt8(e.kb.length, 1);
  eh.writeUInt16LE(e.vb.length, 2);
  chunks.push(eh, e.kb, e.vb);
}

for (const rec of records) {
  const rb = Buffer.from(rec, "utf8");
  const rh = Buffer.alloc(2);
  rh.writeUInt16LE(rb.length, 0);
  chunks.push(rh, rb);
}

const outBuf = Buffer.concat(chunks);
fs.writeFileSync(OUT_PATH, outBuf);
const sha = crypto.createHash("sha256").update(outBuf).digest("hex");

console.log(`fixture.bin: ${outBuf.length} bytes, sha256=${sha}`);
console.log(`env=${ENV_ENTRIES.length}, records=${REC_COUNT}, ok=${okCount}, err=${errCount}`);
console.log(`max_in=${maxInBytes} bytes, max_out=${maxOutBytes} bytes`);
console.log(`oracle checksum: dec=${h.toString(10)} hex=0x${h.toString(16).padStart(16, "0")}`);

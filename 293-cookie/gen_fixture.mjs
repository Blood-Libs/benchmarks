#!/usr/bin/env node
// Deterministic fixture generator for 293-cookie benchmark ("CKB1").
// Zero randomness (fixed-seed Mulberry32 PRNG), zero clock reads.

import { writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(__dirname, "fixture.bin");

function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const rng = mulberry32(0x293c007e);
function pickInt(n) {
  return Math.floor(rng() * n);
}
function pick(arr) {
  return arr[pickInt(arr.length)];
}

const WEEKDAYS_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const WEEKDAYS_LONG = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
];
const MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

function pad2(n) {
  return n < 10 ? "0" + n : "" + n;
}

function makeDateString(fmtKind) {
  // Valid Gregorian dates in 1990..2068 (safe for all 4 cookie 0.18.4 formats)
  const year = 1990 + pickInt(79);
  const monthIdx = pickInt(12);
  const maxDay = monthIdx === 1 ? 28 : [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][monthIdx];
  const day = 1 + pickInt(maxDay);
  const hour = pickInt(24);
  const minute = pickInt(60);
  const second = pickInt(60);
  const wd = new Date(Date.UTC(year, monthIdx, day)).getUTCDay();
  const mon = MONTHS[monthIdx];
  const hms = `${pad2(hour)}:${pad2(minute)}:${pad2(second)}`;

  if (fmtKind === 0) {
    // FMT1 IMF-fixdate (with weekday)
    return `${WEEKDAYS_SHORT[wd]}, ${pad2(day)} ${mon} ${year} ${hms} GMT`;
  }
  if (fmtKind === 1) {
    // FMT1 without weekday
    return `${pad2(day)} ${mon} ${year} ${hms} GMT`;
  }
  if (fmtKind === 2) {
    // FMT2 RFC 850 (strict 2-digit year: 70..99 -> 1970..1999, 00..69 -> 2000..2069)
    const yy = pad2(year % 100);
    return `${WEEKDAYS_LONG[wd]}, ${pad2(day)}-${mon}-${yy} ${hms} GMT`;
  }
  if (fmtKind === 3) {
    // FMT3 ANSI C asctime()
    const dStr = day < 10 ? ` ${day}` : `${day}`;
    return `${WEEKDAYS_SHORT[wd]} ${mon} ${dStr} ${hms} ${year}`;
  }
  // FMT4 hyphenated short weekday
  const yStr = pickInt(3) === 0 ? pad2(year % 100) : `${year}`;
  return `${WEEKDAYS_SHORT[wd]}, ${pad2(day)}-${mon}-${yStr} ${hms} GMT`;
}

// ---------------------------------------------------------------------------
// Section 1: 600 Set-Cookie Headers (mode 0 = raw, mode 1 = percent-encoded)
// ---------------------------------------------------------------------------
const setCookies = [];

// 20 canonical upstream edge cases first
const canonicalSetCookies = [
  [0, "session_id=abc123def456; HttpOnly; Secure; SameSite=Lax; Path=/; Domain=.example.com; Max-Age=3600; Expires=Wed, 21 Oct 2015 07:28:00 GMT"],
  [0, "__Host-auth=\"quoted_token_v2\"; HttpOnly; SameSite=None; Partitioned; Path=/; Max-Age=86400"],
  [0, "legacy_rfc850=v1; Expires=Sunday, 06-Nov-94 08:49:37 GMT; Path=/legacy; Domain=sub.example.org"],
  [0, "asctime_ck=v2; Expires=Sun Nov  6 08:49:37 1994; Secure; SameSite=Strict"],
  [0, "hyphen_abbrev=v3; Expires=Thu, 10-Sep-69 20:00:00 GMT; Max-Age=-120"],
  [0, "hyphen_1970=v4; Expires=Thu, 10-Sep-70 20:00:00 GMT; Max-Age=0"],
  [0, "huge_max_age=v5; Max-Age=1267650600228229401496703205376; HttpOnly"],
  [0, "bad_max_age=v6; Max-Age=60; Max-Age=; Max-Age=-; Max-Age=+10; Max-Age=abc"],
  [0, "bad_date=v7; Expires=Sunday, 06-Nov-1994 08:49:37 GMT; Path=/a; Domain=..crates.io"],
  [0, "same_site_none_auto_sec=v8; SameSite=nOnE; Path=/cross"],
  [0, "partitioned_auto_sec=v9; PARTITIONED; Path=/embed"],
  [0, " \t\u00a0__Host-nbsp= \u00a0val\u00a0 ; Secure; Path=/"],
  [0, "no_equals_sign_at_all"],
  [0, "   =empty_cookie_name; Path=/"],
  [0, "\r__Host-ctrl=injected; Secure"],
  [1, "my%20cookie=hello%3B%20world%2C%20caf%C3%A9%21%25%3F; HttpOnly; Secure; SameSite=Lax; Path=/api/v1"],
  [1, "__Host-user%20pref=theme%3Ddark%3Blang%3Dpt-BR; Partitioned; Path=/; Max-Age=7200"],
  [1, "%5F%5FHost-spoofed=bad; Secure; Path=/"],
  [1, "__Host-%48ttp-spoofed=bad; Secure; Path=/"],
  [1, "broken_utf8=%FF%FE; Path=/"],
];
for (const [mode, str] of canonicalSetCookies) {
  setCookies.push({ mode, str });
}

const NAMES = [
  "sid", "csrf_token", "theme", "lang", "ab_bucket", "cart_id",
  "__Host-sess", "__Secure-auth", "analytics_v2", "consent", "tz", "region",
];
const ENC_NAMES = [
  "user name", "pref:theme", "cart,id", "__Host-my id", "__Secure-tok (1)",
  "a/b?c=d", "caf\u00e9_key", "simple_key",
];
const VALUES = [
  "a1b2c3d4e5f6", "v=1&k=2", "\"quoted-value\"", "dark", "en-US",
  "eyJhbGciOiJIUzI1NiJ9.payload.sig", "", "100%25", "\"\"", "token=abc==def",
];
const ENC_VALUES = [
  "hello world; a=1, b=2", "path/to/item?x=1&y=2", "caf\u00e9 \u2603 (ok)",
  "100% pure!$&'*+-.^_`|~", "val with spaces & (parens)", "plain_ascii_42",
];
const PATHS = ["/", "/api", "/api/v2/users", "/checkout", "/static/assets", "/admin/panel"];
const DOMAINS = [
  "example.com", ".example.com", "api.example.org", ".cdn.shop.io",
  "SUB.EXAMPLE.NET", "..double.dot.test",
];
const SAMESITES = ["Strict", "Lax", "None", "strict", "LAX", "nOne", "InvalidVal"];

function pctEncode(str) {
  const bytes = Buffer.from(str, "utf8");
  const unencoded = new Set(
    [..."!$&'*+-.0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ_abcdefghijklmnopqrstuvwxyz~"].map((c) =>
      c.charCodeAt(0)
    )
  );
  let out = "";
  for (const b of bytes) {
    if (unencoded.has(b)) {
      out += String.fromCharCode(b);
    } else {
      out += "%" + b.toString(16).toUpperCase().padStart(2, "0");
    }
  }
  return out;
}

while (setCookies.length < 600) {
  const idx = setCookies.length;
  const r = pickInt(100);
  if (r < 4) {
    // Malformed / security error cases (~4%)
    const errKind = pickInt(5);
    if (errKind === 0) setCookies.push({ mode: 0, str: `broken_token_${idx}` });
    else if (errKind === 1) setCookies.push({ mode: 0, str: ` =val_${idx}; Secure` });
    else if (errKind === 2) setCookies.push({ mode: 0, str: `\r__Host-bad${idx}=1` });
    else if (errKind === 3) setCookies.push({ mode: 1, str: `%5F%5FSecure-bad${idx}=val%20${idx}` });
    else setCookies.push({ mode: 1, str: `k${idx}=bad%C3%28utf8` });
    continue;
  }

  const mode = r < 34 ? 1 : 0; // ~30% percent-encoded, ~66% raw
  let parts;
  if (mode === 1) {
    const rawName = pick(ENC_NAMES) + `_${idx % 17}`;
    const rawVal = pick(ENC_VALUES) + ` #${idx}`;
    parts = [`${pctEncode(rawName)}=${pctEncode(rawVal)}`];
  } else {
    const name = `${pick(NAMES)}_${idx % 23}`;
    const val = pick(VALUES);
    const padL = pickInt(4) === 0 ? " " : "";
    const padR = pickInt(4) === 0 ? " " : "";
    parts = [`${padL}${name}${padR}=${padL}${val}${padR}`];
  }

  if (pickInt(2) === 0) parts.push(pick(["HttpOnly", "httponly", "HTTPONLY"]));
  if (pickInt(2) === 0) parts.push(pick(["Secure", "secure", "SECURE"]));
  if (pickInt(5) === 0) parts.push(pick(["Partitioned", "partitioned"]));
  if (pickInt(3) !== 0) parts.push(`SameSite=${pick(SAMESITES)}`);
  if (pickInt(3) !== 0) parts.push(`Path=${pick(PATHS)}`);
  if (pickInt(3) !== 0) parts.push(`Domain=${pick(DOMAINS)}`);
  if (pickInt(2) === 0) {
    const maKind = pickInt(6);
    if (maKind === 0) parts.push("Max-Age=0");
    else if (maKind === 1) parts.push(`Max-Age=-${1 + pickInt(500)}`);
    else if (maKind === 2) parts.push("Max-Age=");
    else parts.push(`Max-Age=${60 + pickInt(86400 * 30)}`);
  }
  if (pickInt(2) === 0) {
    parts.push(`Expires=${makeDateString(pickInt(5))}`);
  }
  if (pickInt(6) === 0) {
    parts.push("Priority=High");
  }
  setCookies.push({ mode, str: parts.join("; ") });
}

// ---------------------------------------------------------------------------
// Section 2: 300 Multi-Cookie `Cookie:` Request Headers
// ---------------------------------------------------------------------------
const reqCookies = [];

// 6 canonical request header cases
reqCookies.push({ mode: 0, str: "name=value ;  ; other=key;; a=1 ; =v ; c=== " });
reqCookies.push({ mode: 0, str: "a=1; \u00a0__Host-id=\u00a0v\u00a0; \u00a0; b=2" });
reqCookies.push({ mode: 0, str: "\r__Host-bad=1; ok=\"quoted\"; plain=42" });
reqCookies.push({ mode: 1, str: "a=1; %5F%5FHost-foo=bar; name=val%20ue; foo%20%3D=bar%3B%2C%20a" });
reqCookies.push({ mode: 0, str: ";;  ;  " });
reqCookies.push({ mode: 1, str: "__Host-my%20key=caf%C3%A9%20ok; bad=%FF; tail=z" });

while (reqCookies.length < 300) {
  const mode = pickInt(10) < 3 ? 1 : 0;
  const pairCount = 4 + pickInt(11); // 4..14 pairs per Cookie: header
  const segs = [];
  for (let j = 0; j < pairCount; j++) {
    const kind = pickInt(20);
    if (kind === 0) {
      segs.push("  ");
    } else if (kind === 1) {
      segs.push("malformed_no_eq");
    } else if (kind === 2 && mode === 1) {
      segs.push("%5F%5FSecure-bad=1");
    } else if (mode === 1) {
      const k = pctEncode(`${pick(ENC_NAMES)}_${j}`);
      const v = pctEncode(`${pick(ENC_VALUES)}_${j}`);
      segs.push(`${k}=${v}`);
    } else {
      const k = `${pick(NAMES)}_${j}`;
      const v = pick(VALUES);
      segs.push(`${k}=${v}`);
    }
  }
  reqCookies.push({ mode, str: segs.join("; ") });
}

// ---------------------------------------------------------------------------
// Section 3: 80 CookieJar Sessions (zero `now_utc()` calls!)
// ---------------------------------------------------------------------------
// Important: opcode 2 (`remove`) is ONLY emitted for keys guaranteed NOT in
// `original_cookies`, so Rust `cookie 0.18.4`'s `CookieJar::remove` never
// invokes `OffsetDateTime::now_utc()` (which panics on freestanding wasm32
// and varies with wall-clock time on native). Original cookies are removed
// via opcode 3 (`force_remove`), and delta changes are tested with `add`,
// `remove`, `reset_delta`, `get`, `prefixed(Host)`, `prefixed(Secure)`,
// `iter`, and `delta`!
const jarSessions = [];
const JAR_ORIG_KEYS = ["orig_sid", "orig_theme", "orig_lang", "orig_ab", "orig_cart"];
const JAR_DELTA_KEYS = ["new_tok", "flash_msg", "csrf_v2", "promo", "banner", "exp_flag"];
const JAR_PFX_KEYS = ["auth", "prefs", "state"];
const JAR_PATHS = ["", "/", "/api", "/app; Domain=evil.example", "/shop/cart"];
const JAR_DOMAINS = ["", "example.com", ".sub.example.org", "good.io; Path=/"];

for (let s = 0; s < 80; s++) {
  const ops = [];
  const origPresent = new Set();

  // Seed 3..5 original cookies
  const nOrig = 3 + pickInt(3);
  for (let i = 0; i < nOrig; i++) {
    const name = JAR_ORIG_KEYS[i];
    origPresent.add(name);
    ops.push({
      opcode: 0, // add_original
      attrFlags: pickInt(64),
      name,
      val: `orig_v_${s}_${i}`,
      path: pick(JAR_PATHS),
      domain: pick(JAR_DOMAINS),
    });
  }

  // 12..15 mixed operations
  const nOps = 12 + pickInt(4);
  for (let i = 0; i < nOps; i++) {
    const r = pickInt(100);
    if (r < 24) {
      // add (either overriding an original or adding a delta-only cookie)
      const name = pickInt(2) === 0 ? pick(JAR_DELTA_KEYS) : pick(JAR_ORIG_KEYS);
      ops.push({
        opcode: 1,
        attrFlags: pickInt(64),
        name,
        val: `val_${s}_${i}`,
        path: pick(JAR_PATHS),
        domain: pick(JAR_DOMAINS),
      });
    } else if (r < 38) {
      // remove (STRICTLY delta-only keys guaranteed not in origPresent!)
      const name = pick(JAR_DELTA_KEYS);
      ops.push({ opcode: 2, name });
    } else if (r < 50) {
      // force_remove (works on both original and delta without calling now_utc)
      const name = pickInt(2) === 0 ? pick(JAR_ORIG_KEYS) : pick(JAR_DELTA_KEYS);
      origPresent.delete(name);
      ops.push({ opcode: 3, name });
    } else if (r < 68) {
      // get
      const name = pickInt(2) === 0 ? pick(JAR_ORIG_KEYS) : pick(JAR_DELTA_KEYS);
      ops.push({ opcode: 4, name });
    } else if (r < 74) {
      // reset_delta
      ops.push({ opcode: 5 });
    } else if (r < 82) {
      // add_prefixed_host
      ops.push({
        opcode: 6,
        attrFlags: pickInt(64),
        name: pick(JAR_PFX_KEYS),
        val: `host_${s}_${i}`,
        path: pick(JAR_PATHS),
        domain: pick(JAR_DOMAINS),
      });
    } else if (r < 88) {
      // get_prefixed_host
      ops.push({ opcode: 7, name: pick(JAR_PFX_KEYS) });
    } else if (r < 94) {
      // add_prefixed_secure
      ops.push({
        opcode: 8,
        attrFlags: pickInt(64),
        name: pick(JAR_PFX_KEYS),
        val: `sec_${s}_${i}`,
        path: pick(JAR_PATHS),
        domain: pick(JAR_DOMAINS),
      });
    } else {
      // get_prefixed_secure
      ops.push({ opcode: 9, name: pick(JAR_PFX_KEYS) });
    }
  }
  jarSessions.push(ops);
}

// ---------------------------------------------------------------------------
// Serialize binary bundle ("CKB1")
// ---------------------------------------------------------------------------
const chunks = [];
function pushU8(v) {
  chunks.push(Buffer.from([v & 0xff]));
}
function pushU16LE(v) {
  const b = Buffer.alloc(2);
  b.writeUInt16LE(v, 0);
  chunks.push(b);
}
function pushU32LE(v) {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(v, 0);
  chunks.push(b);
}
function pushStrU8(s) {
  const b = Buffer.from(s, "utf8");
  if (b.length > 255) throw new Error("str > 255 bytes");
  pushU8(b.length);
  chunks.push(b);
}
function pushStrU16(s) {
  const b = Buffer.from(s, "utf8");
  if (b.length > 65535) throw new Error("str > 65535 bytes");
  pushU16LE(b.length);
  chunks.push(b);
}

chunks.push(Buffer.from("CKB1", "ascii"));
pushU32LE(setCookies.length);
pushU32LE(reqCookies.length);
pushU32LE(jarSessions.length);

for (const item of setCookies) {
  pushU8(item.mode);
  pushStrU16(item.str);
}

for (const item of reqCookies) {
  pushU8(item.mode);
  pushStrU16(item.str);
}

for (const ops of jarSessions) {
  pushU8(ops.length);
  for (const op of ops) {
    pushU8(op.opcode);
    if (op.opcode === 0 || op.opcode === 1 || op.opcode === 6 || op.opcode === 8) {
      pushU8(op.attrFlags);
      pushStrU8(op.name);
      pushStrU8(op.val);
      pushStrU8(op.path);
      pushStrU8(op.domain);
    } else if (op.opcode === 2 || op.opcode === 3 || op.opcode === 4 || op.opcode === 7 || op.opcode === 9) {
      pushStrU8(op.name);
    }
  }
}

const out = Buffer.concat(chunks);
writeFileSync(OUT_PATH, out);
const sha256 = createHash("sha256").update(out).digest("hex");
console.log(
  `Wrote ${OUT_PATH}: ${out.length} bytes (${setCookies.length} Set-Cookie, ${reqCookies.length} Cookie: headers, ${jarSessions.length} CookieJar sessions), SHA-256=${sha256}`
);

#!/usr/bin/env node
// Deterministic fixture generator for 53-uri-template benchmark (RFC 6570 Levels 1-4).
// Emits 1 JSON variables block (18 variables: scalars, UTF-8, %XX, empty, null/undef,
// lists including empty list, and ASCII-key-sorted associative arrays) followed by 60
// RFC 6570 Level 1-4 URI Templates covering all 8 operators ({var}, {+var}, {#var},
// {.var}, {/var}, {;var}, {?var}, {&var}), prefixes (:N), explodes (*), and realistic
// multi-expression API/CDN URLs, all delimited by \0.
//
// Zero Math.random(), zero timestamps: byte-for-byte deterministic.

import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const MASK64 = (1n << 64n) - 1n;

function mix64(h, v) {
  return ((h ^ v) * FNV_PRIME) & MASK64;
}

function foldBytes64(h0, buf) {
  let h = mix64(h0, BigInt(buf.length));
  for (let i = 0; i < buf.length; i++) {
    h = ((h ^ BigInt(buf[i])) * FNV_PRIME) & MASK64;
  }
  return h;
}

// 18 variables covering every RFC 6570 value category.
// Assoc keys are strictly ASCII-lexicographically sorted so insertion order == BTreeMap order.
const VARS = {
  base: "https://api.example.com/v2/",
  city: "São Paulo",
  dom: ["api", "example", "com"],
  empty: "",
  empty_list: [],
  encoded: "100%20ok%2Fyes",
  half: "50%",
  hello: "Hello World!",
  keys: { comma: ",", dot: ".", semi: ";" },
  list: ["red", "green", "blue"],
  params: { color: "blue", lang: "pt-BR", region: "sa-east-1" },
  path: "/foo/bar/baz",
  undef: null,
  var: "value",
  who: "fred",
  word: "drücken",
  x: 1024,
  y: 768,
};

if (Object.keys(VARS).length !== 18) {
  throw new Error(`expected 18 variables, got ${Object.keys(VARS).length}`);
}

// 60 RFC 6570 Level 1-4 templates covering all 8 operators, prefixes (:N), explodes (*),
// UTF-8 percent-encoding, %XX preservation in reserved/fragment modes, empty/undef handling,
// and realistic multi-expression REST/CDN/OAuth templates.
// All template literals are pure ASCII and no {:N} prefix is applied to `encoded` in {+}/{#}.
const TEMPLATES = [
  // --- Level 1: Simple string expansion (6) ---
  "{var}",
  "{hello}",
  "{half}",
  "{word}",
  "{city}",
  "https://cdn.example.com/assets/{who}/{var}.json",

  // --- Level 2: Reserved & Fragment expansion (8) ---
  "{+var}",
  "{+hello}",
  "{+half}",
  "{+base}items/{who}",
  "{+path}/here",
  "{+encoded}",
  "{#var}",
  "{#hello}",

  // --- Level 2/3: Fragment + Reserved combos & empty/undef (8) ---
  "{#half}",
  "{#encoded}",
  "{#path}/section",
  "O{empty}X{undef}Y",
  "O{+empty}X{+undef}Y",
  "foo{#empty}",
  "foo{#undef}",
  "here?ref={+path}&tag={word}",

  // --- Level 3: Multi-var & all 8 operators (12) ---
  "{x,y}",
  "{x,hello,y,undef}",
  "{+x,hello,y}",
  "{#x,hello,y}",
  "www{.who,var}",
  "X{.empty}{.undef}",
  "{/who,var,empty,undef}",
  "{/who,path,half}",
  "{;x,y,empty,undef}",
  "{;who,word,city}",
  "{?x,y,empty,undef}",
  "https://search.example.com/q?fixed=yes{&x,y,empty,undef}",

  // --- Level 4: Prefix modifiers :N (ASCII + multibyte UTF-8 codepoint truncation) (8) ---
  "{var:3}",
  "{var:30}",
  "{word:3}",
  "{city:4}",
  "{+path:6}/tail",
  "{#path:8}/frag",
  "{/var:1,var,word:4,city:3}",
  "{?var:3,hello:5,word:3,city:4}{&who:2}",

  // --- Level 4: Lists & Assocs with and without explode * across all 8 operators (12) ---
  "{list}",
  "{list*}",
  "{+list*}",
  "{#list*}",
  "https://svc{.dom*}",
  "{/list}{/list*}{/empty_list,who}",
  "{;list}{;list*}",
  "{?list}{?list*}",
  "https://api.example.com/r?ok=1{&list}{&list*}",
  "{keys}/{keys*}/{+keys}/{+keys*}/{#keys*}",
  "X{.keys}{.keys*}{/keys}{/keys*}",
  "{;keys}{;keys*}{?keys}{?keys*}{&params*}",

  // --- Level 4: Realistic multi-expression API / CDN / telemetry URLs (6) ---
  "https://edge{.dom*}{/var:1,who,list*}{;params*}{?x,y,word,city,undef}{#hello}",
  "{+base}tenants{/who,list*}{;x,y,empty}{?keys*,half,missing}{#path:8}",
  "https://gateway{.dom*}/v4{/list*,var:3}{;keys*}{?word:4,city:4,list*}{&params*}{#encoded}",
  "https://auth{.dom*}/oauth2/authorize{?who,var,city,list,empty,undef}{&keys*}{#word}",
  "https://metrics{.dom*}/query{/who,var}{;list*,empty}{?x,y,params*,empty_list}{#list*}",
  "https://files{.dom*}/blob{+path}{;params}{?encoded,half,hello:5}{&x,y,list*}{#keys}",
];

if (TEMPLATES.length !== 60) {
  throw new Error(`expected 60 templates, got ${TEMPLATES.length}`);
}

// Verify pure ASCII template literals for 100% Blood vs iri-string UriSpec parity.
for (let i = 0; i < TEMPLATES.length; i++) {
  for (let j = 0; j < TEMPLATES[i].length; j++) {
    if (TEMPLATES[i].charCodeAt(j) >= 128) {
      throw new Error(`template #${i} contains non-ASCII byte: ${TEMPLATES[i]}`);
    }
  }
}

// Independent RFC 6570 Level 1-4 oracle expander in pure JS (for cross-checking Blood VM).
const UNRESERVED = /^[A-Za-z0-9\-._~]$/;
const RESERVED_OR_UNRESERVED = /^[A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=]$/;
const HEX = "0123456789ABCDEF";
const IS_HEX = /^[0-9A-Fa-f]$/;

function pctEncodeByte(b) {
  return "%" + HEX[(b >>> 4) & 0xf] + HEX[b & 0xf];
}

function encodeVal(str, allowReserved) {
  const bytes = Buffer.from(str, "utf8");
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i];
    const ch = String.fromCharCode(b);
    if (!allowReserved) {
      out += b < 128 && UNRESERVED.test(ch) ? ch : pctEncodeByte(b);
    } else {
      if (b < 128 && RESERVED_OR_UNRESERVED.test(ch)) {
        out += ch;
      } else if (
        b === 0x25 &&
        i + 2 < bytes.length &&
        IS_HEX.test(String.fromCharCode(bytes[i + 1])) &&
        IS_HEX.test(String.fromCharCode(bytes[i + 2]))
      ) {
        out += String.fromCharCode(bytes[i], bytes[i + 1], bytes[i + 2]);
        i += 2;
      } else {
        out += pctEncodeByte(b);
      }
    }
  }
  return out;
}

function truncateChars(str, maxChars) {
  const cps = Array.from(str);
  return cps.length <= maxChars ? str : cps.slice(0, maxChars).join("");
}

const OP_TABLE = {
  "": { first: "", sep: ",", named: false, ifemp: "", allowReserved: false },
  "+": { first: "", sep: ",", named: false, ifemp: "", allowReserved: true },
  "#": { first: "#", sep: ",", named: false, ifemp: "", allowReserved: true },
  ".": { first: ".", sep: ".", named: false, ifemp: "", allowReserved: false },
  "/": { first: "/", sep: "/", named: false, ifemp: "", allowReserved: false },
  ";": { first: ";", sep: ";", named: true, ifemp: "", allowReserved: false },
  "?": { first: "?", sep: "&", named: true, ifemp: "=", allowReserved: false },
  "&": { first: "&", sep: "&", named: true, ifemp: "=", allowReserved: false },
};

function expandOracle(tmpl, vars) {
  return tmpl.replace(/\{([^}]+)\}/g, (_, body) => {
    let opCh = "";
    let rest = body;
    if ("+#./;?&".includes(body[0])) {
      opCh = body[0];
      rest = body.slice(1);
    }
    const op = OP_TABLE[opCh];
    const parts = [];
    for (const rawSpec of rest.split(",")) {
      let name = rawSpec;
      let explode = false;
      let prefix = null;
      if (rawSpec.endsWith("*")) {
        explode = true;
        name = rawSpec.slice(0, -1);
      } else if (rawSpec.includes(":")) {
        const [n, p] = rawSpec.split(":");
        name = n;
        prefix = Number(p);
      }
      if (!Object.prototype.hasOwnProperty.call(vars, name)) continue;
      const val = vars[name];
      if (val === null || val === undefined) continue;
      if (Array.isArray(val)) {
        if (val.length === 0) continue;
        if (prefix !== null) throw new Error(`prefix on list: ${rawSpec}`);
        if (explode) {
          for (const item of val) {
            const s = String(item);
            if (op.named) {
              parts.push(s === "" ? `${name}${op.ifemp}` : `${name}=${encodeVal(s, op.allowReserved)}`);
            } else {
              parts.push(encodeVal(s, op.allowReserved));
            }
          }
        } else {
          const joined = val.map((item) => encodeVal(String(item), op.allowReserved)).join(",");
          parts.push(op.named ? `${name}=${joined}` : joined);
        }
      } else if (typeof val === "object") {
        const entries = Object.entries(val).filter(([, v]) => v !== null && v !== undefined);
        if (entries.length === 0) continue;
        if (prefix !== null) throw new Error(`prefix on assoc: ${rawSpec}`);
        if (explode) {
          for (const [k, v] of entries) {
            const sv = String(v);
            const ek = encodeVal(k, op.allowReserved);
            if (op.named && sv === "") {
              parts.push(`${ek}${op.ifemp}`);
            } else {
              parts.push(`${ek}=${encodeVal(sv, op.allowReserved)}`);
            }
          }
        } else {
          const joined = entries
            .map(([k, v]) => `${encodeVal(k, op.allowReserved)},${encodeVal(String(v), op.allowReserved)}`)
            .join(",");
          parts.push(op.named ? `${name}=${joined}` : joined);
        }
      } else {
        let s = String(val);
        if (prefix !== null) s = truncateChars(s, prefix);
        const enc = encodeVal(s, op.allowReserved);
        if (op.named) {
          parts.push(s === "" ? `${name}${op.ifemp}` : `${name}=${enc}`);
        } else {
          parts.push(enc);
        }
      }
    }
    if (parts.length === 0) return "";
    return op.first + parts.join(op.sep);
  });
}

// Compute independent FNV-1a 64-bit oracle checksum across all 60 templates
let oracleH = FNV_OFFSET;
let totalExpandedBytes = 0;
for (const tmpl of TEMPLATES) {
  const expanded = expandOracle(tmpl, VARS);
  const buf = Buffer.from(expanded, "utf8");
  totalExpandedBytes += buf.length;
  oracleH = foldBytes64(oracleH, buf);
}
oracleH = mix64(oracleH, BigInt(TEMPLATES.length));

const varsJson = JSON.stringify(VARS);
const payload = Buffer.from([varsJson, ...TEMPLATES].join("\0"), "utf8");
const sha = createHash("sha256").update(payload).digest("hex");
const outPath = path.join(__dirname, "fixture.bin");
fs.writeFileSync(outPath, payload);

console.log(
  `wrote ${outPath}: ${payload.length} bytes (18 vars JSON=${varsJson.length}B, ${TEMPLATES.length} templates, total expanded=${totalExpandedBytes}B)`
);
console.log(`sha256=${sha}`);
console.log(`oracle_checksum=0x${oracleH.toString(16).padStart(16, "0")} (${oracleH.toString()})`);

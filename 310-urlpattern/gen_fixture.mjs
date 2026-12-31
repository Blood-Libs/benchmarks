#!/usr/bin/env node
// Deterministic fixture generator & independent WHATWG URLPattern JS oracle
// for `_bench/310-urlpattern/fixture.bin` ("UPT1" format).
//
// Zero Math.random(), zero wall-clock timestamps; uses Mulberry32 PRNG.

import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(__dirname, "fixture.bin");

// ---------------------------------------------------------------------------
// 1. Deterministic PRNG (Mulberry32)
// ---------------------------------------------------------------------------

function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pick(rng, arr) {
  return arr[Math.floor(rng() * arr.length)];
}

// ---------------------------------------------------------------------------
// 2. 30 Realistic HTTP Router / CDN / Edge Worker URLPattern Rules
// ---------------------------------------------------------------------------
// NOTE on `ignore_case`: upstream `urlpattern 0.6.0` (with `regex::Regex`)
// applies `ignore_case: true` on `InnerMatcher::Literal` components (pathname,
// search, hash). All `ignore_case: true` rules here use pure literal pathname/
// search/hash components so Rust `urlpattern 0.6.0`, Blood `urlpattern`, and
// this WHATWG JS oracle match 100% identically!

const RULES = [
  // 0: Wildcard subdomain + REST API versioned org/repo with optional :tab?
  { pat: "https://*.example.com/api/:v/orgs/:org/repos/:repo/:tab?", base: "", ignoreCase: false },
  // 1: Exact host + REST org/repo/issues numeric ID
  { pat: "https://api.example.com/v2/orgs/:org/repos/:repo/issues/:num(\\d+)", base: "", ignoreCase: false },
  // 2: Static CDN assets with greedy `*` and extension alternation
  { pat: "https://cdn.example.com/assets/*.:ext(js|css|png|svg)", base: "", ignoreCase: false },
  // 3: E-commerce orders with numeric regex ID + item param
  { pat: "https://shop.example.com/orders/:id(\\d+)/items/:item", base: "", ignoreCase: false },
  // 4: Explicit non-default port + wildcard subdomain + query & hash
  { pat: "https://*.example.com:8080/api/:version/users/:id(\\d+)/*\\?page=:page#section-*", base: "", ignoreCase: false },
  // 5: Multi-tenant hostname with two segment parameters
  { pat: "https://:tenant.:region.api.example.com/v1/resources/:kind/:id", base: "", ignoreCase: false },
  // 6: Blog date archive with bounded regex quantifiers
  { pat: "https://blog.example.com/:year(\\d{4})/:month(\\d{2})/:day(\\d{2})/:slug([a-z0-9-]+)", base: "", ignoreCase: false },
  // 7: Case-insensitive literal health endpoint
  { pat: "https://api.example.com/HealthCheck", base: "", ignoreCase: true },
  // 8: Case-insensitive literal docs + query + hash
  { pat: "https://docs.example.com/Guides/Getting-Started?Lang=EN#Overview", base: "", ignoreCase: true },
  // 9: Case-insensitive literal status endpoint
  { pat: "https://status.example.com/V1/System/Ping", base: "", ignoreCase: true },
  // 10: Relative pattern with base URL inheritance (directory join)
  { pat: "reports/:year(\\d{4})/:slug", base: "https://portal.example.com/v2/analytics/index.html", ignoreCase: false },
  // 11: Relative root-anchored pattern with base URL
  { pat: "/webhooks/:provider(stripe|github|slack)/events/:event", base: "https://hooks.example.com/ignored/path", ignoreCase: false },
  // 12: Multi-segment one-or-more `+` modifier (Git blob path)
  { pat: "https://git.example.com/:owner/:repo/blob/:branch/:filepath+", base: "", ignoreCase: false },
  // 13: Optional zero-or-more `*` modifier (Wiki hierarchy)
  { pat: "https://wiki.example.com/pages/:slug*", base: "", ignoreCase: false },
  // 14: Search query parameter extraction (literal path + query + hash)
  { pat: "https://search.example.com/find?q=:term&page=:page(\\d+)#hit-:idx(\\d+)", base: "", ignoreCase: false },
  // 15: Default port elision (`https://...:443`) + single segment capture
  { pat: "https://auth.example.com:443/oauth/:provider/callback", base: "", ignoreCase: false },
  // 16: WebSocket route with default port elision (`wss:443`)
  { pat: "wss://realtime.example.com:443/channels/:room/:client([0-9a-f]+)", base: "", ignoreCase: false },
  // 17: HTTP plain route with default port 80 elision
  { pat: "http://legacy.example.com:80/archive/:bucket/*", base: "", ignoreCase: false },
  // 18: Grouped prefix/suffix versioned schema route
  { pat: "https://schema.example.com/v{:major(\\d+)}.{:minor(\\d+)}/:entity", base: "", ignoreCase: false },
  // 19: Media image transform with hex digest and format alternation
  { pat: "https://media.example.com/img/:hash([0-9a-f]{8,16})/:size(thumb|medium|large).:fmt(webp|png|jpg)", base: "", ignoreCase: false },
  // 20: Single-segment literal prefix + suffix (`.json`)
  { pat: "https://data.example.com/feeds/:feed.json", base: "", ignoreCase: false },
  // 21: Wildcard protocol `(http|https)` + exact host + static prefix
  { pat: "(http|https)://downloads.example.com/releases/:tag/*", base: "", ignoreCase: false },
  // 22: Admin dashboard literal exact route
  { pat: "https://admin.example.com/dashboard/metrics/overview", base: "", ignoreCase: false },
  // 23: GraphQL endpoint with optional operation segment
  { pat: "https://api.example.com/graphql/:op?", base: "", ignoreCase: false },
  // 24: Edge worker proxy catch-all under `/edge/*`
  { pat: "https://*.edge.example.com/edge/*", base: "", ignoreCase: false },
  // 25: Package registry scoped package route
  { pat: "https://pkg.example.com/@:scope/:pkg/v/:ver([0-9]+\\.[0-9]+\\.[0-9]+)", base: "", ignoreCase: false },
  // 26: User profile with optional trailing action
  { pat: "https://app.example.com/u/:username([a-zA-Z0-9_-]+)/:section?", base: "", ignoreCase: false },
  // 27: Storage bucket with explicit port 9000 + nested key wildcard
  { pat: "https://s3.example.com:9000/:bucket/*", base: "", ignoreCase: false },
  // 28: Internationalized domain (IDN Punycode canonicalization)
  { pat: "https://café.example.com/menu/:category/:item?", base: "", ignoreCase: false },
  // 29: IPv6 literal host with port + API route
  { pat: "http://[\\:\\:1]:8081/internal/:service/:action", base: "", ignoreCase: false },
];

// ---------------------------------------------------------------------------
// 3. 400 Realistic URLs (Matching & Near-Misses Across All 30 Rules)
// ---------------------------------------------------------------------------

function buildUrls() {
  const rng = mulberry32(0x310a5eed);
  const urls = [];

  const subs = ["api", "us-east", "eu-west", "edge1", "cdn.us", "app"];
  const orgs = ["blood-libs", "acme-corp", "deno", "cloudflare", "open-web", "infra"];
  const repos = ["urlpattern", "router", "runtime", "std-http", "edge-cache", "worker"];
  const tabs = ["issues", "pulls", "actions", "settings", "releases"];
  const exts = ["js", "css", "png", "svg", "wasm", "map", "webp"];
  const dirs = ["js/vendor/app.min", "styles/theme.dark", "img/icons/logo", "chunks/entry.2026", "fonts/inter"];
  const tenants = ["acme", "globex", "initech", "umbrella", "stark"];
  const regions = ["us", "eu", "ap", "sa"];
  const kinds = ["clusters", "nodes", "secrets", "routes"];
  const providers = ["stripe", "github", "slack", "linear"];
  const events = ["invoice.paid", "push", "message.created", "deploy.ok"];
  const branches = ["main", "release", "dev", "v2"];
  const blobs = ["src/lib.rs", "src/core/parser.blood", "docs/guide/intro.md", "README.md"];
  const rooms = ["lobby", "alerts", "orders-stream", "telemetry"];
  const clients = ["deadbeef", "0123abcd", "cafe0042", "ff10aa99", "not-hex!"];
  const sizes = ["thumb", "medium", "large", "orig"];
  const fmts = ["webp", "png", "jpg", "gif"];
  const scopes = ["blood", "std", "edge", "web"];
  const pkgs = ["urlpattern", "http", "router", "json"];
  const users = ["alice_dev", "bob-99", "charlie", "dana_ops"];
  const sections = ["profile", "repos", "stars", "keys"];

  // ~280 targeted hits & realistic near-misses covering every single rule
  for (let i = 0; i < 20; i++) {
    const sub = pick(rng, subs);
    const v = i % 2 === 0 ? "v1" : "v2";
    const org = pick(rng, orgs);
    const repo = pick(rng, repos);
    if (i % 3 === 0) {
      urls.push(`https://${sub}.example.com/api/${v}/orgs/${org}/repos/${repo}`);
    } else if (i % 3 === 1) {
      urls.push(`https://${sub}.example.com/api/${v}/orgs/${org}/repos/${repo}/${pick(rng, tabs)}`);
    } else {
      // Near-miss: extra segment
      urls.push(`https://${sub}.example.com/api/${v}/orgs/${org}/repos/${repo}/${pick(rng, tabs)}/extra`);
    }
  }

  for (let i = 0; i < 16; i++) {
    const org = pick(rng, orgs);
    const repo = pick(rng, repos);
    const num = i % 4 === 3 ? "abc" : String(100 + i * 37);
    urls.push(`https://api.example.com/v2/orgs/${org}/repos/${repo}/issues/${num}`);
  }

  for (let i = 0; i < 20; i++) {
    urls.push(`https://cdn.example.com/assets/${pick(rng, dirs)}.${pick(rng, exts)}`);
  }

  for (let i = 0; i < 16; i++) {
    const id = i % 4 === 3 ? "ord-x" : String(10000 + i * 91);
    urls.push(`https://shop.example.com/orders/${id}/items/sku-${100 + i}`);
  }

  for (let i = 0; i < 14; i++) {
    const port = i % 4 === 3 ? "9090" : "8080";
    const uid = i % 5 === 4 ? "bad" : String(400 + i * 13);
    const hash = i % 3 === 2 ? "other-top" : `section-tab${i}`;
    urls.push(`https://${pick(rng, subs)}.example.com:${port}/api/v${1 + (i % 3)}/users/${uid}/profile/bio?page=${1 + i}#${hash}`);
  }

  for (let i = 0; i < 14; i++) {
    const host = i % 4 === 3
      ? `extra.${pick(rng, tenants)}.${pick(rng, regions)}.api.example.com`
      : `${pick(rng, tenants)}.${pick(rng, regions)}.api.example.com`;
    urls.push(`https://${host}/v1/resources/${pick(rng, kinds)}/res-${i}`);
  }

  for (let i = 0; i < 14; i++) {
    const yr = i % 5 === 4 ? "26" : String(2022 + (i % 5));
    const mo = String(1 + (i % 12)).padStart(2, "0");
    const dy = String(1 + ((i * 3) % 28)).padStart(2, "0");
    urls.push(`https://blog.example.com/${yr}/${mo}/${dy}/post-number-${i}`);
  }

  // Case-insensitive literal hits & misses (rules 7, 8, 9)
  urls.push("https://api.example.com/healthcheck");
  urls.push("https://api.example.com/HEALTHCHECK");
  urls.push("https://api.example.com/HealthCheck");
  urls.push("https://api.example.com/healthcheck/live");
  urls.push("https://docs.example.com/guides/getting-started?lang=en#overview");
  urls.push("https://docs.example.com/GUIDES/GETTING-STARTED?LANG=EN#OVERVIEW");
  urls.push("https://docs.example.com/guides/getting-started?lang=pt#overview");
  urls.push("https://status.example.com/v1/system/ping");
  urls.push("https://status.example.com/V1/SYSTEM/PING");
  urls.push("https://status.example.com/v1/system/pong");

  // Rules 10 & 11 (base URL relative rules)
  for (let i = 0; i < 12; i++) {
    const yr = i % 4 === 3 ? "202" : String(2024 + (i % 3));
    urls.push(`https://portal.example.com/v2/analytics/reports/${yr}/q${1 + (i % 4)}-summary`);
  }
  for (let i = 0; i < 12; i++) {
    urls.push(`https://hooks.example.com/webhooks/${pick(rng, providers)}/events/${pick(rng, events)}`);
  }

  // Rules 12 & 13 (+ and * path modifiers)
  for (let i = 0; i < 14; i++) {
    const tail = i % 4 === 3 ? "" : `/${pick(rng, blobs)}`;
    urls.push(`https://git.example.com/${pick(rng, orgs)}/${pick(rng, repos)}/blob/${pick(rng, branches)}${tail}`);
  }
  for (let i = 0; i < 12; i++) {
    if (i % 3 === 0) urls.push("https://wiki.example.com/pages");
    else if (i % 3 === 1) urls.push(`https://wiki.example.com/pages/guide/sec-${i}`);
    else urls.push(`https://wiki.example.com/pages/topic-${i}`);
  }

  // Rule 14 (search + hash)
  for (let i = 0; i < 12; i++) {
    const page = i % 4 === 3 ? "last" : String(1 + i);
    urls.push(`https://search.example.com/find?q=blood-${i}&page=${page}#hit-${i * 2}`);
  }

  // Rules 15, 16, 17 (default port elision)
  for (let i = 0; i < 10; i++) {
    const port = i % 2 === 0 ? ":443" : "";
    urls.push(`https://auth.example.com${port}/oauth/${pick(rng, providers)}/callback`);
  }
  for (let i = 0; i < 10; i++) {
    const port = i % 2 === 0 ? ":443" : "";
    urls.push(`wss://realtime.example.com${port}/channels/${pick(rng, rooms)}/${pick(rng, clients)}`);
  }
  for (let i = 0; i < 10; i++) {
    const port = i % 2 === 0 ? ":80" : "";
    urls.push(`http://legacy.example.com${port}/archive/b${i}/2026/data-${i}.tar.gz`);
  }

  // Rule 18 (grouped version schema)
  for (let i = 0; i < 10; i++) {
    urls.push(`https://schema.example.com/v${1 + (i % 4)}.${i % 10}/entity_${i}`);
  }

  // Rule 19 (media transform)
  for (let i = 0; i < 14; i++) {
    const hash = i % 4 === 3 ? "short" : `a1b2c3d4${String(i).padStart(4, "0")}`;
    urls.push(`https://media.example.com/img/${hash}/${pick(rng, sizes)}.${pick(rng, fmts)}`);
  }

  // Rule 20 (.json feed)
  for (let i = 0; i < 10; i++) {
    const suf = i % 3 === 2 ? ".xml" : ".json";
    urls.push(`https://data.example.com/feeds/news-${i}${suf}`);
  }

  // Rule 21 (http|https downloads)
  for (let i = 0; i < 10; i++) {
    const proto = i % 3 === 0 ? "http" : (i % 3 === 1 ? "https" : "ftp");
    urls.push(`${proto}://downloads.example.com/releases/v0.${i}.0/blood-linux-x86_64.tar.gz`);
  }

  // Rule 22 & 23 (admin literal, graphql optional)
  for (let i = 0; i < 8; i++) {
    urls.push(i % 2 === 0
      ? "https://admin.example.com/dashboard/metrics/overview"
      : "https://admin.example.com/dashboard/metrics/detail");
  }
  for (let i = 0; i < 8; i++) {
    urls.push(i % 2 === 0
      ? "https://api.example.com/graphql"
      : `https://api.example.com/graphql/GetUser${i}`);
  }

  // Rule 24 (edge wildcard)
  for (let i = 0; i < 12; i++) {
    urls.push(`https://${pick(rng, regions)}${i}.edge.example.com/edge/cache/key/${i}`);
  }

  // Rule 25 (scoped packages)
  for (let i = 0; i < 12; i++) {
    const ver = i % 4 === 3 ? "latest" : `${i % 3}.${i % 7}.${i % 10}`;
    urls.push(`https://pkg.example.com/@${pick(rng, scopes)}/${pick(rng, pkgs)}/v/${ver}`);
  }

  // Rule 26 (user profile optional section)
  for (let i = 0; i < 12; i++) {
    const u = pick(rng, users);
    urls.push(i % 2 === 0
      ? `https://app.example.com/u/${u}`
      : `https://app.example.com/u/${u}/${pick(rng, sections)}`);
  }

  // Rule 27 (s3 explicit port 9000)
  for (let i = 0; i < 10; i++) {
    const port = i % 3 === 2 ? "9001" : "9000";
    urls.push(`https://s3.example.com:${port}/backups/2026/12/snap-${i}.zst`);
  }

  // Rule 28 (IDN Punycode hostname)
  for (let i = 0; i < 8; i++) {
    const host = i % 2 === 0 ? "café.example.com" : "xn--caf-dma.example.com";
    urls.push(i % 3 === 0
      ? `https://${host}/menu/drinks`
      : `https://${host}/menu/drinks/espresso-${i}`);
  }

  // Rule 29 (IPv6 host)
  for (let i = 0; i < 8; i++) {
    const host = i % 2 === 0 ? "[::1]" : "[0:0:0:0:0:0:0:1]";
    urls.push(`http://${host}:8081/internal/metrics/flush-${i}`);
  }

  // Pad remaining URLs up to exactly 400 with realistic unrouted traffic
  let noise = 0;
  while (urls.length < 400) {
    noise++;
    const mod = noise % 5;
    if (mod === 0) urls.push(`https://www.other-site.org/page/${noise}?ref=nav`);
    else if (mod === 1) urls.push(`https://api.example.com/v1/unknown/path/${noise}`);
    else if (mod === 2) urls.push(`https://cdn.example.com/static/chunk-${noise}.bin`);
    else if (mod === 3) urls.push(`https://shop.example.com/cart/checkout/${noise}#step-2`);
    else urls.push(`https://blog.example.com/tags/rust-vs-blood-${noise}`);
  }

  return urls.slice(0, 400);
}

// ---------------------------------------------------------------------------
// 4. Independent Pure-JS WHATWG URLPattern Oracle (verbatim spec logic)
// ---------------------------------------------------------------------------

const SPECIAL_SCHEMES = new Set(["http", "https", "ws", "wss", "ftp", "file"]);
const DEFAULT_PORTS = { http: "80", https: "443", ws: "80", wss: "443", ftp: "21" };

function isValidNameCp(cp, first) {
  const s = String.fromCodePoint(cp);
  if (first) return /^\p{ID_Start}$/u.test(s) || s === "$" || s === "_";
  return /^\p{ID_Continue}$/u.test(s) || s === "$" || cp === 0x200c || cp === 0x200d;
}

function escapePatternString(s) {
  return s.replace(/[+*?:{}()\\]/g, "\\$&");
}

function escapeRegexpString(s) {
  // Matches `urlpattern-0.6.0` Rust syntax (`/` NOT escaped)
  return s.replace(/[.+*?^${}()[\]|\\]/g, "\\$&");
}

function tokenize(input, strict) {
  const tokens = [];
  const chars = [...input];
  // Map codepoint index -> UTF-16 offset for slicing
  const offsets = [];
  let off = 0;
  for (const ch of chars) {
    offsets.push(off);
    off += ch.length;
  }
  offsets.push(off);

  let i = 0;
  while (i < chars.length) {
    const ch = chars[i];
    const startIdx = offsets[i];
    if (ch === "*") {
      tokens.push({ kind: "Asterisk", index: startIdx, value: "*" });
      i++;
    } else if (ch === "+" || ch === "?") {
      tokens.push({ kind: "OtherModifier", index: startIdx, value: ch });
      i++;
    } else if (ch === "\\") {
      if (i === chars.length - 1) {
        if (strict) throw new Error("IncompleteEscapeCode");
        tokens.push({ kind: "InvalidChar", index: startIdx, value: "\\" });
        i++;
      } else {
        tokens.push({ kind: "EscapedChar", index: startIdx, value: chars[i + 1] });
        i += 2;
      }
    } else if (ch === "\n" || ch === "\r" || ch === "\t") {
      i++;
    } else if (ch === "{") {
      tokens.push({ kind: "Open", index: startIdx, value: "{" });
      i++;
    } else if (ch === "}") {
      tokens.push({ kind: "Close", index: startIdx, value: "}" });
      i++;
    } else if (ch === ":") {
      let j = i + 1;
      while (j < chars.length && isValidNameCp(chars[j].codePointAt(0), j === i + 1)) j++;
      if (j === i + 1) {
        if (strict) throw new Error("InvalidName");
        tokens.push({ kind: "InvalidChar", index: startIdx, value: ":" });
        i++;
      } else {
        tokens.push({ kind: "Name", index: startIdx, value: input.slice(offsets[i + 1], offsets[j]) });
        i = j;
      }
    } else if (ch === "(") {
      let depth = 1;
      let j = i + 1;
      let err = false;
      while (j < chars.length) {
        const rc = chars[j];
        if (rc.codePointAt(0) >= 128 || (j === i + 1 && rc === "?")) {
          err = true;
          break;
        }
        if (rc === "\\") {
          if (j === chars.length - 1 || chars[j + 1].codePointAt(0) >= 128) {
            err = true;
            break;
          }
          j += 2;
          continue;
        }
        if (rc === ")") {
          depth--;
          if (depth === 0) {
            j++;
            break;
          }
        } else if (rc === "(") {
          depth++;
          if (j === chars.length - 1 || chars[j + 1] !== "?") {
            err = true;
            break;
          }
        }
        j++;
      }
      if (err || depth !== 0 || j - (i + 1) - 1 === 0) {
        if (strict) throw new Error("InvalidRegex");
        tokens.push({ kind: "InvalidChar", index: startIdx, value: "(" });
        i++;
      } else {
        tokens.push({ kind: "Regexp", index: startIdx, value: input.slice(offsets[i + 1], offsets[j - 1]) });
        i = j;
      }
    } else {
      tokens.push({ kind: "Char", index: startIdx, value: ch });
      i++;
    }
  }
  tokens.push({ kind: "End", index: input.length, value: "" });
  return tokens;
}

function canonProtocol(v) {
  if (!v) return "";
  return new URL(`${v}://dummy.test`).protocol.slice(0, -1);
}
function canonUsername(v) {
  if (!v) return "";
  const u = new URL("http://dummy.test");
  u.username = v;
  return u.username;
}
function canonPassword(v) {
  if (!v) return "";
  const u = new URL("http://dummy.test");
  u.password = v;
  return u.password;
}
function canonHostname(v) {
  if (!v) return "";
  const u = new URL("http://dummy.test");
  u.hostname = v;
  return u.hostname;
}
function canonIpv6Hostname(v) {
  if (!/^[0-9a-fA-F[\]:]*$/.test(v)) throw new Error("InvalidIpv6");
  return v.toLowerCase();
}
function canonPort(v, proto) {
  if (!v) return "";
  const u = new URL(`${proto || "dummy"}://dummy.test`);
  u.port = v;
  return u.port;
}
function canonPathname(v) {
  if (!v) return "";
  const lead = v.startsWith("/");
  const u = new URL("http://dummy.test");
  u.pathname = lead ? v : `/-${v}`;
  let p = u.pathname;
  if (!lead && p.startsWith("/-")) p = p.slice(2);
  return p;
}
function canonOpaquePathname(v) {
  if (!v) return "";
  const u = new URL(`data:${v}`);
  return u.pathname;
}
function canonSearch(v) {
  if (!v) return "";
  const u = new URL("http://dummy.test");
  u.search = v;
  return u.search.startsWith("?") ? u.search.slice(1) : u.search;
}
function canonHash(v) {
  if (!v) return "";
  const u = new URL("http://dummy.test");
  u.hash = v;
  return u.hash.startsWith("#") ? u.hash.slice(1) : u.hash;
}

function parsePatternString(input, opts, canonFn) {
  const tokens = tokenize(input, true);
  const segRe = opts.delimiter ? `[^${escapeRegexpString(opts.delimiter)}]+?` : ".+?";
  const parts = [];
  let pending = "";
  let idx = 0;
  let nextNum = 0;

  const tryTok = (k) => (tokens[idx].kind === k ? tokens[idx++] : null);
  const tryReOrWild = (nameNone) => tryTok("Regexp") || (nameNone ? tryTok("Asterisk") : null);
  const tryMod = () => tryTok("OtherModifier") || tryTok("Asterisk");
  const flush = () => {
    if (!pending) return;
    parts.push({ kind: "FixedText", value: canonFn(pending), modifier: "", name: "", prefix: "", suffix: "" });
    pending = "";
  };
  const addPart = (prefix, nameTok, reTok, suffix, modTok) => {
    const mod = modTok ? modTok.value : "";
    if (!nameTok && !reTok && !mod) {
      pending += prefix;
      return;
    }
    flush();
    if (!nameTok && !reTok) {
      if (!prefix) return;
      parts.push({ kind: "FixedText", value: canonFn(prefix), modifier: mod, name: "", prefix: "", suffix: "" });
      return;
    }
    let rv = !reTok ? segRe : (reTok.kind === "Asterisk" ? ".*" : reTok.value);
    let kind = "Regexp";
    if (rv === segRe) { kind = "SegmentWildcard"; rv = ""; }
    else if (rv === ".*") { kind = "FullWildcard"; rv = ""; }
    const name = nameTok ? nameTok.value : String(nextNum++);
    if (parts.some((p) => p.name === name)) throw new Error("DuplicateName");
    parts.push({ kind, value: rv, modifier: mod, name, prefix: canonFn(prefix), suffix: canonFn(suffix) });
  };
  const consumeText = () => {
    let s = "";
    while (true) {
      const t = tryTok("Char") || tryTok("EscapedChar");
      if (!t) break;
      s += t.value;
    }
    return s;
  };

  while (idx < tokens.length) {
    const ct = tryTok("Char");
    let nt = tryTok("Name");
    let rt = tryReOrWild(!nt);
    if (nt || rt) {
      let prefix = ct ? ct.value : "";
      if (prefix && prefix !== opts.prefix) {
        pending += prefix;
        prefix = "";
      }
      flush();
      addPart(prefix, nt, rt, "", tryMod());
      continue;
    }
    const ft = ct || tryTok("EscapedChar");
    if (ft) {
      pending += ft.value;
      continue;
    }
    if (tryTok("Open")) {
      const prefix = consumeText();
      nt = tryTok("Name");
      rt = tryReOrWild(!nt);
      const suffix = consumeText();
      if (!tryTok("Close")) throw new Error("Expected Close");
      addPart(prefix, nt, rt, suffix, tryMod());
      continue;
    }
    flush();
    if (!tryTok("End")) throw new Error("Expected End");
  }
  return parts;
}

function generatePatternString(parts, opts) {
  let out = "";
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    const prev = i > 0 ? parts[i - 1] : null;
    const next = i + 1 < parts.length ? parts[i + 1] : null;
    if (part.kind === "FixedText") {
      if (!part.modifier) out += escapePatternString(part.value);
      else out += `{${escapePatternString(part.value)}}${part.modifier}`;
      continue;
    }
    const customName = !/^[0-9]/.test(part.name);
    let needsGroup = !!part.suffix || (!!part.prefix && part.prefix !== opts.prefix);
    if (!needsGroup && customName && part.kind === "SegmentWildcard" && !part.modifier && next && !next.prefix && !next.suffix) {
      if (next.kind === "FixedText") {
        needsGroup = next.value.length > 0 && isValidNameCp(next.value.codePointAt(0), false);
      } else {
        needsGroup = /^[0-9]/.test(next.name);
      }
    }
    if (!needsGroup && !part.prefix && prev && prev.kind === "FixedText" && prev.value.endsWith(opts.prefix) && opts.prefix) {
      needsGroup = true;
    }
    if (needsGroup) out += "{";
    out += escapePatternString(part.prefix);
    if (customName) out += `:${part.name}`;
    if (part.kind === "Regexp") out += `(${part.value})`;
    else if (part.kind === "SegmentWildcard" && !customName) {
      const segRe = opts.delimiter ? `[^${escapeRegexpString(opts.delimiter)}]+?` : ".+?";
      out += `(${segRe})`;
    } else if (part.kind === "FullWildcard") {
      if (!customName && (!prev || prev.kind === "FixedText" || prev.modifier || needsGroup || part.prefix)) out += "*";
      else out += "(.*)";
    }
    if (part.kind === "SegmentWildcard" && customName && part.suffix && isValidNameCp(part.suffix.codePointAt(0), false)) {
      out += "\\";
    }
    out += escapePatternString(part.suffix);
    if (needsGroup) out += "}";
    out += part.modifier;
  }
  return out;
}

function compileComponent(input, canonFn, opts) {
  const parts = parsePatternString(input ?? "*", opts, canonFn);
  const segRe = opts.delimiter ? `[^${escapeRegexpString(opts.delimiter)}]+?` : ".+?";
  let reStr = "^";
  const names = [];
  for (const part of parts) {
    if (part.kind === "FixedText") {
      if (!part.modifier) reStr += escapeRegexpString(part.value);
      else reStr += `(?:${escapeRegexpString(part.value)})${part.modifier}`;
      continue;
    }
    names.push(part.name);
    const rv = part.kind === "SegmentWildcard" ? segRe : (part.kind === "FullWildcard" ? ".*" : part.value);
    if (!part.prefix && !part.suffix) {
      if (!part.modifier || part.modifier === "?") reStr += `(${rv})${part.modifier}`;
      else reStr += `((?:${rv})${part.modifier})`;
    } else if (!part.modifier || part.modifier === "?") {
      reStr += `(?:${escapeRegexpString(part.prefix)}(${rv})${escapeRegexpString(part.suffix)})${part.modifier}`;
    } else {
      const ep = escapeRegexpString(part.prefix);
      const es = escapeRegexpString(part.suffix);
      reStr += `(?:${ep}((?:${rv})(?:${es}${ep}(?:${rv}))*)${es})${part.modifier === "*" ? "?" : ""}`;
    }
  }
  reStr += "$";
  // Convert Rust-style regex string to JS RegExp (escape unescaped `/`)
  const jsRe = new RegExp(reStr, opts.ignoreCase ? "ui" : "u");
  return {
    patternString: generatePatternString(parts, opts),
    groupNameList: names,
    hasRegexpGroup: parts.some((p) => p.kind === "Regexp"),
    re: jsRe,
  };
}

function parseConstructorString(input) {
  const tokens = tokenize(input, false);
  const res = {};
  let compStart = 0, ti = 0, inc = 1, gDepth = 0, v6Depth = 0, protoSpecial = false, state = "Init";

  const safeTok = (k) => (k < tokens.length ? tokens[k] : tokens[tokens.length - 1]);
  const isNonSpec = (k, ch) => {
    const t = safeTok(k);
    return t.value === ch && (t.kind === "Char" || t.kind === "EscapedChar" || t.kind === "InvalidChar");
  };
  const isSearch = () => {
    if (isNonSpec(ti, "?")) return true;
    if (tokens[ti].value !== "?") return false;
    if (ti === 0) return true;
    const prev = safeTok(ti - 1);
    return !["Name", "Regexp", "Close", "Asterisk"].includes(prev.kind);
  };
  const makeStr = () => input.slice(safeTok(compStart).index, tokens[ti].index);
  const rewind = () => { ti = compStart; inc = 0; };
  const changeState = (ns, skip) => {
    const map = { Protocol: "protocol", Username: "username", Password: "password", Hostname: "hostname", Port: "port", Pathname: "pathname", Search: "search", Hash: "hash" };
    if (map[state]) res[map[state]] = makeStr();
    if (state !== "Init" && ns !== "Done") {
      if (["Protocol", "Authority", "Username", "Password"].includes(state) && ["Port", "Pathname", "Search", "Hash"].includes(ns) && res.hostname === undefined) res.hostname = "";
      if (["Protocol", "Authority", "Username", "Password", "Hostname", "Port"].includes(state) && ["Search", "Hash"].includes(ns) && res.pathname === undefined) res.pathname = protoSpecial ? "/" : "";
      if (["Protocol", "Authority", "Username", "Password", "Hostname", "Port", "Pathname"].includes(state) && ns === "Hash" && res.search === undefined) res.search = "";
    }
    state = ns; ti += skip; compStart = ti; inc = 0;
  };

  while (ti < tokens.length) {
    inc = 1;
    if (tokens[ti].kind === "End") {
      if (state === "Init") {
        rewind();
        if (isNonSpec(ti, "#")) changeState("Hash", 1);
        else if (isSearch()) changeState("Search", 1);
        else changeState("Pathname", 0);
        ti += inc; continue;
      }
      if (state === "Authority") { rewind(); state = "Hostname"; ti += inc; continue; }
      changeState("Done", 0); break;
    }
    if (tokens[ti].kind === "Open") { gDepth++; ti += inc; continue; }
    if (gDepth > 0) {
      if (tokens[ti].kind === "Close") gDepth--;
      else { ti += inc; continue; }
    }
    if (state === "Init") {
      if (isNonSpec(ti, ":")) { rewind(); state = "Protocol"; }
    } else if (state === "Protocol") {
      if (isNonSpec(ti, ":")) {
        const pc = compileComponent(makeStr(), canonProtocol, { delimiter: "", prefix: "", ignoreCase: false });
        protoSpecial = ["ftp", "file", "http", "https", "ws", "wss"].some((s) => pc.re.test(s));
        let ns = "Pathname", skip = 1;
        if (isNonSpec(ti + 1, "/") && isNonSpec(ti + 2, "/")) { ns = "Authority"; skip = 3; }
        else if (protoSpecial) ns = "Authority";
        changeState(ns, skip);
      }
    } else if (state === "Authority") {
      if (isNonSpec(ti, "@")) { rewind(); state = "Username"; }
      else if (isNonSpec(ti, "/") || isSearch() || isNonSpec(ti, "#")) { rewind(); state = "Hostname"; }
    } else if (state === "Username") {
      if (isNonSpec(ti, ":")) changeState("Password", 1);
      else if (isNonSpec(ti, "@")) changeState("Hostname", 1);
    } else if (state === "Password") {
      if (isNonSpec(ti, "@")) changeState("Hostname", 1);
    } else if (state === "Hostname") {
      if (isNonSpec(ti, "[")) v6Depth++;
      else if (isNonSpec(ti, "]")) v6Depth--;
      else if (isNonSpec(ti, ":") && v6Depth === 0) changeState("Port", 1);
      else if (isNonSpec(ti, "/")) changeState("Pathname", 0);
      else if (isSearch()) changeState("Search", 1);
      else if (isNonSpec(ti, "#")) changeState("Hash", 1);
    } else if (state === "Port") {
      if (isNonSpec(ti, "/")) changeState("Pathname", 0);
      else if (isSearch()) changeState("Search", 1);
      else if (isNonSpec(ti, "#")) changeState("Hash", 1);
    } else if (state === "Pathname") {
      if (isSearch()) changeState("Search", 1);
      else if (isNonSpec(ti, "#")) changeState("Hash", 1);
    } else if (state === "Search") {
      if (isNonSpec(ti, "#")) changeState("Hash", 1);
    }
    ti += inc;
  }
  if (res.hostname !== undefined && res.port === undefined) res.port = "";
  return res;
}

function compileRuleOracle(rule) {
  const init = parseConstructorString(rule.pat);
  const proc = {};
  if (rule.base) {
    const bu = new URL(rule.base);
    const bp = bu.protocol.slice(0, -1);
    const bs = bu.search.startsWith("?") ? bu.search.slice(1) : bu.search;
    const bh = bu.hash.startsWith("#") ? bu.hash.slice(1) : bu.hash;
    if (init.protocol === undefined) proc.protocol = escapePatternString(bp);
    if (init.protocol === undefined && init.hostname === undefined) proc.hostname = escapePatternString(bu.hostname);
    if (init.protocol === undefined && init.hostname === undefined && init.port === undefined) proc.port = escapePatternString(bu.port);
    if (init.protocol === undefined && init.hostname === undefined && init.port === undefined && init.pathname === undefined) proc.pathname = escapePatternString(bu.pathname);
    if (init.protocol === undefined && init.hostname === undefined && init.port === undefined && init.pathname === undefined && init.search === undefined) proc.search = escapePatternString(bs);
    if (init.protocol === undefined && init.hostname === undefined && init.port === undefined && init.pathname === undefined && init.search === undefined && init.hash === undefined) proc.hash = escapePatternString(bh);
    if (init.pathname !== undefined) {
      let pn = init.pathname;
      if (!pn.startsWith("/") && !pn.startsWith("\\/") && !pn.startsWith("{/")) {
        const ls = bu.pathname.lastIndexOf("/");
        if (ls >= 0) pn = bu.pathname.slice(0, ls + 1) + pn;
      }
      proc.pathname = pn;
    }
  }
  if (init.protocol !== undefined) proc.protocol = init.protocol.endsWith(":") ? init.protocol.slice(0, -1) : init.protocol;
  if (init.username !== undefined) proc.username = init.username;
  if (init.password !== undefined) proc.password = init.password;
  if (init.hostname !== undefined) proc.hostname = init.hostname;
  if (init.port !== undefined) proc.port = init.port;
  if (init.pathname !== undefined && proc.pathname === undefined) proc.pathname = init.pathname;
  if (init.search !== undefined) proc.search = init.search.startsWith("?") ? init.search.slice(1) : init.search;
  if (init.hash !== undefined) proc.hash = init.hash.startsWith("#") ? init.hash.slice(1) : init.hash;

  if (proc.protocol && SPECIAL_SCHEMES.has(proc.protocol) && DEFAULT_PORTS[proc.protocol] === proc.port) {
    proc.port = "";
  }

  const protocol = compileComponent(proc.protocol, canonProtocol, { delimiter: "", prefix: "", ignoreCase: false });
  const isV6 = proc.hostname && (proc.hostname.startsWith("[") || proc.hostname.startsWith("{[") || proc.hostname.startsWith("\\["));
  const hostname = compileComponent(proc.hostname, isV6 ? canonIpv6Hostname : canonHostname, { delimiter: ".", prefix: "", ignoreCase: false });
  const isNonOpaque = proc.protocol === "" || ["ftp", "file", "http", "https", "ws", "wss"].some((s) => protocol.re.test(s)) || (proc.pathname && proc.pathname.startsWith("/"));
  const pathname = isNonOpaque
    ? compileComponent(proc.pathname, canonPathname, { delimiter: "/", prefix: "/", ignoreCase: rule.ignoreCase })
    : compileComponent(proc.pathname, canonOpaquePathname, { delimiter: "", prefix: "", ignoreCase: rule.ignoreCase });
  const username = compileComponent(proc.username, canonUsername, { delimiter: "", prefix: "", ignoreCase: false });
  const password = compileComponent(proc.password, canonPassword, { delimiter: "", prefix: "", ignoreCase: false });
  const port = compileComponent(proc.port, (p) => canonPort(p, null), { delimiter: "", prefix: "", ignoreCase: false });
  const search = compileComponent(proc.search, canonSearch, { delimiter: "", prefix: "", ignoreCase: rule.ignoreCase });
  const hash = compileComponent(proc.hash, canonHash, { delimiter: "", prefix: "", ignoreCase: rule.ignoreCase });

  return {
    protocol, username, password, hostname, port, pathname, search, hash,
    hasRegexpGroups: [protocol, username, password, hostname, port, pathname, search, hash].some((c) => c.hasRegexpGroup),
  };
}

// ---------------------------------------------------------------------------
// 5. FNV-1a 64-bit Oracle Checksum (Must Match `kernel.blood` & `kernel.rs`)
// ---------------------------------------------------------------------------

const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const MASK64 = 0xffffffffffffffffn;
const REJECTED = 0xdeadbeefdeadbeefn;

function mix(h, v) {
  return ((h ^ BigInt(v)) * FNV_PRIME) & MASK64;
}

function foldBytes(h, str) {
  const buf = Buffer.from(str, "utf8");
  for (let i = 0; i < buf.length; i++) {
    h = ((h ^ BigInt(buf[i])) * FNV_PRIME) & MASK64;
  }
  return h;
}

const COMPS = ["protocol", "username", "password", "hostname", "port", "pathname", "search", "hash"];

const urls = buildUrls();
const compiled = RULES.map(compileRuleOracle);
const parsedUrls = urls.map((s) => {
  const u = new URL(s);
  return {
    protocol: u.protocol.slice(0, -1),
    username: u.username,
    password: u.password,
    hostname: u.hostname,
    port: u.port,
    pathname: u.pathname,
    search: u.search.startsWith("?") ? u.search.slice(1) : u.search,
    hash: u.hash.startsWith("#") ? u.hash.slice(1) : u.hash,
  };
});

let h = FNV_OFFSET;
// Phase 1: fold compiled pattern strings + has_regexp_groups for all 30 rules
for (let ri = 0; ri < compiled.length; ri++) {
  const p = compiled[ri];
  for (const c of COMPS) {
    h = foldBytes(h, p[c].patternString);
    h = mix(h, 0xffn);
  }
  h = mix(h, p.hasRegexpGroups ? 1n : 0n);
}

// Phase 2 & 3: 30 x 400 test() matrix + exec() on every matched pair
let totalMatches = 0;
let totalExecGroups = 0;
const perRuleMatches = new Array(RULES.length).fill(0);

for (let ri = 0; ri < compiled.length; ri++) {
  const p = compiled[ri];
  for (let ui = 0; ui < parsedUrls.length; ui++) {
    const u = parsedUrls[ui];
    const ok = COMPS.every((c) => p[c].re.test(u[c]));
    if (ok) {
      totalMatches++;
      perRuleMatches[ri]++;
      h = mix(h, (1n << 32n) | (BigInt(ri) << 16n) | BigInt(ui));
      // exec(): fold every component input + all group values in declaration order
      for (const c of COMPS) {
        const m = p[c].re.exec(u[c]);
        if (!m) throw new Error("exec/test mismatch");
        h = foldBytes(h, u[c]);
        h = mix(h, 0xfen);
        const names = p[c].groupNameList;
        for (let gi = 0; gi < names.length; gi++) {
          totalExecGroups++;
          const val = m[gi + 1];
          if (val !== undefined) {
            h = mix(h, 1n);
            h = foldBytes(h, val);
            h = mix(h, 0xfdn);
          } else {
            h = mix(h, 2n);
          }
        }
      }
    } else {
      h = mix(h, 0n);
    }
  }
}

h = mix(mix(h, BigInt(totalMatches)), BigInt(totalExecGroups));
if (h === REJECTED) h ^= 1n;

// ---------------------------------------------------------------------------
// 6. Serialize Compact "UPT1" Binary Fixture
// ---------------------------------------------------------------------------

const chunks = [];
const hdr = Buffer.alloc(24);
hdr.write("UPT1", 0, "ascii");
hdr.writeUInt32LE(RULES.length, 4);
hdr.writeUInt32LE(urls.length, 8);
hdr.writeUInt32LE(totalMatches, 12);
hdr.writeUInt32LE(totalExecGroups, 16);
hdr.writeUInt32LE(0, 20);
chunks.push(hdr);

for (const r of RULES) {
  const pb = Buffer.from(r.pat, "utf8");
  const bb = Buffer.from(r.base, "utf8");
  const rec = Buffer.alloc(5 + pb.length + bb.length);
  rec.writeUInt8(r.ignoreCase ? 1 : 0, 0);
  rec.writeUInt16LE(pb.length, 1);
  pb.copy(rec, 3);
  rec.writeUInt16LE(bb.length, 3 + pb.length);
  bb.copy(rec, 5 + pb.length);
  chunks.push(rec);
}

for (const u of urls) {
  const ub = Buffer.from(u, "utf8");
  const rec = Buffer.alloc(2 + ub.length);
  rec.writeUInt16LE(ub.length, 0);
  ub.copy(rec, 2);
  chunks.push(rec);
}

const bin = Buffer.concat(chunks);
writeFileSync(OUT_PATH, bin);
const sha256 = createHash("sha256").update(bin).digest("hex");

console.log(`Wrote ${OUT_PATH}`);
console.log(`  size:                 ${bin.length} bytes`);
console.log(`  sha256:               ${sha256}`);
console.log(`  rules:                ${RULES.length}`);
console.log(`  urls:                 ${urls.length}`);
console.log(`  expected_matches:     ${totalMatches}`);
console.log(`  expected_exec_groups: ${totalExecGroups}`);
console.log(`  oracle_checksum_hex:  0x${h.toString(16).padStart(16, "0")}`);
console.log(`  oracle_checksum_dec:  ${h.toString(10)}`);
console.log(`  per_rule_matches:     [${perRuleMatches.join(", ")}]`);
const zeroRules = perRuleMatches.map((c, i) => (c === 0 ? i : -1)).filter((i) => i >= 0);
if (zeroRules.length > 0) {
  console.error("WARNING: rules with 0 matches:", zeroRules);
  process.exit(1);
}

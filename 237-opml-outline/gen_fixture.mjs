#!/usr/bin/env node
// Deterministic OPML 2.0 benchmark fixture generator + independent JS FNV-1a 64-bit oracle.
// Generates `_bench/237-opml-outline/fixture.bin` (~300 KiB, 4-level hierarchy, ~1,200 outlines).

import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(HERE, "fixture.bin");

// Deterministic xorshift32 PRNG (no Math.random(), no wall-clock timestamps).
let rngState = 0x2370_cafe;
function nextU32() {
  let x = rngState >>> 0;
  x ^= (x << 13) >>> 0;
  x ^= x >>> 17;
  x ^= (x << 5) >>> 0;
  rngState = x >>> 0;
  return rngState;
}
function pick(arr) {
  return arr[nextU32() % arr.length];
}

// ---------------------------------------------------------------------------
// Independent FNV-1a 64-bit Oracle (over decoded in-memory OPML model)
// ---------------------------------------------------------------------------
const MASK64 = 0xffff_ffff_ffff_ffffn;
const FNV_PRIME = 0x0100_0000_01b3n;
const FNV_OFFSET = 0xcbf2_9ce4_8422_2325n;
const REJECTED = 0xdead_beef_dead_beefn;
const encoder = new TextEncoder();

function mix(h, v) {
  return ((h ^ v) * FNV_PRIME) & MASK64;
}

function foldBytes(h0, bytes) {
  let h = h0;
  for (let i = 0; i < bytes.length; i++) {
    h = ((h ^ BigInt(bytes[i])) * FNV_PRIME) & MASK64;
  }
  return h;
}

function foldStr(h, s) {
  const b = encoder.encode(s);
  return foldBytes(mix(h, BigInt(b.length)), b);
}

function foldOptStr(h, opt) {
  if (opt === null || opt === undefined) {
    return mix(h, 0n);
  }
  return foldStr(mix(h, 1n), opt);
}

function foldOptI32(h, opt) {
  if (opt === null || opt === undefined) {
    return mix(h, 0n);
  }
  return mix(mix(h, 1n), BigInt(opt >>> 0));
}

function foldOptBool(h, opt) {
  if (opt === null || opt === undefined) {
    return mix(h, 0n);
  }
  return mix(h, opt ? 2n : 1n);
}

function foldOutline(h0, o, depth, state) {
  state.totalOutlines += 1n;
  let h = mix(h0, 0x1001n);
  h = mix(h, BigInt(depth));
  h = foldStr(h, o.text);
  h = foldOptStr(h, o.type);
  h = foldOptStr(h, o.title);
  h = foldOptStr(h, o.xmlUrl);
  h = foldOptStr(h, o.htmlUrl);
  h = foldOptStr(h, o.description);
  h = foldOptStr(h, o.category);
  h = foldOptStr(h, o.language);
  h = foldOptBool(h, o.isComment);
  h = foldOptBool(h, o.isBreakpoint);
  for (const child of o.outlines) {
    h = foldOutline(h, child, depth + 1, state);
  }
  h = mix(h, 0x1002n);
  h = mix(h, BigInt(o.outlines.length));
  return h;
}

function computeOracleHash(doc) {
  let h = foldStr(FNV_OFFSET, doc.version);
  if (doc.head !== null) {
    const hd = doc.head;
    h = mix(h, 1n);
    h = foldOptStr(h, hd.title);
    h = foldOptStr(h, hd.dateCreated);
    h = foldOptStr(h, hd.dateModified);
    h = foldOptStr(h, hd.ownerName);
    h = foldOptStr(h, hd.ownerEmail);
    h = foldOptStr(h, hd.ownerId);
    h = foldOptStr(h, hd.docs);
    h = foldOptStr(h, hd.expansionState);
    h = foldOptI32(h, hd.vertScrollState);
    h = foldOptI32(h, hd.windowTop);
    h = foldOptI32(h, hd.windowLeft);
    h = foldOptI32(h, hd.windowBottom);
    h = foldOptI32(h, hd.windowRight);
  } else {
    h = mix(h, 0n);
  }
  const state = { totalOutlines: 0n };
  for (const o of doc.body) {
    h = foldOutline(h, o, 0, state);
  }
  h = mix(h, state.totalOutlines);
  return h === REJECTED ? (h ^ 1n) : h;
}

// ---------------------------------------------------------------------------
// Realistic 4-Level OPML 2.0 Podcast & Tech Blog Directory Builder
// ---------------------------------------------------------------------------

const DOMAINS = [
  {
    name: "Systems & Compilers",
    slug: "systems",
    subs: ["Compiler Engineering", "Operating Systems & Kernels", "Memory & Allocators", "Hardware & ISA"],
  },
  {
    name: "Audio & Engineering Podcasts",
    slug: "podcasts",
    subs: ["Weekly Architecture Shows", "Founders & Maintainers", "Deep-Dive Interviews", "Live Roundtables"],
  },
  {
    name: "Distributed Infrastructure",
    slug: "distributed",
    subs: ["Consensus & Replication", "Observability & Tracing", "Service Meshes & Proxies", "Scheduling & Queues"],
  },
  {
    name: "Security & Cryptography",
    slug: "security",
    subs: ["Applied Cryptography", "Binary Hardening & Fuzzing", "Protocol Audits", "Supply-Chain Integrity"],
  },
  {
    name: "WebAssembly & Runtimes",
    slug: "wasm",
    subs: ["Component Model & WASI", "JIT & AOT Backends", "Sandbox Isolation", "Edge Compute"],
  },
  {
    name: "Databases & Storage Engines",
    slug: "storage",
    subs: ["LSM-Tree & B-Tree Internals", "Query Planners & Vectorization", "Columnar & Analytics", "Embedded Engines"],
  },
  {
    name: "Networking & Wire Protocols",
    slug: "networking",
    subs: ["QUIC & HTTP/3", "Packet Processing & eBPF", "Routing & BGP", "DNS & Transport"],
  },
  {
    name: "Open-Source Journals & Linkrolls",
    slug: "journals",
    subs: ["Research Paper Clubs", "Release Digests", "Regional Communities", "Standards & RFC Watch"],
  },
];

const GROUP_SUFFIXES = [
  "Core Dispatch & Notes",
  "Benchmarks & Field Reports",
  "Community Voices & Commentary",
];

const SHOW_PREFIXES = [
  "Low-Level",
  "Zero-Copy",
  "Deterministic",
  "Cache-Line",
  "Type-Safe",
  "Lock-Free",
  "Bit-Exact",
  "Stack-Frame",
  "Wire-Speed",
  "Clean-Room",
  "Monomorphic",
  "Vectorized",
];

const SHOW_NOUNS = [
  "Weekly",
  "Journal",
  "Podcast",
  "Digest",
  "Chronicle",
  "Radio",
  "Notebook",
  "Briefing",
  "Review",
  "Sessions",
];

const CITIES_UTF8 = [
  "São Paulo",
  "München",
  "Zürich",
  "Montréal",
  "Tokyo 東京",
  "Lisboa",
  "Kraków",
  "Reykjavík",
];

const LANGUAGES = ["en-US", "en-GB", "pt-BR", "de-DE", "fr-FR", "es-ES", "ja-JP"];
const FEED_TYPES = [
  { type: "rss", version: "RSS2", ext: "rss.xml" },
  { type: "atom", version: "Atom", ext: "atom.xml" },
  { type: "rss", version: "RSS", ext: "feed.xml" },
];

function buildDirectoryModel() {
  const head = {
    title: 'Global Systems & Podcast Engineering Directory — "2026 Edition"',
    dateCreated: "Mon, 05 Jan 2026 09:00:00 GMT",
    dateModified: "Thu, 31 Dec 2026 12:00:00 GMT",
    ownerName: "Editorial Board & Curators (Café Lab)",
    ownerEmail: "editor@example.org",
    ownerId: "https://directory.example.org/editors",
    docs: "http://opml.org/spec2.opml",
    expansionState: "1, 2, 5, 11, 18, 29, 42, 64",
    vertScrollState: 3,
    windowTop: 64,
    windowLeft: 120,
    windowBottom: 980,
    windowRight: 1440,
  };

  const body = [];
  let feedCounter = 0;

  for (let di = 0; di < DOMAINS.length; di++) {
    const dom = DOMAINS[di];
    const topFolder = {
      text: `${dom.name}`,
      type: null,
      title: `${dom.name} Collection`,
      xmlUrl: null,
      htmlUrl: `https://directory.example.org/${dom.slug}`,
      description: `Curated engineering feeds & shows for ${dom.name}.`,
      category: `/${dom.slug}`,
      language: null,
      version: null,
      url: null,
      created: `Mon, ${String(10 + di).padStart(2, "0")} Jan 2026 08:00:00 GMT`,
      isComment: null,
      isBreakpoint: null,
      outlines: [],
    };

    for (let si = 0; si < dom.subs.length; si++) {
      const subName = dom.subs[si];
      const subFolder = {
        text: `${subName}`,
        type: null,
        title: `${subName} — ${dom.name}`,
        xmlUrl: null,
        htmlUrl: null,
        description: null,
        category: `/${dom.slug}/sub${si + 1}`,
        language: null,
        version: null,
        url: null,
        created: null,
        isComment: (di === 7 && si === 3) ? false : null,
        isBreakpoint: null,
        outlines: [],
      };

      // Add a directory linkroll outline at depth 2 on every even subcategory
      if (si % 2 === 0) {
        subFolder.outlines.push({
          text: `${subName} — External OPML Index`,
          type: "link",
          title: `${subName} Linkroll`,
          xmlUrl: null,
          htmlUrl: `https://directory.example.org/${dom.slug}/sub${si + 1}/index.html`,
          description: `Linked OPML directory covering "${subName}" & related feeds.`,
          category: `/${dom.slug}/links`,
          language: "en-US",
          version: null,
          url: `https://directory.example.org/${dom.slug}/sub${si + 1}/directory.opml`,
          created: null,
          isComment: null,
          isBreakpoint: null,
          outlines: [],
        });
      }

      for (let gi = 0; gi < GROUP_SUFFIXES.length; gi++) {
        const grpName = `${subName}: ${GROUP_SUFFIXES[gi]}`;
        const isArchivedGroup = (di === 5 && si === 3 && gi === 2);
        const groupFolder = {
          text: grpName,
          type: null,
          title: grpName,
          xmlUrl: null,
          htmlUrl: null,
          description: null,
          category: `/${dom.slug}/${si + 1}/${gi + 1}`,
          language: null,
          version: null,
          url: null,
          created: null,
          isComment: isArchivedGroup ? true : null,
          isBreakpoint: (gi === 0 && si === 0) ? true : null,
          outlines: [],
        };

        // 10 leaf feeds per group -> 8 * 4 * 3 * 10 = 960 leaf feeds
        // + 8 top + 32 sub + 16 links + 96 groups = 1,112 total outlines (~315 KiB!)
        for (let fi = 0; fi < 10; fi++) {
          feedCounter += 1;
          const prefix = pick(SHOW_PREFIXES);
          const noun = pick(SHOW_NOUNS);
          const city = pick(CITIES_UTF8);
          const lang = pick(LANGUAGES);
          const ft = pick(FEED_TYPES);
          const num = String(feedCounter).padStart(4, "0");

          const hasEntityText = (feedCounter % 3 === 0);
          const text = hasEntityText
            ? `${prefix} ${noun} #${num} & "${dom.slug}" — ${city}`
            : `${prefix} ${noun} #${num} (${city})`;
          const title = (feedCounter % 5 === 0) ? null : `${prefix} ${noun} #${num}`;
          const xmlUrl = `https://feeds.example.org/${dom.slug}/${num}/${ft.ext}?v=2&mode=full`;
          const htmlUrl = (feedCounter % 4 === 0) ? null : `https://example.org/${dom.slug}/${num}`;
          const desc = (feedCounter % 3 === 0)
            ? `Episodes & notes on ${dom.slug} ("${prefix}") — ${city} <λ>.`
            : (feedCounter % 3 === 1 ? `Benchmarks & essays for ${dom.slug} #${num}.` : null);
          const cat = (feedCounter % 2 === 0) ? `/${dom.slug}/s${si + 1},/Lang/${lang}` : null;
          const version = (feedCounter % 3 === 2) ? null : ft.version;
          const language = (feedCounter % 4 === 3) ? null : lang;

          const isComment = (feedCounter % 29 === 0)
            ? true
            : (feedCounter % 17 === 0 ? false : null);
          const isBreakpoint = (feedCounter % 41 === 0) ? true : null;

          groupFolder.outlines.push({
            text,
            type: ft.type,
            title,
            xmlUrl,
            htmlUrl,
            description: desc,
            category: cat,
            language,
            version,
            url: null,
            created: null,
            isComment,
            isBreakpoint,
            outlines: [],
          });
        }

        subFolder.outlines.push(groupFolder);
      }

      topFolder.outlines.push(subFolder);
    }

    body.push(topFolder);
  }

  return { version: "2.0", head, body };
}

// ---------------------------------------------------------------------------
// XML Serializer (clean OPML 2.0 XML)
// ---------------------------------------------------------------------------

function escXml(s) {
  return s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function serializeOutline(o, indent, out) {
  const pad = " ".repeat(indent);
  let attrs = ` text="${escXml(o.text)}"`;
  if (o.type !== null) attrs += ` type="${escXml(o.type)}"`;
  if (o.title !== null) attrs += ` title="${escXml(o.title)}"`;
  if (o.xmlUrl !== null) attrs += ` xmlUrl="${escXml(o.xmlUrl)}"`;
  if (o.htmlUrl !== null) attrs += ` htmlUrl="${escXml(o.htmlUrl)}"`;
  if (o.description !== null) attrs += ` description="${escXml(o.description)}"`;
  if (o.category !== null) attrs += ` category="${escXml(o.category)}"`;
  if (o.language !== null) attrs += ` language="${escXml(o.language)}"`;
  if (o.version !== null) attrs += ` version="${escXml(o.version)}"`;
  if (o.url !== null) attrs += ` url="${escXml(o.url)}"`;
  if (o.created !== null) attrs += ` created="${escXml(o.created)}"`;
  if (o.isComment !== null) attrs += ` isComment="${o.isComment ? "true" : "false"}"`;
  if (o.isBreakpoint !== null) attrs += ` isBreakpoint="${o.isBreakpoint ? "true" : "false"}"`;

  if (o.outlines.length === 0) {
    out.push(`${pad}<outline${attrs}/>`);
  } else {
    out.push(`${pad}<outline${attrs}>`);
    for (const c of o.outlines) {
      serializeOutline(c, indent + 2, out);
    }
    out.push(`${pad}</outline>`);
  }
}

function serializeOpml(doc) {
  const out = [];
  out.push('<?xml version="1.0" encoding="UTF-8"?>');
  out.push(`<opml version="${escXml(doc.version)}">`);
  if (doc.head !== null) {
    const h = doc.head;
    out.push("  <head>");
    if (h.title !== null) out.push(`    <title>${escXml(h.title)}</title>`);
    if (h.dateCreated !== null) out.push(`    <dateCreated>${escXml(h.dateCreated)}</dateCreated>`);
    if (h.dateModified !== null) out.push(`    <dateModified>${escXml(h.dateModified)}</dateModified>`);
    if (h.ownerName !== null) out.push(`    <ownerName>${escXml(h.ownerName)}</ownerName>`);
    if (h.ownerEmail !== null) out.push(`    <ownerEmail>${escXml(h.ownerEmail)}</ownerEmail>`);
    if (h.ownerId !== null) out.push(`    <ownerId>${escXml(h.ownerId)}</ownerId>`);
    if (h.docs !== null) out.push(`    <docs>${escXml(h.docs)}</docs>`);
    if (h.expansionState !== null) out.push(`    <expansionState>${escXml(h.expansionState)}</expansionState>`);
    if (h.vertScrollState !== null) out.push(`    <vertScrollState>${h.vertScrollState}</vertScrollState>`);
    if (h.windowTop !== null) out.push(`    <windowTop>${h.windowTop}</windowTop>`);
    if (h.windowLeft !== null) out.push(`    <windowLeft>${h.windowLeft}</windowLeft>`);
    if (h.windowBottom !== null) out.push(`    <windowBottom>${h.windowBottom}</windowBottom>`);
    if (h.windowRight !== null) out.push(`    <windowRight>${h.windowRight}</windowRight>`);
    out.push("  </head>");
  }
  out.push("  <body>");
  for (const o of doc.body) {
    serializeOutline(o, 4, out);
  }
  out.push("  </body>");
  out.push("</opml>");
  return out.join("\n") + "\n";
}

function countStats(outlines, depth, stats) {
  for (const o of outlines) {
    stats.total += 1;
    stats.byDepth[depth] = (stats.byDepth[depth] || 0) + 1;
    if (o.xmlUrl !== null) stats.feeds += 1;
    if (o.outlines.length > 0) stats.folders += 1;
    if (o.isComment === true) stats.comments += 1;
    if (o.isBreakpoint === true) stats.breakpoints += 1;
    countStats(o.outlines, depth + 1, stats);
  }
}

const doc = buildDirectoryModel();
const xml = serializeOpml(doc);
const bytes = Buffer.from(xml, "utf8");
writeFileSync(OUT_PATH, bytes);

const sha256 = createHash("sha256").update(bytes).digest("hex");
const oracle = computeOracleHash(doc);
const stats = { total: 0, feeds: 0, folders: 0, comments: 0, breakpoints: 0, byDepth: {} };
countStats(doc.body, 0, stats);

console.log(`fixture: ${OUT_PATH}`);
console.log(`bytes:   ${bytes.length} (${(bytes.length / 1024).toFixed(2)} KiB)`);
console.log(`sha256:  ${sha256}`);
console.log(`stats:   ${JSON.stringify(stats)}`);
console.log(`oracle:  dec=${oracle.toString(10)} hex=0x${oracle.toString(16).padStart(16, "0")}`);

#!/usr/bin/env node
// Deterministic fixture generator and independent ECMA-426 / Source Map v3 oracle
// for 125-sourcemap (Blood sourcemap v0.1.0 vs Rust getsentry/rust-sourcemap 9.3.2).
//
// Binary layout of fixture.bin:
//   magic:       4 bytes ASCII "SMAP" (0x53 0x4D 0x41 0x50)
//   map_count:   u32 LE (= 3)
//   repeat map_count times:
//     map_len:   u32 LE
//     map_bytes: [u8; map_len]  (UTF-8 JSON SourceMap v3, optional anti-XSSI ")]}'\n")
//   query_count: u32 LE (= 1500)
//   repeat query_count times:
//     target:    u32 LE (0 = Map 0, 1 = Map 1, 2 = Map 2 flattened, 3 = Map 2 indexed direct)
//     line:      u32 LE
//     col:       u32 LE

import { writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(HERE, "fixture.bin");

// ---------------------------------------------------------------------------
// Deterministic SplitMix64 PRNG (zero Math.random / Date)
// ---------------------------------------------------------------------------
let rngState = 0x517cc1b727220a95n;
function nextU64() {
  rngState = (rngState + 0x9e3779b97f4a7c15n) & 0xffffffffffffffffn;
  let z = rngState;
  z = ((z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n) & 0xffffffffffffffffn;
  z = ((z ^ (z >> 27n)) * 0x94d049bb133111ebn) & 0xffffffffffffffffn;
  return (z ^ (z >> 31n)) & 0xffffffffffffffffn;
}
function nextU32() {
  return Number(nextU64() & 0xffffffffn);
}
function nextRange(max) {
  return nextU32() % max;
}

// ---------------------------------------------------------------------------
// FNV-1a 64-bit wrapping constants & helpers
// ---------------------------------------------------------------------------
const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const U64_MASK = 0xffffffffffffffffn;
const NO_ID = 0xffffffff;

function mix(h, v) {
  return ((h ^ (BigInt(v) & U64_MASK)) * FNV_PRIME) & U64_MASK;
}
function foldBytes(h, bytes) {
  let acc = h;
  for (let i = 0; i < bytes.length; i++) {
    acc = ((acc ^ BigInt(bytes[i])) * FNV_PRIME) & U64_MASK;
  }
  return acc;
}
function foldStr(h, s) {
  return foldBytes(h, Buffer.from(s, "utf8"));
}

// ---------------------------------------------------------------------------
// Independent Base64 VLQ encoder (ECMA-426 §5.1)
// ---------------------------------------------------------------------------
const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function encodeVlq(value) {
  let vlq = value < 0 ? ((-value) << 1) | 1 : value << 1;
  let out = "";
  do {
    let digit = vlq & 0x1f;
    vlq >>>= 5;
    if (vlq > 0) digit |= 0x20;
    out += B64[digit];
  } while (vlq > 0);
  return out;
}

// ---------------------------------------------------------------------------
// Realistic identifier & source-file pools
// ---------------------------------------------------------------------------
const MODULES = [
  "core/router", "core/store", "core/scheduler", "core/dispatcher",
  "ui/Button", "ui/Modal", "ui/Table", "ui/FormField", "ui/Dropdown",
  "ui/Toast", "ui/VirtualList", "ui/Chart", "hooks/useQuery",
  "hooks/useSession", "hooks/useDebounce", "net/httpClient", "net/retry",
  "net/wsStream", "auth/tokenStore", "auth/oauth", "utils/formatDate",
  "utils/currency", "utils/lruCache", "utils/deepEqual",
];

const VENDOR_MODULES = [
  "react-dom/cjs/react-dom.production.min.js",
  "scheduler/cjs/scheduler.production.min.js",
  "zustand/esm/vanilla.mjs",
  "immer/dist/immer.esm.mjs",
  "zod/lib/types.js",
  "date-fns/esm/format/index.js",
  "clsx/dist/clsx.mjs",
  "recharts/es6/chart/generateCategoricalChart.js",
  "tanstack/query-core/build/lib/queryClient.mjs",
  "tanstack/table-core/build/lib/core/table.mjs",
  "lucide-react/dist/esm/icons/search.js",
  "lucide-react/dist/esm/icons/check.js",
  "radix-ui/react-dialog/dist/index.mjs",
  "radix-ui/react-popover/dist/index.mjs",
  "floating-ui/dom/dist/floating-ui.dom.mjs",
  "tslib/tslib.es6.mjs",
  "eventemitter3/index.mjs",
  "nanoid/index.browser.js",
];

const IDENT_PREFIXES = [
  "handle", "render", "compute", "update", "parse", "format", "validate",
  "fetch", "dispatch", "subscribe", "resolve", "normalize", "serialize",
  "decode", "encode", "create", "build", "flush", "schedule", "memoize",
  "select", "merge", "filter", "reduce", "transform", "hydrate",
];

const IDENT_SUFFIXES = [
  "State", "Props", "Node", "Token", "Event", "Query", "Cache", "Entry",
  "Frame", "Chunk", "Batch", "Index", "Range", "Value", "Error", "Result",
  "Stream", "Buffer", "Context", "Cursor", "Schema", "Config", "Record",
];

function makeNames(count, tag) {
  const names = [];
  for (let i = 0; i < count; i++) {
    const p = IDENT_PREFIXES[i % IDENT_PREFIXES.length];
    const s = IDENT_SUFFIXES[(i * 7 + tag) % IDENT_SUFFIXES.length];
    names.push(`${p}${s}_${tag}_${i}`);
  }
  return names;
}

function prefixSource(sourceRoot, source) {
  if (!sourceRoot || sourceRoot.length === 0) return source;
  const root = sourceRoot.endsWith("/") ? sourceRoot.slice(0, -1) : sourceRoot;
  const isAbs =
    source.length > 0 &&
    (source.startsWith("/") || source.startsWith("http:") || source.startsWith("https:"));
  return isAbs ? source : `${root}/${source}`;
}

// ---------------------------------------------------------------------------
// Generate one realistic regular Source Map v3 + exact raw token ground truth
// ---------------------------------------------------------------------------
function generateRegularMap(spec) {
  const {
    file,
    sourceRoot,
    sources,
    sourcesContent,
    names,
    ignoreList,
    debugIdKey,
    debugIdRaw,
    debugIdCanonical,
    antiXssi,
    numLines,
    avgSegsPerLine,
    startLineSkip,
  } = spec;

  const resolvedSources = sources.map((s) => prefixSource(sourceRoot, s));
  const tokens = []; // Ground truth raw tokens in exact order

  let prevSrcId = 0;
  let prevSrcLine = 0;
  let prevSrcCol = 0;
  let prevNameId = 0;

  const lineStrings = [];

  // Ensure every source index is referenced at least once so ignoreList parity is 100% deterministic
  let guaranteedSrcCursor = 0;

  for (let dstLine = 0; dstLine < numLines; dstLine++) {
    // Leave deliberate empty lines (initial lines if startLineSkip, plus ~10% internal empty lines)
    if (dstLine < startLineSkip || (dstLine > startLineSkip && dstLine % 11 === 4)) {
      lineStrings.push("");
      continue;
    }

    const segCount = Math.max(
      2,
      avgSegsPerLine + nextRange(9) - 4
    );
    const segs = [];
    let dstCol = dstLine === startLineSkip ? 2 + nextRange(4) : nextRange(6);
    let prevDstCol = 0;

    for (let s = 0; s < segCount; s++) {
      if (s > 0) {
        // Strictly increasing dst_col guarantees unique (dst_line, dst_col) keys!
        const colJump = 1 + nextRange(14) + (nextRange(8) === 0 ? nextRange(40) : 0);
        dstCol += colJump;
      }

      const dCol = dstCol - prevDstCol;
      prevDstCol = dstCol;

      // ~8% of segments are 1-field unmapped segments (except when assigning guaranteed sources)
      const forceMapped = guaranteedSrcCursor < sources.length;
      const isUnmapped = !forceMapped && nextRange(13) === 0;

      if (isUnmapped) {
        segs.push(encodeVlq(dCol));
        tokens.push({
          dst_line: dstLine,
          dst_col: dstCol,
          src_line: NO_ID,
          src_col: NO_ID,
          src_id: NO_ID,
          name_id: NO_ID,
        });
        continue;
      }

      let srcId;
      if (forceMapped) {
        srcId = guaranteedSrcCursor++;
      } else if (nextRange(5) === 0) {
        srcId = nextRange(sources.length);
      } else {
        srcId = prevSrcId;
      }

      const srcLine =
        nextRange(4) === 0
          ? nextRange(400)
          : Math.max(0, prevSrcLine + nextRange(7) - 2);
      const srcCol =
        nextRange(3) === 0
          ? nextRange(120)
          : Math.max(0, prevSrcCol + nextRange(24) - 8);

      const dSrcId = srcId - prevSrcId;
      const dSrcLine = srcLine - prevSrcLine;
      const dSrcCol = srcCol - prevSrcCol;
      prevSrcId = srcId;
      prevSrcLine = srcLine;
      prevSrcCol = srcCol;

      const hasName = names.length > 0 && nextRange(10) < 6;
      if (hasName) {
        const nameId = nextRange(names.length);
        const dNameId = nameId - prevNameId;
        prevNameId = nameId;
        segs.push(
          encodeVlq(dCol) +
            encodeVlq(dSrcId) +
            encodeVlq(dSrcLine) +
            encodeVlq(dSrcCol) +
            encodeVlq(dNameId)
        );
        tokens.push({
          dst_line: dstLine,
          dst_col: dstCol,
          src_line: srcLine,
          src_col: srcCol,
          src_id: srcId,
          name_id: nameId,
        });
      } else {
        segs.push(
          encodeVlq(dCol) +
            encodeVlq(dSrcId) +
            encodeVlq(dSrcLine) +
            encodeVlq(dSrcCol)
        );
        tokens.push({
          dst_line: dstLine,
          dst_col: dstCol,
          src_line: srcLine,
          src_col: srcCol,
          src_id: srcId,
          name_id: NO_ID,
        });
      }
    }
    lineStrings.push(segs.join(","));
  }

  const obj = {
    version: 3,
    file,
    sources,
  };
  if (sourceRoot !== null && sourceRoot !== undefined) {
    obj.sourceRoot = sourceRoot;
  }
  if (sourcesContent !== null && sourcesContent !== undefined) {
    obj.sourcesContent = sourcesContent;
  }
  obj.names = names;
  obj.mappings = lineStrings.join(";");
  if (ignoreList && ignoreList.length > 0) {
    obj.ignoreList = ignoreList;
  }
  if (debugIdKey && debugIdRaw) {
    obj[debugIdKey] = debugIdRaw;
  }

  const jsonStr = (antiXssi ? ")]}'\n" : "") + JSON.stringify(obj);
  const jsonBytes = Buffer.from(jsonStr, "utf8");

  return {
    obj,
    jsonBytes,
    file,
    debugIdCanonical: debugIdCanonical || null,
    sources: resolvedSources,
    sourcesContent: sourcesContent || sources.map(() => null),
    ignoreSet: new Set(ignoreList || []),
    names,
    tokens,
    numLines,
  };
}

// ---------------------------------------------------------------------------
// Reference greatest_lower_bound (100% identical to rust-sourcemap utils.rs)
// ---------------------------------------------------------------------------
function lookupToken(tokens, line, col) {
  let lo = 0;
  let hi = tokens.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    const t = tokens[mid];
    if (t.dst_line < line || (t.dst_line === line && t.dst_col < col)) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  if (lo < tokens.length && tokens[lo].dst_line === line && tokens[lo].dst_col === col) {
    return tokens[lo];
  }
  if (lo === 0) return null;
  return tokens[lo - 1];
}

function lookupIndexToken(sections, line, col) {
  let lo = 0;
  let hi = sections.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    const s = sections[mid];
    if (s.offsetLine < line || (s.offsetLine === line && s.offsetCol < col)) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  let secIdx;
  if (lo < sections.length && sections[lo].offsetLine === line && sections[lo].offsetCol === col) {
    secIdx = lo;
  } else if (lo === 0) {
    return null;
  } else {
    secIdx = lo - 1;
  }
  const sec = sections[secIdx];
  const relLine = line - sec.offsetLine;
  const relCol = line === sec.offsetLine ? col - sec.offsetCol : col;
  const tok = lookupToken(sec.map.tokens, relLine, relCol);
  if (!tok) return null;
  return { tok, map: sec.map };
}

function flattenSections(file, sections) {
  const srcKeyToId = new Map();
  const sources = [];
  const nameToId = new Map();
  const names = [];
  const tokens = [];

  for (const sec of sections) {
    const m = sec.map;
    const srcRemap = [];
    for (let i = 0; i < m.sources.length; i++) {
      const sname = m.sources[i];
      const scont = m.sourcesContent[i] ?? null;
      const key = `${sname}\0${scont === null ? "\x01NULL" : scont}`;
      let nid = srcKeyToId.get(key);
      if (nid === undefined) {
        nid = sources.length;
        srcKeyToId.set(key, nid);
        sources.push(sname);
      }
      srcRemap.push(nid);
    }

    const nameRemap = [];
    for (let i = 0; i < m.names.length; i++) {
      const nm = m.names[i];
      let nid = nameToId.get(nm);
      if (nid === undefined) {
        nid = names.length;
        nameToId.set(nm, nid);
        names.push(nm);
      }
      nameRemap.push(nid);
    }

    for (const t of m.tokens) {
      const dstLine = t.dst_line + sec.offsetLine;
      const dstCol = t.dst_line === 0 ? t.dst_col + sec.offsetCol : t.dst_col;
      tokens.push({
        dst_line: dstLine,
        dst_col: dstCol,
        src_line: t.src_line,
        src_col: t.src_col,
        src_id: t.src_id === NO_ID ? NO_ID : srcRemap[t.src_id],
        name_id: t.name_id === NO_ID ? NO_ID : nameRemap[t.name_id],
      });
    }
  }

  tokens.sort((a, b) => (a.dst_line !== b.dst_line ? a.dst_line - b.dst_line : a.dst_col - b.dst_col));
  return { file, sources, names, tokens };
}

// ---------------------------------------------------------------------------
// Build the 3 realistic Source Maps
// ---------------------------------------------------------------------------
const map0Sources = MODULES.map((m, i) => {
  if (i === 20) return "/node_modules/tslib/tslib.js";
  if (i === 21) return "https://cdn.example.invalid/runtime/boot.js";
  return `src/${m}.ts`;
});
const map0Contents = map0Sources.map((src, i) => {
  const blocks = [
    `// source: ${src} (module #${i})`,
    `import { createStore, dispatchEvent, normalizeKey } from "../core/store";`,
    `import type { TraceFrame, MetricsSnapshot } from "../types/telemetry";`,
    `export interface ModuleConfig_${i} {`,
    `  readonly namespace: string;`,
    `  readonly maxRetries: number;`,
    `  readonly timeoutMs: number;`,
    `  readonly enableTrace: boolean;`,
    `}`,
    `export const DEFAULT_CONFIG_${i}: ModuleConfig_${i} = {`,
    `  namespace: "app/${src}",`,
    `  maxRetries: ${(i % 5) + 1},`,
    `  timeoutMs: ${(i + 1) * 250},`,
    `  enableTrace: ${i % 2 === 0 ? "true" : "false"},`,
    `};`,
    `export function executePipeline_${i}(records: readonly TraceFrame[], cfg = DEFAULT_CONFIG_${i}): MetricsSnapshot {`,
    `  const store = createStore(cfg.namespace);`,
    `  let accepted = 0;`,
    `  let rejected = 0;`,
    `  for (let idx = 0; idx < records.length; idx++) {`,
    `    const frame = records[idx];`,
    `    const key = normalizeKey(frame.id, "slot:\\"${i}\\"");`,
    `    if (frame.latencyMs <= cfg.timeoutMs && key.length > 0) {`,
    `      store.put(key, { score: frame.latencyMs * 0.5 + ${i}, tag: "${src}" });`,
    `      accepted++;`,
    `    } else {`,
    `      rejected++;`,
    `    }`,
    `  }`,
    `  dispatchEvent("pipeline.done", { module: "${src}", accepted, rejected });`,
    `  return { accepted, rejected, total: records.length, ns: cfg.namespace };`,
    `}`,
  ];
  return blocks.join("\n") + "\n";
});
const map0 = generateRegularMap({
  file: "dist/app.bundle.min.js",
  sourceRoot: "webpack:///app/",
  sources: map0Sources,
  sourcesContent: map0Contents,
  names: makeNames(220, 0),
  ignoreList: [18, 19, 20, 21, 22, 23],
  debugIdKey: "debugId",
  debugIdRaw: "a1b2c3d4-e5f6-4789-abcd-ef0123456789",
  debugIdCanonical: "a1b2c3d4-e5f6-4789-abcd-ef0123456789",
  antiXssi: true,
  numLines: 230,
  avgSegsPerLine: 24,
  startLineSkip: 1,
});

const map1Sources = VENDOR_MODULES.map((m) => `node_modules/${m}`);
const map1Contents = VENDOR_MODULES.map((m, i) => {
  const lines = [
    `// module: ${m} (vendor unit #${i})`,
    `import { assertState, createContext, scheduleFlush } from "./runtime/core_${i % 5}.js";`,
    `export const MODULE_TAG_${i} = "pkg:${m}";`,
    `export const MODULE_LIMITS_${i} = { soft: ${(i + 1) * 64}, hard: ${(i + 1) * 256}, label: "vendor:${i}" };`,
    `export class Handler_${i} {`,
    `  constructor(opts = {}) {`,
    `    this.id = ${i};`,
    `    this.label = "handler:\\"${m}\\"";`,
    `    this.cache = new Map();`,
    `    this.hits = 0;`,
    `    this.misses = 0;`,
    `    this.opts = Object.assign({}, MODULE_LIMITS_${i}, opts);`,
    `  }`,
    `  process(input, ctx) {`,
    `    const key = String(input?.key ?? "default_${i}");`,
    `    if (this.cache.has(key)) {`,
    `      this.hits++;`,
    `      return this.cache.get(key);`,
    `    }`,
    `    this.misses++;`,
    `    const res = assertState(ctx, key, ${i * 17 + 3});`,
    `    if (this.cache.size >= this.opts.soft) {`,
    `      scheduleFlush(this.label, this.cache.size);`,
    `      this.cache.clear();`,
    `    }`,
    `    this.cache.set(key, res);`,
    `    return res;`,
    `  }`,
    `  stats() { return { id: this.id, hits: this.hits, misses: this.misses, size: this.cache.size }; }`,
    `}`,
  ];
  return lines.join("\n") + "\n";
});
const map1 = generateRegularMap({
  file: "dist/vendor.chunk.js",
  sourceRoot: null,
  sources: map1Sources,
  sourcesContent: map1Contents,
  names: makeNames(160, 1),
  ignoreList: [0, 1, 2, 15, 16, 17],
  debugIdKey: "debug_id",
  debugIdRaw: "0123456789abcdef0123456789abcdef",
  debugIdCanonical: "01234567-89ab-cdef-0123-456789abcdef",
  antiXssi: false,
  numLines: 170,
  avgSegsPerLine: 21,
  startLineSkip: 0,
});

// Map 2: Indexed Source Map with 4 sections (non-overlapping offsets, including column > 0!)
const secOffsets = [
  { line: 0, col: 0 },
  { line: 42, col: 12 },
  { line: 86, col: 0 },
  { line: 130, col: 8 },
];

const indexSections = secOffsets.map((off, sIdx) => {
  const secSources = [];
  const secContents = [];
  for (let i = 0; i < 8; i++) {
    // Share 2 sources across adjacent sections to exercise builder deduplication in flatten()
    if (i < 2) {
      secSources.push(`packages/shared/src/common_${i}.ts`);
      secContents.push(
        `// shared common module ${i}\nexport function sharedHelper_${i}(a: number, b: number): number {\n  return (a ^ b) + ${i + 1};\n}\n`
      );
    } else {
      const mod = MODULES[(sIdx * 6 + i) % MODULES.length];
      secSources.push(`packages/pkg_${sIdx}/src/${mod}.ts`);
      secContents.push(
        `// section ${sIdx} :: ${mod}\nexport function run_${sIdx}_${i}(payload: string): string {\n  return "sec[${sIdx}]:" + payload.trim();\n}\n`
      );
    }
  }
  const sub = generateRegularMap({
    file: `chunk_${sIdx}.min.js`,
    sourceRoot: sIdx === 0 ? "app:///" : null,
    sources: secSources,
    sourcesContent: sIdx >= 1 ? secContents : null,
    names: makeNames(65, 2 + sIdx),
    ignoreList: sIdx % 2 === 1 ? [6, 7] : [],
    debugIdKey: null,
    debugIdRaw: null,
    debugIdCanonical: null,
    antiXssi: false,
    numLines: 38,
    avgSegsPerLine: 22,
    startLineSkip: 0,
  });
  return {
    offsetLine: off.line,
    offsetCol: off.col,
    map: sub,
  };
});

const map2DebugId = "fedcba98-7654-3210-fedc-ba9876543210";
const map2Obj = {
  version: 3,
  file: "dist/monorepo.bundle.js",
  sections: indexSections.map((s) => ({
    offset: { line: s.offsetLine, column: s.offsetCol },
    map: s.map.obj,
  })),
  debugId: map2DebugId,
};
const map2Bytes = Buffer.from(JSON.stringify(map2Obj), "utf8");
const flat2 = flattenSections("dist/monorepo.bundle.js", indexSections);

// ---------------------------------------------------------------------------
// Generate 1,500 lookup_token queries covering all edge cases:
//   - 450 on Map 0 (Regular + anti-XSSI + sourceRoot + empty line 0)
//   - 450 on Map 1 (Regular + sourcesContent + legacy debug_id)
//   - 450 on Map 2 flattened
//   - 150 on Map 2 indexed direct (SourceMapIndex::lookup_token)
// ---------------------------------------------------------------------------
function makeQueriesForMap(target, tokens, maxLine, count) {
  const queries = [];
  for (let i = 0; i < count; i++) {
    const mode = i % 10;
    let line;
    let col;
    if (mode === 0 || mode === 1 || mode === 2) {
      // Exact hit on an existing token
      const tok = tokens[nextRange(tokens.length)];
      line = tok.dst_line;
      col = tok.dst_col;
    } else if (mode === 3 || mode === 4 || mode === 5) {
      // Between columns (tok.dst_col + 1..7)
      const tok = tokens[nextRange(tokens.length)];
      line = tok.dst_line;
      col = tok.dst_col + 1 + nextRange(7);
    } else if (mode === 6) {
      // Column before first token of a line (col = 0 or 1)
      const tok = tokens[nextRange(tokens.length)];
      line = tok.dst_line;
      col = tok.dst_col > 0 ? nextRange(Math.min(tok.dst_col, 3)) : 0;
    } else if (mode === 7) {
      // Deliberate empty lines (line 0, or line % 11 === 4, or section gaps)
      line = i % 20 === 7 ? 0 : 4 + 11 * nextRange(Math.max(1, Math.floor(maxLine / 11)));
      col = nextRange(20);
    } else if (mode === 8) {
      // Past end of line (very large column)
      line = nextRange(maxLine + 1);
      col = 5000 + nextRange(5000);
    } else {
      // Beyond end of file
      line = maxLine + 5 + nextRange(50);
      col = nextRange(100);
    }
    queries.push({ target, line, col });
  }
  return queries;
}

const queries = [
  ...makeQueriesForMap(0, map0.tokens, map0.numLines, 450),
  ...makeQueriesForMap(1, map1.tokens, map1.numLines, 450),
  ...makeQueriesForMap(2, flat2.tokens, 175, 450),
  ...makeQueriesForMap(3, flat2.tokens, 175, 150),
];

// ---------------------------------------------------------------------------
// Serialize fixture.bin
// ---------------------------------------------------------------------------
const mapsBytes = [map0.jsonBytes, map1.jsonBytes, map2Bytes];
const totalSize =
  4 + // "SMAP"
  4 + // map_count
  mapsBytes.reduce((acc, b) => acc + 4 + b.length, 0) +
  4 + // query_count
  queries.length * 12;

const buf = Buffer.allocUnsafe(totalSize);
let off = 0;
buf.write("SMAP", off, "ascii");
off += 4;
buf.writeUInt32LE(mapsBytes.length, off);
off += 4;
for (const mb of mapsBytes) {
  buf.writeUInt32LE(mb.length, off);
  off += 4;
  mb.copy(buf, off);
  off += mb.length;
}
buf.writeUInt32LE(queries.length, off);
off += 4;
for (const q of queries) {
  buf.writeUInt32LE(q.target, off);
  buf.writeUInt32LE(q.line, off + 4);
  buf.writeUInt32LE(q.col, off + 8);
  off += 12;
}
if (off !== totalSize) {
  throw new Error(`size mismatch: ${off} != ${totalSize}`);
}

writeFileSync(OUT_PATH, buf);
const sha256 = createHash("sha256").update(buf).digest("hex");

// ---------------------------------------------------------------------------
// Independent FNV-1a oracle checksum (exact contract shared by Blood & Rust)
// ---------------------------------------------------------------------------
function foldTokenResult(h, tok, sources, names) {
  if (!tok) {
    return mix(h, 0);
  }
  h = mix(h, 1);
  h = mix(h, tok.dst_line);
  h = mix(h, tok.dst_col);
  h = mix(h, tok.src_line);
  h = mix(h, tok.src_col);
  if (tok.src_id !== NO_ID && tok.src_id < sources.length && sources[tok.src_id] !== null) {
    const s = sources[tok.src_id];
    h = mix(h, Buffer.byteLength(s, "utf8"));
    h = foldStr(h, s);
  } else {
    h = mix(h, 0xffffffff);
  }
  if (tok.name_id !== NO_ID && tok.name_id < names.length) {
    const nm = names[tok.name_id];
    h = mix(h, Buffer.byteLength(nm, "utf8"));
    h = foldStr(h, nm);
  } else {
    h = mix(h, 0xfffffffe);
  }
  return h;
}

let h = FNV_OFFSET;

// Fold Map 0 (Regular)
h = mix(h, 1);
h = mix(h, map0.tokens.length);
h = mix(h, map0.sources.length);
h = mix(h, map0.names.length);
h = mix(h, 1);
h = foldStr(h, map0.file);
h = mix(h, 1);
h = foldStr(h, map0.debugIdCanonical);

// Fold Map 1 (Regular)
h = mix(h, 1);
h = mix(h, map1.tokens.length);
h = mix(h, map1.sources.length);
h = mix(h, map1.names.length);
h = mix(h, 1);
h = foldStr(h, map1.file);
h = mix(h, 1);
h = foldStr(h, map1.debugIdCanonical);

// Fold Map 2 (Index + flattened counts)
h = mix(h, 2);
h = mix(h, indexSections.length);
h = mix(h, 1);
h = foldStr(h, "dist/monorepo.bundle.js");
h = mix(h, 1);
h = foldStr(h, map2DebugId);
h = mix(h, flat2.tokens.length);
h = mix(h, flat2.sources.length);
h = mix(h, flat2.names.length);

// Fold all 1,500 lookup_token queries
let hitCount = 0;
let missCount = 0;
for (const q of queries) {
  if (q.target === 0) {
    const tok = lookupToken(map0.tokens, q.line, q.col);
    if (tok) hitCount++; else missCount++;
    h = foldTokenResult(h, tok, map0.sources, map0.names);
  } else if (q.target === 1) {
    const tok = lookupToken(map1.tokens, q.line, q.col);
    if (tok) hitCount++; else missCount++;
    h = foldTokenResult(h, tok, map1.sources, map1.names);
  } else if (q.target === 2) {
    const tok = lookupToken(flat2.tokens, q.line, q.col);
    if (tok) hitCount++; else missCount++;
    h = foldTokenResult(h, tok, flat2.sources, flat2.names);
  } else if (q.target === 3) {
    const res = lookupIndexToken(indexSections, q.line, q.col);
    if (res) {
      hitCount++;
      h = foldTokenResult(h, res.tok, res.map.sources, res.map.names);
    } else {
      missCount++;
      h = foldTokenResult(h, null, [], []);
    }
  }
}
h = mix(h, queries.length);

const totalTokens = map0.tokens.length + map1.tokens.length + flat2.tokens.length;
console.log(`fixture.bin: ${buf.length} bytes (${(buf.length / 1024).toFixed(2)} KiB)`);
console.log(`SHA-256:     ${sha256}`);
console.log(
  `Map 0:       ${map0.jsonBytes.length} B, ${map0.tokens.length} tokens, ${map0.sources.length} sources, ${map0.names.length} names (anti-XSSI + sourceRoot)`
);
console.log(
  `Map 1:       ${map1.jsonBytes.length} B, ${map1.tokens.length} tokens, ${map1.sources.length} sources, ${map1.names.length} names (sourcesContent + legacy debug_id)`
);
console.log(
  `Map 2:       ${map2Bytes.length} B, 4 sections -> flattened ${flat2.tokens.length} tokens, ${flat2.sources.length} sources, ${flat2.names.length} names`
);
console.log(`Total VLQ:   ${totalTokens} tokens`);
console.log(`Queries:     ${queries.length} (hits=${hitCount}, misses=${missCount})`);
console.log(`Oracle FNV:  0x${h.toString(16).padStart(16, "0")} (${h.toString(10)})`);

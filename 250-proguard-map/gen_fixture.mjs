#!/usr/bin/env node
// Deterministic generator + independent reference oracle for `_bench/250-proguard-map/fixture.bin`.
// Zero randomness (`Math.random()` forbidden), zero timestamps.
// Produces a compact "PGM1" binary bundle (~295 KiB) containing:
//   1. A realistic, dense Android/R8 mapping.txt (~255 KiB, 120 classes, ~3,500 members
//      covering fields, normal methods, overloaded multi-range methods, 2- and 3-level R8
//      inlining chains across foreign classes, Kotlin Kt / ComposableSingletons, synthetic
//      lambdas with `R8$$SyntheticClass`, `# compiler: R8` headers, and R8 JSON comments).
//   2. 1,500 obfuscated stack frames (direct hits, overloaded range hits, 2-3 level inlined
//      hits, synthetic/no-line hits, out-of-range misses, and ~15% unmapped framework frames).

import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(HERE, "fixture.bin");

// Deterministic Mulberry32 PRNG
function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0);
  };
}

const rng = mulberry32(0x250a7e19);
function pick(arr) {
  return arr[rng() % arr.length];
}
function randInt(lo, hi) {
  return lo + (rng() % (hi - lo + 1));
}

const PACKAGES = [
  "com.example.app",
  "com.example.net",
  "com.example.ui",
  "com.example.data",
  "com.example.core",
  "com.example.media",
  "com.example.sync",
  "org.sample.kit",
];

const OBF_PKGS = [
  "a.a", "a.b", "a.c", "b.a", "b.b", "c.a", "d.a", "e.a",
];

const CLASS_STEMS = [
  "SessionManager", "HttpTransport", "FeedAdapter", "CacheRepository",
  "AudioDecoder", "SyncScheduler", "AuthController", "OrderProcessor",
  "ProfileScreen", "TelemetryBatch", "ImagePipeline", "StorageEngine",
  "MetricsRouter", "EventDispatcher", "SearchIndexer", "StreamParser",
  "ConfigLoader", "TokenValidator", "RetryExecutor", "LayoutEngine",
];

const FIELD_TYPES = [
  "int", "long", "boolean", "java.lang.String", "java.util.List",
  "java.util.Map", "com.example.core.Config", "android.os.Handler",
];

const FIELD_NAMES = [
  "mState", "mLock", "mClient", "mCache", "mHandler", "mTag",
  "mRetryCount", "mDispatcher", "mConfig", "mBuffer",
];

const RET_TYPES = [
  "void", "int", "long", "boolean", "java.lang.String",
  "java.lang.Object", "com.example.data.Record", "byte[]",
];

const ARG_LISTS = [
  "",
  "int",
  "java.lang.String",
  "int,int",
  "java.lang.String,int",
  "android.os.Bundle",
  "android.view.View",
  "java.lang.Object,java.lang.Object",
  "long,boolean,java.lang.String",
];

const METHOD_NAMES = [
  "onCreate", "onResume", "onClick", "dispatch", "execute", "compute",
  "validate", "transform", "serialize", "deserialize", "fetchRemote",
  "updateState", "renderFrame", "flushQueue", "resolveKey", "handleError",
  "bindView", "recycle", "schedule", "notifyListeners", "applyPatch",
  "encodePayload", "decodeHeader", "checkBounds", "mergeDelta",
];

const OBF_METHODS = ["a", "b", "c", "d", "e", "f", "g", "h"];

const FOREIGN_INLINES = [
  { cls: "com.example.core.PreconditionsKt", meth: "checkNotNull", args: "java.lang.Object" },
  { cls: "com.example.core.StringsKt", meth: "trimIndent", args: "java.lang.String" },
  { cls: "com.example.data.CodecHelper", meth: "readVarint", args: "byte[],int" },
  { cls: "com.example.net.HeaderUtil", meth: "parseCacheControl", args: "java.lang.String" },
  { cls: "com.example.ui.ComposableSingletons$FeedScreenKt", meth: "lambda_1$lambda$2", args: "" },
  { cls: "com.example.app.TraceSpan$Scope", meth: "recordEvent", args: "java.lang.String,long" },
  { cls: "org.sample.kit.MathUtils", meth: "clampRange", args: "int,int,int" },
  { cls: "com.example.sync.ClockKt", meth: "monotonicMillis", args: "" },
];

const UNMAPPED_FRAMES = [
  ["android.view.View", "performClick", 7125],
  ["android.view.View", "performClickInternal", 7102],
  ["android.os.Handler", "handleCallback", 883],
  ["android.os.Handler", "dispatchMessage", 100],
  ["android.os.Looper", "loop", 214],
  ["android.app.ActivityThread", "main", 7356],
  ["java.lang.reflect.Method", "invoke", 0],
  ["java.lang.Thread", "run", 923],
  ["androidx.recyclerview.widget.RecyclerView", "onLayout", 4512],
  ["com.android.internal.os.ZygoteInit", "main", 930],
  ["kotlinx.coroutines.DispatchedTask", "run", 106],
  ["okhttp3.internal.connection.RealCall$AsyncCall", "run", 519],
];

// Build 120 realistic classes + ~3,500 members
const lines = [
  "# compiler: R8",
  "# compiler_version: 8.5.12",
  "# min_api: 24",
  "# common_typos_disable",
  '# {"id":"com.android.tools.r8.mapping","version":"2.2"}',
  "# pg_map_id: 250a1b2c",
  "# pg_map_hash: SHA-256 250a1b2c3d4e5f60718293a4b5c6d7e8f90123456789abcdef0123456789abcd",
];

const NUM_CLASSES = 120;
const classMeta = [];

// Pre-build class names so foreign inlines can also reference later classes in this mapping
for (let c = 0; c < NUM_CLASSES; c++) {
  const pkgIdx = c % PACKAGES.length;
  const stem = CLASS_STEMS[c % CLASS_STEMS.length];
  const group = Math.floor(c / CLASS_STEMS.length);
  const kind = c % 10;
  let orig;
  let obf;
  let sourceFile = null;
  let isSynth = false;

  if (kind === 1 || kind === 6) {
    // Kotlin top-level class
    orig = `${PACKAGES[pkgIdx]}.${stem}${group}Kt`;
    obf = `${OBF_PKGS[pkgIdx]}.k${c}`;
    if (c % 3 !== 0) sourceFile = `${stem}${group}.kt`;
  } else if (kind === 3) {
    // Inner class
    orig = `${PACKAGES[pkgIdx]}.${stem}${group}$Worker`;
    obf = `${OBF_PKGS[pkgIdx]}.w${c}$a`;
    if (c % 2 === 0) sourceFile = `${stem}${group}.kt`;
  } else if (kind === 7) {
    // Compose wrapper
    orig = `${PACKAGES[pkgIdx]}.ComposableSingletons$${stem}${group}Kt`;
    obf = `${OBF_PKGS[pkgIdx]}.c${c}`;
  } else if (kind === 9) {
    // R8 synthetic lambda
    orig = `${PACKAGES[pkgIdx]}.${stem}${group}$$ExternalSyntheticLambda${group}`;
    obf = `${OBF_PKGS[pkgIdx]}.s${c}`;
    sourceFile = "R8$$SyntheticClass";
    isSynth = true;
  } else {
    // Standard Java/Kotlin class
    orig = `${PACKAGES[pkgIdx]}.${stem}${group}`;
    obf = `${OBF_PKGS[pkgIdx]}.c${c}`;
    if (c % 4 === 0) sourceFile = `${stem}${group}.kt`;
    else if (c % 4 === 1) sourceFile = `${stem}${group}Impl.java`;
  }

  classMeta.push({ orig, obf, sourceFile, isSynth, queriesDirect: [], queriesInline: [], queriesOther: [], queriesMiss: [] });
}

for (let c = 0; c < NUM_CLASSES; c++) {
  const cm = classMeta[c];
  lines.push(`${cm.orig} -> ${cm.obf}:`);
  if (cm.sourceFile !== null) {
    lines.push(`# {"id":"sourceFile","fileName":"${cm.sourceFile}"}`);
  }
  if (cm.isSynth) {
    lines.push('# {"id":"com.android.tools.r8.synthesized"}');
  }

  // 6 fields per class (720 fields total)
  for (let f = 0; f < 6; f++) {
    const fty = FIELD_TYPES[(c + f) % FIELD_TYPES.length];
    const fname = `${FIELD_NAMES[(c * 3 + f) % FIELD_NAMES.length]}${f}`;
    lines.push(`    ${fty} ${fname} -> f${f}`);
  }

  // Constructor (<init>)
  const initLen = randInt(2, 5);
  const initOrig = randInt(12, 30);
  lines.push(`    1:${initLen}:void <init>(${pick(ARG_LISTS)}):${initOrig}:${initOrig + initLen - 1} -> <init>`);
  cm.queriesDirect.push([cm.obf, "<init>", randInt(1, initLen)]);

  // 6 obfuscated method buckets per class (~3,480 methods + 720 fields = 4,200 members; ~255 KiB mapping.txt)
  for (let b = 0; b < 6; b++) {
    const obfM = OBF_METHODS[b];
    let curLine = 1;

    // 1) Two direct line-mapped overloads in this bucket
    for (let k = 0; k < 2; k++) {
      const span = randInt(3, 8);
      const sl = curLine;
      const el = sl + span - 1;
      const os = randInt(40, 400);
      const mname = METHOD_NAMES[(c * 7 + b * 3 + k) % METHOD_NAMES.length];
      const ret = pick(RET_TYPES);
      const args = pick(ARG_LISTS);
      if (k === 1 && (c + b) % 3 === 0) {
        // Collapsed single original line
        lines.push(`    ${sl}:${el}:${ret} ${mname}(${args}):${os}:${os} -> ${obfM}`);
      } else {
        lines.push(`    ${sl}:${el}:${ret} ${mname}(${args}):${os}:${os + span - 1} -> ${obfM}`);
      }
      cm.queriesDirect.push([cm.obf, obfM, randInt(sl, el)]);
      curLine = el + 1;
    }

    // 2) An R8 inlining chain (2-level on even buckets, 3-level on odd buckets)
    const inSpan = randInt(2, 5);
    const inSl = curLine;
    const inEl = inSl + inSpan - 1;
    const depth = b % 2 === 0 ? 2 : 3;

    if (depth === 3) {
      // Innermost: either external foreign inlinee or another class in our mapping (testing forward/backward sourceFile!)
      const useLocalPeer = (c + b) % 2 === 0;
      const peer = classMeta[(c + 17) % NUM_CLASSES];
      const fi = FOREIGN_INLINES[(c + b) % FOREIGN_INLINES.length];
      const inCls = useLocalPeer ? peer.orig : fi.cls;
      const inMeth = useLocalPeer ? "helperStep" : fi.meth;
      const inArgs = useLocalPeer ? "int" : fi.args;
      const os0 = randInt(15, 180);
      lines.push(`    ${inSl}:${inEl}:void ${inCls}.${inMeth}(${inArgs}):${os0}:${os0 + inSpan - 1} -> ${obfM}`);

      // Middle frame
      const midFi = FOREIGN_INLINES[(c + b + 3) % FOREIGN_INLINES.length];
      const os1 = randInt(50, 260);
      lines.push(`    ${inSl}:${inEl}:void ${midFi.cls}.${midFi.meth}(${midFi.args}):${os1} -> ${obfM}`);

      // Outer frame (this class)
      const outerName = METHOD_NAMES[(c * 5 + b + 11) % METHOD_NAMES.length];
      const os2 = randInt(100, 500);
      lines.push(`    ${inSl}:${inEl}:void ${outerName}(${pick(ARG_LISTS)}):${os2} -> ${obfM}`);
      if (b === 3 && c % 4 === 0) {
        lines.push('      # {"id":"com.android.tools.r8.synthesized"}');
      }
    } else {
      // 2-level inline
      const fi = FOREIGN_INLINES[(c * 3 + b) % FOREIGN_INLINES.length];
      const os0 = randInt(20, 220);
      lines.push(`    ${inSl}:${inEl}:int ${fi.cls}.${fi.meth}(${fi.args}):${os0}:${os0 + inSpan - 1} -> ${obfM}`);
      const outerName = METHOD_NAMES[(c * 5 + b + 7) % METHOD_NAMES.length];
      const os1 = randInt(120, 480);
      lines.push(`    ${inSl}:${inEl}:void ${outerName}(${pick(ARG_LISTS)}):${os1} -> ${obfM}`);
    }
    cm.queriesInline.push([cm.obf, obfM, randInt(inSl, inEl)]);
    curLine = inEl + 1;

    // Out-of-range miss probe for this bucket
    if (b === 0) {
      cm.queriesMiss.push([cm.obf, obfM, curLine + 50]);
    }
  }

  // One bare no-line method on every 3rd class
  if (c % 3 === 0) {
    lines.push("    void resetState() -> z");
    cm.queriesOther.push([cm.obf, "z", randInt(1, 50)]);
  } else {
    // Minified-only range (no `:orig` -> uses minified lines as original)
    lines.push("    10:15:void flushBuffer() -> z");
    cm.queriesOther.push([cm.obf, "z", randInt(10, 15)]);
  }
}

const mapText = lines.join("\n") + "\n";
const mapBytes = Buffer.from(mapText, "utf8");

// Build 1,500 obfuscated stack frames
const FRAME_COUNT = 1500;
const directPool = classMeta.flatMap((c) => c.queriesDirect);
const inlinePool = classMeta.flatMap((c) => c.queriesInline);
const otherPool = classMeta.flatMap((c) => c.queriesOther);
const missPool = classMeta.flatMap((c) => c.queriesMiss);

const frames = [];
for (let i = 0; i < FRAME_COUNT; i++) {
  const r = i % 20;
  if (r < 7) {
    // 35%: direct line-range hits
    frames.push(pick(directPool));
  } else if (r < 14) {
    // 35%: 2- and 3-level R8 inlined hits
    frames.push(pick(inlinePool));
  } else if (r < 16) {
    // 10%: bare no-line / minified-only / synthetic hits
    frames.push(pick(otherPool));
  } else if (r < 17) {
    // 5%: valid class + method, line outside mapped range
    frames.push(pick(missPool));
  } else {
    // 15%: unmapped framework / stdlib frames
    frames.push(pick(UNMAPPED_FRAMES));
  }
}

// Encode binary bundle "PGM1"
const chunks = [];
const hdr = Buffer.alloc(12);
hdr.write("PGM1", 0, 4, "ascii");
hdr.writeUInt32LE(mapBytes.length, 4);
hdr.writeUInt32LE(frames.length, 8);
chunks.push(hdr, mapBytes);

for (const [cls, meth, line] of frames) {
  const cb = Buffer.from(cls, "utf8");
  const mb = Buffer.from(meth, "utf8");
  const rec = Buffer.alloc(2 + cb.length + 2 + mb.length + 4);
  let p = 0;
  rec.writeUInt16LE(cb.length, p); p += 2;
  cb.copy(rec, p); p += cb.length;
  rec.writeUInt16LE(mb.length, p); p += 2;
  mb.copy(rec, p); p += mb.length;
  rec.writeUInt32LE(line >>> 0, p);
  chunks.push(rec);
}

const bundle = Buffer.concat(chunks);
writeFileSync(OUT_PATH, bundle);

// ===========================================================================
// Independent Reference Oracle (exact `proguard 5.10.5` semantics)
// ===========================================================================
const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const REJECTED = 0xdeadbeefdeadbeefn;
const MASK64 = 0xffffffffffffffffn;

function mix(h, v) {
  return ((h ^ BigInt(v)) * FNV_PRIME) & MASK64;
}
function foldBytes(h, str) {
  const b = Buffer.from(str, "utf8");
  for (let i = 0; i < b.length; i++) {
    h = ((h ^ BigInt(b[i])) * FNV_PRIME) & MASK64;
  }
  return h;
}

function extractClassName(fullPath) {
  const parts = fullPath.split(".");
  const last = parts[parts.length - 1];
  return last.split("$")[0];
}

function synthesizeSourceFile(className, refFile) {
  const parts = className.split(".");
  const last = parts[parts.length - 1];
  const segs = last.split("$");
  const base = segs[0];
  for (const seg of segs) {
    if (seg.length > 2 && seg.endsWith("Kt")) {
      return `${seg.slice(0, -2)}.kt`;
    }
  }
  if (refFile !== null && refFile !== undefined) {
    const dot = refFile.lastIndexOf(".");
    if (dot >= 0) {
      return `${base}${refFile.slice(dot)}`;
    }
  }
  return `${base}.java`;
}

function runOracle(buf) {
  if (buf.length < 12 || buf.subarray(0, 4).toString("ascii") !== "PGM1") {
    return { checksum: REJECTED };
  }
  const mLen = buf.readUInt32LE(4);
  const fCnt = buf.readUInt32LE(8);
  const text = buf.subarray(12, 12 + mLen).toString("utf8");

  // Parse records mirroring mapping.rs
  const rawLines = text.split(/\r?\n/);
  let headers = 0n, r8Headers = 0n, classes = 0n, fields = 0n, methods = 0n, lineMapped = 0n, errors = 0n;
  const records = [];

  for (const line of rawLines) {
    if (line.length === 0) continue;
    const trimmedStart = line.trimStart();
    if (trimmedStart.startsWith("#")) {
      const rest = trimmedStart.slice(1).trimStart();
      if (rest.startsWith("{")) {
        const obj = JSON.parse(rest);
        r8Headers++;
        records.push({ kind: "r8", obj });
      } else {
        headers++;
        records.push({ kind: "header" });
      }
    } else if (line[0] === " " || line[0] === "\t") {
      const s = trimmedStart;
      const m = /^(?:(\d+):(\d+):)?(\S+) ([^ (]+)(?:\(([^)]*)\)(?::(\d+)(?::(\d+))?)?)? -> (.+)$/.exec(s);
      if (!m) {
        errors++;
        continue;
      }
      if (m[5] !== undefined) {
        methods++;
        const sl = m[1] !== undefined ? Number(m[1]) : null;
        const el = m[2] !== undefined ? Number(m[2]) : null;
        const os = m[6] !== undefined ? Number(m[6]) : null;
        const oe = m[7] !== undefined ? Number(m[7]) : null;
        const hasLm = (sl !== null && el !== null) || os !== null;
        if (hasLm) lineMapped++;
        const fullOrig = m[4];
        const dot = fullOrig.lastIndexOf(".");
        const origClass = dot >= 0 ? fullOrig.slice(0, dot) : null;
        const origName = dot >= 0 ? fullOrig.slice(dot + 1) : fullOrig;
        records.push({
          kind: "method",
          origName,
          obfName: m[8],
          origClass,
          args: m[5],
          lm: hasLm ? { sl, el, os, oe } : null,
        });
      } else {
        fields++;
        records.push({ kind: "field" });
      }
    } else {
      const m = /^(\S+) -> ([^:]+):$/.exec(line);
      if (!m) {
        errors++;
        continue;
      }
      classes++;
      records.push({ kind: "class", orig: m[1], obf: m[2] });
    }
  }

  let h = FNV_OFFSET;
  h = mix(h, headers);
  h = mix(h, r8Headers);
  h = mix(h, classes);
  h = mix(h, fields);
  h = mix(h, methods);
  h = mix(h, lineMapped);
  h = mix(h, errors);

  // Build mapper mirroring builder.rs + mapper.rs
  const classNames = new Map(); // obf -> orig
  const classInfos = new Map(); // orig -> { sourceFile, isSynth }
  const methodInfos = new Map(); // key -> { isSynth, isOutline }
  const membersMap = new Map(); // `${obfCls}\0${obfMeth}` -> Member[]

  let curCls = null;
  let curInfo = { sourceFile: null, isSynth: false };

  let ri = 0;
  while (ri < records.length) {
    const rec = records[ri++];
    if (rec.kind === "class") {
      if (curCls) {
        classNames.set(curCls.obf, curCls.orig);
        classInfos.set(curCls.orig, curInfo);
      }
      curCls = { obf: rec.obf, orig: rec.orig };
      curInfo = { sourceFile: null, isSynth: false };
      while (ri < records.length && records[ri].kind === "r8") {
        const o = records[ri++].obj;
        if (o.id === "sourceFile") curInfo.sourceFile = o.fileName;
        else if (o.id === "com.android.tools.r8.synthesized") curInfo.isSynth = true;
      }
    } else if (rec.kind === "method") {
      let sl = rec.lm ? rec.lm.sl : null;
      let el = rec.lm ? rec.lm.el : null;
      let os = rec.lm ? (rec.lm.os !== null ? rec.lm.os : sl) : null;
      let oe = rec.lm ? (rec.lm.os !== null ? rec.lm.oe : el) : null;
      if (sl !== null && el !== null && sl > el) [sl, el] = [el, sl];
      if (os !== null && oe !== null && os > oe) [os, oe] = [oe, os];
      const recvName = rec.origClass !== null ? rec.origClass : curCls.orig;
      const mKey = `${recvName}\0${rec.origName}\0${rec.args}`;
      if (!methodInfos.has(mKey)) methodInfos.set(mKey, { isSynth: false, isOutline: false });
      const mi = methodInfos.get(mKey);
      while (ri < records.length && records[ri].kind === "r8") {
        const o = records[ri++].obj;
        if (o.id === "com.android.tools.r8.synthesized") mi.isSynth = true;
        else if (o.id === "com.android.tools.r8.outline") mi.isOutline = true;
      }
      const mk = `${curCls.obf}\0${rec.obfName}`;
      if (!membersMap.has(mk)) membersMap.set(mk, []);
      membersMap.get(mk).push({
        recvName,
        otherClass: rec.origClass,
        orig: rec.origName,
        args: rec.args,
        sl,
        el,
        os,
        oe,
      });
    }
  }
  if (curCls) {
    classNames.set(curCls.obf, curCls.orig);
    classInfos.set(curCls.orig, curInfo);
  }

  // Resolve member mappings (mapper.rs)
  const resolved = new Map();
  for (const [mk, list] of membersMap.entries()) {
    const obfCls = mk.split("\0")[0];
    const outerOrig = classNames.get(obfCls);
    const outerSf = outerOrig && classInfos.has(outerOrig) ? classInfos.get(outerOrig).sourceFile : null;
    const out = list.map((m) => {
      const rInfo = classInfos.get(m.recvName);
      const mInfo = methodInfos.get(`${m.recvName}\0${m.orig}\0${m.args}`);
      return {
        sl: m.sl,
        el: m.el,
        origClass: m.otherClass,
        origFile: rInfo ? rInfo.sourceFile : null,
        orig: m.orig,
        os: m.os,
        oe: m.oe,
        isSynth: Boolean((mInfo && mInfo.isSynth) || (rInfo && rInfo.isSynth)),
        outerSf,
      };
    });
    resolved.set(mk, out);
  }

  // Query all frames
  let pos = 12 + mLen;
  let totalExpanded = 0n;
  for (let i = 0; i < fCnt; i++) {
    const clen = buf.readUInt16LE(pos); pos += 2;
    const cls = buf.subarray(pos, pos + clen).toString("utf8"); pos += clen;
    const mlen = buf.readUInt16LE(pos); pos += 2;
    const meth = buf.subarray(pos, pos + mlen).toString("utf8"); pos += mlen;
    const line = buf.readUInt32LE(pos); pos += 4;

    let expanded = 0n;
    const origClass = classNames.get(cls);
    const ms = origClass !== undefined ? resolved.get(`${cls}\0${meth}`) : undefined;
    if (ms) {
      const hasLineInfo = ms.some((m) => (m.el ?? 0) > 0);
      for (const m of ms) {
        if (hasLineInfo && line > 0 && (m.el ?? 0) === 0) continue;
        let outCls, outFile, outLine;
        if ((m.el ?? 0) === 0) {
          outLine = m.os === null ? line : (m.os > 0 ? m.os : null);
          outCls = m.origClass ?? origClass;
          outFile = synthesizeSourceFile(outCls, m.outerSf);
        } else {
          if (line < (m.sl ?? 0) || line > (m.el ?? 0)) continue;
          outLine = (m.oe === null || m.oe === m.os)
            ? (m.os ?? 0)
            : (m.os ?? 0) + line - (m.sl ?? 0);
          outCls = m.origClass ?? origClass;
          if (m.origFile !== null) {
            outFile = m.origFile === "R8$$SyntheticClass" ? extractClassName(outCls) : m.origFile;
          } else {
            outFile = synthesizeSourceFile(outCls, m.outerSf);
          }
        }
        expanded++;
        h = mix(h, Buffer.byteLength(outCls, "utf8"));
        h = foldBytes(h, outCls);
        h = mix(h, Buffer.byteLength(m.orig, "utf8"));
        h = foldBytes(h, m.orig);
        if (outLine !== null) {
          h = mix(h, 1);
          h = mix(h, outLine);
        } else {
          h = mix(h, 0);
        }
        if (outFile !== null) {
          h = mix(h, 1);
          h = mix(h, Buffer.byteLength(outFile, "utf8"));
          h = foldBytes(h, outFile);
        } else {
          h = mix(h, 0);
        }
        // parameters = None
        h = mix(h, 0);
        h = mix(h, m.isSynth ? 1 : 0);
      }
    }
    h = mix(h, expanded);
    totalExpanded += expanded;
  }

  h = mix(h, fCnt);
  h = mix(h, totalExpanded);
  if (h === REJECTED) h = h ^ 1n;

  return {
    checksum: h,
    headers,
    r8Headers,
    classes,
    fields,
    methods,
    lineMapped,
    errors,
    totalExpanded,
  };
}

const sha256 = createHash("sha256").update(bundle).digest("hex");
const res = runOracle(bundle);

console.log(`fixture.bin: ${bundle.length} bytes (${(bundle.length / 1024).toFixed(2)} KiB)`);
console.log(`mapping.txt: ${mapBytes.length} bytes (${(mapBytes.length / 1024).toFixed(2)} KiB)`);
console.log(`records: headers=${res.headers} r8=${res.r8Headers} classes=${res.classes} fields=${res.fields} methods=${res.methods} line_mapped=${res.lineMapped} errors=${res.errors}`);
console.log(`frames: input=${frames.length} expanded=${res.totalExpanded}`);
console.log(`sha256: ${sha256}`);
console.log(`oracle_hex: 0x${res.checksum.toString(16).padStart(16, "0")}`);
console.log(`oracle_dec: ${res.checksum.toString(10)}`);

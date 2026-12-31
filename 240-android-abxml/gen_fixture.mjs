#!/usr/bin/env node
// Deterministic fixture generator + independent wire-format FNV-1a 64-bit oracle
// for Project #240 (`android_abxml` — Android Binary XML `AXML` + `resources.arsc`).
//
// Wire layout of `fixture.bin`:
//   [0..4]               magic "ABXM"
//   [4..8]               arsc_len (u32 LE)
//   [8..8+arsc_len]      canonical AOSP `resources.arsc` (package 0x7f "com.example.demoapp")
//   [+0..+4]             xml_count (u32 LE)
//   for each xml doc:
//     [+0..+4]           xml_len (u32 LE)
//     [+4..+4+xml_len]   canonical AOSP AXML document (`AndroidManifest.xml` / `res/layout/*.xml`)
//
// Usage: node gen_fixture.mjs [out_path]

import fs from "node:fs";
import crypto from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const outPath = process.argv[2] || path.join(__dirname, "fixture.bin");

// ---------------------------------------------------------------------------
// Constants (AOSP ResourceTypes.h)
// ---------------------------------------------------------------------------
const RES_STRING_POOL_TYPE = 0x0001;
const RES_TABLE_TYPE = 0x0002;
const RES_XML_TYPE = 0x0003;
const RES_XML_START_NAMESPACE_TYPE = 0x0100;
const RES_XML_END_NAMESPACE_TYPE = 0x0101;
const RES_XML_START_ELEMENT_TYPE = 0x0102;
const RES_XML_END_ELEMENT_TYPE = 0x0103;
const RES_XML_CDATA_TYPE = 0x0104;
const RES_XML_RESOURCE_MAP_TYPE = 0x0180;
const RES_TABLE_PACKAGE_TYPE = 0x0200;
const RES_TABLE_TYPE_TYPE = 0x0201;
const RES_TABLE_TYPE_SPEC_TYPE = 0x0202;

const NO_INDEX = 0xffffffff;
const NO_ENTRY = 0xffffffff;
const UTF8_FLAG = 0x0100;
const ENTRY_FLAG_COMPLEX = 0x0001;
const ENTRY_FLAG_PUBLIC = 0x0002;

const TYPE_REFERENCE = 0x01;
const TYPE_ATTRIBUTE = 0x02;
const TYPE_STRING = 0x03;
const TYPE_FLOAT = 0x04;
const TYPE_DIMENSION = 0x05;
const TYPE_FRACTION = 0x06;
const TYPE_INT_DEC = 0x10;
const TYPE_INT_HEX = 0x11;
const TYPE_INT_BOOLEAN = 0x12;
const TYPE_INT_COLOR_ARGB8 = 0x1c;
const TYPE_INT_COLOR_RGB8 = 0x1d;
const TYPE_INT_COLOR_ARGB4 = 0x1e;
const TYPE_INT_COLOR_RGB4 = 0x1f;

const UNIT_PX = 0;
const UNIT_DIP = 1;
const UNIT_SP = 2;
const UNIT_PT = 3;
const UNIT_IN = 4;
const UNIT_MM = 5;
const UNIT_FRACTION = 0;
const UNIT_FRACTION_PARENT = 1;

const ANDROID_NS = "http://schemas.android.com/apk/res/android";

// Exhaustive set of attribute names whose Dec/Hex values are remapped to symbolic enums/flags
// by Android framework manifest decoders (never assign Dec/Hex to these in the benchmark fixture).
const FRAMEWORK_ENUM_ATTRS = new Set([
  "accessibilityDataSensitive", "accessibilityEventTypes", "accessibilityFeedbackType",
  "accessibilityFlags", "accessibilityLiveRegion", "actionBarSize", "alignmentMode",
  "alphabeticModifiers", "animationOrder", "appCategory", "autoLink", "autoRevokePermissions",
  "autoSizeTextType", "backgroundTintMode", "backupAgentProcess", "breakStrategy",
  "bufferType", "buttonGravity", "buttonTintMode", "calendarViewMode", "capitalize",
  "checkMarkGravity", "checkMarkTintMode", "checkableBehavior", "choiceMode",
  "clipOrientation", "colorMode", "configChanges", "contentSensitivity", "controllerType",
  "datePickerMode", "descendantFocusability", "dialTintMode", "direction", "directionPriority",
  "displayOptions", "documentLaunchMode", "drawableTintMode", "drawingCacheQuality",
  "dreamCategory", "dropDownHeight", "dropDownWidth", "ellipsize", "fadingEdge", "fadingMode",
  "fastScrollOverlayPosition", "feature", "fillType", "focusable", "fontStyle",
  "foregroundGravity", "foregroundServiceType", "foregroundTintMode", "gestureStrokeType",
  "gravity", "gwpAsanMode", "hand_hourTintMode", "hand_minuteTintMode", "hand_secondTintMode",
  "hyphenationFrequency", "iconTintMode", "imeOptions", "importantForAccessibility",
  "importantForAutofill", "importantForContentCapture", "indeterminateBehavior",
  "indeterminateTintMode", "inputType", "installLocation", "intentMatchingFlags",
  "justificationMode", "keyEdgeFlags", "keyboardLayoutType", "keycode", "launchMode",
  "layerType", "layoutDirection", "layoutMode", "layout_childType", "layout_gravity",
  "layout_height", "layout_width", "lineBreakStyle", "lineBreakWordStyle", "lockTaskMode",
  "marqueeRepeatLimit", "mediaRouteTypes", "memtagMode", "menuCategory", "mode", "modifier",
  "modifierState", "navigationMode", "numColumns", "numeric", "numericModifiers", "opacity",
  "ordering", "orientation", "outKeycode", "outlineProvider", "overScrollMode", "paddingMode",
  "pageSizeCompat", "permissionFlags", "permissionGroupFlags", "persistableMode",
  "persistentDrawingCache", "pointerIcon", "position", "progressBackgroundTintMode",
  "progressTintMode", "protectionLevel", "quickContactWindowSize", "recreateOnConfigChanges",
  "repeatCount", "repeatMode", "reqKeyboardType", "reqNavigation", "reqTouchScreen",
  "requireContentUriPermissionFromCaller", "requiresFadingEdge", "resizeMode",
  "restrictionType", "ringtoneType", "rollbackDataPolicy", "rotationAnimation", "rowEdgeFlags",
  "scaleGravity", "scaleType", "screenDensity", "screenOrientation", "screenSize",
  "scrollCaptureHint", "scrollIndicators", "scrollbarStyle", "scrollbars",
  "searchKeyphraseRecognitionFlags", "searchMode", "secondaryProgressTintMode", "shape",
  "showAsAction", "showDividers", "slideEdge", "spinnerMode", "state", "streamType",
  "stretchMode", "strokeCap", "strokeLineCap", "strokeLineJoin", "textAlignment",
  "textDirection", "textStyle", "thumbPosition", "thumbTintMode", "tickMarkTintMode",
  "tileMode", "tileModeX", "tileModeY", "timePickerMode", "tintMode", "trackTintMode",
  "transcriptMode", "transitionOrdering", "transitionVisibilityMode", "type", "typeface",
  "uiOptions", "usesPermissionFlags", "valueType", "verticalScrollbarPosition", "viewType",
  "visibility", "voiceSearchMode", "widgetCategory", "widgetFeatures",
  "windowLayoutInDisplayCutoutMode", "windowSoftInputMode", "windowSplashScreenBehavior",
  "zAdjustment",
]);

// Deterministic PRNG (Mulberry32)
function makeRng(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0);
  };
}

class BufWriter {
  constructor() {
    this.chunks = [];
    this.length = 0;
  }
  u8(v) {
    const b = Buffer.allocUnsafe(1);
    b[0] = v & 0xff;
    this.chunks.push(b);
    this.length += 1;
  }
  u16(v) {
    const b = Buffer.allocUnsafe(2);
    b.writeUInt16LE(v & 0xffff, 0);
    this.chunks.push(b);
    this.length += 2;
  }
  u32(v) {
    const b = Buffer.allocUnsafe(4);
    b.writeUInt32LE(v >>> 0, 0);
    this.chunks.push(b);
    this.length += 4;
  }
  bytes(b) {
    this.chunks.push(b);
    this.length += b.length;
  }
  zeros(n) {
    if (n > 0) {
      this.chunks.push(Buffer.alloc(n));
      this.length += n;
    }
  }
  align4() {
    const rem = this.length & 3;
    if (rem !== 0) this.zeros(4 - rem);
  }
  toBuffer() {
    return Buffer.concat(this.chunks, this.length);
  }
}

function complexEncode(mantissa, radix, unit) {
  return (((mantissa & 0xffffff) << 8) | ((radix & 0x3) << 4) | (unit & 0xf)) >>> 0;
}

function f32Bits(v) {
  const b = Buffer.allocUnsafe(4);
  b.writeFloatLE(v, 0);
  return b.readUInt32LE(0);
}

// ---------------------------------------------------------------------------
// String Pool Encoder (UTF-8 & UTF-16LE)
// ---------------------------------------------------------------------------
class StringPoolEncoder {
  constructor(utf8 = true) {
    this.utf8 = utf8;
    this.list = [];
    this.map = new Map();
  }
  intern(s) {
    const existing = this.map.get(s);
    if (existing !== undefined) return existing;
    const idx = this.list.length;
    this.list.push(s);
    this.map.set(s, idx);
    return idx;
  }
  pushRaw(s) {
    const idx = this.list.length;
    this.list.push(s);
    if (!this.map.has(s)) this.map.set(s, idx);
    return idx;
  }
  encode() {
    const data = new BufWriter();
    const offsets = [];
    for (const s of this.list) {
      offsets.push(data.length);
      if (this.utf8) {
        const u16Len = s.length; // JS string .length is exact UTF-16 code-unit count
        const utf8Buf = Buffer.from(s, "utf8");
        const byteLen = utf8Buf.length;
        if (u16Len >= 0x80) {
          data.u8(0x80 | ((u16Len >> 8) & 0x7f));
          data.u8(u16Len & 0xff);
        } else {
          data.u8(u16Len);
        }
        if (byteLen >= 0x80) {
          data.u8(0x80 | ((byteLen >> 8) & 0x7f));
          data.u8(byteLen & 0xff);
        } else {
          data.u8(byteLen);
        }
        data.bytes(utf8Buf);
        data.u8(0);
      } else {
        const u16Len = s.length;
        if (u16Len >= 0x8000) {
          data.u16(0x8000 | ((u16Len >>> 16) & 0x7fff));
          data.u16(u16Len & 0xffff);
        } else {
          data.u16(u16Len);
        }
        const buf = Buffer.from(s, "utf16le");
        data.bytes(buf);
        data.u16(0);
      }
    }
    data.align4();
    const strDataBuf = data.toBuffer();
    const stringCount = this.list.length;
    const stringsStart = 28 + stringCount * 4;
    const totalSize = stringsStart + strDataBuf.length;

    const out = new BufWriter();
    out.u16(RES_STRING_POOL_TYPE);
    out.u16(28);
    out.u32(totalSize);
    out.u32(stringCount);
    out.u32(0); // styleCount
    out.u32(this.utf8 ? UTF8_FLAG : 0);
    out.u32(stringsStart);
    out.u32(0); // stylesStart
    for (const off of offsets) out.u32(off);
    out.bytes(strDataBuf);
    return out.toBuffer();
  }
}

// ---------------------------------------------------------------------------
// ARSC Builder (`resources.arsc`)
// ---------------------------------------------------------------------------
function encodeResTableConfig({ lang = "", country = "", density = 0, sdk = 0 } = {}) {
  const b = Buffer.alloc(64);
  b.writeUInt32LE(64, 0);
  if (lang.length === 2) {
    b[8] = lang.charCodeAt(0);
    b[9] = lang.charCodeAt(1);
  }
  if (country.length === 2) {
    b[10] = country.charCodeAt(0);
    b[11] = country.charCodeAt(1);
  }
  b.writeUInt16LE(density, 14);
  b.writeUInt16LE(sdk, 24);
  return b;
}

function buildArsc(rng) {
  const globalPool = new StringPoolEncoder(true);
  const typePool = new StringPoolEncoder(true);
  const keyPool = new StringPoolEncoder(true);

  const typeNames = ["string", "color", "dimen", "integer", "bool", "id", "style"];
  for (const tn of typeNames) typePool.pushRaw(tn);

  // Build entries for all 7 types.
  const strings = [];
  for (let i = 0; i < 120; i++) {
    let text;
    if (i === 0) text = "Demo Application";
    else if (i % 15 === 0) {
      // >127-byte string to exercise 2-byte UTF-8 length prefixes
      text = `Long resource description #${i}: `.padEnd(150, "abcdefghij0123456789 ");
    } else if (i % 7 === 0) {
      text = `Configuração de módulo #${i} — Café`;
    } else {
      text = `Label item ${i} for DemoApp screen ${i % 12}`;
    }
    strings.push({ key: `str_item_${i}`, type: TYPE_STRING, data: globalPool.intern(text), flags: i < 16 ? ENTRY_FLAG_PUBLIC : 0 });
  }
  // Secondary en-rUS locale overrides for first 32 strings
  const stringsEnUs = [];
  for (let i = 0; i < 120; i++) {
    if (i < 32) {
      stringsEnUs.push({ key: `str_item_${i}`, type: TYPE_STRING, data: globalPool.intern(`US English label ${i}`), flags: 0 });
    } else {
      stringsEnUs.push(null);
    }
  }

  const colorTypes = [TYPE_INT_COLOR_ARGB8, TYPE_INT_COLOR_RGB8, TYPE_INT_COLOR_ARGB4, TYPE_INT_COLOR_RGB4];
  const colors = [];
  for (let i = 0; i < 32; i++) {
    const ct = colorTypes[i % colorTypes.length];
    const col = ((0xff << 24) | ((0x10 + i * 7) << 16) | ((0x30 + i * 5) << 8) | (0x50 + i * 3)) >>> 0;
    colors.push({ key: `color_swatch_${i}`, type: ct, data: col, flags: ENTRY_FLAG_PUBLIC });
  }

  const dimUnits = [UNIT_DIP, UNIT_SP, UNIT_PX, UNIT_PT, UNIT_IN, UNIT_MM];
  const dimens = [];
  for (let i = 0; i < 32; i++) {
    const unit = dimUnits[i % dimUnits.length];
    const val = 2 + (i * 4);
    dimens.push({ key: `dimen_metric_${i}`, type: TYPE_DIMENSION, data: complexEncode(val, 0, unit), flags: 0 });
  }
  const dimensXxhdpi = [];
  for (let i = 0; i < 32; i++) {
    if (i < 16) {
      dimensXxhdpi.push({ key: `dimen_metric_${i}`, type: TYPE_DIMENSION, data: complexEncode(4 + i * 6, 0, UNIT_DIP), flags: 0 });
    } else {
      dimensXxhdpi.push(null);
    }
  }

  const integers = [];
  for (let i = 0; i < 24; i++) {
    if (i % 3 === 0) {
      integers.push({ key: `int_mask_${i}`, type: TYPE_INT_HEX, data: (0x00010000 + i * 0x111) >>> 0, flags: 0 });
    } else {
      const signed = (i % 2 === 0 ? 1 : -1) * (10 + i * 17);
      integers.push({ key: `int_limit_${i}`, type: TYPE_INT_DEC, data: signed >>> 0, flags: 0 });
    }
  }

  const bools = [];
  for (let i = 0; i < 16; i++) {
    bools.push({ key: `flag_enabled_${i}`, type: TYPE_INT_BOOLEAN, data: (i & 1) === 0 ? 0xffffffff : 0, flags: 0 });
  }

  const ids = [];
  for (let i = 0; i < 48; i++) {
    ids.push({ key: `view_id_${i}`, type: TYPE_INT_DEC, data: (1000 + i) >>> 0, flags: ENTRY_FLAG_PUBLIC });
  }

  const styles = [];
  for (let i = 0; i < 24; i++) {
    const items = [
      { name: 0x01010098, type: TYPE_REFERENCE, data: 0x7f020000 + (i % 32) },
      { name: 0x01010095, type: TYPE_DIMENSION, data: complexEncode(12 + (i % 10), 0, UNIT_SP) },
      { name: 0x010100d4, type: TYPE_INT_COLOR_ARGB8, data: (0xff202020 + i * 0x020304) >>> 0 },
      { name: 0x010100d5, type: TYPE_DIMENSION, data: complexEncode(8 + (i % 8) * 2, 0, UNIT_DIP) },
      { name: 0x0101014f, type: TYPE_REFERENCE, data: 0x7f010000 + (i % 120) },
    ];
    styles.push({
      key: `StyleTheme_${i}`,
      complex: true,
      parent: i === 0 ? 0 : (0x7f070000 + (i - 1)),
      flags: ENTRY_FLAG_PUBLIC,
      items,
    });
  }

  const typeDefs = [
    { id: 1, configs: [{ cfg: encodeResTableConfig(), entries: strings }, { cfg: encodeResTableConfig({ lang: "en", country: "US", density: 480, sdk: 33 }), entries: stringsEnUs }] },
    { id: 2, configs: [{ cfg: encodeResTableConfig(), entries: colors }] },
    { id: 3, configs: [{ cfg: encodeResTableConfig(), entries: dimens }, { cfg: encodeResTableConfig({ density: 480 }), entries: dimensXxhdpi }] },
    { id: 4, configs: [{ cfg: encodeResTableConfig(), entries: integers }] },
    { id: 5, configs: [{ cfg: encodeResTableConfig(), entries: bools }] },
    { id: 6, configs: [{ cfg: encodeResTableConfig(), entries: ids }] },
    { id: 7, configs: [{ cfg: encodeResTableConfig(), entries: styles }] },
  ];

  const typeChunks = new BufWriter();
  for (const td of typeDefs) {
    const entryCount = td.configs[0].entries.length;
    // RES_TABLE_TYPE_SPEC_TYPE (0x0202)
    typeChunks.u16(RES_TABLE_TYPE_SPEC_TYPE);
    typeChunks.u16(16);
    typeChunks.u32(16 + entryCount * 4);
    typeChunks.u8(td.id);
    typeChunks.u8(0);
    typeChunks.u16(td.configs.length);
    typeChunks.u32(entryCount);
    for (let i = 0; i < entryCount; i++) {
      typeChunks.u32(td.configs.length > 1 ? 0x00000104 : 0);
    }

    // RES_TABLE_TYPE_TYPE (0x0201)
    for (const c of td.configs) {
      const eBuf = new BufWriter();
      const offsets = [];
      for (const e of c.entries) {
        if (e === null) {
          offsets.push(NO_ENTRY);
          continue;
        }
        offsets.push(eBuf.length);
        const keyIdx = keyPool.intern(e.key);
        if (e.complex) {
          eBuf.u16(16);
          eBuf.u16(e.flags | ENTRY_FLAG_COMPLEX);
          eBuf.u32(keyIdx);
          eBuf.u32(e.parent);
          eBuf.u32(e.items.length);
          for (const it of e.items) {
            eBuf.u32(it.name);
            eBuf.u16(8);
            eBuf.u8(0);
            eBuf.u8(it.type);
            eBuf.u32(it.data);
          }
        } else {
          eBuf.u16(8);
          eBuf.u16(e.flags);
          eBuf.u32(keyIdx);
          eBuf.u16(8);
          eBuf.u8(0);
          eBuf.u8(e.type);
          eBuf.u32(e.data);
        }
      }
      eBuf.align4();
      const entriesData = eBuf.toBuffer();
      const headerSize = 20 + 64; // 84
      const entriesStart = headerSize + offsets.length * 4;
      const chunkSize = entriesStart + entriesData.length;

      typeChunks.u16(RES_TABLE_TYPE_TYPE);
      typeChunks.u16(headerSize);
      typeChunks.u32(chunkSize);
      typeChunks.u8(td.id);
      typeChunks.u8(0); // flags: dense 32-bit
      typeChunks.u16(0);
      typeChunks.u32(offsets.length);
      typeChunks.u32(entriesStart);
      typeChunks.bytes(c.cfg);
      for (const off of offsets) typeChunks.u32(off);
      typeChunks.bytes(entriesData);
    }
  }

  const typePoolBuf = typePool.encode();
  const keyPoolBuf = keyPool.encode();
  const typeChunksBuf = typeChunks.toBuffer();

  const pkgHeaderSize = 288;
  const typeStringsOff = pkgHeaderSize;
  const keyStringsOff = typeStringsOff + typePoolBuf.length;
  const pkgSize = keyStringsOff + keyPoolBuf.length + typeChunksBuf.length;

  const pkgBuf = new BufWriter();
  pkgBuf.u16(RES_TABLE_PACKAGE_TYPE);
  pkgBuf.u16(pkgHeaderSize);
  pkgBuf.u32(pkgSize);
  pkgBuf.u32(0x7f);
  const nameRaw = Buffer.alloc(256);
  Buffer.from("com.example.demoapp", "utf16le").copy(nameRaw);
  pkgBuf.bytes(nameRaw);
  pkgBuf.u32(typeStringsOff);
  pkgBuf.u32(typePool.list.length);
  pkgBuf.u32(keyStringsOff);
  pkgBuf.u32(keyPool.list.length);
  pkgBuf.u32(0); // typeIdOffset
  pkgBuf.bytes(typePoolBuf);
  pkgBuf.bytes(keyPoolBuf);
  pkgBuf.bytes(typeChunksBuf);

  const globalPoolBuf = globalPool.encode();
  const pkgBytes = pkgBuf.toBuffer();
  const totalSize = 12 + globalPoolBuf.length + pkgBytes.length;

  const table = new BufWriter();
  table.u16(RES_TABLE_TYPE);
  table.u16(12);
  table.u32(totalSize);
  table.u32(1); // packageCount
  table.bytes(globalPoolBuf);
  table.bytes(pkgBytes);

  return {
    bytes: table.toBuffer(),
    counts: {
      strings: strings.length,
      colors: colors.length,
      dimens: dimens.length,
      integers: integers.length,
      bools: bools.length,
      ids: ids.length,
      styles: styles.length,
    },
  };
}

// ---------------------------------------------------------------------------
// AXML Builder (`AndroidManifest.xml` & `res/layout/*.xml`)
// ---------------------------------------------------------------------------
class AxmlDocBuilder {
  constructor(utf8 = true) {
    this.pool = new StringPoolEncoder(utf8);
    this.resMap = [];
    this.nodes = new BufWriter();
    this.line = 1;
  }
  registerAttrId(name, resId) {
    const idx = this.pool.intern(name);
    while (this.resMap.length <= idx) this.resMap.push(0);
    this.resMap[idx] = resId;
  }
  startNs(prefix, uri) {
    const p = this.pool.intern(prefix);
    const u = this.pool.intern(uri);
    this.nodes.u16(RES_XML_START_NAMESPACE_TYPE);
    this.nodes.u16(16);
    this.nodes.u32(24);
    this.nodes.u32(this.line++);
    this.nodes.u32(NO_INDEX);
    this.nodes.u32(p);
    this.nodes.u32(u);
  }
  endNs(prefix, uri) {
    const p = this.pool.intern(prefix);
    const u = this.pool.intern(uri);
    this.nodes.u16(RES_XML_END_NAMESPACE_TYPE);
    this.nodes.u16(16);
    this.nodes.u32(24);
    this.nodes.u32(this.line++);
    this.nodes.u32(NO_INDEX);
    this.nodes.u32(p);
    this.nodes.u32(u);
  }
  startEl(name, attrs = []) {
    const seen = new Set();
    const nameIdx = this.pool.intern(name);
    const chunkSize = 36 + attrs.length * 20;
    this.nodes.u16(RES_XML_START_ELEMENT_TYPE);
    this.nodes.u16(16);
    this.nodes.u32(chunkSize);
    this.nodes.u32(this.line++);
    this.nodes.u32(NO_INDEX);
    this.nodes.u32(NO_INDEX); // element ns
    this.nodes.u32(nameIdx);
    this.nodes.u16(20); // attrStart
    this.nodes.u16(20); // attrSize
    this.nodes.u16(attrs.length);
    this.nodes.u16(0);
    this.nodes.u16(0);
    this.nodes.u16(0);
    for (const a of attrs) {
      const key = `${a.ns ? "android:" : ""}${a.name}`;
      if (seen.has(key)) throw new Error(`duplicate attr ${key} on <${name}>`);
      seen.add(key);
      if ((a.type === TYPE_INT_DEC || a.type === TYPE_INT_HEX) && FRAMEWORK_ENUM_ATTRS.has(a.name)) {
        throw new Error(`attr ${a.name} collides with framework enum table`);
      }
      const nsIdx = a.ns ? this.pool.intern(a.ns) : NO_INDEX;
      const aNameIdx = this.pool.intern(a.name);
      let rawVal = NO_INDEX;
      let data = a.data >>> 0;
      if (a.type === TYPE_STRING) {
        const sIdx = this.pool.intern(a.str);
        rawVal = sIdx;
        data = sIdx;
      }
      this.nodes.u32(nsIdx);
      this.nodes.u32(aNameIdx);
      this.nodes.u32(rawVal);
      this.nodes.u16(8);
      this.nodes.u8(0);
      this.nodes.u8(a.type);
      this.nodes.u32(data);
    }
  }
  endEl(name) {
    const nameIdx = this.pool.intern(name);
    this.nodes.u16(RES_XML_END_ELEMENT_TYPE);
    this.nodes.u16(16);
    this.nodes.u32(24);
    this.nodes.u32(this.line++);
    this.nodes.u32(NO_INDEX);
    this.nodes.u32(NO_INDEX);
    this.nodes.u32(nameIdx);
  }
  finish() {
    const poolBuf = this.pool.encode();
    let rmBuf = Buffer.alloc(0);
    if (this.resMap.length > 0) {
      const rm = new BufWriter();
      rm.u16(RES_XML_RESOURCE_MAP_TYPE);
      rm.u16(8);
      rm.u32(8 + this.resMap.length * 4);
      for (const id of this.resMap) rm.u32(id);
      rmBuf = rm.toBuffer();
    }
    const nodesBuf = this.nodes.toBuffer();
    const total = 8 + poolBuf.length + rmBuf.length + nodesBuf.length;
    const doc = new BufWriter();
    doc.u16(RES_XML_TYPE);
    doc.u16(8);
    doc.u32(total);
    doc.bytes(poolBuf);
    doc.bytes(rmBuf);
    doc.bytes(nodesBuf);
    return doc.toBuffer();
  }
}

function buildManifestDoc() {
  const b = new AxmlDocBuilder(true);
  b.registerAttrId("label", 0x01010001);
  b.registerAttrId("icon", 0x01010002);
  b.registerAttrId("name", 0x01010003);
  b.registerAttrId("minSdkVersion", 0x0101020c);
  b.registerAttrId("versionCode", 0x0101021b);
  b.registerAttrId("versionName", 0x0101021c);
  b.registerAttrId("targetSdkVersion", 0x01010270);

  b.startNs("android", ANDROID_NS);
  b.startEl("manifest", [
    { ns: ANDROID_NS, name: "versionCode", type: TYPE_INT_DEC, data: 20261231 },
    { ns: ANDROID_NS, name: "versionName", type: TYPE_STRING, str: "4.12.0-release" },
    { ns: null, name: "package", type: TYPE_STRING, str: "com.example.demoapp" },
    { ns: null, name: "compileSdkVersion", type: TYPE_INT_DEC, data: 35 },
  ]);

  b.startEl("uses-sdk", [
    { ns: ANDROID_NS, name: "minSdkVersion", type: TYPE_INT_DEC, data: 24 },
    { ns: ANDROID_NS, name: "targetSdkVersion", type: TYPE_INT_DEC, data: 35 },
  ]);
  b.endEl("uses-sdk");

  const perms = [
    "INTERNET", "ACCESS_NETWORK_STATE", "ACCESS_WIFI_STATE", "WAKE_LOCK",
    "VIBRATE", "CAMERA", "POST_NOTIFICATIONS", "RECEIVE_BOOT_COMPLETED",
    "FOREGROUND_SERVICE", "ACCESS_FINE_LOCATION", "ACCESS_COARSE_LOCATION",
    "BLUETOOTH_CONNECT", "BLUETOOTH_SCAN", "READ_MEDIA_IMAGES",
    "READ_MEDIA_VIDEO", "SCHEDULE_EXACT_ALARM", "NFC", "USE_BIOMETRIC",
    "RECORD_AUDIO", "MODIFY_AUDIO_SETTINGS", "CHANGE_NETWORK_STATE",
    "REQUEST_INSTALL_PACKAGES", "HIGH_SAMPLING_RATE_SENSORS", "QUERY_ALL_PACKAGES",
  ];
  for (let i = 0; i < perms.length; i++) {
    b.startEl("uses-permission", [
      { ns: ANDROID_NS, name: "name", type: TYPE_STRING, str: `android.permission.${perms[i]}` },
      { ns: ANDROID_NS, name: "maxSdkVersion", type: TYPE_INT_DEC, data: 35 },
    ]);
    b.endEl("uses-permission");
  }

  for (let i = 0; i < 6; i++) {
    b.startEl("uses-feature", [
      { ns: ANDROID_NS, name: "name", type: TYPE_STRING, str: `android.hardware.feature_${i}` },
      { ns: ANDROID_NS, name: "required", type: TYPE_INT_BOOLEAN, data: i % 2 === 0 ? 0xffffffff : 0 },
    ]);
    b.endEl("uses-feature");
  }

  b.startEl("application", [
    { ns: ANDROID_NS, name: "label", type: TYPE_REFERENCE, data: 0x7f010000 },
    { ns: ANDROID_NS, name: "icon", type: TYPE_REFERENCE, data: 0x7f020000 },
    { ns: ANDROID_NS, name: "theme", type: TYPE_REFERENCE, data: 0x7f070000 },
    { ns: ANDROID_NS, name: "allowBackup", type: TYPE_INT_BOOLEAN, data: 0xffffffff },
    { ns: ANDROID_NS, name: "supportsRtl", type: TYPE_INT_BOOLEAN, data: 0xffffffff },
    { ns: ANDROID_NS, name: "usesCleartextTraffic", type: TYPE_INT_BOOLEAN, data: 0 },
    { ns: ANDROID_NS, name: "hardwareAccelerated", type: TYPE_INT_BOOLEAN, data: 0xffffffff },
  ]);

  for (let i = 0; i < 20; i++) {
    b.startEl("activity", [
      { ns: ANDROID_NS, name: "name", type: TYPE_STRING, str: `.ui.Screen${i}Activity` },
      { ns: ANDROID_NS, name: "label", type: TYPE_REFERENCE, data: 0x7f010000 + (i % 120) },
      { ns: ANDROID_NS, name: "theme", type: TYPE_REFERENCE, data: 0x7f070000 + (i % 24) },
      { ns: ANDROID_NS, name: "exported", type: TYPE_INT_BOOLEAN, data: i === 0 ? 0xffffffff : 0 },
      { ns: ANDROID_NS, name: "taskFlags", type: TYPE_INT_HEX, data: (0x10000000 + i * 0x10) >>> 0 },
    ]);
    b.startEl("intent-filter", [
      { ns: ANDROID_NS, name: "priority", type: TYPE_INT_DEC, data: 100 - i },
    ]);
    b.startEl("action", [
      { ns: ANDROID_NS, name: "name", type: TYPE_STRING, str: i === 0 ? "android.intent.action.MAIN" : `com.example.demoapp.ACTION_${i}` },
    ]);
    b.endEl("action");
    b.startEl("category", [
      { ns: ANDROID_NS, name: "name", type: TYPE_STRING, str: i === 0 ? "android.intent.category.LAUNCHER" : "android.intent.category.DEFAULT" },
    ]);
    b.endEl("category");
    b.endEl("intent-filter");
    b.startEl("meta-data", [
      { ns: ANDROID_NS, name: "name", type: TYPE_STRING, str: `com.example.meta.screen_${i}` },
      { ns: ANDROID_NS, name: "resource", type: TYPE_REFERENCE, data: 0x7f030000 + (i % 32) },
    ]);
    b.endEl("meta-data");
    b.endEl("activity");
  }

  for (let i = 0; i < 8; i++) {
    b.startEl("service", [
      { ns: ANDROID_NS, name: "name", type: TYPE_STRING, str: `.svc.Worker${i}Service` },
      { ns: ANDROID_NS, name: "exported", type: TYPE_INT_BOOLEAN, data: 0 },
      { ns: ANDROID_NS, name: "enabled", type: TYPE_INT_BOOLEAN, data: 0xffffffff },
    ]);
    b.endEl("service");
  }

  for (let i = 0; i < 8; i++) {
    b.startEl("receiver", [
      { ns: ANDROID_NS, name: "name", type: TYPE_STRING, str: `.rcv.Event${i}Receiver` },
      { ns: ANDROID_NS, name: "exported", type: TYPE_INT_BOOLEAN, data: 0 },
    ]);
    b.endEl("receiver");
  }

  for (let i = 0; i < 4; i++) {
    b.startEl("provider", [
      { ns: ANDROID_NS, name: "name", type: TYPE_STRING, str: `.data.Store${i}Provider` },
      { ns: ANDROID_NS, name: "authorities", type: TYPE_STRING, str: `com.example.demoapp.provider.${i}` },
      { ns: ANDROID_NS, name: "exported", type: TYPE_INT_BOOLEAN, data: 0 },
      { ns: ANDROID_NS, name: "grantUriPermissions", type: TYPE_INT_BOOLEAN, data: 0xffffffff },
    ]);
    b.endEl("provider");
  }

  b.endEl("application");
  b.endEl("manifest");
  b.endNs("android", ANDROID_NS);
  return b.finish();
}

function buildLayoutDoc(docIdx, utf8, rng) {
  const b = new AxmlDocBuilder(utf8);
  b.registerAttrId("textSize", 0x01010095);
  b.registerAttrId("textColor", 0x01010098);
  b.registerAttrId("id", 0x010100d0);
  b.registerAttrId("background", 0x010100d4);
  b.registerAttrId("padding", 0x010100d5);
  b.registerAttrId("layout_width", 0x010100f4);
  b.registerAttrId("layout_height", 0x010100f5);
  b.registerAttrId("text", 0x0101014f);

  const floatPool = [0.25, 0.5, 0.75, 1.0, 1.5, 2.0, -1.5];
  const colorTypes = [TYPE_INT_COLOR_ARGB8, TYPE_INT_COLOR_RGB8, TYPE_INT_COLOR_ARGB4, TYPE_INT_COLOR_RGB4];
  const dimUnits = [UNIT_DIP, UNIT_SP, UNIT_PX, UNIT_PT, UNIT_IN, UNIT_MM];
  const widgets = ["TextView", "ImageView", "Button", "EditText", "Switch", "ProgressBar", "CheckBox", "Chip"];

  b.startNs("android", ANDROID_NS);
  b.startEl("ConstraintLayout", [
    { ns: ANDROID_NS, name: "id", type: TYPE_REFERENCE, data: 0x7f060000 + (docIdx % 48) },
    { ns: ANDROID_NS, name: "layout_width", type: TYPE_DIMENSION, data: complexEncode(360, 0, UNIT_DIP) },
    { ns: ANDROID_NS, name: "layout_height", type: TYPE_DIMENSION, data: complexEncode(640, 0, UNIT_DIP) },
    { ns: ANDROID_NS, name: "background", type: TYPE_REFERENCE, data: 0x7f020000 + (docIdx % 32) },
    { ns: ANDROID_NS, name: "padding", type: TYPE_REFERENCE, data: 0x7f030000 + (docIdx % 32) },
    { ns: null, name: "layoutTag", type: TYPE_STRING, str: `screen_layout_${docIdx}` },
  ]);

  // 6 nested CardView / LinearLayout groups per layout, each with 8 widgets => 1 + 6 + 48 = 55 elements/layout
  for (let g = 0; g < 6; g++) {
    b.startEl(g % 2 === 0 ? "CardView" : "LinearLayout", [
      { ns: ANDROID_NS, name: "id", type: TYPE_REFERENCE, data: 0x7f060000 + ((docIdx * 7 + g) % 48) },
      { ns: ANDROID_NS, name: "layout_width", type: TYPE_DIMENSION, data: complexEncode(320 + g * 8, 0, UNIT_DIP) },
      { ns: ANDROID_NS, name: "layout_height", type: TYPE_DIMENSION, data: complexEncode(120 + g * 16, 0, UNIT_DIP) },
      { ns: ANDROID_NS, name: "elevation", type: TYPE_DIMENSION, data: complexEncode(2 + g, 0, UNIT_DIP) },
      { ns: ANDROID_NS, name: "alpha", type: TYPE_FLOAT, data: f32Bits(floatPool[(docIdx + g) % floatPool.length]) },
      { ns: ANDROID_NS, name: "clickable", type: TYPE_INT_BOOLEAN, data: (g & 1) === 0 ? 0xffffffff : 0 },
      { ns: null, name: "groupStyle", type: TYPE_REFERENCE, data: 0x7f070000 + ((docIdx + g) % 24) },
    ]);

    for (let w = 0; w < 8; w++) {
      const r = rng();
      const tag = widgets[(docIdx + g + w) % widgets.length];
      const cType = colorTypes[(w + g) % colorTypes.length];
      const colorVal = ((0xff << 24) | ((r & 0x00ffffff))) >>> 0;
      const dUnit = dimUnits[(docIdx + w) % dimUnits.length];
      const attrs = [
        { ns: ANDROID_NS, name: "id", type: TYPE_REFERENCE, data: 0x7f060000 + ((g * 8 + w) % 48) },
        { ns: ANDROID_NS, name: "layout_width", type: TYPE_DIMENSION, data: complexEncode(48 + (w * 16), 0, UNIT_DIP) },
        { ns: ANDROID_NS, name: "layout_height", type: TYPE_DIMENSION, data: complexEncode(32 + (w * 8), 0, dUnit) },
        { ns: ANDROID_NS, name: "text", type: TYPE_REFERENCE, data: 0x7f010000 + ((docIdx * 11 + g * 7 + w) % 120) },
        { ns: ANDROID_NS, name: "textSize", type: TYPE_DIMENSION, data: complexEncode(12 + (w % 8), 0, UNIT_SP) },
        { ns: ANDROID_NS, name: "textColor", type: cType, data: colorVal },
        { ns: ANDROID_NS, name: "maxLines", type: TYPE_INT_DEC, data: 1 + (w % 5) },
        { ns: ANDROID_NS, name: "enabled", type: TYPE_INT_BOOLEAN, data: ((r & 1) === 0) ? 0xffffffff : 0 },
      ];
      // Add extra diverse typed attributes so every Res_value kind is thoroughly exercised.
      if (w % 4 === 0) {
        attrs.push({ ns: ANDROID_NS, name: "attrTheme", type: TYPE_ATTRIBUTE, data: 0x7f030000 + ((g + w) % 32) });
        attrs.push({ ns: ANDROID_NS, name: "scaleRatio", type: TYPE_FRACTION, data: complexEncode(1 + (g % 2), 0, w % 8 === 0 ? UNIT_FRACTION : UNIT_FRACTION_PARENT) });
      } else if (w % 4 === 1) {
        attrs.push({ ns: ANDROID_NS, name: "flagsHex", type: TYPE_INT_HEX, data: (0x00000100 + (docIdx << 4) + w) >>> 0 });
        attrs.push({ ns: ANDROID_NS, name: "weightVal", type: TYPE_FLOAT, data: f32Bits(floatPool[(g + w) % floatPool.length]) });
      } else if (w % 4 === 2) {
        attrs.push({ ns: ANDROID_NS, name: "contentDescription", type: TYPE_STRING, str: `Widget ${docIdx}.${g}.${w} — Café` });
        attrs.push({ ns: ANDROID_NS, name: "boolRef", type: TYPE_REFERENCE, data: 0x7f050000 + ((g + w) % 16) });
      } else {
        attrs.push({ ns: ANDROID_NS, name: "intRef", type: TYPE_REFERENCE, data: 0x7f040000 + ((docIdx + w) % 24) });
        attrs.push({ ns: ANDROID_NS, name: "padding", type: TYPE_DIMENSION, data: complexEncode(4 + w * 2, 0, UNIT_DIP) });
      }
      b.startEl(tag, attrs);
      b.endEl(tag);
    }

    b.endEl(g % 2 === 0 ? "CardView" : "LinearLayout");
  }

  b.endEl("ConstraintLayout");
  b.endNs("android", ANDROID_NS);
  return b.finish();
}

// ---------------------------------------------------------------------------
// Independent Wire-Format Oracle (parses `fixture.bin` from raw bytes!)
// ---------------------------------------------------------------------------
const FNV_OFFSET = 0xcbf29ce484222325n;
const FNV_PRIME = 0x0100000001b3n;
const MASK64 = 0xffffffffffffffffn;
const REJECTED = 0xdeadbeefdeadbeefn;

function mix(h, v) {
  return ((h ^ BigInt(v)) * FNV_PRIME) & MASK64;
}
function foldBytes(h0, buf) {
  let h = mix(h0, buf.length);
  for (let i = 0; i < buf.length; i++) {
    h = ((h ^ BigInt(buf[i])) * FNV_PRIME) & MASK64;
  }
  return h;
}
function foldStr(h0, s) {
  return foldBytes(h0, Buffer.from(s, "utf8"));
}

function parseStringPoolRaw(chunk) {
  const stringCount = chunk.readUInt32LE(8);
  const flags = chunk.readUInt32LE(16);
  const stringsStart = chunk.readUInt32LE(20);
  const isUtf8 = (flags & UTF8_FLAG) !== 0;
  const strings = [];
  for (let i = 0; i < stringCount; i++) {
    const rel = chunk.readUInt32LE(28 + i * 4);
    let p = stringsStart + rel;
    if (isUtf8) {
      let c0 = chunk[p++];
      if (c0 & 0x80) p++;
      let b0 = chunk[p++];
      let byteLen = b0;
      if (b0 & 0x80) byteLen = ((b0 & 0x7f) << 8) | chunk[p++];
      strings.push(chunk.subarray(p, p + byteLen).toString("utf8"));
    } else {
      let w0 = chunk.readUInt16LE(p);
      p += 2;
      let u16Len = w0;
      if (w0 & 0x8000) {
        const w1 = chunk.readUInt16LE(p);
        p += 2;
        u16Len = ((w0 & 0x7fff) << 16) | w1;
      }
      strings.push(chunk.subarray(p, p + u16Len * 2).toString("utf16le"));
    }
  }
  return strings;
}

function formatFloatRust(bits) {
  const b = Buffer.allocUnsafe(4);
  b.writeUInt32LE(bits >>> 0, 0);
  const f = b.readFloatLE(0);
  return String(f);
}

function formatResValueOracle(vType, vData, pool, arscNames) {
  const dimUnits = ["px", "dip", "sp", "pt", "in", "mm"];
  const fracUnits = ["%", "%p"];
  switch (vType) {
    case TYPE_STRING: return pool[vData];
    case TYPE_REFERENCE:
    case 0x07: {
      const name = arscNames.get(vData >>> 0);
      return name ? `@${name}` : `@${(vData >>> 0).toString(16).padStart(8, "0")}`;
    }
    case TYPE_ATTRIBUTE:
    case 0x08:
      return `?${(vData >>> 0).toString(16).padStart(8, "0")}`;
    case TYPE_FLOAT:
      return formatFloatRust(vData);
    case TYPE_DIMENSION: {
      const mant = (vData & 0xffffff00) >>> 0;
      const radix = (vData >> 4) & 3;
      const mults = [1 / 256, 1 / 32768, 1 / 8388608, 1 / 2147483648];
      return `${mant * mults[radix]}${dimUnits[vData & 0xf]}`;
    }
    case TYPE_FRACTION: {
      const mant = (vData & 0xffffff00) >>> 0;
      const radix = (vData >> 4) & 3;
      const mults = [1 / 256, 1 / 32768, 1 / 8388608, 1 / 2147483648];
      return `${mant * mults[radix] * 100}${fracUnits[vData & 0xf]}`;
    }
    case TYPE_INT_DEC:
      return String(vData | 0);
    case TYPE_INT_HEX:
      return `0x${(vData >>> 0).toString(16).padStart(8, "0")}`;
    case TYPE_INT_BOOLEAN:
      return vData === 0 ? "false" : "true";
    case TYPE_INT_COLOR_ARGB8:
    case TYPE_INT_COLOR_RGB8:
    case TYPE_INT_COLOR_ARGB4:
    case TYPE_INT_COLOR_RGB4:
      return `#${(vData >>> 0).toString(16).padStart(8, "0")}`;
    default:
      throw new Error(`unexpected value type ${vType}`);
  }
}

function oracleOneCall(buf) {
  if (buf.length < 12 || buf.subarray(0, 4).toString("ascii") !== "ABXM") throw new Error("bad magic");
  const arscLen = buf.readUInt32LE(4);
  const arscBuf = buf.subarray(8, 8 + arscLen);
  const xmlCount = buf.readUInt32LE(8 + arscLen);

  let h = FNV_OFFSET;
  h = mix(h, arscLen);
  h = mix(h, xmlCount);

  // Parse ARSC from wire bytes
  if (arscBuf.readUInt16LE(0) !== RES_TABLE_TYPE) throw new Error("not ARSC");
  const tblHdrSize = arscBuf.readUInt16LE(2);
  let p = tblHdrSize;
  const gPoolSize = arscBuf.readUInt32LE(p + 4);
  const globalPool = parseStringPoolRaw(arscBuf.subarray(p, p + gPoolSize));
  p += gPoolSize;

  if (arscBuf.readUInt16LE(p) !== RES_TABLE_PACKAGE_TYPE) throw new Error("expected package");
  const pkgSize = arscBuf.readUInt32LE(p + 4);
  const pkgBuf = arscBuf.subarray(p, p + pkgSize);
  const pkgId = pkgBuf.readUInt32LE(8);
  let nameEnd = 12;
  while (nameEnd < 268 && (pkgBuf[nameEnd] !== 0 || pkgBuf[nameEnd + 1] !== 0)) nameEnd += 2;
  const pkgName = pkgBuf.subarray(12, nameEnd).toString("utf16le");
  const typeStringsOff = pkgBuf.readUInt32LE(268);
  const keyStringsOff = pkgBuf.readUInt32LE(276);
  const typeStrings = parseStringPoolRaw(pkgBuf.subarray(typeStringsOff, typeStringsOff + pkgBuf.readUInt32LE(typeStringsOff + 4)));
  const keyStrings = parseStringPoolRaw(pkgBuf.subarray(keyStringsOff, keyStringsOff + pkgBuf.readUInt32LE(keyStringsOff + 4)));

  h = mix(h, pkgId);
  h = foldStr(h, pkgName);
  h = mix(h, typeStrings.length);
  h = mix(h, keyStrings.length);

  // Collect default-config ResTable_type chunks by type_id
  const defaultTypes = new Map();
  let pp = pkgBuf.readUInt16LE(2);
  while (pp < pkgBuf.length) {
    const ct = pkgBuf.readUInt16LE(pp);
    const cs = pkgBuf.readUInt32LE(pp + 4);
    if (ct === RES_TABLE_TYPE_TYPE) {
      const ch = pkgBuf.subarray(pp, pp + cs);
      const tid = ch[8];
      // check all config qualifier bytes (offset 24..84) are 0
      let isDef = true;
      for (let k = 24; k < 84; k++) {
        if (ch[k] !== 0) { isDef = false; break; }
      }
      if (isDef && !defaultTypes.has(tid)) defaultTypes.set(tid, ch);
    }
    pp += cs;
  }

  // First build resource name map for all default entries so references resolve
  const arscNames = new Map();
  for (let tid = 1; tid <= typeStrings.length; tid++) {
    const tc = defaultTypes.get(tid);
    if (!tc) continue;
    const hs = tc.readUInt16LE(2);
    const ec = tc.readUInt32LE(12);
    const es = tc.readUInt32LE(16);
    for (let eid = 0; eid < ec; eid++) {
      const off = tc.readUInt32LE(hs + eid * 4);
      if (off === NO_ENTRY) continue;
      const keyIdx = tc.readUInt32LE(es + off + 4);
      const rid = ((pkgId & 0xff) << 24 | (tid << 16) | eid) >>> 0;
      arscNames.set(rid, `${typeStrings[tid - 1]}/${keyStrings[keyIdx]}`);
    }
  }

  let totalSimpleRes = 0;
  let totalComplexRes = 0;
  for (let tid = 1; tid <= typeStrings.length; tid++) {
    const tc = defaultTypes.get(tid);
    if (!tc) continue;
    const hs = tc.readUInt16LE(2);
    const ec = tc.readUInt32LE(12);
    const es = tc.readUInt32LE(16);
    h = mix(h, tid);
    h = mix(h, ec);
    for (let eid = 0; eid < ec; eid++) {
      const off = tc.readUInt32LE(hs + eid * 4);
      if (off === NO_ENTRY) continue;
      const rid = ((pkgId & 0xff) << 24 | (tid << 16) | eid) >>> 0;
      const eStart = es + off;
      const eSize = tc.readUInt16LE(eStart);
      const eFlags = tc.readUInt16LE(eStart + 2);
      const fullName = arscNames.get(rid);
      h = mix(h, rid);
      h = foldStr(h, fullName);
      if (eFlags & ENTRY_FLAG_COMPLEX) {
        const parent = tc.readUInt32LE(eStart + 8);
        const cnt = tc.readUInt32LE(eStart + 12);
        h = mix(h, 2);
        h = mix(h, parent);
        h = mix(h, cnt);
        let mp = eStart + eSize;
        for (let k = 0; k < cnt; k++) {
          const mName = tc.readUInt32LE(mp);
          const mType = tc[mp + 7];
          const mData = tc.readUInt32LE(mp + 8);
          h = mix(h, mName);
          h = mix(h, mType);
          h = mix(h, mData);
          mp += 12;
        }
        totalComplexRes++;
      } else {
        const vType = tc[eStart + eSize + 3];
        const vData = tc.readUInt32LE(eStart + eSize + 4);
        const vStr = formatResValueOracle(vType, vData, globalPool, arscNames);
        h = mix(h, 1);
        h = foldStr(h, vStr);
        totalSimpleRes++;
      }
    }
  }

  // Parse every AXML document from wire bytes
  let pos = 12 + arscLen;
  let totalElements = 0;
  let totalAttrs = 0;
  for (let di = 0; di < xmlCount; di++) {
    const docLen = buf.readUInt32LE(pos);
    pos += 4;
    const xbuf = buf.subarray(pos, pos + docLen);
    pos += docLen;
    h = mix(h, di);
    h = mix(h, docLen);

    if (xbuf.readUInt16LE(0) !== RES_XML_TYPE) throw new Error("not AXML");
    let xp = xbuf.readUInt16LE(2);
    let xPool = null;
    while (xp < xbuf.length) {
      const ct = xbuf.readUInt16LE(xp);
      const hs = xbuf.readUInt16LE(xp + 2);
      const cs = xbuf.readUInt32LE(xp + 4);
      if (ct === RES_STRING_POOL_TYPE) {
        xPool = parseStringPoolRaw(xbuf.subarray(xp, xp + cs));
      } else if (ct === RES_XML_START_ELEMENT_TYPE) {
        const body = xp + hs;
        const nameIdx = xbuf.readUInt32LE(body + 4);
        const attrStart = xbuf.readUInt16LE(body + 8);
        const attrSize = xbuf.readUInt16LE(body + 10);
        const attrCount = xbuf.readUInt16LE(body + 12);
        totalElements++;
        h = foldStr(h, xPool[nameIdx]);
        h = mix(h, attrCount);
        for (let ai = 0; ai < attrCount; ai++) {
          const ap = body + attrStart + ai * attrSize;
          const aNameIdx = xbuf.readUInt32LE(ap + 4);
          const vType = xbuf[ap + 15];
          const vData = xbuf.readUInt32LE(ap + 16);
          const vStr = formatResValueOracle(vType, vData, xPool, arscNames);
          totalAttrs++;
          h = foldStr(h, xPool[aNameIdx]);
          h = foldStr(h, vStr);
        }
      }
      xp += cs;
    }
  }
  if (pos !== buf.length) throw new Error("trailing bytes in fixture");
  h = mix(h, totalSimpleRes);
  h = mix(h, totalComplexRes);
  h = mix(h, totalElements);
  h = mix(h, totalAttrs);
  if (h === REJECTED) h ^= 1n;
  return { checksum: h, totalSimpleRes, totalComplexRes, totalElements, totalAttrs };
}

// ---------------------------------------------------------------------------
// Main Generation
// ---------------------------------------------------------------------------
const rng = makeRng(0x240a_b411);
const arsc = buildArsc(rng);
const xmlDocs = [buildManifestDoc()];
for (let i = 0; i < 14; i++) {
  xmlDocs.push(buildLayoutDoc(i, i % 2 === 0, rng));
}

const bundle = new BufWriter();
bundle.bytes(Buffer.from("ABXM", "ascii"));
bundle.u32(arsc.bytes.length);
bundle.bytes(arsc.bytes);
bundle.u32(xmlDocs.length);
for (const doc of xmlDocs) {
  bundle.u32(doc.length);
  bundle.bytes(doc);
}
const fixture = bundle.toBuffer();
fs.writeFileSync(outPath, fixture);

const sha256 = crypto.createHash("sha256").update(fixture).digest("hex");
const oracle = oracleOneCall(fixture);
console.log(`Generated ${outPath}`);
console.log(`  size       : ${fixture.length} bytes (${(fixture.length / 1024).toFixed(2)} KiB)`);
console.log(`  arsc_bytes : ${arsc.bytes.length} bytes`);
console.log(`  xml_docs   : ${xmlDocs.length} (1 AndroidManifest.xml + 14 layouts: 7 UTF-8, 7 UTF-16LE)`);
console.log(`  simple_res : ${oracle.totalSimpleRes}`);
console.log(`  complex_res: ${oracle.totalComplexRes}`);
console.log(`  elements   : ${oracle.totalElements}`);
console.log(`  attributes : ${oracle.totalAttrs}`);
console.log(`  sha256     : ${sha256}`);
console.log(`  fnv1a_hex  : 0x${oracle.checksum.toString(16).padStart(16, "0")}`);
console.log(`  fnv1a_dec  : ${oracle.checksum.toString(10)}`);

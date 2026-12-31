#!/usr/bin/env node
// Deterministic fixture generator + independent wire oracle for 173-apple-plist.
// Produces _bench/173-apple-plist/fixture.bin (~215 KiB) containing 24 realistic Apple
// Property List documents framed as (len: u32_be, bytes[len]):
//
//   12x bplist00 (Binary Plist):
//     #0..#2:  macOS App Info.plist bundles (nested dicts/arrays, UTF-16 Unicode, dates, blobs)
//     #3..#5:  NSKeyedArchiver object graphs ($archiver, $top, $objects, CF$UID 1/2/4/8B, NS.data)
//     #6..#8:  launchd / MobileProvision / Preferences binary plists (entitlements, certs, intervals)
//     #9..#11: Large/interned bplist00 docs (>256 objects -> ref_size=2, 16B u64::MAX, i64::MIN, f32/f64)
//
//   12x XML Plist 1.0:
//     #12..#15: macOS Info.plist XML 1.0 bundles (entities, numeric refs, CDATA, Unicode)
//     #16..#19: launchd.plist daemon/agent configs (0x hex ints, reals, ISO-8601 UTC dates, bools)
//     #20..#23: MobileProvision / Xcode / Entitlements XML 1.0 (68-col Base64 <data>, empty containers)

import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(__dirname, 'fixture.bin');

const FNV_OFFSET = 0xcbf29ce484222325n;
const FNV_PRIME = 0x0100000001b3n;
const DICT_SEED = 0x517cc1b727220a95n;
const REJECTED = 0xdeadbeefdeadbeefn;
const MASK64 = 0xffffffffffffffffn;
const PLIST_EPOCH_UNIX_SECS = 978307200;

// Deterministic Mulberry32 PRNG (no Math.random, no Date.now).
function makeRng(seed) {
  let state = seed >>> 0;
  return function nextU32() {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0);
  };
}

function makeBlob(rng, len, salt) {
  const buf = Buffer.allocUnsafe(len);
  for (let i = 0; i < len; i++) {
    buf[i] = ((rng() ^ (i * 131) ^ salt) & 0xff);
  }
  return buf;
}

// ---------------------------------------------------------------------------
// Value Constructors (explicit tagged AST for deterministic serialization)
// ---------------------------------------------------------------------------

const V = {
  bool: (v) => ({ t: 'bool', v: !!v }),
  int: (v) => ({ t: 'int', v: BigInt(v) }),
  real: (v, f32 = false) => ({ t: 'real', v: f32 ? Math.fround(v) : Number(v), f32 }),
  date: (cfSecs) => ({ t: 'date', v: Number(cfSecs) }),
  data: (buf) => ({ t: 'data', v: Buffer.from(buf) }),
  str: (s, cdata = false) => ({ t: 'str', v: String(s), cdata }),
  uid: (u) => ({ t: 'uid', v: BigInt(u) }),
  arr: (items) => ({ t: 'arr', v: items }),
  dict: (entries) => ({ t: 'dict', v: entries }), // [[key, val], ...]
};

// ---------------------------------------------------------------------------
// Canonical bplist00 Encoder (with primitive interning & exact Apple rules)
// ---------------------------------------------------------------------------

function isAllAscii(buf) {
  for (let i = 0; i < buf.length; i++) {
    if (buf[i] >= 0x80) return false;
  }
  return true;
}

function encodeMarkerAndLen(highNibble, count) {
  if (count < 15) return Buffer.from([highNibble | count]);
  if (count <= 0xff) return Buffer.from([highNibble | 0x0f, 0x10, count]);
  if (count <= 0xffff) {
    const b = Buffer.allocUnsafe(4);
    b[0] = highNibble | 0x0f;
    b[1] = 0x11;
    b.writeUInt16BE(count, 2);
    return b;
  }
  const b = Buffer.allocUnsafe(6);
  b[0] = highNibble | 0x0f;
  b[1] = 0x12;
  b.writeUInt32BE(count, 2);
  return b;
}

function optimalIntSize(v) {
  if (v <= 0xff) return 1;
  if (v <= 0xffff) return 2;
  if (v <= 0xffffffff) return 4;
  return 8;
}

function encodeBeInt(v, width) {
  const b = Buffer.allocUnsafe(width);
  if (width === 1) b[0] = v;
  else if (width === 2) b.writeUInt16BE(v, 0);
  else if (width === 4) b.writeUInt32BE(v, 0);
  else b.writeBigUInt64BE(BigInt(v), 0);
  return b;
}

function encodeStringBplist(s) {
  const utf8 = Buffer.from(s, 'utf8');
  if (isAllAscii(utf8)) {
    return Buffer.concat([encodeMarkerAndLen(0x50, utf8.length), utf8]);
  }
  // JS string is already UTF-16 code units!
  const u16 = Buffer.allocUnsafe(s.length * 2);
  for (let i = 0; i < s.length; i++) {
    u16.writeUInt16BE(s.charCodeAt(i), i * 2);
  }
  return Buffer.concat([encodeMarkerAndLen(0x60, s.length), u16]);
}

function encodePrimBplist(node) {
  switch (node.t) {
    case 'bool':
      return Buffer.from([node.v ? 0x09 : 0x08]);
    case 'int': {
      const n = node.v;
      if (n >= 0n && n <= 0xffn) return Buffer.from([0x10, Number(n)]);
      if (n >= 0n && n <= 0xffffn) {
        const b = Buffer.allocUnsafe(3);
        b[0] = 0x11;
        b.writeUInt16BE(Number(n), 1);
        return b;
      }
      if (n >= 0n && n <= 0xffffffffn) {
        const b = Buffer.allocUnsafe(5);
        b[0] = 0x12;
        b.writeUInt32BE(Number(n), 1);
        return b;
      }
      if (n >= -0x8000000000000000n && n <= 0x7fffffffffffffffn) {
        const b = Buffer.allocUnsafe(9);
        b[0] = 0x13;
        b.writeBigInt64BE(n, 1);
        return b;
      }
      // u64 > i64::MAX -> 16-byte signed two's complement
      const b = Buffer.alloc(17);
      b[0] = 0x14;
      b.writeBigUInt64BE(0n, 1);
      b.writeBigUInt64BE(n, 9);
      return b;
    }
    case 'real': {
      if (node.f32) {
        const b = Buffer.allocUnsafe(5);
        b[0] = 0x22;
        b.writeFloatBE(node.v, 1);
        return b;
      }
      const b = Buffer.allocUnsafe(9);
      b[0] = 0x23;
      b.writeDoubleBE(node.v, 1);
      return b;
    }
    case 'date': {
      const b = Buffer.allocUnsafe(9);
      b[0] = 0x33;
      b.writeDoubleBE(node.v, 1);
      return b;
    }
    case 'data':
      return Buffer.concat([encodeMarkerAndLen(0x40, node.v.length), node.v]);
    case 'str':
      return encodeStringBplist(node.v);
    case 'uid': {
      const u = node.v;
      if (u <= 0xffn) return Buffer.from([0x80, Number(u)]);
      if (u <= 0xffffn) {
        const b = Buffer.allocUnsafe(3);
        b[0] = 0x81;
        b.writeUInt16BE(Number(u), 1);
        return b;
      }
      if (u <= 0xffffffffn) {
        const b = Buffer.allocUnsafe(5);
        b[0] = 0x83;
        b.writeUInt32BE(Number(u), 1);
        return b;
      }
      const b = Buffer.allocUnsafe(9);
      b[0] = 0x87;
      b.writeBigUInt64BE(u, 1);
      return b;
    }
    default:
      throw new Error('Unexpected primitive kind: ' + node.t);
  }
}

function encodeBplist(root) {
  const objects = [];
  const intern = new Map();

  function addPrim(rawBuf) {
    const key = rawBuf.toString('hex');
    const existing = intern.get(key);
    if (existing !== undefined) return existing;
    const id = objects.length;
    objects.push({ kind: 'prim', buf: rawBuf });
    intern.set(key, id);
    return id;
  }

  function visit(node) {
    if (node.t === 'arr') {
      const id = objects.length;
      objects.push(null);
      const refs = node.v.map(visit);
      objects[id] = { kind: 'arr', refs };
      return id;
    }
    if (node.t === 'dict') {
      const id = objects.length;
      objects.push(null);
      const krefs = node.v.map(([k]) => addPrim(encodeStringBplist(k)));
      const vrefs = node.v.map(([, val]) => visit(val));
      objects[id] = { kind: 'dict', krefs, vrefs };
      return id;
    }
    return addPrim(encodePrimBplist(node));
  }

  const rootId = visit(root);
  const numObjects = objects.length;
  const refSize = optimalIntSize(numObjects);

  const chunks = [Buffer.from('bplist00', 'ascii')];
  let pos = 8;
  const offsets = new Array(numObjects);

  for (let i = 0; i < numObjects; i++) {
    offsets[i] = pos;
    const obj = objects[i];
    if (obj.kind === 'prim') {
      chunks.push(obj.buf);
      pos += obj.buf.length;
    } else if (obj.kind === 'arr') {
      const hdr = encodeMarkerAndLen(0xa0, obj.refs.length);
      chunks.push(hdr);
      pos += hdr.length;
      for (const r of obj.refs) {
        const rb = encodeBeInt(r, refSize);
        chunks.push(rb);
        pos += refSize;
      }
    } else {
      const hdr = encodeMarkerAndLen(0xd0, obj.krefs.length);
      chunks.push(hdr);
      pos += hdr.length;
      for (const r of obj.krefs) {
        const rb = encodeBeInt(r, refSize);
        chunks.push(rb);
        pos += refSize;
      }
      for (const r of obj.vrefs) {
        const rb = encodeBeInt(r, refSize);
        chunks.push(rb);
        pos += refSize;
      }
    }
  }

  const offsetTableOffset = pos;
  const offsetSize = optimalIntSize(offsetTableOffset);
  for (let i = 0; i < numObjects; i++) {
    chunks.push(encodeBeInt(offsets[i], offsetSize));
  }

  const trailer = Buffer.alloc(32);
  trailer[6] = offsetSize;
  trailer[7] = refSize;
  trailer.writeBigUInt64BE(BigInt(numObjects), 8);
  trailer.writeBigUInt64BE(BigInt(rootId), 16);
  trailer.writeBigUInt64BE(BigInt(offsetTableOffset), 24);
  chunks.push(trailer);

  return Buffer.concat(chunks);
}

// ---------------------------------------------------------------------------
// Canonical XML Plist 1.0 Encoder
// ---------------------------------------------------------------------------

function xmlEscape(s) {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function cfSecsToIsoUtc(cfSecs) {
  const ms = Math.round((cfSecs + PLIST_EPOCH_UNIX_SECS) * 1000);
  const d = new Date(ms);
  const iso = d.toISOString();
  return iso.endsWith('.000Z') ? iso.slice(0, -5) + 'Z' : iso.replace(/0+Z$/, 'Z');
}

function encodeXmlPlist(root, hexIntKeys = false) {
  const lines = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
  ];

  function emit(node, depth, keyHint = '') {
    const ind = '\t'.repeat(depth);
    switch (node.t) {
      case 'bool':
        lines.push(`${ind}<${node.v ? 'true' : 'false'}/>`);
        break;
      case 'int':
        if (hexIntKeys && keyHint.startsWith('Hex') && node.v >= 0n) {
          lines.push(`${ind}<integer>0x${node.v.toString(16).toUpperCase()}</integer>`);
        } else {
          lines.push(`${ind}<integer>${node.v.toString()}</integer>`);
        }
        break;
      case 'real':
        lines.push(`${ind}<real>${Object.is(node.v, -0) ? '-0.0' : String(node.v)}</real>`);
        break;
      case 'date':
        lines.push(`${ind}<date>${cfSecsToIsoUtc(node.v)}</date>`);
        break;
      case 'str':
        if (node.cdata && !node.v.includes(']]>')) {
          lines.push(`${ind}<string><![CDATA[${node.v}]]></string>`);
        } else {
          lines.push(`${ind}<string>${xmlEscape(node.v)}</string>`);
        }
        break;
      case 'data': {
        if (node.v.length === 0) {
          lines.push(`${ind}<data/>`);
        } else {
          const b64 = node.v.toString('base64');
          lines.push(`${ind}<data>`);
          for (let i = 0; i < b64.length; i += 68) {
            lines.push(`${ind}${b64.slice(i, i + 68)}`);
          }
          lines.push(`${ind}</data>`);
        }
        break;
      }
      case 'arr':
        if (node.v.length === 0) {
          lines.push(`${ind}<array/>`);
        } else {
          lines.push(`${ind}<array>`);
          for (const item of node.v) emit(item, depth + 1);
          lines.push(`${ind}</array>`);
        }
        break;
      case 'dict':
        if (node.v.length === 0) {
          lines.push(`${ind}<dict/>`);
        } else {
          lines.push(`${ind}<dict>`);
          for (const [k, val] of node.v) {
            lines.push(`${ind}\t<key>${xmlEscape(k)}</key>`);
            emit(val, depth + 1, k);
          }
          lines.push(`${ind}</dict>`);
        }
        break;
      default:
        throw new Error('XML cannot encode: ' + node.t);
    }
  }

  emit(root, 0);
  lines.push('</plist>');
  return Buffer.from(lines.join('\n'), 'utf8');
}

// ---------------------------------------------------------------------------
// Realistic Apple Document Builders (24 Documents)
// ---------------------------------------------------------------------------

function makeInfoPlistDoc(rng, idx, isXml) {
  const docTypes = [];
  for (let i = 0; i < 6; i++) {
    docTypes.push(V.dict([
      ['CFBundleTypeName', V.str(`Document Type #${i} — Edición ★ ${idx}`)],
      ['CFBundleTypeRole', V.str(i % 2 === 0 ? 'Editor' : 'Viewer')],
      ['LSHandlerRank', V.str(i === 0 ? 'Owner' : 'Alternate')],
      ['LSItemContentTypes', V.arr([
        V.str(`com.bloodlibs.app${idx}.doc${i}`),
        V.str('public.data'),
        V.str('public.content'),
      ])],
      ['NSDocumentClass', V.str(`BLDocumentController${i}`)],
      ['BLMaxFileSizeBytes', V.int(1048576n * BigInt(i + 1))],
      ['BLSupportsCloudSync', V.bool(i % 2 === 0)],
    ]));
  }

  const exportedUTIs = [];
  for (let i = 0; i < 5; i++) {
    exportedUTIs.push(V.dict([
      ['UTTypeIdentifier', V.str(`com.bloodlibs.app${idx}.format.${i}`)],
      ['UTTypeDescription', V.str(`Asset Package <v${i}> & Metadata 🚀`, isXml && i === 1)],
      ['UTTypeConformsTo', V.arr([V.str('public.data'), V.str('public.composite-content')])],
      ['UTTypeTagSpecification', V.dict([
        ['public.filename-extension', V.arr([V.str(`blp${i}`), V.str(`pkg${i}`)])],
        ['public.mime-type', V.str(`application/vnd.bloodlibs.asset-${i}`)],
      ])],
    ]));
  }

  return V.dict([
    ['CFBundleDevelopmentRegion', V.str('en')],
    ['CFBundleDisplayName', V.str(`Blood Studio Pro ★ ${idx} (São Paulo)`)],
    ['CFBundleExecutable', V.str(`BloodStudio${idx}`)],
    ['CFBundleIdentifier', V.str(`com.bloodlibs.studio.app${idx}`)],
    ['CFBundleInfoDictionaryVersion', V.str('6.0')],
    ['CFBundleName', V.str(`BloodStudio${idx}`)],
    ['CFBundlePackageType', V.str('APPL')],
    ['CFBundleShortVersionString', V.str(`4.${idx}.2`)],
    ['CFBundleVersion', V.str(`${4000 + idx * 17}`)],
    ['LSMinimumSystemVersion', V.str('14.0')],
    ['NSHighResolutionCapable', V.bool(true)],
    ['NSSupportsAutomaticGraphicsSwitching', V.bool(true)],
    ['ITSAppUsesNonExemptEncryption', V.bool(false)],
    ['BLBuildTimestamp', V.date(757382400 + idx * 86400 + 3661)], // 2025+ UTC exact seconds
    ['BLTargetFrameRate', V.real(120.0)],
    ['BLScaleFactor', V.real(1.6)],
    ['BLNegativeBias', V.real(-42.25)],
    ['BLCodeSignatureDigest', V.data(makeBlob(rng, 256 + idx * 19, 0x10 + idx))],
    ['BLReceiptPayload', V.data(makeBlob(rng, 512 + idx * 23, 0x20 + idx))],
    ['NSAppTransportSecurity', V.dict([
      ['NSAllowsArbitraryLoads', V.bool(false)],
      ['NSExceptionDomains', V.dict([
        ['api.example.com', V.dict([
          ['NSIncludesSubdomains', V.bool(true)],
          ['NSExceptionMinimumTLSVersion', V.str('TLSv1.3')],
          ['NSExceptionRequiresForwardSecrecy', V.bool(true)],
        ])],
        ['cdn.blood-libs.dev', V.dict([
          ['NSIncludesSubdomains', V.bool(true)],
          ['NSExceptionAllowsInsecureHTTPLoads', V.bool(false)],
        ])],
      ])],
    ])],
    ['CFBundleDocumentTypes', V.arr(docTypes)],
    ['UTExportedTypeDeclarations', V.arr(exportedUTIs)],
    ['EmptyHints', V.arr([])],
    ['EmptyOverrides', V.dict([])],
    ['BlankNote', V.str('')],
  ]);
}

function makeNSKeyedArchiverDoc(rng, idx) {
  const objects = [V.str('$null')];
  const itemUids = [];
  const count = 24 + idx * 4;
  for (let i = 0; i < count; i++) {
    const objId = objects.length;
    itemUids.push(V.uid(objId));
    objects.push(V.dict([
      ['$class', V.uid(count + 4)],
      ['NS.name', V.str(i % 4 === 0 ? `アイテム_${idx}_${i}_🎯` : `ArchivedNode_${idx}_${i}`)],
      ['NS.index', V.int(i)],
      ['NS.delta', V.int(-100000 - i * 37)],
      ['NS.weight', V.real(0.125 * (i + 1), i % 3 === 0)],
      ['NS.enabled', V.bool(i % 2 === 0)],
      ['NS.created', V.date(600000000 + idx * 100000 + i * 60)],
      ['NS.data', V.data(makeBlob(rng, 48 + (i % 7) * 13, 0x40 + idx))],
    ]));
  }
  // Root archived container at index 1? Put root container at end and reference it from $top!
  const rootObjIdx = objects.length;
  objects.push(V.dict([
    ['$class', V.uid(rootObjIdx + 1)],
    ['NS.objects', V.arr(itemUids)],
    ['BL.archiveTag', V.str(`NSKeyedArchiver-Batch-${idx}`)],
    ['BL.largeUid', V.uid(0x10000n + BigInt(idx * 777))],
    ['BL.wideUid', V.uid(0x0102030405n + BigInt(idx))],
    ['BL.maxU64', V.int(0xffffffffffffffffn)],
    ['BL.minI64', V.int(-0x8000000000000000n)],
  ]));
  objects.push(V.dict([
    ['$classname', V.str('BLArchiveContainer')],
    ['$classes', V.arr([V.str('BLArchiveContainer'), V.str('NSObject')])],
  ]));

  return V.dict([
    ['$archiver', V.str('NSKeyedArchiver')],
    ['$version', V.int(100000)],
    ['$top', V.dict([['root', V.uid(rootObjIdx)]])],
    ['$objects', V.arr(objects)],
  ]);
}

function makeLaunchdOrProvisionDoc(rng, idx, isXml) {
  const devices = [];
  for (let i = 0; i < 36; i++) {
    devices.push(V.str(`00008110-${String(idx).padStart(4, '0')}${String(i * 197).padStart(12, '0')}`));
  }
  const schedules = [];
  for (let i = 0; i < 12; i++) {
    schedules.push(V.dict([
      ['Weekday', V.int(i % 7)],
      ['Hour', V.int((i * 2) % 24)],
      ['Minute', V.int((i * 5) % 60)],
    ]));
  }
  const certs = [
    V.data(makeBlob(rng, 768 + idx * 17, 0x70 + idx)),
    V.data(makeBlob(rng, 513 + idx * 11, 0x80 + idx)),
    V.data(makeBlob(rng, 382 + idx * 7, 0x90 + idx)),
  ];

  return V.dict([
    ['Label', V.str(`com.bloodlibs.daemon.worker.${idx}`)],
    ['ProgramArguments', V.arr([
      V.str('/usr/local/libexec/blood-worker'),
      V.str('--config'),
      V.str(`/Library/Application Support/BloodLibs/worker-${idx}.plist`),
      V.str('--mode=fast&safe<v1>'),
    ])],
    ['EnvironmentVariables', V.dict([
      ['BLOOD_WORKERS', V.str(`${4 + (idx % 4)}`)],
      ['BLOOD_REGION', V.str('sa-east-1')],
      ['BLOOD_TAG', V.str(`tag<${idx}>&"quoted"'apos'`, isXml && idx % 2 === 0)],
      ['BLOOD_UNICODE', V.str('Operação rápida — 日本語 — ★')],
    ])],
    ['RunAtLoad', V.bool(true)],
    ['KeepAlive', V.dict([
      ['SuccessfulExit', V.bool(false)],
      ['Crashed', V.bool(true)],
      ['NetworkState', V.bool(true)],
    ])],
    ['ThrottleInterval', V.int(10 + idx)],
    ['HexMagicFlag', V.int(0xdeadbeefn + BigInt(idx * 257))],
    ['HexMask64', V.int(0x0123456789abcdefn)],
    ['CreationDate', V.date(-619446474)], // 1981-05-16T11:32:06Z (still >= 1970!)
    ['ExpirationDate', V.date(820454400 + idx * 86400)], // 2027+
    ['EpochDate', V.date(0)], // 2001-01-01T00:00:00Z
    ['HalfSecondDate', V.date(757382400.5)],
    ['CpuLimit', V.real(3.141592653589793)],
    ['MemRatio', V.real(0.0625)],
    ['StartCalendarInterval', V.arr(schedules)],
    ['ProvisionedDevices', V.arr(devices)],
    ['DeveloperCertificates', V.arr(certs)],
    ['Entitlements', V.dict([
      ['application-identifier', V.str(`ABCDE12345.com.bloodlibs.app${idx}`)],
      ['com.apple.developer.team-identifier', V.str('ABCDE12345')],
      ['get-task-allow', V.bool(false)],
      ['keychain-access-groups', V.arr([V.str('ABCDE12345.*')])],
    ])],
    ['EmptyBlob', V.data(Buffer.alloc(0))],
  ]);
}

function makeLargeInternedBplistDoc(rng, idx) {
  // > 260 unique objects so ref_size = 2 and offset_size = 2, plus heavy key/value reuse
  const rows = [];
  for (let i = 0; i < 90; i++) {
    rows.push(V.dict([
      ['id', V.int(idx * 1000 + i)],
      ['kind', V.str(i % 3 === 0 ? 'metric' : i % 3 === 1 ? 'trace' : 'event')],
      ['region', V.str(i % 2 === 0 ? 'us-east' : 'sa-east')],
      ['score', V.real(i * 0.25 + 0.5, i % 4 === 0)],
      ['ok', V.bool(i % 5 !== 0)],
      ['ts', V.date(750000000 + i * 30)],
      ['label', V.str(i % 7 === 0 ? `métrica-★-${i}` : `row-${idx}-${i}`)],
      ['payload', V.data(makeBlob(rng, 24 + (i % 5) * 8, 0xb0 + idx))],
    ]));
  }
  return V.dict([
    ['SchemaVersion', V.int(2)],
    ['ShardId', V.int(idx)],
    ['MinSigned64', V.int(-9223372036854775808n)],
    ['MaxUnsigned64', V.int(18446744073709551615n)],
    ['NegZero', V.real(-0.0)],
    ['AnchorUid', V.uid(4096 + idx)],
    ['Rows', V.arr(rows)],
  ]);
}

// ---------------------------------------------------------------------------
// Independent Wire Oracle (Full FNV-1a 64-bit Decoder & Hasher over Raw Bytes)
// ---------------------------------------------------------------------------

function mix(h, v) {
  return ((h ^ (v & MASK64)) * FNV_PRIME) & MASK64;
}

function foldBytes(h0, buf) {
  let h = h0;
  for (let i = 0; i < buf.length; i++) {
    h = ((h ^ BigInt(buf[i])) * FNV_PRIME) & MASK64;
  }
  return h;
}

function f64ToBits(x) {
  const buf = Buffer.allocUnsafe(8);
  buf.writeDoubleBE(x, 0);
  return buf.readBigUInt64BE(0);
}

function hashValue(node) {
  switch (node.t) {
    case 'bool':
      return mix(mix(FNV_OFFSET, 1n), node.v ? 1n : 0n);
    case 'int': {
      const n = node.v;
      if (n < 0n) {
        return mix(mix(FNV_OFFSET, 2n), BigInt.asUintN(64, n));
      }
      return mix(mix(FNV_OFFSET, 3n), n);
    }
    case 'real': {
      const bits = Number.isNaN(node.v) ? 0x7ff8000000000000n : f64ToBits(node.v);
      return mix(mix(FNV_OFFSET, 4n), bits);
    }
    case 'date': {
      const bits = node.v === 0 ? 0n : f64ToBits(node.v);
      return mix(mix(FNV_OFFSET, 5n), bits);
    }
    case 'data': {
      const h = foldBytes(mix(FNV_OFFSET, 6n), node.v);
      return mix(h, BigInt(node.v.length));
    }
    case 'str': {
      const sb = Buffer.from(node.v, 'utf8');
      const h = foldBytes(mix(FNV_OFFSET, 7n), sb);
      return mix(h, BigInt(sb.length));
    }
    case 'uid':
      return mix(mix(FNV_OFFSET, 8n), node.v);
    case 'arr': {
      let h = mix(FNV_OFFSET, 9n);
      for (const item of node.v) {
        h = mix(h, hashValue(item));
      }
      return mix(h, BigInt(node.v.length));
    }
    case 'dict': {
      let sum = 0n;
      let xor = 0n;
      const count = BigInt(node.v.length);
      for (const [k, val] of node.v) {
        const kb = Buffer.from(k, 'utf8');
        const kh = mix(foldBytes(mix(FNV_OFFSET, 7n), kb), BigInt(kb.length));
        const vh = hashValue(val);
        const eh = mix(mix(FNV_OFFSET ^ DICT_SEED, kh), vh);
        sum = (sum + eh) & MASK64;
        xor = (xor ^ eh) & MASK64;
      }
      return mix(mix(mix(mix(FNV_OFFSET, 10n), count), sum), xor);
    }
    default:
      throw new Error('Unknown node: ' + node.t);
  }
}

// ---------------------------------------------------------------------------
// Generate 24 Documents & Write fixture.bin
// ---------------------------------------------------------------------------

const rng = makeRng(0x173a_9115);
const records = [];

// 12x bplist00
for (let i = 0; i < 3; i++) {
  const doc = makeInfoPlistDoc(rng, i, false);
  records.push({ isBin: 1, doc, raw: encodeBplist(doc), desc: `bplist00 Info.plist #${i}` });
}
for (let i = 0; i < 3; i++) {
  const doc = makeNSKeyedArchiverDoc(rng, i);
  records.push({ isBin: 1, doc, raw: encodeBplist(doc), desc: `bplist00 NSKeyedArchiver #${i}` });
}
for (let i = 0; i < 3; i++) {
  const doc = makeLaunchdOrProvisionDoc(rng, i, false);
  records.push({ isBin: 1, doc, raw: encodeBplist(doc), desc: `bplist00 Launchd/Provision #${i}` });
}
for (let i = 0; i < 3; i++) {
  const doc = makeLargeInternedBplistDoc(rng, i);
  records.push({ isBin: 1, doc, raw: encodeBplist(doc), desc: `bplist00 LargeInterned #${i}` });
}

// 12x XML Plist 1.0
for (let i = 0; i < 4; i++) {
  const doc = makeInfoPlistDoc(rng, 10 + i, true);
  records.push({ isBin: 0, doc, raw: encodeXmlPlist(doc, false), desc: `XML 1.0 Info.plist #${i}` });
}
for (let i = 0; i < 4; i++) {
  const doc = makeLaunchdOrProvisionDoc(rng, 20 + i, true);
  records.push({ isBin: 0, doc, raw: encodeXmlPlist(doc, true), desc: `XML 1.0 Launchd/Provision #${i}` });
}
for (let i = 0; i < 4; i++) {
  const doc = makeLaunchdOrProvisionDoc(rng, 30 + i, true);
  records.push({ isBin: 0, doc, raw: encodeXmlPlist(doc, false), desc: `XML 1.0 MobileProvision #${i}` });
}

const outChunks = [];
let h = FNV_OFFSET;
let binCount = 0n;
let xmlCount = 0n;
let binBytes = 0;
let xmlBytes = 0;

for (const rec of records) {
  const hdr = Buffer.allocUnsafe(4);
  hdr.writeUInt32BE(rec.raw.length, 0);
  outChunks.push(hdr, rec.raw);

  const isBinActual = rec.raw.length >= 8 && rec.raw.subarray(0, 8).toString('ascii') === 'bplist00' ? 1n : 0n;
  if (Number(isBinActual) !== rec.isBin) {
    throw new Error(`Format mismatch on ${rec.desc}`);
  }
  h = mix(h, isBinActual);
  h = mix(h, BigInt(rec.raw.length));
  h = mix(h, hashValue(rec.doc));
  if (rec.isBin === 1) {
    binCount += 1n;
    binBytes += rec.raw.length;
  } else {
    xmlCount += 1n;
    xmlBytes += rec.raw.length;
  }
}

const total = binCount + xmlCount;
h = mix(h, binCount);
h = mix(h, xmlCount);
h = mix(h, total);
if (h === REJECTED) h ^= 1n;

const fixture = Buffer.concat(outChunks);
writeFileSync(OUT_PATH, fixture);

const sha256 = createHash('sha256').update(fixture).digest('hex');
console.log(`Wrote ${OUT_PATH}`);
console.log(`  Total size:   ${fixture.length} bytes (${(fixture.length / 1024).toFixed(2)} KiB)`);
console.log(`  bplist00:     ${binCount} docs, ${binBytes} bytes (${(binBytes / 1024).toFixed(2)} KiB)`);
console.log(`  XML 1.0:      ${xmlCount} docs, ${xmlBytes} bytes (${(xmlBytes / 1024).toFixed(2)} KiB)`);
console.log(`  SHA-256:      ${sha256}`);
console.log(`  Oracle hex:   0x${h.toString(16).padStart(16, '0')}`);
console.log(`  Oracle dec:   ${h.toString(10)}`);

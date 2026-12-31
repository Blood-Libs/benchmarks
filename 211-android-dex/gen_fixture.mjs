#!/usr/bin/env node
// Deterministic Android DEX v035 fixture generator + independent wire-level FNV-1a 64-bit oracle
// for benchmark 211-android-dex (Blood `android_dex` vs Rust `dex` 0.5.0).
//
// Zero Math.random(), zero Date/timestamps -> byte-for-byte reproducible across runs.
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(__dirname, 'fixture.bin');

// ---------------------------------------------------------------------------
// Deterministic xorshift32 PRNG
// ---------------------------------------------------------------------------
let rngState = 0x211d_e705 >>> 0;
function nextU32() {
  let x = rngState >>> 0;
  x ^= (x << 13) >>> 0;
  x ^= x >>> 17;
  x ^= (x << 5) >>> 0;
  rngState = x >>> 0;
  return rngState;
}
function pick(n) {
  return nextU32() % n;
}

// ---------------------------------------------------------------------------
// Low-level DEX encoding helpers (LEB128, MUTF-8, Adler-32, SHA-1)
// ---------------------------------------------------------------------------
function encodeUleb128(v) {
  const out = [];
  let rem = v >>> 0;
  while (true) {
    const b = rem & 0x7f;
    rem >>>= 7;
    if (rem === 0) {
      out.push(b);
      break;
    }
    out.push(b | 0x80);
  }
  return out;
}

function encodeSleb128(v) {
  const out = [];
  let rem = v | 0;
  while (true) {
    const b = rem & 0x7f;
    rem >>= 7;
    const sign = (b & 0x40) !== 0;
    if ((rem === 0 && !sign) || (rem === -1 && sign)) {
      out.push(b);
      break;
    }
    out.push(b | 0x80);
  }
  return out;
}

function encodeMutf8(str) {
  const out = [];
  for (let i = 0; i < str.length; i++) {
    const u = str.charCodeAt(i);
    if (u === 0) {
      out.push(0xc0, 0x80);
    } else if (u < 0x80) {
      out.push(u);
    } else if (u < 0x800) {
      out.push(0xc0 | (u >> 6), 0x80 | (u & 0x3f));
    } else {
      out.push(0xe0 | (u >> 12), 0x80 | ((u >> 6) & 0x3f), 0x80 | (u & 0x3f));
    }
  }
  return Buffer.from(out);
}

// DEX canonical string ordering: unsigned UTF-16 code-unit lexicographic order (JS strings ARE UTF-16!).
function compareUtf16(a, b) {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    const ca = a.charCodeAt(i);
    const cb = b.charCodeAt(i);
    if (ca !== cb) return ca - cb;
  }
  return a.length - b.length;
}

function adler32(buf) {
  const MOD = 65521;
  let s1 = 1;
  let s2 = 0;
  let i = 0;
  const n = buf.length;
  while (i < n) {
    const end = Math.min(i + 5552, n);
    while (i < end) {
      s1 += buf[i++];
      s2 += s1;
    }
    s1 %= MOD;
    s2 %= MOD;
  }
  return (((s2 << 16) | s1) >>> 0);
}

function computeShorty(retType, params) {
  const ch = (t) => (t[0] === 'L' || t[0] === '[' ? 'L' : t[0]);
  return ch(retType) + params.map(ch).join('');
}

// ---------------------------------------------------------------------------
// Access flag constants (100% compliant with dex 0.5.0 bitflags!)
// ---------------------------------------------------------------------------
const ACC_PUBLIC = 0x0001;
const ACC_PRIVATE = 0x0002;
const ACC_PROTECTED = 0x0004;
const ACC_STATIC = 0x0008;
const ACC_FINAL = 0x0010;
const ACC_SYNCHRONIZED = 0x0020;
const ACC_VOLATILE = 0x0040;
const ACC_TRANSIENT = 0x0080;
const ACC_VARARGS = 0x0080;
const ACC_NATIVE = 0x0100;
const ACC_INTERFACE = 0x0200;
const ACC_ABSTRACT = 0x0400;
const ACC_SYNTHETIC = 0x1000;
const ACC_CONSTRUCTOR = 0x10000;

// ---------------------------------------------------------------------------
// Build a rich, realistic Android DEX v035 schema:
//   ~800+ strings, ~120 types, ~80 protos, ~360 fields, ~480 methods, 80 classes
//   with realistic Dalvik bytecode (~150-240 code units/method) & try/catch blocks.
// ---------------------------------------------------------------------------
const PACKAGES = [
  'com/android/core',
  'com/android/net',
  'com/android/storage',
  'com/android/ui',
  'com/android/media',
  'com/android/sync',
  'com/android/crypto',
  'com/android/telemetry',
];

const PRIMITIVES = ['V', 'Z', 'B', 'S', 'C', 'I', 'J', 'F', 'D'];
const STDLIB_TYPES = [
  'Ljava/lang/Object;',
  'Ljava/lang/String;',
  'Ljava/lang/CharSequence;',
  'Ljava/lang/Throwable;',
  'Ljava/lang/Exception;',
  'Ljava/lang/RuntimeException;',
  'Ljava/lang/IllegalArgumentException;',
  'Ljava/lang/IllegalStateException;',
  'Ljava/io/IOException;',
  'Ljava/io/Closeable;',
  'Ljava/io/Serializable;',
  'Ljava/util/List;',
  'Ljava/util/Map;',
  'Ljava/util/Set;',
  'Ljava/nio/ByteBuffer;',
  '[B',
  '[I',
  '[J',
  '[Ljava/lang/String;',
  '[Ljava/lang/Object;',
];

const FIELD_TYPES = [
  'Z', 'B', 'S', 'C', 'I', 'J', 'F', 'D',
  'Ljava/lang/String;', 'Ljava/lang/Object;', 'Ljava/util/List;',
  'Ljava/util/Map;', 'Ljava/nio/ByteBuffer;', '[B', '[I', '[Ljava/lang/String;',
];

const PARAM_POOL = [
  'Z', 'B', 'S', 'C', 'I', 'J', 'F', 'D',
  'Ljava/lang/String;', 'Ljava/lang/Object;', 'Ljava/util/List;',
  'Ljava/util/Map;', '[B', '[I', '[Ljava/lang/String;',
];

const RET_POOL = [
  'V', 'Z', 'I', 'J', 'F', 'D',
  'Ljava/lang/String;', 'Ljava/lang/Object;', 'Ljava/util/List;', '[B',
];

const EXCEPTION_TYPES = [
  'Ljava/io/IOException;',
  'Ljava/lang/IllegalArgumentException;',
  'Ljava/lang/IllegalStateException;',
  'Ljava/lang/RuntimeException;',
];

const FIELD_PREFIXES = [
  'state', 'count', 'limit', 'offset', 'flags', 'cache', 'index', 'cursor',
  'token', 'label', 'score', 'ratio', 'buffer', 'header', 'footer', 'epoch',
  'retry', 'depth', 'width', 'height', 'stride', 'bucket', 'cursorPos', 'checksum',
];

const METHOD_VERBS = [
  'compute', 'encode', 'decode', 'validate', 'dispatch', 'resolve', 'schedule',
  'transform', 'aggregate', 'serialize', 'deserialize', 'compact', 'flush',
  'acquire', 'release', 'prefetch', 'rebuild', 'normalize', 'verify', 'snapshot',
];

// Generate 80 classes: 10 interfaces + 70 classes (base classes + derived classes).
const interfacesList = [];
for (let i = 0; i < 10; i++) {
  const pkg = PACKAGES[i % PACKAGES.length];
  interfacesList.push(`L${pkg}/Contract${String(i).padStart(2, '0')};`);
}

// Pre-build 80 distinct method prototypes (varied arities 0..4).
const protoSpecs = [
  { ret: 'V', params: [] },
  { ret: 'I', params: [] },
  { ret: 'Z', params: [] },
  { ret: 'Ljava/lang/String;', params: [] },
  { ret: 'I', params: ['I'] },
  { ret: 'V', params: ['Ljava/lang/String;'] },
  { ret: 'Z', params: ['Ljava/lang/Object;'] },
  { ret: 'J', params: ['I', 'J'] },
];
const protoKeysSeen = new Set(protoSpecs.map((p) => p.ret + '|' + p.params.join(',')));
while (protoSpecs.length < 80) {
  const ret = RET_POOL[pick(RET_POOL.length)];
  const arity = 1 + pick(4);
  const params = [];
  for (let k = 0; k < arity; k++) {
    params.push(PARAM_POOL[pick(PARAM_POOL.length)]);
  }
  const key = ret + '|' + params.join(',');
  if (!protoKeysSeen.has(key)) {
    protoKeysSeen.add(key);
    protoSpecs.push({ ret, params });
  }
}

// Generate realistic Dalvik bytecode sequence (`units` 16-bit code units) with valid opcodes.
function makeDalvikBody(targetUnits, hasTries, stringCountHint, typeCountHint) {
  const insns = [];
  // Prologue: const/4, const/16, arithmetic, moves, branches, loads
  while (insns.length + 6 < targetUnits) {
    const kind = pick(10);
    if (kind === 0) {
      // const/4 v0..v3, -8..7 (1 unit)
      const r = pick(4);
      const lit = pick(16);
      insns.push(0x12 | (r << 8) | (lit << 12));
    } else if (kind === 1) {
      // const/16 vA, #+BBBB (2 units)
      const r = pick(6);
      insns.push(0x13 | (r << 8), pick(0x10000));
    } else if (kind === 2) {
      // add-int / sub-int / mul-int / xor-int (23x, 2 units)
      const ops = [0x90, 0x91, 0x92, 0x95, 0x96, 0x97];
      const op = ops[pick(ops.length)];
      const ra = pick(6), rb = pick(6), rc = pick(6);
      insns.push(op | (ra << 8), rb | (rc << 8));
    } else if (kind === 3) {
      // add-int/2addr .. xor-int/2addr (12x, 1 unit)
      const ops = [0xb0, 0xb1, 0xb2, 0xb5, 0xb6, 0xb7];
      const op = ops[pick(ops.length)];
      const ra = pick(6), rb = pick(6);
      insns.push(op | (ra << 8) | (rb << 12));
    } else if (kind === 4) {
      // add-int/lit8 (22b, 2 units)
      const ra = pick(6), rb = pick(6), lit = pick(256);
      insns.push(0xd8 | (ra << 8), rb | (lit << 8));
    } else if (kind === 5) {
      // const vA, #+BBBBBBBB (31i, 3 units)
      const ra = pick(6);
      insns.push(0x14 | (ra << 8), pick(0x10000), pick(0x10000));
    } else if (kind === 6) {
      // if-eqz / if-nez vA, +2 (21t, 2 units, jumps over next nop)
      const ra = pick(6);
      insns.push((0x38 + pick(6)) | (ra << 8), 0x0002);
    } else if (kind === 7) {
      // move vA, vB (12x, 1 unit)
      const ra = pick(6), rb = pick(6);
      insns.push(0x01 | (ra << 8) | (rb << 12));
    } else if (kind === 8) {
      // const-string vA, string@BBBB (21c, 2 units)
      const ra = pick(6);
      insns.push(0x1a | (ra << 8), pick(Math.max(1, stringCountHint)));
    } else {
      // const-wide vA, #+... (51l, 5 units)
      const ra = pick(4);
      insns.push(0x18 | (ra << 8), pick(0x10000), pick(0x10000), pick(0x10000), pick(0x10000));
    }
  }
  const tryEndPc = insns.length;
  // Normal return
  insns.push(0x000e); // return-void
  if (hasTries) {
    const catchPc1 = insns.length;
    insns.push(0x000d); // move-exception v0
    insns.push(0x000e); // return-void
    const catchPc2 = insns.length;
    insns.push(0x010d); // move-exception v1
    insns.push(0x000e); // return-void
    return {
      insns,
      tries: [
        { start_addr: 0, insn_count: Math.max(1, tryEndPc), handler_index: 0 },
      ],
      handlers: [
        {
          typed: [
            { type: EXCEPTION_TYPES[pick(EXCEPTION_TYPES.length)], addr: catchPc1 },
            { type: EXCEPTION_TYPES[(pick(EXCEPTION_TYPES.length) + 1) % EXCEPTION_TYPES.length], addr: catchPc2 },
          ],
          catch_all: (pick(2) === 0) ? catchPc2 : null,
        },
      ],
    };
  }
  return { insns, tries: [], handlers: [] };
}

const classSpecs = [];
// First 10 classes: interfaces (each with 2 abstract methods and 1 static final constant field)
for (let i = 0; i < 10; i++) {
  const desc = interfacesList[i];
  const shortName = `Contract${String(i).padStart(2, '0')}`;
  classSpecs.push({
    descriptor: desc,
    access_flags: ACC_PUBLIC | ACC_INTERFACE | ACC_ABSTRACT,
    superclass: 'Ljava/lang/Object;',
    interfaces: i > 0 && i % 3 === 0 ? [interfacesList[0]] : [],
    source_file: `${shortName}.java`,
    static_fields: [
      { name: `VERSION_${i}`, type: 'I', access_flags: ACC_PUBLIC | ACC_STATIC | ACC_FINAL },
    ],
    instance_fields: [],
    direct_methods: [],
    virtual_methods: [
      {
        name: `${METHOD_VERBS[i % METHOD_VERBS.length]}Contract`,
        proto: protoSpecs[4 + (i % 12)],
        access_flags: ACC_PUBLIC | ACC_ABSTRACT,
        code: null,
      },
      {
        name: `${METHOD_VERBS[(i + 5) % METHOD_VERBS.length]}Async`,
        proto: protoSpecs[16 + (i % 12)],
        access_flags: ACC_PUBLIC | ACC_ABSTRACT,
        code: null,
      },
    ],
  });
}

// Next 70 classes: concrete & abstract classes with inheritance, 1-2 interfaces,
// 5 fields each (350 + 10 = 360 total fields), ~6-7 methods each (~480 total methods),
// realistic Dalvik bytecode & try/catch handlers!
const concreteNames = [];
for (let i = 0; i < 70; i++) {
  const pkg = PACKAGES[i % PACKAGES.length];
  const clsName = `Service${String(i).padStart(2, '0')}Worker`;
  const desc = `L${pkg}/${clsName};`;
  concreteNames.push(desc);

  const isAbstract = (i % 14 === 0);
  const accessFlags = isAbstract
    ? (ACC_PUBLIC | ACC_ABSTRACT)
    : ((i % 3 === 0) ? (ACC_PUBLIC | ACC_FINAL) : ACC_PUBLIC);

  // Inheritance chain: base classes extend Object, derived classes extend earlier base class
  const superclass = (i >= 10 && i % 2 === 1) ? concreteNames[i % 10] : 'Ljava/lang/Object;';

  // 1 or 2 implemented interfaces
  const ifaceA = interfacesList[i % interfacesList.length];
  const ifaceB = interfacesList[(i + 3) % interfacesList.length];
  const ifaces = (i % 3 === 0) ? [ifaceA, ifaceB] : [ifaceA];

  // 1 static field + 4 instance fields = 5 fields/class -> 70*5 + 10 = 360 fields!
  const staticFields = [
    {
      name: `CONST_${FIELD_PREFIXES[i % FIELD_PREFIXES.length].toUpperCase()}_${i}`,
      type: FIELD_TYPES[pick(FIELD_TYPES.length)],
      access_flags: ACC_PUBLIC | ACC_STATIC | ACC_FINAL,
    },
  ];
  const instanceFields = [];
  for (let f = 0; f < 4; f++) {
    const fName = `${FIELD_PREFIXES[(i * 3 + f * 5) % FIELD_PREFIXES.length]}${f}_${i}`;
    const fVis = f === 0 ? ACC_PRIVATE : (f === 1 ? ACC_PROTECTED : ACC_PUBLIC);
    const fMod = f === 2 ? ACC_FINAL : (f === 3 ? ACC_VOLATILE : 0);
    instanceFields.push({
      name: fName,
      type: FIELD_TYPES[pick(FIELD_TYPES.length)],
      access_flags: fVis | fMod,
    });
  }

  // 2 direct methods (<init> + static helper) + 4 or 5 virtual methods
  const directMethods = [
    {
      name: '<init>',
      proto: protoSpecs[0],
      access_flags: ACC_PUBLIC | ACC_CONSTRUCTOR,
      code: { registers: 4, ins: 1, outs: 2, ...makeDalvikBody(60 + pick(40), false, 600, 100) },
    },
    {
      name: `create_${METHOD_VERBS[i % METHOD_VERBS.length]}_${i}`,
      proto: protoSpecs[pick(protoSpecs.length)],
      access_flags: ACC_PUBLIC | ACC_STATIC,
      code: (i % 15 === 0)
        ? null
        : { registers: 8, ins: 4, outs: 3, ...makeDalvikBody(140 + pick(100), (i % 2 === 0), 600, 100) },
    },
  ];
  if (i % 15 === 0) {
    directMethods[1].access_flags = ACC_PRIVATE | ACC_STATIC | ACC_NATIVE;
  }

  const vmCount = (i < 40) ? 5 : 4; // 40*5 + 30*4 = 320 virtual + 140 direct + 20 iface = 480 methods!
  const virtualMethods = [];
  for (let m = 0; m < vmCount; m++) {
    const mName = `${METHOD_VERBS[(i * 5 + m * 3) % METHOD_VERBS.length]}Op${m}_${i}`;
    const proto = protoSpecs[(i * 7 + m * 11) % protoSpecs.length];
    const isAbsMethod = isAbstract && m === 0;
    const mFlags = isAbsMethod
      ? (ACC_PUBLIC | ACC_ABSTRACT)
      : (ACC_PUBLIC | (m === 1 && i % 4 === 0 ? ACC_SYNCHRONIZED : 0) | (m === 2 ? ACC_FINAL : 0));
    const hasTries = !isAbsMethod && ((i + m) % 3 === 0);
    const bodyUnits = 150 + pick(110);
    virtualMethods.push({
      name: mName,
      proto,
      access_flags: mFlags,
      code: isAbsMethod
        ? null
        : { registers: 10, ins: 5, outs: 4, ...makeDalvikBody(bodyUnits, hasTries, 600, 100) },
    });
  }

  // Include a few authentic non-ASCII BMP source file names to exercise MUTF-8 too
  const sourceFile = (i % 20 === 19) ? `${clsName}_v1_\u00e9.java` : `${clsName}.java`;

  classSpecs.push({
    descriptor: desc,
    access_flags: accessFlags,
    superclass,
    interfaces: ifaces,
    source_file: sourceFile,
    static_fields: staticFields,
    instance_fields: instanceFields,
    direct_methods: directMethods,
    virtual_methods: virtualMethods,
  });
}

// ---------------------------------------------------------------------------
// Collect, deduplicate, and canonically sort all DEX ID pools
// ---------------------------------------------------------------------------
const stringSet = new Set();
const typeSet = new Set([...PRIMITIVES, ...STDLIB_TYPES]);
const protoMap = new Map();
const fieldSet = new Map();
const methodSet = new Map();

function addStr(s) { stringSet.add(s); }
function addType(t) { addStr(t); typeSet.add(t); }
function addProto(p) {
  addType(p.ret);
  for (const pt of p.params) addType(pt);
  const shorty = computeShorty(p.ret, p.params);
  addStr(shorty);
  const key = p.ret + '|' + p.params.join(',');
  if (!protoMap.has(key)) protoMap.set(key, { shorty, ret: p.ret, params: p.params });
}
function addField(cls, type, name) {
  addType(cls);
  addType(type);
  addStr(name);
  const key = `${cls}|${name}|${type}`;
  if (!fieldSet.has(key)) fieldSet.set(key, { cls, type, name });
}
function addMethod(cls, name, proto) {
  addType(cls);
  addStr(name);
  addProto(proto);
  const pkey = proto.ret + '|' + proto.params.join(',');
  const key = `${cls}|${name}|${pkey}`;
  if (!methodSet.has(key)) methodSet.set(key, { cls, name, pkey });
}

for (const p of protoSpecs) addProto(p);
for (const c of classSpecs) {
  addType(c.descriptor);
  if (c.superclass) addType(c.superclass);
  for (const inf of c.interfaces) addType(inf);
  if (c.source_file) addStr(c.source_file);
  for (const f of c.static_fields) addField(c.descriptor, f.type, f.name);
  for (const f of c.instance_fields) addField(c.descriptor, f.type, f.name);
  for (const m of c.direct_methods) {
    addMethod(c.descriptor, m.name, m.proto);
    if (m.code) {
      for (const h of m.code.handlers) {
        for (const t of h.typed) addType(t.type);
      }
    }
  }
  for (const m of c.virtual_methods) {
    addMethod(c.descriptor, m.name, m.proto);
    if (m.code) {
      for (const h of m.code.handlers) {
        for (const t of h.typed) addType(t.type);
      }
    }
  }
}

// 1. string_ids sorted in canonical DEX UTF-16 order
const strings = Array.from(stringSet).sort(compareUtf16);
const stringIdx = new Map(strings.map((s, i) => [s, i]));

// 2. type_ids sorted by descriptor_idx
const types = Array.from(typeSet)
  .map((t) => ({ desc: t, sid: stringIdx.get(t) }))
  .sort((a, b) => a.sid - b.sid);
const typeIdx = new Map(types.map((t, i) => [t.desc, i]));

// 3. proto_ids sorted by (return_type_idx, param type_ids lexicographic)
const protos = Array.from(protoMap.entries())
  .map(([key, p]) => ({
    key,
    shorty_idx: stringIdx.get(p.shorty),
    ret_tid: typeIdx.get(p.ret),
    param_tids: p.params.map((pt) => typeIdx.get(pt)),
  }))
  .sort((a, b) => {
    if (a.ret_tid !== b.ret_tid) return a.ret_tid - b.ret_tid;
    const n = Math.min(a.param_tids.length, b.param_tids.length);
    for (let i = 0; i < n; i++) {
      if (a.param_tids[i] !== b.param_tids[i]) return a.param_tids[i] - b.param_tids[i];
    }
    return a.param_tids.length - b.param_tids.length;
  });
const protoIdx = new Map(protos.map((p, i) => [p.key, i]));

// 4. field_ids sorted by (class_idx, name_idx, type_idx)
const fields = Array.from(fieldSet.entries())
  .map(([key, f]) => ({
    key,
    class_idx: typeIdx.get(f.cls),
    type_idx: typeIdx.get(f.type),
    name_idx: stringIdx.get(f.name),
  }))
  .sort((a, b) => (a.class_idx - b.class_idx) || (a.name_idx - b.name_idx) || (a.type_idx - b.type_idx));
const fieldIdx = new Map(fields.map((f, i) => [f.key, i]));

// 5. method_ids sorted by (class_idx, name_idx, proto_idx)
const methods = Array.from(methodSet.entries())
  .map(([key, m]) => ({
    key,
    class_idx: typeIdx.get(m.cls),
    proto_idx: protoIdx.get(m.pkey),
    name_idx: stringIdx.get(m.name),
  }))
  .sort((a, b) => (a.class_idx - b.class_idx) || (a.name_idx - b.name_idx) || (a.proto_idx - b.proto_idx));
const methodIdx = new Map(methods.map((m, i) => [m.key, i]));

// ---------------------------------------------------------------------------
// Emit canonical DEX v035 binary buffer
// ---------------------------------------------------------------------------
const chunks = [];
let cursor = 0;
function emitBuf(b) {
  chunks.push(b);
  cursor += b.length;
}
function emitU16(v) {
  const b = Buffer.allocUnsafe(2);
  b.writeUInt16LE(v & 0xffff, 0);
  emitBuf(b);
}
function emitU32(v) {
  const b = Buffer.allocUnsafe(4);
  b.writeUInt32LE(v >>> 0, 0);
  emitBuf(b);
}
function align4() {
  const rem = cursor & 3;
  if (rem !== 0) emitBuf(Buffer.alloc(4 - rem));
}

// Header placeholder (112 bytes)
const headerBuf = Buffer.alloc(112);
Buffer.from('dex\n035\0', 'ascii').copy(headerBuf, 0);
emitBuf(headerBuf);

const mapEntries = [{ type: 0x0000, size: 1, off: 0 }];

// string_ids placeholder
const stringIdsOff = cursor;
const stringIdsBuf = Buffer.alloc(strings.length * 4);
emitBuf(stringIdsBuf);
mapEntries.push({ type: 0x0001, size: strings.length, off: stringIdsOff });

// type_ids
const typeIdsOff = cursor;
const typeIdsBuf = Buffer.alloc(types.length * 4);
for (let i = 0; i < types.length; i++) typeIdsBuf.writeUInt32LE(types[i].sid, i * 4);
emitBuf(typeIdsBuf);
mapEntries.push({ type: 0x0002, size: types.length, off: typeIdsOff });

// proto_ids placeholder (parameters_off patched after type_list)
const protoIdsOff = cursor;
const protoIdsBuf = Buffer.alloc(protos.length * 12);
for (let i = 0; i < protos.length; i++) {
  protoIdsBuf.writeUInt32LE(protos[i].shorty_idx, i * 12);
  protoIdsBuf.writeUInt32LE(protos[i].ret_tid, i * 12 + 4);
}
emitBuf(protoIdsBuf);
mapEntries.push({ type: 0x0003, size: protos.length, off: protoIdsOff });

// field_ids
const fieldIdsOff = cursor;
const fieldIdsBuf = Buffer.alloc(fields.length * 8);
for (let i = 0; i < fields.length; i++) {
  fieldIdsBuf.writeUInt16LE(fields[i].class_idx, i * 8);
  fieldIdsBuf.writeUInt16LE(fields[i].type_idx, i * 8 + 2);
  fieldIdsBuf.writeUInt32LE(fields[i].name_idx, i * 8 + 4);
}
emitBuf(fieldIdsBuf);
mapEntries.push({ type: 0x0004, size: fields.length, off: fieldIdsOff });

// method_ids
const methodIdsOff = cursor;
const methodIdsBuf = Buffer.alloc(methods.length * 8);
for (let i = 0; i < methods.length; i++) {
  methodIdsBuf.writeUInt16LE(methods[i].class_idx, i * 8);
  methodIdsBuf.writeUInt16LE(methods[i].proto_idx, i * 8 + 2);
  methodIdsBuf.writeUInt32LE(methods[i].name_idx, i * 8 + 4);
}
emitBuf(methodIdsBuf);
mapEntries.push({ type: 0x0005, size: methods.length, off: methodIdsOff });

// class_defs placeholder (interfaces_off & class_data_off patched later)
const classDefsOff = cursor;
const classDefsBuf = Buffer.alloc(classSpecs.length * 32);
for (let i = 0; i < classSpecs.length; i++) {
  const c = classSpecs[i];
  const off = i * 32;
  classDefsBuf.writeUInt32LE(typeIdx.get(c.descriptor), off);
  classDefsBuf.writeUInt32LE(c.access_flags >>> 0, off + 4);
  classDefsBuf.writeUInt32LE(c.superclass ? typeIdx.get(c.superclass) : 0xffffffff, off + 8);
  classDefsBuf.writeUInt32LE(0, off + 12); // interfaces_off
  classDefsBuf.writeUInt32LE(c.source_file ? stringIdx.get(c.source_file) : 0xffffffff, off + 16);
  classDefsBuf.writeUInt32LE(0, off + 20); // annotations_off
  classDefsBuf.writeUInt32LE(0, off + 24); // class_data_off
  classDefsBuf.writeUInt32LE(0, off + 28); // static_values_off
}
emitBuf(classDefsBuf);
mapEntries.push({ type: 0x0006, size: classSpecs.length, off: classDefsOff });

// Data section starts here (4-byte aligned)
align4();
const dataOff = cursor;

// 1. type_list items (deduplicated, 4-byte aligned)
const typeListOffMap = new Map();
const typeListSectionOff = cursor;
let typeListCount = 0;
function emitTypeList(tids) {
  if (tids.length === 0) return 0;
  const key = tids.join(',');
  if (typeListOffMap.has(key)) return typeListOffMap.get(key);
  align4();
  const off = cursor;
  emitU32(tids.length);
  for (const tid of tids) emitU16(tid);
  typeListOffMap.set(key, off);
  typeListCount++;
  return off;
}
for (let i = 0; i < protos.length; i++) {
  if (protos[i].param_tids.length > 0) {
    const off = emitTypeList(protos[i].param_tids);
    protoIdsBuf.writeUInt32LE(off, i * 12 + 8);
  }
}
for (let i = 0; i < classSpecs.length; i++) {
  const ifTids = classSpecs[i].interfaces.map((t) => typeIdx.get(t));
  if (ifTids.length > 0) {
    const off = emitTypeList(ifTids);
    classDefsBuf.writeUInt32LE(off, i * 32 + 12);
  }
}
if (typeListCount > 0) mapEntries.push({ type: 0x1001, size: typeListCount, off: typeListSectionOff });

// 2. code_item items (4-byte aligned)
align4();
const codeSectionOff = cursor;
let codeCount = 0;
const directCodeOffs = [];
const virtualCodeOffs = [];

function emitCodeItem(code) {
  align4();
  const off = cursor;
  emitU16(code.registers);
  emitU16(code.ins);
  emitU16(code.outs);
  emitU16(code.tries.length);
  emitU32(0); // debug_info_off
  emitU32(code.insns.length);
  for (const u of code.insns) emitU16(u);
  if (code.tries.length > 0) {
    if ((code.insns.length & 1) !== 0) emitU16(0);
    // Pre-encode catch handler list
    const hBytes = [];
    hBytes.push(...encodeUleb128(code.handlers.length));
    const hOffs = [];
    for (const h of code.handlers) {
      hOffs.push(hBytes.length);
      const signedSz = h.catch_all !== null ? -h.typed.length : h.typed.length;
      hBytes.push(...encodeSleb128(signedSz));
      for (const tc of h.typed) {
        hBytes.push(...encodeUleb128(typeIdx.get(tc.type)));
        hBytes.push(...encodeUleb128(tc.addr));
      }
      if (h.catch_all !== null) {
        hBytes.push(...encodeUleb128(h.catch_all));
      }
    }
    for (const tr of code.tries) {
      emitU32(tr.start_addr);
      emitU16(tr.insn_count);
      emitU16(hOffs[tr.handler_index]);
    }
    emitBuf(Buffer.from(hBytes));
  }
  codeCount++;
  return off;
}

for (const c of classSpecs) {
  directCodeOffs.push(c.direct_methods.map((m) => (m.code ? emitCodeItem(m.code) : 0)));
  virtualCodeOffs.push(c.virtual_methods.map((m) => (m.code ? emitCodeItem(m.code) : 0)));
}
if (codeCount > 0) mapEntries.push({ type: 0x2001, size: codeCount, off: codeSectionOff });

// 3. string_data_item items
const stringDataSectionOff = cursor;
for (let i = 0; i < strings.length; i++) {
  stringIdsBuf.writeUInt32LE(cursor, i * 4);
  const s = strings[i];
  const mutf8 = encodeMutf8(s);
  emitBuf(Buffer.from(encodeUleb128(s.length)));
  emitBuf(mutf8);
  emitBuf(Buffer.from([0x00]));
}
mapEntries.push({ type: 0x2002, size: strings.length, off: stringDataSectionOff });

// 4. class_data_item items
const classDataSectionOff = cursor;
let classDataCount = 0;
for (let ci = 0; ci < classSpecs.length; ci++) {
  const c = classSpecs[ci];
  const sf = c.static_fields
    .map((f) => ({ idx: fieldIdx.get(`${c.descriptor}|${f.name}|${f.type}`), flags: f.access_flags }))
    .sort((a, b) => a.idx - b.idx);
  const inf = c.instance_fields
    .map((f) => ({ idx: fieldIdx.get(`${c.descriptor}|${f.name}|${f.type}`), flags: f.access_flags }))
    .sort((a, b) => a.idx - b.idx);
  const dm = c.direct_methods
    .map((m, mi) => ({
      idx: methodIdx.get(`${c.descriptor}|${m.name}|${m.proto.ret}|${m.proto.params.join(',')}`),
      flags: m.access_flags,
      code_off: directCodeOffs[ci][mi],
    }))
    .sort((a, b) => a.idx - b.idx);
  const vm = c.virtual_methods
    .map((m, mi) => ({
      idx: methodIdx.get(`${c.descriptor}|${m.name}|${m.proto.ret}|${m.proto.params.join(',')}`),
      flags: m.access_flags,
      code_off: virtualCodeOffs[ci][mi],
    }))
    .sort((a, b) => a.idx - b.idx);

  if (sf.length + inf.length + dm.length + vm.length > 0) {
    classDefsBuf.writeUInt32LE(cursor, ci * 32 + 24);
    const bytes = [
      ...encodeUleb128(sf.length),
      ...encodeUleb128(inf.length),
      ...encodeUleb128(dm.length),
      ...encodeUleb128(vm.length),
    ];
    for (const arr of [sf, inf]) {
      let prev = 0;
      for (const item of arr) {
        bytes.push(...encodeUleb128(item.idx - prev), ...encodeUleb128(item.flags));
        prev = item.idx;
      }
    }
    for (const arr of [dm, vm]) {
      let prev = 0;
      for (const item of arr) {
        bytes.push(
          ...encodeUleb128(item.idx - prev),
          ...encodeUleb128(item.flags),
          ...encodeUleb128(item.code_off),
        );
        prev = item.idx;
      }
    }
    emitBuf(Buffer.from(bytes));
    classDataCount++;
  }
}
if (classDataCount > 0) mapEntries.push({ type: 0x2000, size: classDataCount, off: classDataSectionOff });

// 5. map_list (4-byte aligned, at end of data section)
align4();
const mapOff = cursor;
mapEntries.push({ type: 0x1000, size: 1, off: mapOff });
emitU32(mapEntries.length);
for (const me of mapEntries) {
  emitU16(me.type);
  emitU16(0);
  emitU32(me.size);
  emitU32(me.off);
}
align4();

const fileSize = cursor;
const dataSize = fileSize - dataOff;

// Patch header fields
headerBuf.writeUInt32LE(fileSize, 32);
headerBuf.writeUInt32LE(0x70, 36);
headerBuf.writeUInt32LE(0x12345678, 40);
headerBuf.writeUInt32LE(0, 44);
headerBuf.writeUInt32LE(0, 48);
headerBuf.writeUInt32LE(mapOff, 52);
headerBuf.writeUInt32LE(strings.length, 56);
headerBuf.writeUInt32LE(stringIdsOff, 60);
headerBuf.writeUInt32LE(types.length, 64);
headerBuf.writeUInt32LE(typeIdsOff, 68);
headerBuf.writeUInt32LE(protos.length, 72);
headerBuf.writeUInt32LE(protoIdsOff, 76);
headerBuf.writeUInt32LE(fields.length, 80);
headerBuf.writeUInt32LE(fieldIdsOff, 84);
headerBuf.writeUInt32LE(methods.length, 88);
headerBuf.writeUInt32LE(methodIdsOff, 92);
headerBuf.writeUInt32LE(classSpecs.length, 96);
headerBuf.writeUInt32LE(classDefsOff, 100);
headerBuf.writeUInt32LE(dataSize, 104);
headerBuf.writeUInt32LE(dataOff, 108);

const dexBuf = Buffer.concat(chunks);
if (dexBuf.length !== fileSize) throw new Error('fileSize mismatch');

// Seal SHA-1 over [32..] and Adler-32 over [12..]
const sha1Digest = createHash('sha1').update(dexBuf.subarray(32)).digest();
sha1Digest.copy(dexBuf, 12);
const checksum = adler32(dexBuf.subarray(12));
dexBuf.writeUInt32LE(checksum, 8);

writeFileSync(OUT_PATH, dexBuf);

// ---------------------------------------------------------------------------
// Independent wire-level JS oracle: re-parse `dexBuf` from raw bytes & compute FNV-1a 64-bit
// ---------------------------------------------------------------------------
const FNV_OFFSET = 0xcbf29ce484222325n;
const FNV_PRIME = 0x0100000001b3n;
const MASK64 = 0xffffffffffffffffn;
const REJECTED = 0xdeadbeefdeadbeefn;

function mix(h, v) {
  return ((h ^ BigInt(v)) * FNV_PRIME) & MASK64;
}
function foldBytes(h, buf) {
  h = mix(h, buf.length);
  for (let i = 0; i < buf.length; i++) {
    h = mix(h, buf[i]);
  }
  return h;
}
function readUleb(buf, pos) {
  let val = 0, shift = 0;
  while (true) {
    const b = buf[pos++];
    val |= (b & 0x7f) << shift;
    if ((b & 0x80) === 0) return [val >>> 0, pos];
    shift += 7;
  }
}
function readSleb(buf, pos) {
  let val = 0, shift = 0, b = 0;
  while (true) {
    b = buf[pos++];
    val |= (b & 0x7f) << shift;
    shift += 7;
    if ((b & 0x80) === 0) break;
  }
  if (shift < 32 && (b & 0x40) !== 0) val |= -(1 << shift);
  return [val | 0, pos];
}

function oracleChecksum(buf) {
  const fsz = buf.readUInt32LE(32);
  const csum = buf.readUInt32LE(8);
  if (adler32(buf.subarray(12, fsz)) !== csum) throw new Error('adler32 mismatch');
  const sCnt = buf.readUInt32LE(56), sOff = buf.readUInt32LE(60);
  const tCnt = buf.readUInt32LE(64), tOff = buf.readUInt32LE(68);
  const pCnt = buf.readUInt32LE(72), pOff = buf.readUInt32LE(76);
  const fCnt = buf.readUInt32LE(80), fOff = buf.readUInt32LE(84);
  const mCnt = buf.readUInt32LE(88), mOff = buf.readUInt32LE(92);
  const cCnt = buf.readUInt32LE(96), cOff = buf.readUInt32LE(100);

  function getStrUtf8(idx) {
    const dOff = buf.readUInt32LE(sOff + idx * 4);
    let [, p] = readUleb(buf, dOff);
    let end = p;
    while (buf[end] !== 0) end++;
    // All strings in fixture are BMP/ASCII (valid UTF-8 directly)
    return buf.subarray(p, end);
  }
  function getTypeUtf8(tid) {
    return getStrUtf8(buf.readUInt32LE(tOff + tid * 4));
  }

  let h = FNV_OFFSET;
  h = mix(h, fsz);
  h = mix(h, csum);
  h = mix(h, sCnt);
  h = mix(h, tCnt);
  h = mix(h, pCnt);
  h = mix(h, fCnt);
  h = mix(h, mCnt);
  h = mix(h, cCnt);

  let totalFields = 0, totalMethods = 0, totalInsns = 0, totalTries = 0;

  for (let ci = 0; ci < cCnt; ci++) {
    const base = cOff + ci * 32;
    const classIdx = buf.readUInt32LE(base);
    const acc = buf.readUInt32LE(base + 4);
    const supIdx = buf.readUInt32LE(base + 8);
    const ifOff = buf.readUInt32LE(base + 12);
    const sfIdx = buf.readUInt32LE(base + 16);
    const cdOff = buf.readUInt32LE(base + 24);

    h = foldBytes(h, getTypeUtf8(classIdx));
    h = mix(h, acc);
    if (supIdx !== 0xffffffff) {
      h = mix(h, 1);
      h = foldBytes(h, getTypeUtf8(supIdx));
    } else {
      h = mix(h, 0);
    }
    if (sfIdx !== 0xffffffff) {
      h = mix(h, 1);
      h = foldBytes(h, getStrUtf8(sfIdx));
    } else {
      h = mix(h, 0);
    }
    if (ifOff !== 0) {
      const nIf = buf.readUInt32LE(ifOff);
      h = mix(h, nIf);
      for (let k = 0; k < nIf; k++) {
        h = foldBytes(h, getTypeUtf8(buf.readUInt16LE(ifOff + 4 + k * 2)));
      }
    } else {
      h = mix(h, 0);
    }

    let clsFields = 0, clsMethods = 0;
    if (cdOff !== 0) {
      let pos = cdOff;
      let sfSz, ifSz, dmSz, vmSz;
      [sfSz, pos] = readUleb(buf, pos);
      [ifSz, pos] = readUleb(buf, pos);
      [dmSz, pos] = readUleb(buf, pos);
      [vmSz, pos] = readUleb(buf, pos);

      for (const sz of [sfSz, ifSz]) {
        let prev = 0;
        for (let k = 0; k < sz; k++) {
          let diff, flags;
          [diff, pos] = readUleb(buf, pos);
          [flags, pos] = readUleb(buf, pos);
          const fid = prev + diff;
          prev = fid;
          const ftid = buf.readUInt16LE(fOff + fid * 8 + 2);
          const fnid = buf.readUInt32LE(fOff + fid * 8 + 4);
          h = mix(h, flags);
          h = foldBytes(h, getStrUtf8(fnid));
          h = foldBytes(h, getTypeUtf8(ftid));
          clsFields++;
          totalFields++;
        }
      }
      h = mix(h, clsFields);

      for (const sz of [dmSz, vmSz]) {
        let prev = 0;
        for (let k = 0; k < sz; k++) {
          let diff, flags, codeOff;
          [diff, pos] = readUleb(buf, pos);
          [flags, pos] = readUleb(buf, pos);
          [codeOff, pos] = readUleb(buf, pos);
          const mid = prev + diff;
          prev = mid;
          const mpid = buf.readUInt16LE(mOff + mid * 8 + 2);
          const mnid = buf.readUInt32LE(mOff + mid * 8 + 4);
          const pShorty = buf.readUInt32LE(pOff + mpid * 12);
          const pRet = buf.readUInt32LE(pOff + mpid * 12 + 4);
          const pParOff = buf.readUInt32LE(pOff + mpid * 12 + 8);
          h = mix(h, flags);
          h = foldBytes(h, getStrUtf8(mnid));
          h = foldBytes(h, getStrUtf8(pShorty));
          h = foldBytes(h, getTypeUtf8(pRet));
          if (pParOff !== 0) {
            const nP = buf.readUInt32LE(pParOff);
            h = mix(h, nP);
            for (let pk = 0; pk < nP; pk++) {
              h = foldBytes(h, getTypeUtf8(buf.readUInt16LE(pParOff + 4 + pk * 2)));
            }
          } else {
            h = mix(h, 0);
          }

          if (codeOff === 0) {
            h = mix(h, 0);
          } else {
            h = mix(h, 1);
            const regs = buf.readUInt16LE(codeOff);
            const ins = buf.readUInt16LE(codeOff + 2);
            const outs = buf.readUInt16LE(codeOff + 4);
            const trSz = buf.readUInt16LE(codeOff + 6);
            const insnsSz = buf.readUInt32LE(codeOff + 12);
            h = mix(h, regs);
            h = mix(h, ins);
            h = mix(h, outs);
            h = mix(h, insnsSz);
            for (let iu = 0; iu < insnsSz; iu++) {
              h = mix(h, buf.readUInt16LE(codeOff + 16 + iu * 2));
            }
            totalInsns += insnsSz;
            h = mix(h, trSz);
            if (trSz > 0) {
              let triesOff = codeOff + 16 + insnsSz * 2;
              if ((insnsSz & 1) !== 0) triesOff += 2;
              const handlersBase = triesOff + trSz * 8;
              for (let ti = 0; ti < trSz; ti++) {
                const tStart = buf.readUInt32LE(triesOff + ti * 8);
                const tCnt = buf.readUInt16LE(triesOff + ti * 8 + 4);
                const tHoff = buf.readUInt16LE(triesOff + ti * 8 + 6);
                h = mix(h, tStart);
                h = mix(h, tCnt);
                let hp = handlersBase + tHoff;
                let sCnt2;
                [sCnt2, hp] = readSleb(buf, hp);
                const typedN = Math.abs(sCnt2);
                const hasAll = sCnt2 <= 0;
                h = mix(h, typedN + (hasAll ? 1 : 0));
                for (let ck = 0; ck < typedN; ck++) {
                  let etid, addr;
                  [etid, hp] = readUleb(buf, hp);
                  [addr, hp] = readUleb(buf, hp);
                  h = mix(h, addr);
                  h = mix(h, 1);
                  h = foldBytes(h, getTypeUtf8(etid));
                }
                if (hasAll) {
                  let addr;
                  [addr, hp] = readUleb(buf, hp);
                  h = mix(h, addr);
                  h = mix(h, 0);
                }
                totalTries++;
              }
            }
          }
          clsMethods++;
          totalMethods++;
        }
      }
      h = mix(h, clsMethods);
    } else {
      h = mix(h, 0);
      h = mix(h, 0);
    }
  }

  h = mix(h, cCnt);
  h = mix(h, totalFields);
  h = mix(h, totalMethods);
  h = mix(h, totalInsns);
  h = mix(h, totalTries);
  if (h === REJECTED) h ^= 1n;
  return { h, totalFields, totalMethods, totalInsns, totalTries };
}

const sha256 = createHash('sha256').update(dexBuf).digest('hex');
const oracle = oracleChecksum(dexBuf);
console.log(JSON.stringify({
  path: OUT_PATH,
  bytes: dexBuf.length,
  kib: Number((dexBuf.length / 1024).toFixed(2)),
  sha256,
  adler32: '0x' + checksum.toString(16).padStart(8, '0'),
  dex_sha1: sha1Digest.toString('hex'),
  strings: strings.length,
  types: types.length,
  protos: protos.length,
  fields: fields.length,
  methods: methods.length,
  classes: classSpecs.length,
  code_items: codeCount,
  total_fields_walked: oracle.totalFields,
  total_methods_walked: oracle.totalMethods,
  total_insns: oracle.totalInsns,
  total_tries: oracle.totalTries,
  checksum_hex: '0x' + oracle.h.toString(16).padStart(16, '0'),
  checksum_dec: oracle.h.toString(10),
}, null, 2));

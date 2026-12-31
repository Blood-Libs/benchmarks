#!/usr/bin/env node
// Deterministic fixture generator + independent Canonical ABI SizeAlign oracle for 74-wit-parser.
// Zero Math.random(), zero wall-clock reads.
// Emits NUL-delimited WIT packages (~90 KB) covering WASI-like interfaces, records, variants,
// enums, flags (U8/U16/U32 reprs), tuples, options, results, lists, resources, own/borrow handles
// (both imported & exported to exercise borrow_is_rep), cross-interface `use`, and worlds.

import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));

const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const MASK64 = (1n << 64n) - 1n;

function mix(h, v) {
  return ((h ^ (BigInt.asUintN(64, BigInt(v)))) * FNV_PRIME) & MASK64;
}

function foldBytes(h, buf) {
  for (let i = 0; i < buf.length; i++) {
    h = ((h ^ BigInt(buf[i])) * FNV_PRIME) & MASK64;
  }
  return h;
}

function foldStr(h, s) {
  const b = Buffer.from(s, 'utf8');
  h = mix(h, b.length);
  return foldBytes(h, b);
}

function cmpBytes(a, b) {
  const ba = Buffer.from(a, 'utf8');
  const bb = Buffer.from(b, 'utf8');
  return Buffer.compare(ba, bb);
}

// --- Independent WebAssembly Component Model Canonical ABI SizeAlign Oracle ---
// Mirrors the formal Canonical ABI spec for both wasm32 (ptr=4) and wasm64 (ptr=8).

function alignTo(val, align) {
  if (align <= 1) return val;
  return (val + align - 1) & ~(align - 1);
}

function alignCmp(a, b) {
  if (a === b) return 0;
  if (a === 'ptr') return b > 4 ? -1 : 1;
  if (b === 'ptr') return a > 4 ? 1 : -1;
  return a - b;
}

function alignMax(a, b) {
  return alignCmp(a, b) < 0 ? b : a;
}

function alignW32(a) { return a === 'ptr' ? 4 : a; }
function alignW64(a) { return a === 'ptr' ? 8 : a; }

function archSize(bytes, pointers) { return { bytes, pointers }; }
function sizeW32(s) { return s.bytes + s.pointers * 4; }
function sizeW64(s) { return s.bytes + s.pointers * 8; }
function archAdd(a, b) { return { bytes: a.bytes + b.bytes, pointers: a.pointers + b.pointers }; }

function archMax(a, b) {
  const a32 = sizeW32(a), a64 = sizeW64(a);
  const b32 = sizeW32(b), b64 = sizeW64(b);
  if (a32 >= b32 && a64 >= b64) return a;
  if (a32 <= b32 && a64 <= b64) return b;
  const new32 = alignTo(Math.max(a32, b32), 4);
  const new64 = alignTo(Math.max(a64, b64), 8);
  return { bytes: new32 * 2 - new64, pointers: (new64 - new32) / 4 };
}

function alignToArch(val, align) {
  if (align === 'ptr') {
    const ptrs = val.pointers + Math.floor(alignTo(val.bytes, 4) / 4);
    const bytes = alignTo(val.bytes, 4);
    // Exact formula from Canonical ABI / wit-parser sizealign.rs:
    const s32 = alignTo(sizeW32(val), 4);
    const s64 = alignTo(sizeW64(val), 8);
    void ptrs; void bytes;
    return { bytes: s32 * 2 - s64, pointers: (s64 - s32) / 4 };
  }
  const s32 = alignTo(sizeW32(val), align);
  const s64 = alignTo(sizeW64(val), align);
  if (align <= 4) {
    return { bytes: alignTo(val.bytes, align), pointers: val.pointers };
  }
  // align == 8
  return { bytes: s32 * 2 - s64, pointers: (s64 - s32) / 4 };
}

function discBytes(numCases) {
  if (numCases <= 256) return 1;
  if (numCases <= 65536) return 2;
  return 4;
}

function calcRecord(infos) {
  let size = archSize(0, 0);
  let align = 1;
  for (const info of infos) {
    size = archAdd(alignToArch(size, info.align), info.size);
    align = alignMax(align, info.align);
  }
  return { size: alignToArch(size, align), align };
}

function calcVariant(numCases, payloadInfos) {
  const db = discBytes(numCases);
  let caseSize = archSize(0, 0);
  let caseAlign = 1;
  for (const info of payloadInfos) {
    if (!info) continue;
    caseSize = archMax(caseSize, info.size);
    caseAlign = alignMax(caseAlign, info.align);
  }
  const maxAlign = alignMax(db, caseAlign);
  const payloadOffset = alignToArch(archSize(db, 0), caseAlign);
  const total = alignToArch(archAdd(payloadOffset, caseSize), maxAlign);
  return { size: total, align: maxAlign };
}

function evalType(expr, env, exportedIfaces) {
  if (typeof expr === 'string') {
    switch (expr) {
      case 'bool': case 'u8': case 's8': return { size: archSize(1, 0), align: 1 };
      case 'u16': case 's16': return { size: archSize(2, 0), align: 2 };
      case 'u32': case 's32': case 'f32': case 'char': return { size: archSize(4, 0), align: 4 };
      case 'u64': case 's64': case 'f64': return { size: archSize(8, 0), align: 8 };
      case 'string': return { size: archSize(0, 2), align: 'ptr' };
      default: {
        if (!env.has(expr)) throw new Error(`unknown type ${expr}`);
        return env.get(expr);
      }
    }
  }
  switch (expr.k) {
    case 'list': return { size: archSize(0, 2), align: 'ptr' };
    case 'option': return calcVariant(2, [evalType(expr.t, env, exportedIfaces)]);
    case 'result': return calcVariant(2, [
      expr.ok ? evalType(expr.ok, env, exportedIfaces) : null,
      expr.err ? evalType(expr.err, env, exportedIfaces) : null,
    ]);
    case 'tuple': return calcRecord(expr.ts.map((t) => evalType(t, env, exportedIfaces)));
    case 'record': return calcRecord(expr.fields.map(([, t]) => evalType(t, env, exportedIfaces)));
    case 'variant': return calcVariant(expr.cases.length, expr.cases.map(([, t]) => (t ? evalType(t, env, exportedIfaces) : null)));
    case 'enum': return calcVariant(expr.cases.length, []);
    case 'flags': {
      const n = expr.flags.length;
      if (n <= 8) return { size: archSize(1, 0), align: 1 };
      if (n <= 16) return { size: archSize(2, 0), align: 2 };
      const words = Math.ceil(n / 32);
      return { size: archSize(words * 4, 0), align: 4 };
    }
    case 'own': return { size: archSize(4, 0), align: 4 };
    case 'borrow': {
      // borrow_is_rep: true if resource's defining interface is exported by the world
      const ownerIface = expr.ownerIface;
      if (exportedIfaces.has(ownerIface)) {
        return { size: archSize(0, 1), align: 'ptr' };
      }
      return { size: archSize(4, 0), align: 4 };
    }
    case 'alias': return evalType(expr.t, env, exportedIfaces);
    case 'resource': return { resource: true };
    default: throw new Error(`unknown expr kind ${expr.k}`);
  }
}

function fmtWitType(expr) {
  if (typeof expr === 'string') return expr;
  switch (expr.k) {
    case 'list': return `list<${fmtWitType(expr.t)}>`;
    case 'option': return `option<${fmtWitType(expr.t)}>`;
    case 'result': {
      if (expr.ok && expr.err) return `result<${fmtWitType(expr.ok)}, ${fmtWitType(expr.err)}>`;
      if (expr.ok) return `result<${fmtWitType(expr.ok)}>`;
      if (expr.err) return `result<_, ${fmtWitType(expr.err)}>`;
      return 'result';
    }
    case 'tuple': return `tuple<${expr.ts.map(fmtWitType).join(', ')}>`;
    case 'own': return `own<${expr.res}>`;
    case 'borrow': return `borrow<${expr.res}>`;
    default: throw new Error(`cannot fmt inline ${expr.k}`);
  }
}

// Build one complete WASI-style WIT package (3 interfaces + 1 world) and compute its exact oracle metadata
function makeWitPackage(idx) {
  const domains = [
    'http', 'sockets', 'filesystem', 'streams', 'keyvalue', 'messaging',
    'blobstore', 'sql', 'crypto', 'telemetry', 'scheduler', 'cache',
  ];
  const dom = domains[idx % domains.length];
  const maj = Math.floor(idx / 12);
  const min = (idx % 12) + 1;
  const patch = (idx * 3) % 7;
  const pkgName = `acme:${dom}-${idx}@${maj}.${min}.${patch}`;

  const extraFlagCount = 5 + (idx % 15); // 5..19 flags -> tests U8, U16, U32(1)
  const flagNames = [];
  for (let f = 0; f < extraFlagCount; f++) flagNames.push(`cap-${f}`);

  const enumCount = 4 + (idx % 5);
  const enumCases = [];
  for (let e = 0; e < enumCount; e++) enumCases.push(`code-${e}`);

  const extraFieldTy = ['u8', 'u16', 'u32', 'u64', 'f32', 'f64', 'char', 'string'][idx % 8];
  const extraPayloadTy = ['u16', 'u64', 'string', 'bool', 'f64', 'u32'][idx % 6];

  // Exported interfaces set in world `service`: `handler` is exported; `types` and `store` are imported.
  const exportedIfaces = new Set(['handler']);

  // --- Interface 1: `types` (imported by world) ---
  const typesEnv = new Map();
  const typesDefs = [
    ['status-code', { k: 'enum', cases: enumCases }],
    ['permissions', { k: 'flags', flags: flagNames }],
    ['timestamp', { k: 'record', fields: [['seconds', 'u64'], ['nanoseconds', 'u32'], ['tz-offset', 's16'], ['utc', 'bool']] }],
    ['header-pair', { k: 'tuple', ts: ['string', { k: 'list', t: 'u8' }] }],
    ['envelope', {
      k: 'record',
      fields: [
        ['version', 'u8'],
        ['id', 'u64'],
        ['tag', extraFieldTy],
        ['created', 'timestamp'],
        ['perms', 'permissions'],
        ['headers', { k: 'list', t: 'header-pair' }],
        ['trace-id', { k: 'option', t: 'string' }],
      ],
    }],
    ['error-info', {
      k: 'variant',
      cases: [
        ['timeout', 'u64'],
        ['invalid-input', 'string'],
        ['io-failure', { k: 'tuple', ts: ['u32', 'string'] }],
        ['payload-mismatch', extraPayloadTy],
        ['cancelled', null],
        ['denied', null],
      ],
    }],
    ['outcome', { k: 'alias', t: { k: 'result', ok: 'envelope', err: 'error-info' } }],
    ['bytes-chunk', { k: 'alias', t: { k: 'list', t: 'u8' } }],
    ['opt-timestamp', { k: 'alias', t: { k: 'option', t: 'timestamp' } }],
  ];
  for (const [name, def] of typesDefs) {
    typesEnv.set(name, evalType(def, typesEnv, exportedIfaces));
  }
  const typesFuncs = [
    { name: 'now', params: [], hasResult: 1, sig: 'now: func() -> timestamp;' },
    { name: 'validate-envelope', params: ['env', 'strict'], hasResult: 1, sig: 'validate-envelope: func(env: envelope, strict: bool) -> result<u32, error-info>;' },
    { name: 'merge-permissions', params: ['a', 'b'], hasResult: 1, sig: 'merge-permissions: func(a: permissions, b: permissions) -> permissions;' },
  ];

  // --- Interface 2: `store` (imported by world; owns `bucket` resource -> borrow is handle u32!) ---
  const storeEnv = new Map();
  storeEnv.set('envelope', typesEnv.get('envelope'));
  storeEnv.set('error-info', typesEnv.get('error-info'));
  storeEnv.set('perms-mask', typesEnv.get('permissions'));
  storeEnv.set('timestamp', typesEnv.get('timestamp'));

  const storeDefs = [
    ['bucket', { k: 'resource' }],
    ['bucket-own', { k: 'alias', t: { k: 'own', res: 'bucket' } }],
    ['bucket-borrow', { k: 'alias', t: { k: 'borrow', res: 'bucket', ownerIface: 'store' } }],
    ['entry-meta', {
      k: 'record',
      fields: [
        ['key', 'string'],
        ['size', 'u64'],
        ['etag', { k: 'option', t: 'string' }],
        ['updated', 'timestamp'],
        ['mask', 'perms-mask'],
      ],
    }],
    ['batch-result', {
      k: 'variant',
      cases: [
        ['complete', { k: 'list', t: 'entry-meta' }],
        ['partial', { k: 'tuple', ts: ['u32', 'error-info'] }],
        ['empty', null],
      ],
    }],
  ];
  // Note: `use types.{...}` also adds imported type aliases into `store.types`!
  // Wait: let's track `use`d types accurately because both wit-parser Rust and Blood insert `use`d names into `iface.types`!
  const storeTypeEntries = [
    ['envelope', typesEnv.get('envelope')],
    ['error-info', typesEnv.get('error-info')],
    ['perms-mask', typesEnv.get('permissions')],
    ['timestamp', typesEnv.get('timestamp')],
  ];
  for (const [name, def] of storeDefs) {
    const info = evalType(def, storeEnv, exportedIfaces);
    storeEnv.set(name, info);
    storeTypeEntries.push([name, info]);
  }
  const storeFuncs = [
    { name: '[constructor]bucket', params: ['name', 'mask'], hasResult: 1 },
    { name: '[method]bucket.get', params: ['self', 'key'], hasResult: 1 },
    { name: '[method]bucket.put', params: ['self', 'key', 'env'], hasResult: 1 },
    { name: '[method]bucket.delete', params: ['self', 'key'], hasResult: 0 },
    { name: '[static]bucket.open-default', params: ['prefix'], hasResult: 1 },
    { name: 'list-entries', params: ['b', 'limit'], hasResult: 1 },
  ];

  // --- Interface 3: `handler` (exported by world; owns `session` resource -> borrow_is_rep = true -> Pointer!) ---
  const handlerEnv = new Map();
  handlerEnv.set('envelope', typesEnv.get('envelope'));
  handlerEnv.set('error-info', typesEnv.get('error-info'));
  handlerEnv.set('status-code', typesEnv.get('status-code'));
  handlerEnv.set('bucket', storeEnv.get('bucket'));

  const handlerTypeEntries = [
    ['envelope', typesEnv.get('envelope')],
    ['error-info', typesEnv.get('error-info')],
    ['status-code', typesEnv.get('status-code')],
    ['bucket', storeEnv.get('bucket')],
  ];
  const handlerDefs = [
    ['session', { k: 'resource' }],
    ['session-own', { k: 'alias', t: { k: 'own', res: 'session' } }],
    ['session-borrow', { k: 'alias', t: { k: 'borrow', res: 'session', ownerIface: 'handler' } }],
    ['dispatch-req', {
      k: 'record',
      fields: [
        ['req-id', 'u64'],
        ['priority', 'u8'],
        ['code', 'status-code'],
        ['payload', 'envelope'],
        ['retries', 'u16'],
      ],
    }],
    ['dispatch-resp', {
      k: 'record',
      fields: [
        ['ok', 'bool'],
        ['elapsed-us', 'u64'],
        ['body', { k: 'list', t: 'u8' }],
        ['next-cursor', { k: 'option', t: 'u64' }],
      ],
    }],
  ];
  for (const [name, def] of handlerDefs) {
    const info = evalType(def, handlerEnv, exportedIfaces);
    handlerEnv.set(name, info);
    handlerTypeEntries.push([name, info]);
  }
  const handlerFuncs = [
    { name: '[constructor]session', params: ['id'], hasResult: 1 },
    { name: '[method]session.handle', params: ['self', 'req'], hasResult: 1 },
    { name: '[method]session.close', params: ['self'], hasResult: 0 },
    { name: 'process-with-store', params: ['sess', 'b', 'req'], hasResult: 1 },
  ];

  // Render WIT source
  const wit = `/// Package ${pkgName} — deterministic Component Model benchmark suite #${idx}
package ${pkgName};

/* Core domain types for ${dom} service */
interface types {
    /// Status code enumeration
    enum status-code {
        ${enumCases.join(',\n        ')},
    }

    flags permissions {
        ${flagNames.join(',\n        ')},
    }

    record timestamp {
        seconds: u64,
        nanoseconds: u32,
        tz-offset: s16,
        utc: bool,
    }

    type header-pair = tuple<string, list<u8>>;

    record envelope {
        version: u8,
        id: u64,
        tag: ${extraFieldTy},
        created: timestamp,
        perms: permissions,
        headers: list<header-pair>,
        trace-id: option<string>,
    }

    variant error-info {
        timeout(u64),
        invalid-input(string),
        io-failure(tuple<u32, string>),
        payload-mismatch(${extraPayloadTy}),
        cancelled,
        denied,
    }

    type outcome = result<envelope, error-info>;
    type bytes-chunk = list<u8>;
    type opt-timestamp = option<timestamp>;

    now: func() -> timestamp;
    validate-envelope: func(env: envelope, strict: bool) -> result<u32, error-info>;
    merge-permissions: func(a: permissions, b: permissions) -> permissions;
}

interface store {
    use types.{envelope, error-info, permissions as perms-mask, timestamp};

    resource bucket {
        constructor(name: string, mask: perms-mask);
        get: func(key: string) -> result<option<envelope>, error-info>;
        put: func(key: string, env: envelope) -> result<_, error-info>;
        delete: func(key: string);
        open-default: static func(prefix: string) -> bucket;
    }

    type bucket-own = own<bucket>;
    type bucket-borrow = borrow<bucket>;

    record entry-meta {
        key: string,
        size: u64,
        etag: option<string>,
        updated: timestamp,
        mask: perms-mask,
    }

    variant batch-result {
        complete(list<entry-meta>),
        partial(tuple<u32, error-info>),
        empty,
    }

    list-entries: func(b: borrow<bucket>, limit: u32) -> batch-result;
}

interface handler {
    use types.{envelope, error-info, status-code};
    use store.{bucket};

    resource session {
        constructor(id: u64);
        handle: func(req: dispatch-req) -> result<dispatch-resp, error-info>;
        close: func();
    }

    type session-own = own<session>;
    type session-borrow = borrow<session>;

    record dispatch-req {
        req-id: u64,
        priority: u8,
        code: status-code,
        payload: envelope,
        retries: u16,
    }

    record dispatch-resp {
        ok: bool,
        elapsed-us: u64,
        body: list<u8>,
        next-cursor: option<u64>,
    }

    process-with-store: func(sess: borrow<session>, b: borrow<bucket>, req: dispatch-req) -> result<dispatch-resp, error-info>;
}

world service {
    import types;
    import store;
    import log-metric: func(name: string, value: u64, tags: list<string>);
    export handler;
    export health-check: func(verbose: bool) -> result<string, u32>;
}
`;

  const ifaces = [
    { name: 'types', types: typesDefs.map(([n]) => [n, typesEnv.get(n)]), funcs: typesFuncs },
    { name: 'store', types: storeTypeEntries, funcs: storeFuncs },
    { name: 'handler', types: handlerTypeEntries, funcs: handlerFuncs },
  ];
  const worlds = [
    { name: 'service', imports: 3, exports: 2 },
  ];
  return { wit, ifaces, worlds };
}

const packages = [];
let oracleHash = FNV_OFFSET;

// 32 diverse WIT packages (~95 KB total)
for (let i = 0; i < 32; i++) {
  const pkg = makeWitPackage(i);
  packages.push(pkg.wit);

  const totalNamedTypes = pkg.ifaces.reduce((a, x) => a + x.types.length, 0);
  const totalFuncs = pkg.ifaces.reduce((a, x) => a + x.funcs.length, 0);

  oracleHash = mix(oracleHash, pkg.ifaces.length);
  oracleHash = mix(oracleHash, pkg.worlds.length);
  oracleHash = mix(oracleHash, totalNamedTypes);
  oracleHash = mix(oracleHash, totalFuncs);

  // Sort interfaces by name (byte-wise lexicographical)
  const sortedIfaces = [...pkg.ifaces].sort((a, b) => cmpBytes(a.name, b.name));
  for (const iface of sortedIfaces) {
    oracleHash = foldStr(oracleHash, iface.name);
    oracleHash = mix(oracleHash, iface.types.length);
    oracleHash = mix(oracleHash, iface.funcs.length);

    const sortedTypes = [...iface.types].sort((a, b) => cmpBytes(a[0], b[0]));
    for (const [tname, info] of sortedTypes) {
      oracleHash = foldStr(oracleHash, tname);
      if (info.resource) {
        oracleHash = mix(oracleHash, 1);
      } else {
        oracleHash = mix(oracleHash, 0);
        oracleHash = mix(oracleHash, sizeW32(info.size));
        oracleHash = mix(oracleHash, alignW32(info.align));
        oracleHash = mix(oracleHash, sizeW64(info.size));
        oracleHash = mix(oracleHash, alignW64(info.align));
      }
    }

    const sortedFuncs = [...iface.funcs].sort((a, b) => cmpBytes(a.name, b.name));
    for (const f of sortedFuncs) {
      oracleHash = foldStr(oracleHash, f.name);
      oracleHash = mix(oracleHash, f.params.length);
      oracleHash = mix(oracleHash, f.hasResult);
    }
  }

  const sortedWorlds = [...pkg.worlds].sort((a, b) => cmpBytes(a.name, b.name));
  for (const w of sortedWorlds) {
    oracleHash = foldStr(oracleHash, w.name);
    oracleHash = mix(oracleHash, w.imports);
    oracleHash = mix(oracleHash, w.exports);
  }
}
oracleHash = mix(oracleHash, packages.length);

const payload = Buffer.from(packages.join('\0'), 'utf8');
const outPath = join(__dirname, 'fixture.bin');
writeFileSync(outPath, payload);

const sha = createHash('sha256').update(payload).digest('hex');
console.log(
  JSON.stringify(
    {
      slug: '74-wit-parser',
      packages: packages.length,
      bytes: payload.length,
      sha256: sha,
      oracle_fnv1a_hex: '0x' + oracleHash.toString(16).padStart(16, '0'),
      oracle_fnv1a_dec: oracleHash.toString(10),
    },
    null,
    2,
  ),
);

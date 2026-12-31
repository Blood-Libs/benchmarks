#!/usr/bin/env node
// Deterministic fixture generator & independent JS wire oracle for
// 142-zvariant-dbus (D-Bus Wire Format v0.27 LE/BE + GLib GVariant LE/BE).
//
// Produces `_bench/142-zvariant-dbus/fixture.bin` containing 600 framed records:
//   (format: u8 [0=DBus, 1=GVariant], endian: u8 [0=LE, 1=BE], kind: u8 [0..3],
//    len: u32_be, payload[len])
//
// Zero randomness (`Math.random()` never used), zero timestamps.

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_PATH = path.join(__dirname, "fixture.bin");

// ---------------------------------------------------------------------------
// Deterministic xorshift64* PRNG
// ---------------------------------------------------------------------------
const MASK64 = 0xffff_ffff_ffff_ffffn;
let rngState = 0x9e37_79b9_7f4a_7c15n;

function nextU64() {
  let x = rngState;
  x ^= x >> 12n;
  x ^= (x << 25n) & MASK64;
  x ^= x >> 27n;
  rngState = x;
  return (x * 0x2545_f491_4f6c_dd1dn) & MASK64;
}

function nextU32() {
  return Number(nextU64() & 0xffff_ffffn);
}

function nextRange(n) {
  return nextU32() % n;
}

// ---------------------------------------------------------------------------
// Exact FNV-1a 64-bit contract (identical to Blood & Rust kernels)
// ---------------------------------------------------------------------------
const FNV_OFFSET = 0xcbf2_9ce4_8422_2325n;
const FNV_PRIME = 0x0100_0000_01b3n;
const REJECTED = 0xdead_beef_dead_beefn;

function mix(h, v) {
  return ((h ^ (v & MASK64)) * FNV_PRIME) & MASK64;
}

function foldBytes(h, bytes) {
  for (let i = 0; i < bytes.length; i++) {
    h = ((h ^ BigInt(bytes[i])) * FNV_PRIME) & MASK64;
  }
  return h;
}

const enc = new TextEncoder();

function foldStr(h, s) {
  const b = enc.encode(s);
  h = mix(h, BigInt(b.length));
  return foldBytes(h, b);
}

const f64Buf = new ArrayBuffer(8);
const f64View = new DataView(f64Buf);

function f64ToBits(v) {
  f64View.setFloat64(0, v, true);
  return f64View.getBigUint64(0, true);
}

function foldVariant(h, v) {
  switch (v.sig) {
    case "s":
      h = mix(h, 115n);
      return foldStr(h, v.val);
    case "o":
      h = mix(h, 111n);
      return foldStr(h, v.val);
    case "g":
      h = mix(h, 103n);
      return foldStr(h, v.val);
    case "u":
      h = mix(h, 117n);
      return mix(h, BigInt(v.val >>> 0));
    case "i":
      h = mix(h, 105n);
      return mix(h, BigInt(v.val >>> 0));
    case "t":
      h = mix(h, 116n);
      return mix(h, v.val & MASK64);
    case "b":
      h = mix(h, 98n);
      return mix(h, v.val ? 1n : 0n);
    case "d":
      h = mix(h, 100n);
      return mix(h, f64ToBits(v.val));
    case "as": {
      h = mix(h, 0x6173n);
      for (const item of v.val) {
        h = foldStr(h, item);
      }
      return mix(h, BigInt(v.val.length));
    }
    case "ay": {
      h = mix(h, 0x6179n);
      h = mix(h, BigInt(v.val.length));
      return foldBytes(h, v.val);
    }
    default:
      throw new Error(`unsupported variant sig: ${v.sig}`);
  }
}

function foldAsv(h, entries) {
  for (const [k, v] of entries) {
    h = foldStr(h, k);
    h = foldVariant(h, v);
  }
  return mix(h, BigInt(entries.length));
}

function foldRecordValue(h, kind, obj) {
  if (kind === 0) {
    return foldAsv(h, obj);
  } else if (kind === 1) {
    h = foldStr(h, obj.name);
    h = mix(h, BigInt(obj.pid >>> 0));
    h = mix(h, obj.monotonic_us & MASK64);
    h = mix(h, obj.realtime_us & MASK64);
    return foldAsv(h, obj.props);
  } else if (kind === 2) {
    for (const e of obj) {
      h = foldStr(h, e.unit);
      h = foldStr(h, e.desc);
      h = mix(h, BigInt(e.job_id >>> 0));
      h = mix(h, BigInt(e.flags & 0xffff));
    }
    return mix(h, BigInt(obj.length));
  } else if (kind === 3) {
    h = foldStr(h, obj.path);
    h = foldStr(h, obj.label);
    h = foldStr(h, obj.sig);
    h = mix(h, BigInt(obj.tag & 0xff));
    h = mix(h, obj.active ? 1n : 0n);
    h = mix(h, BigInt(obj.temp_i16 & 0xffff));
    h = mix(h, BigInt(obj.port_u16 & 0xffff));
    h = mix(h, BigInt(obj.delta_i32 >>> 0));
    h = mix(h, BigInt.asUintN(64, obj.offset_i64));
    h = mix(h, obj.counter_u64 & MASK64);
    return mix(h, f64ToBits(obj.ratio_f64));
  }
  throw new Error(`unknown kind ${kind}`);
}

// ---------------------------------------------------------------------------
// Growable ByteWriter
// ---------------------------------------------------------------------------
class ByteWriter {
  constructor(le) {
    this.le = le;
    this.arr = [];
  }
  get len() {
    return this.arr.length;
  }
  pad(align) {
    if (align <= 1) return;
    const rem = this.arr.length & (align - 1);
    if (rem !== 0) {
      const p = align - rem;
      for (let i = 0; i < p; i++) this.arr.push(0);
    }
  }
  u8(v) {
    this.arr.push(v & 0xff);
  }
  u16(v) {
    const x = v & 0xffff;
    if (this.le) {
      this.arr.push(x & 0xff, (x >>> 8) & 0xff);
    } else {
      this.arr.push((x >>> 8) & 0xff, x & 0xff);
    }
  }
  u32(v) {
    const x = v >>> 0;
    if (this.le) {
      this.arr.push(x & 0xff, (x >>> 8) & 0xff, (x >>> 16) & 0xff, (x >>> 24) & 0xff);
    } else {
      this.arr.push((x >>> 24) & 0xff, (x >>> 16) & 0xff, (x >>> 8) & 0xff, x & 0xff);
    }
  }
  patchU32(at, v) {
    const x = v >>> 0;
    if (this.le) {
      this.arr[at] = x & 0xff;
      this.arr[at + 1] = (x >>> 8) & 0xff;
      this.arr[at + 2] = (x >>> 16) & 0xff;
      this.arr[at + 3] = (x >>> 24) & 0xff;
    } else {
      this.arr[at] = (x >>> 24) & 0xff;
      this.arr[at + 1] = (x >>> 16) & 0xff;
      this.arr[at + 2] = (x >>> 8) & 0xff;
      this.arr[at + 3] = x & 0xff;
    }
  }
  u64(v) {
    const x = BigInt.asUintN(64, v);
    const bytes = [];
    for (let i = 0; i < 8; i++) {
      bytes.push(Number((x >> BigInt(i * 8)) & 0xffn));
    }
    if (this.le) {
      for (let i = 0; i < 8; i++) this.arr.push(bytes[i]);
    } else {
      for (let i = 7; i >= 0; i--) this.arr.push(bytes[i]);
    }
  }
  bytes(b) {
    for (let i = 0; i < b.length; i++) this.arr.push(b[i]);
  }
  framingOffset(off, width) {
    // GVariant framing offsets are ALWAYS Little-Endian
    const x = off >>> 0;
    if (width === 1) {
      this.arr.push(x & 0xff);
    } else if (width === 2) {
      this.arr.push(x & 0xff, (x >>> 8) & 0xff);
    } else if (width === 4) {
      this.arr.push(x & 0xff, (x >>> 8) & 0xff, (x >>> 16) & 0xff, (x >>> 24) & 0xff);
    } else {
      throw new Error(`unexpected framing width ${width}`);
    }
  }
  toUint8Array() {
    return Uint8Array.from(this.arr);
  }
}

function framingWidthForBare(bareLen, numOffsets) {
  if (bareLen + numOffsets <= 255) return 1;
  if (bareLen + numOffsets * 2 <= 65535) return 2;
  return 4;
}

// ---------------------------------------------------------------------------
// D-Bus Wire Format Encoder (Specification v0.27)
// ---------------------------------------------------------------------------
function dbusWriteStr(w, s) {
  const b = enc.encode(s);
  w.pad(4);
  w.u32(b.length);
  w.bytes(b);
  w.u8(0);
}

function dbusWriteSig(w, s) {
  const b = enc.encode(s);
  w.u8(b.length);
  w.bytes(b);
  w.u8(0);
}

function dbusWriteVariant(w, v) {
  dbusWriteSig(w, v.sig);
  switch (v.sig) {
    case "s":
    case "o":
      dbusWriteStr(w, v.val);
      break;
    case "g":
      dbusWriteSig(w, v.val);
      break;
    case "u":
    case "i":
      w.pad(4);
      w.u32(v.val >>> 0);
      break;
    case "t":
      w.pad(8);
      w.u64(v.val);
      break;
    case "b":
      w.pad(4);
      w.u32(v.val ? 1 : 0);
      break;
    case "d":
      w.pad(8);
      w.u64(f64ToBits(v.val));
      break;
    case "as": {
      w.pad(4);
      const lenPos = w.len;
      w.u32(0);
      w.pad(4);
      const start = w.len;
      for (const s of v.val) dbusWriteStr(w, s);
      w.patchU32(lenPos, w.len - start);
      break;
    }
    case "ay": {
      w.pad(4);
      w.u32(v.val.length);
      w.bytes(v.val);
      break;
    }
    default:
      throw new Error(`dbus unsupported variant ${v.sig}`);
  }
}

function dbusWriteAsv(w, entries) {
  w.pad(4);
  const lenPos = w.len;
  w.u32(0);
  w.pad(8);
  const start = w.len;
  for (const [k, v] of entries) {
    w.pad(8);
    dbusWriteStr(w, k);
    dbusWriteVariant(w, v);
  }
  w.patchU32(lenPos, w.len - start);
}

function encodeDbus(kind, obj, le) {
  const w = new ByteWriter(le);
  if (kind === 0) {
    dbusWriteAsv(w, obj);
  } else if (kind === 1) {
    w.pad(8);
    dbusWriteStr(w, obj.name);
    w.pad(4);
    w.u32(obj.pid);
    w.pad(8);
    w.u64(obj.monotonic_us);
    w.u64(obj.realtime_us);
    dbusWriteAsv(w, obj.props);
  } else if (kind === 2) {
    w.pad(4);
    const lenPos = w.len;
    w.u32(0);
    w.pad(8);
    const start = w.len;
    for (const e of obj) {
      w.pad(8);
      dbusWriteStr(w, e.unit);
      dbusWriteStr(w, e.desc);
      w.pad(4);
      w.u32(e.job_id);
      w.pad(2);
      w.u16(e.flags);
    }
    w.patchU32(lenPos, w.len - start);
  } else if (kind === 3) {
    w.pad(8);
    dbusWriteStr(w, obj.path);
    dbusWriteStr(w, obj.label);
    dbusWriteSig(w, obj.sig);
    w.u8(obj.tag);
    w.pad(4);
    w.u32(obj.active ? 1 : 0);
    w.pad(2);
    w.u16(obj.temp_i16 & 0xffff);
    w.pad(2);
    w.u16(obj.port_u16);
    w.pad(4);
    w.u32(obj.delta_i32 >>> 0);
    w.pad(8);
    w.u64(obj.offset_i64);
    w.u64(obj.counter_u64);
    w.u64(f64ToBits(obj.ratio_f64));
  }
  return w.toUint8Array();
}

// ---------------------------------------------------------------------------
// GLib GVariant Wire Format Encoder
// ---------------------------------------------------------------------------
function gvWriteStr(w, s) {
  w.bytes(enc.encode(s));
  w.u8(0);
}

function gvWriteVariant(w, v) {
  w.pad(8);
  switch (v.sig) {
    case "s":
    case "o":
    case "g":
      gvWriteStr(w, v.val);
      break;
    case "u":
    case "i":
      w.u32(v.val >>> 0);
      break;
    case "t":
      w.u64(v.val);
      break;
    case "b":
      w.u8(v.val ? 1 : 0);
      break;
    case "d":
      w.u64(f64ToBits(v.val));
      break;
    case "as": {
      if (v.val.length > 0) {
        const start = w.len;
        const offs = [];
        for (const s of v.val) {
          gvWriteStr(w, s);
          offs.push(w.len - start);
        }
        const width = framingWidthForBare(w.len - start, offs.length);
        for (const o of offs) w.framingOffset(o, width);
      }
      break;
    }
    case "ay":
      w.bytes(v.val);
      break;
    default:
      throw new Error(`gv unsupported variant ${v.sig}`);
  }
  w.u8(0);
  w.bytes(enc.encode(v.sig));
}

function gvWriteAsv(w, entries) {
  w.pad(8);
  if (entries.length === 0) return;
  const arrStart = w.len;
  const arrOffs = [];
  for (const [k, v] of entries) {
    w.pad(8);
    const entryStart = w.len;
    gvWriteStr(w, k);
    const keyEndRel = w.len - entryStart;
    gvWriteVariant(w, v);
    const entryBare = w.len - entryStart;
    if (entryBare === 255) throw new Error("unexpected 255B dict entry boundary");
    const kw = framingWidthForBare(entryBare, 1);
    w.framingOffset(keyEndRel, kw);
    arrOffs.push(w.len - arrStart);
  }
  const aw = framingWidthForBare(w.len - arrStart, arrOffs.length);
  for (const o of arrOffs) w.framingOffset(o, aw);
}

function encodeGVariant(kind, obj, le) {
  const w = new ByteWriter(le);
  if (kind === 0) {
    gvWriteAsv(w, obj);
  } else if (kind === 1) {
    // (su(tt)a{sv}): align 8; var non-last = [name]; last = a{sv}
    w.pad(8);
    const sStart = w.len;
    gvWriteStr(w, obj.name);
    const nameEndRel = w.len - sStart;
    w.pad(4);
    w.u32(obj.pid);
    w.pad(8);
    w.u64(obj.monotonic_us);
    w.u64(obj.realtime_us);
    gvWriteAsv(w, obj.props);
    const sw = framingWidthForBare(w.len - sStart, 1);
    w.framingOffset(nameEndRel, sw);
  } else if (kind === 2) {
    // a(ssuq): align 4; variable elements
    w.pad(4);
    if (obj.length > 0) {
      const arrStart = w.len;
      const arrOffs = [];
      for (const e of obj) {
        w.pad(4);
        const eStart = w.len;
        gvWriteStr(w, e.unit);
        const off0 = w.len - eStart;
        gvWriteStr(w, e.desc);
        const off1 = w.len - eStart;
        w.pad(4);
        w.u32(e.job_id);
        w.pad(2);
        w.u16(e.flags);
        const sw = framingWidthForBare(w.len - eStart, 2);
        // Struct offsets written in REVERSE order: [off1, off0]
        w.framingOffset(off1, sw);
        w.framingOffset(off0, sw);
        arrOffs.push(w.len - arrStart);
      }
      const aw = framingWidthForBare(w.len - arrStart, arrOffs.length);
      for (const o of arrOffs) w.framingOffset(o, aw);
    }
  } else if (kind === 3) {
    // (osgybnqixtd): align 8; var non-last = [path, label, sig] -> reversed [off2, off1, off0]
    w.pad(8);
    const sStart = w.len;
    gvWriteStr(w, obj.path);
    const off0 = w.len - sStart;
    gvWriteStr(w, obj.label);
    const off1 = w.len - sStart;
    gvWriteStr(w, obj.sig);
    const off2 = w.len - sStart;
    w.u8(obj.tag);
    w.u8(obj.active ? 1 : 0);
    w.pad(2);
    w.u16(obj.temp_i16 & 0xffff);
    w.pad(2);
    w.u16(obj.port_u16);
    w.pad(4);
    w.u32(obj.delta_i32 >>> 0);
    w.pad(8);
    w.u64(obj.offset_i64);
    w.u64(obj.counter_u64);
    w.u64(f64ToBits(obj.ratio_f64));
    const sw = framingWidthForBare(w.len - sStart, 3);
    w.framingOffset(off2, sw);
    w.framingOffset(off1, sw);
    w.framingOffset(off0, sw);
  }
  return w.toUint8Array();
}

// ---------------------------------------------------------------------------
// Realistic Systemd / NetworkManager / Desktop Portal Data Generators
// ---------------------------------------------------------------------------
const STATES = ["active", "activating", "deactivating", "inactive", "reloading"];
const CAPS = [
  "CAP_NET_BIND_SERVICE",
  "CAP_NET_ADMIN",
  "CAP_NET_RAW",
  "CAP_SYS_ADMIN",
  "CAP_SYS_RESOURCE",
  "CAP_DAC_READ_SEARCH",
  "CAP_AUDIT_WRITE",
];
const SCHEMAS = [
  "a{sv}",
  "(su(tt)a{sv})",
  "a(ssuq)",
  "(osgybnqixtd)",
  "a{sa{sv}}",
];
const FLOATS = [0.0, 0.25, 0.5, 1.5, 3.141592653589793, -12.75, 99.875, -0.0625, 1024.125];
const SERVICES = [
  "systemd-journald.service",
  "systemd-networkd.service",
  "systemd-resolved.service",
  "NetworkManager.service",
  "dbus-broker.service",
  "xdg-desktop-portal.service",
  "pipewire-pulse.service",
  "polkit.service",
];

function makeHashBytes(idx, len) {
  const out = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    // Deliberately include 0x00 bytes to test GVariant backwards NUL scanning
    out[i] = (i === 3 && (idx & 1) === 0) ? 0 : (nextU32() & 0xff);
  }
  return out;
}

function makeFullProps(idx) {
  const capCount = 2 + (idx % 3);
  const caps = [];
  for (let c = 0; c < capCount; c++) caps.push(CAPS[(idx + c) % CAPS.length]);
  // Strictly ascending lexicographical key order (ASCII/UTF-8)
  return [
    ["ActiveState", { sig: "s", val: STATES[idx % STATES.length] }],
    ["BytesIn", { sig: "t", val: 1_048_576n + BigInt(idx) * 7919n + (nextU64() & 0xfffffn) }],
    ["Capabilities", { sig: "as", val: caps }],
    ["CpuQuota", { sig: "d", val: FLOATS[idx % FLOATS.length] }],
    ["Description", { sig: "s", val: `Managed unit #${idx} (${SERVICES[idx % SERVICES.length]})` }],
    ["Enabled", { sig: "b", val: (idx & 1) === 0 }],
    ["ExitCode", { sig: "i", val: ((idx % 5) - 2) * 15 }],
    ["Hash", { sig: "ay", val: makeHashBytes(idx, 8 + (idx % 9)) }],
    ["MainPID", { sig: "u", val: 1000 + (nextU32() % 60000) }],
    ["ObjectPath", { sig: "o", val: `/org/freedesktop/systemd1/unit/worker_${idx}_2eservice` }],
    ["Schema", { sig: "g", val: SCHEMAS[idx % SCHEMAS.length] }],
  ];
}

function makeServiceRecord(idx) {
  const capCount = 1 + (idx % 3);
  const caps = [];
  for (let c = 0; c < capCount; c++) caps.push(CAPS[(idx + c * 2) % CAPS.length]);
  return {
    name: `${SERVICES[idx % SERVICES.length]}@${idx}`,
    pid: 2000 + (nextU32() % 50000),
    monotonic_us: 10_000_000n + BigInt(idx) * 123_457n,
    realtime_us: 1_735_600_000_000_000n + BigInt(idx) * 1_000_003n,
    props: [
      ["Active", { sig: "b", val: (idx % 3) !== 0 }],
      ["Caps", { sig: "as", val: caps }],
      ["LoadAvg", { sig: "d", val: FLOATS[(idx + 2) % FLOATS.length] }],
      ["MemoryBytes", { sig: "t", val: 65_536n * BigInt(1 + (idx % 64)) }],
      ["Path", { sig: "o", val: `/org/freedesktop/NetworkManager/Devices/${idx}` }],
      ["Signature", { sig: "g", val: SCHEMAS[(idx + 1) % SCHEMAS.length] }],
      ["Token", { sig: "ay", val: makeHashBytes(idx + 7, 10) }],
    ],
  };
}

function makeUnitList(idx) {
  // Include 1 empty unit list per (format, endian) combo to verify empty-array wire parity
  // group 0 (idx 2): DBus LE, group 4 (idx 18): DBus BE,
  // group 7 (idx 30): GVariant LE, group 9 (idx 38): GVariant BE
  if (idx === 2 || idx === 18 || idx === 30 || idx === 38) {
    return [];
  }
  const n = 3 + (idx % 4);
  const out = [];
  for (let j = 0; j < n; j++) {
    out.push({
      unit: `slice-${idx % 32}-${SERVICES[(idx + j) % SERVICES.length]}`,
      desc: `Worker slot ${idx}.${j} handling D-Bus IPC`,
      job_id: 100 + idx * 17 + j,
      flags: ((idx * 31 + j * 7) & 0xffff),
    });
  }
  return out;
}

function makePortalEnvelope(idx) {
  const i16raw = ((nextU32() & 0xffff) << 16) >> 16;
  const i32raw = nextU32() | 0;
  const i64raw = BigInt.asIntN(64, nextU64());
  return {
    path: idx % 17 === 0 ? "/" : `/org/freedesktop/portal/desktop/request/1_${idx}/tok_${nextRange(9999)}`,
    label: `portal-session-${idx}-${STATES[idx % STATES.length]}`,
    sig: SCHEMAS[idx % SCHEMAS.length],
    tag: nextU32() & 0xff,
    active: (idx & 1) === 1,
    temp_i16: i16raw,
    port_u16: 1024 + (nextU32() % 60000),
    delta_i32: i32raw,
    offset_i64: i64raw,
    counter_u64: nextU64(),
    ratio_f64: FLOATS[(idx + 3) % FLOATS.length],
  };
}

// ---------------------------------------------------------------------------
// Generate 600 framed records + compute independent oracle checksum
// ---------------------------------------------------------------------------
const TOTAL_RECORDS = 600;
const chunks = [];
let totalBytes = 0;
let h = FNV_OFFSET;
const counts = { dbus_le: 0, dbus_be: 0, gv_le: 0, gv_be: 0 };

for (let i = 0; i < TOTAL_RECORDS; i++) {
  const slot = Math.floor(i / 4) % 10;
  let fmt, end;
  if (slot < 4) {
    fmt = 0; end = 0; counts.dbus_le++;
  } else if (slot < 7) {
    fmt = 0; end = 1; counts.dbus_be++;
  } else if (slot < 9) {
    fmt = 1; end = 0; counts.gv_le++;
  } else {
    fmt = 1; end = 1; counts.gv_be++;
  }

  const kind = i % 4;
  let obj;
  if (kind === 0) obj = makeFullProps(i);
  else if (kind === 1) obj = makeServiceRecord(i);
  else if (kind === 2) obj = makeUnitList(i);
  else obj = makePortalEnvelope(i);

  const le = end === 0;
  const payload = fmt === 0 ? encodeDbus(kind, obj, le) : encodeGVariant(kind, obj, le);

  const hdr = new Uint8Array(7);
  hdr[0] = fmt;
  hdr[1] = end;
  hdr[2] = kind;
  hdr[3] = (payload.length >>> 24) & 0xff;
  hdr[4] = (payload.length >>> 16) & 0xff;
  hdr[5] = (payload.length >>> 8) & 0xff;
  hdr[6] = payload.length & 0xff;

  chunks.push(hdr, payload);
  totalBytes += 7 + payload.length;

  h = mix(h, BigInt(fmt));
  h = mix(h, BigInt(end));
  h = mix(h, BigInt(kind));
  h = mix(h, BigInt(payload.length));
  h = foldRecordValue(h, kind, obj);
}

h = mix(h, BigInt(TOTAL_RECORDS));
if (h === REJECTED) h ^= 1n;

const outBuf = Buffer.concat(chunks, totalBytes);
fs.writeFileSync(OUT_PATH, outBuf);

const sha256 = crypto.createHash("sha256").update(outBuf).digest("hex");
console.log(`Generated ${OUT_PATH}`);
console.log(`Records: ${TOTAL_RECORDS} (dbus_le=${counts.dbus_le}, dbus_be=${counts.dbus_be}, gv_le=${counts.gv_le}, gv_be=${counts.gv_be})`);
console.log(`Size:    ${outBuf.length} bytes (${(outBuf.length / 1024).toFixed(1)} KiB)`);
console.log(`SHA-256: ${sha256}`);
console.log(`Oracle:  0x${h.toString(16).padStart(16, "0")} (${h.toString(10)})`);

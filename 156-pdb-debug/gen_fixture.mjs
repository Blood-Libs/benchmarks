#!/usr/bin/env node
// Deterministic Microsoft PDB / MSF v7.00 fixture generator (~220 KiB) + independent wire oracle
// for Project #156 (`pdb_debug` v0.1.0 vs Rust `pdb` 0.8.0).
// No Math.random(), no wall-clock timestamps — bit-for-bit deterministic across runs.

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_PATH = path.join(__dirname, "fixture.bin");

// Deterministic xorshift32 PRNG
function makeRng(seed) {
  let s = seed >>> 0;
  return () => {
    s ^= (s << 13) >>> 0;
    s ^= s >>> 17;
    s ^= (s << 5) >>> 0;
    return s >>> 0;
  };
}

class ByteWriter {
  constructor() {
    this.chunks = [];
    this.len = 0;
  }
  u8(v) {
    const b = Buffer.allocUnsafe(1);
    b.writeUInt8(v & 0xff, 0);
    this.chunks.push(b);
    this.len += 1;
  }
  u16(v) {
    const b = Buffer.allocUnsafe(2);
    b.writeUInt16LE(v & 0xffff, 0);
    this.chunks.push(b);
    this.len += 2;
  }
  i16(v) {
    const b = Buffer.allocUnsafe(2);
    b.writeInt16LE(v, 0);
    this.chunks.push(b);
    this.len += 2;
  }
  u32(v) {
    const b = Buffer.allocUnsafe(4);
    b.writeUInt32LE(v >>> 0, 0);
    this.chunks.push(b);
    this.len += 4;
  }
  i32(v) {
    const b = Buffer.allocUnsafe(4);
    b.writeInt32LE(v | 0, 0);
    this.chunks.push(b);
    this.len += 4;
  }
  u64(v) {
    const b = Buffer.allocUnsafe(8);
    b.writeBigUInt64LE(BigInt.asUintN(64, BigInt(v)), 0);
    this.chunks.push(b);
    this.len += 8;
  }
  i64(v) {
    const b = Buffer.allocUnsafe(8);
    b.writeBigInt64LE(BigInt.asIntN(64, BigInt(v)), 0);
    this.chunks.push(b);
    this.len += 8;
  }
  bytes(buf) {
    const b = Buffer.from(buf);
    this.chunks.push(b);
    this.len += b.length;
  }
  cstr(str) {
    const b = Buffer.from(str, "ascii");
    this.chunks.push(b);
    this.chunks.push(Buffer.from([0]));
    this.len += b.length + 1;
  }
  padZero4() {
    const rem = this.len & 3;
    if (rem !== 0) {
      const n = 4 - rem;
      this.chunks.push(Buffer.alloc(n, 0));
      this.len += n;
    }
  }
  padCv4() {
    const rem = this.len & 3;
    if (rem !== 0) {
      const n = 4 - rem;
      const b = Buffer.allocUnsafe(n);
      for (let i = 0; i < n; i++) {
        b[i] = 0xf0 + (n - i);
      }
      this.chunks.push(b);
      this.len += n;
    }
  }
  numericUnsigned(v) {
    const bv = BigInt(v);
    if (bv < 0x8000n) {
      this.u16(Number(bv));
    } else if (bv <= 0xffffn) {
      this.u16(0x8002); // LF_USHORT
      this.u16(Number(bv));
    } else if (bv <= 0xffffffffn) {
      this.u16(0x8004); // LF_ULONG
      this.u32(Number(bv));
    } else {
      this.u16(0x800a); // LF_UQUADWORD
      this.u64(bv);
    }
  }
  numericVariant(kind, val) {
    if (kind === "direct") {
      this.u16(val);
    } else if (kind === "char") {
      this.u16(0x8000);
      this.u8(val);
    } else if (kind === "i16") {
      this.u16(0x8001);
      this.i16(val);
    } else if (kind === "u16") {
      this.u16(0x8002);
      this.u16(val);
    } else if (kind === "i32") {
      this.u16(0x8003);
      this.i32(val);
    } else if (kind === "u32") {
      this.u16(0x8004);
      this.u32(val);
    } else if (kind === "i64") {
      this.u16(0x8009);
      this.i64(val);
    } else if (kind === "u64") {
      this.u16(0x800a);
      this.u64(val);
    } else {
      throw new Error(`unknown variant kind: ${kind}`);
    }
  }
  finish() {
    return Buffer.concat(this.chunks, this.len);
  }
}

// ---------------------------------------------------------------------------
// Stream 1: PDB Info (`VC70 = 20000404`, signature, age = 3, GUID 16B, empty valid hash table)
// ---------------------------------------------------------------------------
function buildStream1PdbInfo() {
  const w = new ByteWriter();
  w.u32(20000404); // VC70
  w.u32(0x6688aacc); // signature timestamp
  w.u32(3); // age
  // 16-byte GUID (mixed-endian on disk: d1 LE, d2 LE, d3 LE, d4[8])
  const guid = Buffer.from([
    0x78, 0x56, 0x34, 0x12,
    0xcd, 0xab,
    0xef, 0xbe,
    0x90, 0x12, 0x34, 0x56, 0x78, 0x9a, 0xbc, 0xde,
  ]);
  w.bytes(guid);
  // Empty valid Named Streams Hash Table
  w.u32(0); // names_size = 0
  w.u32(0); // count = 0
  w.u32(1); // capacity = 1
  w.u32(0); // present_words = 0
  w.u32(0); // deleted_words = 0
  return w.finish();
}

// ---------------------------------------------------------------------------
// Stream 2: TPI (800 CodeView Type Records, ~105 KiB)
// ---------------------------------------------------------------------------
function buildStream2Tpi(rng) {
  const recs = new ByteWriter();
  let nextTi = 0x1000;

  function emitRecord(kind, bodyBuf) {
    const ti = nextTi++;
    const unpaddedTotal = 4 + bodyBuf.length;
    const pad = (4 - (unpaddedTotal & 3)) & 3;
    const recLen = 2 + bodyBuf.length + pad;
    recs.u16(recLen);
    recs.u16(kind);
    recs.bytes(bodyBuf);
    for (let k = pad; k > 0; k--) {
      recs.u8(0xf0 + k);
    }
    return ti;
  }

  const PRIMS = [0x0003, 0x0030, 0x0070, 0x0020, 0x0072, 0x0073, 0x0074, 0x0075, 0x0076, 0x0077, 0x0040, 0x0041];
  const SUBSYSTEMS = ["render", "physics", "audio", "network", "storage", "script", "scene", "memory", "kernel", "shader"];
  const NOUNS = ["Context", "Buffer", "Pipeline", "Handle", "State", "Descriptor", "Header", "Packet", "Node", "Table", "Cache", "Queue", "View", "Frame", "Block", "Entry"];
  const FIELD_PREFIX = ["m_flags", "m_count", "m_offset", "m_size", "m_stride", "m_handle", "m_parent", "m_state", "m_hash", "m_weight", "m_cursor", "m_limit"];

  const pickPrim = () => PRIMS[rng() % PRIMS.length];
  const pointerTypes = [];
  const arglistTypes = [];
  const procTypes = [];
  const structTypes = [];
  const enumTypes = [];
  const unionTypes = [];
  const allNonListTypes = [...PRIMS];

  // Phase A: 60 LF_MODIFIER + 70 LF_POINTER (130 records)
  for (let i = 0; i < 60; i++) {
    const bw = new ByteWriter();
    bw.u32(pickPrim());
    bw.u16(1 + (i % 5)); // const / volatile / unaligned combinations
    const ti = emitRecord(0x1001, bw.finish());
    allNonListTypes.push(ti);
  }
  for (let i = 0; i < 70; i++) {
    const bw = new ByteWriter();
    const target = allNonListTypes[rng() % allNonListTypes.length];
    const mode = i % 7 === 0 ? 1 : i % 11 === 0 ? 4 : 0; // Ptr, LRef, RRef
    const isConst = (i & 1) ? 0x400 : 0;
    const isVol = (i % 5 === 0) ? 0x200 : 0;
    const ptrKind = (i % 6 === 0) ? 0x0a : 0x0c; // Near32 or Ptr64
    const ptrSize = ptrKind === 0x0a ? 4 : 8;
    const attr = ptrKind | (mode << 5) | isConst | isVol | (ptrSize << 13);
    bw.u32(target);
    bw.u32(attr);
    const ti = emitRecord(0x1002, bw.finish());
    pointerTypes.push(ti);
    allNonListTypes.push(ti);
  }

  // Phase B: 50 LF_ARGLIST + 50 LF_PROCEDURE + 30 LF_BITFIELD + 40 LF_ARRAY (170 records -> 300 total)
  for (let i = 0; i < 50; i++) {
    const bw = new ByteWriter();
    const nArgs = 1 + (i % 6);
    bw.u32(nArgs);
    for (let a = 0; a < nArgs; a++) {
      bw.u32(allNonListTypes[rng() % allNonListTypes.length]);
    }
    const ti = emitRecord(0x1201, bw.finish());
    arglistTypes.push(ti);
  }
  for (let i = 0; i < 50; i++) {
    const bw = new ByteWriter();
    const ret = allNonListTypes[rng() % allNonListTypes.length];
    const argTi = arglistTypes[i];
    const nArgs = 1 + (i % 6);
    bw.u32(ret);
    bw.u8(i % 4); // calling convention
    bw.u8(0);
    bw.u16(nArgs);
    bw.u32(argTi);
    const ti = emitRecord(0x1008, bw.finish());
    procTypes.push(ti);
  }
  for (let i = 0; i < 30; i++) {
    const bw = new ByteWriter();
    bw.u32(0x0075); // T_UINT4
    bw.u8(1 + (i % 15));
    bw.u8(i % 16);
    const ti = emitRecord(0x1205, bw.finish());
    allNonListTypes.push(ti);
  }
  for (let i = 0; i < 40; i++) {
    const bw = new ByteWriter();
    const elem = allNonListTypes[rng() % allNonListTypes.length];
    bw.u32(elem);
    bw.u32(0x0075); // T_UINT4
    const byteSize = i % 5 === 0 ? 70000 + i * 256 : i % 3 === 0 ? 36000 + i * 16 : 64 + i * 32;
    bw.numericUnsigned(byteSize);
    bw.u8(0); // empty name NUL terminator (required before CV padding for LF_ARRAY!)
    const ti = emitRecord(0x1503, bw.finish());
    allNonListTypes.push(ti);
  }

  // Phase C: 50 (LF_FIELDLIST + LF_ENUM) = 100 records -> 400 total
  const ENUM_VARIANTS = [
    ["direct", 0],
    ["direct", 17],
    ["char", 42],
    ["i16", -128],
    ["u16", 40000],
    ["i32", -100000],
    ["u32", 0x12345678],
    ["i64", -9000000001],
    ["u64", 0x0011223344556677n],
  ];
  for (let i = 0; i < 50; i++) {
    const sub = SUBSYSTEMS[i % SUBSYSTEMS.length];
    const noun = NOUNS[(i * 3) % NOUNS.length];
    const ename = `${sub}::${noun}Kind_${String(i).padStart(2, "0")}`;
    const fl = new ByteWriter();
    const nVals = 7 + (i % 4);
    for (let v = 0; v < nVals; v++) {
      const [vk, vv] = ENUM_VARIANTS[(i + v) % ENUM_VARIANTS.length];
      fl.u16(0x1502); // LF_ENUMERATE
      fl.u16(3); // public
      if (vk === "direct") {
        fl.numericVariant("direct", (vv + v * 3) & 0x7fff);
      } else if (vk === "char") {
        fl.numericVariant("char", (vv + v) & 0x7f); // 0..127
      } else if (vk === "u64") {
        fl.numericVariant("u64", vv + BigInt(v * 17));
      } else {
        fl.numericVariant(vk, vv + v);
      }
      fl.cstr(`E_${sub.toUpperCase()}_${noun.toUpperCase()}_V${v}_${i}`);
      fl.padCv4();
    }
    const flTi = emitRecord(0x1203, fl.finish());

    const ew = new ByteWriter();
    const hasUnique = (i & 1) === 0;
    ew.u16(nVals);
    ew.u16(hasUnique ? 0x0200 : 0x0000);
    ew.u32(0x0074); // T_INT4
    ew.u32(flTi);
    ew.cstr(ename);
    if (hasUnique) {
      ew.cstr(`.?AW4${noun}Kind_${i}@${sub}@@`);
    }
    const eTi = emitRecord(0x1507, ew.finish());
    enumTypes.push(eTi);
    allNonListTypes.push(eTi);
  }

  // Phase D: 160 (LF_FIELDLIST + LF_STRUCTURE/LF_CLASS) = 320 records -> 720 total
  for (let i = 0; i < 160; i++) {
    const sub = SUBSYSTEMS[i % SUBSYSTEMS.length];
    const noun = NOUNS[(i * 5 + 1) % NOUNS.length];
    const isClass = (i % 3) === 0;
    const sname = `${sub}::${noun}_${String(i).padStart(3, "0")}`;
    const fl = new ByteWriter();
    const nMembers = 12 + (i % 5);
    let offset = 0;
    if (isClass && structTypes.length > 0 && (i % 4 === 0)) {
      // LF_BCLASS (0x1400)
      fl.u16(0x1400);
      fl.u16(3);
      fl.u32(structTypes[i % structTypes.length]);
      fl.numericUnsigned(0);
      fl.padCv4();
      offset = 16;
    }
    let fieldCount = (isClass && structTypes.length > 0 && (i % 4 === 0)) ? 1 : 0;
    for (let m = 0; m < nMembers; m++) {
      if (m === nMembers - 1 && (i % 5 === 0)) {
        // LF_STMEMBER (0x150E)
        fl.u16(0x150e);
        fl.u16(3);
        fl.u32(0x0077); // T_UINT8
        fl.cstr(`s_${FIELD_PREFIX[(i + m) % FIELD_PREFIX.length]}_${m}`);
        fl.padCv4();
      } else {
        // LF_MEMBER (0x150D)
        fl.u16(0x150d);
        fl.u16(1 + (m % 3)); // private/protected/public
        fl.u32(allNonListTypes[rng() % allNonListTypes.length]);
        fl.numericUnsigned(offset);
        fl.cstr(`${FIELD_PREFIX[(i + m) % FIELD_PREFIX.length]}_${m}_${sub}`);
        fl.padCv4();
        offset += 8 + ((m & 3) * 4);
      }
      fieldCount++;
    }
    const flTi = emitRecord(0x1203, fl.finish());

    const sw = new ByteWriter();
    const hasUnique = (i % 2) === 0;
    sw.u16(fieldCount);
    sw.u16(hasUnique ? 0x0200 : 0x0000);
    sw.u32(flTi);
    sw.u32(0); // derived_from
    sw.u32(0); // vtable_shape
    const structSize = (i % 13 === 0) ? 40960 + offset : offset + 16;
    sw.numericUnsigned(structSize);
    sw.cstr(sname);
    if (hasUnique) {
      sw.cstr(`.?A${isClass ? "V" : "U"}${noun}_${i}@${sub}@@`);
    }
    const sTi = emitRecord(isClass ? 0x1504 : 0x1505, sw.finish());
    structTypes.push(sTi);
    allNonListTypes.push(sTi);
  }

  // Phase E: 30 (LF_FIELDLIST + LF_UNION) = 60 records -> 780 total
  for (let i = 0; i < 30; i++) {
    const sub = SUBSYSTEMS[i % SUBSYSTEMS.length];
    const uname = `${sub}::PayloadUnion_${String(i).padStart(2, "0")}`;
    const fl = new ByteWriter();
    const nArms = 5 + (i % 3);
    for (let m = 0; m < nArms; m++) {
      fl.u16(0x150d);
      fl.u16(3);
      fl.u32(allNonListTypes[rng() % allNonListTypes.length]);
      fl.numericUnsigned(0);
      fl.cstr(`as_${FIELD_PREFIX[(i + m) % FIELD_PREFIX.length]}_${m}`);
      fl.padCv4();
    }
    const flTi = emitRecord(0x1203, fl.finish());

    const uw = new ByteWriter();
    uw.u16(nArms);
    uw.u16(0x0200);
    uw.u32(flTi);
    uw.numericUnsigned(64 + i * 8);
    uw.cstr(uname);
    uw.cstr(`.?ATPayloadUnion_${i}@${sub}@@`);
    const uTi = emitRecord(0x1506, uw.finish());
    unionTypes.push(uTi);
    allNonListTypes.push(uTi);
  }

  // Phase F: 20 LF_MFUNCTION = 20 records -> 800 total!
  for (let i = 0; i < 20; i++) {
    const bw = new ByteWriter();
    const cls = structTypes[i % structTypes.length];
    const thisPtr = pointerTypes[i % pointerTypes.length];
    const argTi = arglistTypes[i % arglistTypes.length];
    bw.u32(0x0074); // return int
    bw.u32(cls);
    bw.u32(thisPtr);
    bw.u8(0); // near C
    bw.u8(0);
    bw.u16(1 + (i % 6));
    bw.u32(argTi);
    bw.u32(0); // this_adjustment
    emitRecord(0x1009, bw.finish());
  }

  const recsBuf = recs.finish();
  const totalTypes = nextTi - 0x1000;

  // 56-byte TPI header
  const hdr = new ByteWriter();
  hdr.u32(20040203); // version V80
  hdr.u32(56); // header_size
  hdr.u32(0x1000); // minimum_index
  hdr.u32(nextTi); // maximum_index
  hdr.u32(recsBuf.length); // gprec_size
  hdr.u16(0xffff); // hash_stream
  hdr.u16(0xffff); // hash_pad_stream
  hdr.u32(4); // hash_key_size
  hdr.u32(0x3fffffff); // hash_bucket_size
  for (let s = 0; s < 6; s++) hdr.u32(0); // 3 empty slices
  hdr.bytes(recsBuf);

  return {
    stream: hdr.finish(),
    totalTypes,
    structTypes,
    enumTypes,
    unionTypes,
    procTypes,
  };
}

// ---------------------------------------------------------------------------
// Stream 3: DBI (64B header + 40 realistic ModInfo entries)
// ---------------------------------------------------------------------------
function buildStream3Dbi() {
  const MOD_UNITS = [
    ["render", "vulkan_device"], ["render", "dx12_swapchain"], ["render", "shader_cache"], ["render", "mesh_batcher"],
    ["render", "shadow_atlas"], ["render", "post_process"], ["physics", "broadphase_bvh"], ["physics", "rigid_solver"],
    ["physics", "contact_manifold"], ["physics", "raycast_query"], ["audio", "mixer_dsp"], ["audio", "spatial_hrtf"],
    ["audio", "vorbis_decoder"], ["network", "quic_transport"], ["network", "packet_codec"], ["network", "snapshot_delta"],
    ["storage", "pak_archive"], ["storage", "async_vfs"], ["storage", "zstd_stream"], ["script", "bytecode_vm"],
    ["script", "jit_emitter"], ["script", "gc_nursery"], ["scene", "ecs_world"], ["scene", "transform_tree"],
    ["scene", "asset_registry"], ["scene", "lod_streamer"], ["memory", "arena_pool"], ["memory", "slab_allocator"],
    ["memory", "frame_scratch"], ["kernel", "job_scheduler"], ["kernel", "fiber_pool"], ["kernel", "win32_platform"],
    ["kernel", "crash_minidump"], ["kernel", "telemetry_ring"], ["ui", "layout_flexbox"], ["ui", "glyph_rasterizer"],
    ["ui", "input_router"], ["tools", "pdb_indexer"], ["tools", "trace_exporter"], ["app", "main_entry"],
  ];

  const modBuf = new ByteWriter();
  for (let i = 0; i < MOD_UNITS.length; i++) {
    const [sub, unit] = MOD_UNITS[i];
    modBuf.u32(0); // opened
    // 28-byte DBISectionContribution
    modBuf.u16(1 + (i % 3)); // section
    modBuf.u16(0); // pad
    modBuf.u32(0x1000 + i * 0x800); // offset
    modBuf.u32(0x400 + (i % 7) * 0x100); // size
    modBuf.u32(0x60000020); // characteristics
    modBuf.u16(i); // module
    modBuf.u16(0); // pad
    modBuf.u32(0x10000000 + i * 0x101); // data_crc
    modBuf.u32(0x20000000 + i * 0x203); // reloc_crc
    // Remainder of 64B fixed MODI
    modBuf.u16(0); // flags
    modBuf.u16(0xffff); // module_stream (none)
    modBuf.u32(512 + i * 64); // sym_byte_size
    modBuf.u32(0); // c11_byte_size
    modBuf.u32(256 + i * 32); // c13_byte_size
    modBuf.u16(2 + (i % 6)); // files
    modBuf.u16(0); // pad
    modBuf.u32(0); // filename_offsets
    modBuf.u32(0); // source
    modBuf.u32(0); // compiler
    // Module name & object file name (NUL-terminated) + 4B alignment
    const modName = `C:\\build\\engine\\x64\\release\\obj\\${sub}\\${unit}_${String(i).padStart(2, "0")}.obj`;
    const objName = (i % 3 === 0)
      ? `C:\\build\\engine\\x64\\release\\lib\\engine_${sub}.lib`
      : modName;
    modBuf.cstr(modName);
    modBuf.cstr(objName);
    modBuf.padZero4();
  }
  const modBytes = modBuf.finish();

  const dbi = new ByteWriter();
  dbi.u32(0xffffffff); // version_signature = -1
  dbi.u32(19990903); // version_header = V70
  dbi.u32(3); // age
  dbi.u16(6); // global_symbol_stream
  dbi.u16(0x8e0b); // build_number
  dbi.u16(7); // public_symbol_stream
  dbi.u16(0); // pdb_dll_version
  dbi.u16(5); // sym_record_stream
  dbi.u16(0); // pdb_dll_rbld
  dbi.u32(modBytes.length); // mod_info_size
  dbi.u32(0); // section_contribution_size
  dbi.u32(0); // section_map_size
  dbi.u32(0); // source_info_size
  dbi.u32(0); // type_server_map_size
  dbi.u32(0); // mfc_type_server_index
  dbi.u32(0); // dbg_header_size
  dbi.u32(0); // ec_substream_size
  dbi.u16(0); // flags
  dbi.u16(0x8664); // machine = AMD64
  dbi.u32(0); // padding
  dbi.bytes(modBytes);

  return { stream: dbi.finish(), moduleCount: MOD_UNITS.length };
}

// ---------------------------------------------------------------------------
// Stream 4: Empty valid 56-byte IPI header
// ---------------------------------------------------------------------------
function buildStream4Ipi() {
  const hdr = new ByteWriter();
  hdr.u32(20040203);
  hdr.u32(56);
  hdr.u32(0x1000);
  hdr.u32(0x1000);
  hdr.u32(0);
  hdr.u16(0xffff);
  hdr.u16(0xffff);
  hdr.u32(4);
  hdr.u32(0x3fffffff);
  for (let i = 0; i < 6; i++) hdr.u32(0);
  return hdr.finish();
}

// ---------------------------------------------------------------------------
// Stream 5: SymRecordStream (1,200 CodeView Symbol Records, ~85 KiB)
// ---------------------------------------------------------------------------
function buildStream5Symbols(rng, tpiMeta) {
  const out = new ByteWriter();
  let count = 0;

  function emitSym(kind, bodyBuf) {
    const unpadded = 4 + bodyBuf.length;
    const pad = (4 - (unpadded & 3)) & 3;
    const recLen = 2 + bodyBuf.length + pad;
    out.u16(recLen);
    out.u16(kind);
    out.bytes(bodyBuf);
    for (let i = 0; i < pad; i++) out.u8(0);
    count++;
  }

  const NS = ["engine::render", "engine::physics", "engine::audio", "engine::net", "engine::script", "engine::ecs", "engine::mem", "engine::io"];
  const VERBS = ["init", "update", "dispatch", "flush", "encode", "decode", "alloc", "submit", "resolve", "serialize", "validate", "compact"];
  const TYPES_POOL = [...tpiMeta.structTypes, ...tpiMeta.enumTypes, ...tpiMeta.unionTypes];

  // 300 S_PUB32 (0x110E)
  for (let i = 0; i < 300; i++) {
    const bw = new ByteWriter();
    const isFn = (i % 4) !== 0;
    const flags = isFn ? 0x03 : 0x00; // CVPSF_CODE | CVPSF_FUNCTION
    bw.u32(flags);
    bw.u32(0x1000 + i * 0x48);
    bw.u16(isFn ? 1 : 2);
    const ns = NS[i % NS.length].replace("::", "@");
    const verb = VERBS[(i * 3) % VERBS.length];
    bw.cstr(`?${verb}_${String(i).padStart(3, "0")}@?$PipelineStage@UFrameContext@${ns}@@$0BA@@@QEAA_KPEBVBufferView@2@_K@Z`);
    emitSym(0x110e, bw.finish());
  }

  // 200 S_GDATA32 (0x110D) + 150 S_LDATA32 (0x110C)
  for (let i = 0; i < 350; i++) {
    const global = i < 200;
    const bw = new ByteWriter();
    bw.u32(TYPES_POOL[i % TYPES_POOL.length]);
    bw.u32(0x20000 + i * 0x30);
    bw.u16(2 + (i & 1));
    const ns = NS[i % NS.length];
    const verb = VERBS[(i * 5) % VERBS.length];
    bw.cstr(`${ns}::${global ? "g" : "s"}_${verb}_table_${String(i).padStart(3, "0")}`);
    emitSym(global ? 0x110d : 0x110c, bw.finish());
  }

  // 175 S_GPROC32 (0x1110) + 125 S_LPROC32 (0x110F)
  for (let i = 0; i < 300; i++) {
    const global = i < 175;
    const bw = new ByteWriter();
    const codeLen = 0x40 + (rng() % 0x300);
    const dbgStart = 8 + (i % 12);
    const dbgEnd = codeLen - 6;
    const procTi = tpiMeta.procTypes[i % tpiMeta.procTypes.length];
    bw.u32(0); // parent
    bw.u32(0); // end
    bw.u32(0); // next
    bw.u32(codeLen);
    bw.u32(dbgStart);
    bw.u32(dbgEnd);
    bw.u32(procTi);
    bw.u32(0x40000 + i * 0x120); // offset
    bw.u16(1); // section
    bw.u8((i & 1) ? 0x81 : 0x01); // flags (nofpo | optdbginfo)
    const ns = NS[i % NS.length];
    const verb = VERBS[(i * 7) % VERBS.length];
    bw.cstr(`${ns}::${global ? "runtime::" : "detail::internal::"}${verb}_dispatch_kernel_${String(i).padStart(3, "0")}<PipelineContext>`);
    emitSym(global ? 0x1110 : 0x110f, bw.finish());
  }

  // 150 S_UDT (0x1108)
  for (let i = 0; i < 150; i++) {
    const bw = new ByteWriter();
    bw.u32(TYPES_POOL[i % TYPES_POOL.length]);
    const ns = NS[i % NS.length];
    bw.cstr(`${ns}::TypedefAlias_${String(i).padStart(3, "0")}`);
    emitSym(0x1108, bw.finish());
  }

  // 100 S_CONSTANT (0x1107) exercising all numeric leaf encodings
  const CONST_CASES = [
    ["direct", 256],
    ["char", 65],
    ["i16", -4096],
    ["u16", 60000],
    ["i32", -700000],
    ["u32", 0x80001234],
    ["i64", -5000000000],
    ["u64", 0x0123456789abcdef],
  ];
  for (let i = 0; i < 100; i++) {
    const bw = new ByteWriter();
    const [ck, cv] = CONST_CASES[i % CONST_CASES.length];
    bw.u32(0x0074); // T_INT4
    if (ck === "direct") {
      bw.numericVariant("direct", (cv + i * 7) & 0x7fff);
    } else if (ck === "char") {
      bw.numericVariant("char", (cv + (i % 50)) & 0x7f);
    } else if (ck === "u64") {
      bw.numericVariant("u64", BigInt(cv) + BigInt(i * 13));
    } else {
      bw.numericVariant(ck, cv + i);
    }
    const ns = NS[i % NS.length];
    bw.cstr(`${ns}::K_LIMIT_${String(i).padStart(3, "0")}`);
    emitSym(0x1107, bw.finish());
  }

  return { stream: out.finish(), symbolCount: count };
}

// ---------------------------------------------------------------------------
// Canonical MSF v7.00 Assembler (block_size = 4096)
// ---------------------------------------------------------------------------
function buildMsf7(streams, blockSize = 4096) {
  const blocksNeeded = (len) => (len === 0 ? 0 : Math.ceil(len / blockSize));
  const streamBlocks = [];
  let cursor = 3; // 0 = SuperBlock, 1 = FPM1, 2 = FPM2

  for (const s of streams) {
    const nb = blocksNeeded(s.length);
    const list = [];
    for (let i = 0; i < nb; i++) {
      while (cursor % blockSize === 1 || cursor % blockSize === 2) cursor++;
      list.push(cursor++);
    }
    streamBlocks.push(list);
  }

  // Stream Directory
  const dirW = new ByteWriter();
  dirW.u32(streams.length);
  for (const s of streams) dirW.u32(s.length);
  for (const list of streamBlocks) {
    for (const blk of list) dirW.u32(blk);
  }
  const dirBuf = dirW.finish();

  const dirBlockCount = blocksNeeded(dirBuf.length);
  const dirBlocks = [];
  for (let i = 0; i < dirBlockCount; i++) {
    while (cursor % blockSize === 1 || cursor % blockSize === 2) cursor++;
    dirBlocks.push(cursor++);
  }

  const mapW = new ByteWriter();
  for (const b of dirBlocks) mapW.u32(b);
  const mapBuf = mapW.finish();

  const mapBlockCount = blocksNeeded(mapBuf.length);
  const mapBlocks = [];
  for (let i = 0; i < mapBlockCount; i++) {
    while (cursor % blockSize === 1 || cursor % blockSize === 2) cursor++;
    mapBlocks.push(cursor++);
  }

  const totalBlocks = cursor;
  const img = Buffer.alloc(totalBlocks * blockSize, 0);

  // Block 0: SuperBlock
  const MAGIC = Buffer.from("Microsoft C/C++ MSF 7.00\r\n\x1a\x44\x53\x00\x00\x00", "latin1");
  MAGIC.copy(img, 0);
  img.writeUInt32LE(blockSize, 32);
  img.writeUInt32LE(1, 36); // FPM1
  img.writeUInt32LE(totalBlocks, 40);
  img.writeUInt32LE(dirBuf.length, 44);
  img.writeUInt32LE(0, 48);
  for (let i = 0; i < mapBlocks.length; i++) {
    img.writeUInt32LE(mapBlocks[i], 52 + i * 4);
  }

  // Block 1: FPM1 (allocated = 0, free = 1); Block 2: FPM2 (all 0xFF)
  const fpm1Off = 1 * blockSize;
  for (let bi = 0; bi < blockSize; bi++) {
    let val = 0xff;
    for (let bit = 0; bit < 8; bit++) {
      if (bi * 8 + bit < totalBlocks) val &= ~(1 << bit);
    }
    img[fpm1Off + bi] = val;
  }
  img.fill(0xff, 2 * blockSize, 3 * blockSize);

  // Copy stream blocks
  for (let si = 0; si < streams.length; si++) {
    const s = streams[si];
    const list = streamBlocks[si];
    for (let i = 0; i < list.length; i++) {
      const start = i * blockSize;
      const end = Math.min(start + blockSize, s.length);
      s.copy(img, list[i] * blockSize, start, end);
    }
  }

  // Copy directory blocks & map blocks
  for (let i = 0; i < dirBlocks.length; i++) {
    const start = i * blockSize;
    const end = Math.min(start + blockSize, dirBuf.length);
    dirBuf.copy(img, dirBlocks[i] * blockSize, start, end);
  }
  for (let i = 0; i < mapBlocks.length; i++) {
    const start = i * blockSize;
    const end = Math.min(start + blockSize, mapBuf.length);
    mapBuf.copy(img, mapBlocks[i] * blockSize, start, end);
  }

  return { image: img, totalBlocks, dirLen: dirBuf.length };
}

// ---------------------------------------------------------------------------
// Independent JS Wire Oracle (parses fixture.bin from raw bytes & computes FNV-1a 64-bit)
// ---------------------------------------------------------------------------
const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const MASK64 = 0xffffffffffffffffn;
const REJECTED = 0xdeadbeefdeadbeefn;

function mix(h, v) {
  return ((h ^ BigInt.asUintN(64, BigInt(v))) * FNV_PRIME) & MASK64;
}

function foldBytes(h, buf) {
  for (let i = 0; i < buf.length; i++) {
    h = ((h ^ BigInt(buf[i])) * FNV_PRIME) & MASK64;
  }
  return h;
}

function readCstr(buf, off) {
  const nul = buf.indexOf(0, off);
  if (nul < 0) throw new Error(`unterminated cstr at ${off}`);
  return [buf.subarray(off, nul), nul + 1];
}

function parseNumericU64(buf, off) {
  const leaf = buf.readUInt16LE(off);
  const p = off + 2;
  if (leaf < 0x8000) return [BigInt(leaf), p];
  if (leaf === 0x8000) return [BigInt(buf[p]), p + 1];
  if (leaf === 0x8002) return [BigInt(buf.readUInt16LE(p)), p + 2];
  if (leaf === 0x8004) return [BigInt(buf.readUInt32LE(p)), p + 4];
  if (leaf === 0x800a) return [buf.readBigUInt64LE(p), p + 8];
  throw new Error(`bad unsigned leaf 0x${leaf.toString(16)}`);
}

function parseNumericVariantU64(buf, off) {
  const leaf = buf.readUInt16LE(off);
  const p = off + 2;
  if (leaf < 0x8000) return [BigInt(leaf), p];
  if (leaf === 0x8000) return [BigInt(buf[p]), p + 1]; // matches pdb 0.8.0 Variant::U8
  if (leaf === 0x8001) return [BigInt.asUintN(64, BigInt(buf.readInt16LE(p))), p + 2];
  if (leaf === 0x8002) return [BigInt(buf.readUInt16LE(p)), p + 2];
  if (leaf === 0x8003) return [BigInt.asUintN(64, BigInt(buf.readInt32LE(p))), p + 4];
  if (leaf === 0x8004) return [BigInt(buf.readUInt32LE(p)), p + 4];
  if (leaf === 0x8009) return [BigInt.asUintN(64, buf.readBigInt64LE(p)), p + 8];
  if (leaf === 0x800a) return [buf.readBigUInt64LE(p), p + 8];
  throw new Error(`bad variant leaf 0x${leaf.toString(16)}`);
}

function skipCvPad(buf, off) {
  let p = off;
  while (p < buf.length && buf[p] >= 0xf0) {
    const b = buf[p];
    p += b === 0xf0 ? 1 : (b & 0x0f);
  }
  return p;
}

function oracleOneCall(raw) {
  // Parse MSF v7.00
  const bs = raw.readUInt32LE(32);
  const dirLen = raw.readUInt32LE(44);
  const mapBlk = raw.readUInt32LE(52);
  const dirBlk = raw.readUInt32LE(mapBlk * bs);
  const dirBuf = raw.subarray(dirBlk * bs, dirBlk * bs + dirLen);
  const numStreams = dirBuf.readUInt32LE(0);
  const sizes = [];
  for (let i = 0; i < numStreams; i++) sizes.push(dirBuf.readUInt32LE(4 + i * 4));
  let bpos = 4 + numStreams * 4;
  const getStream = (idx) => {
    let skip = 0;
    for (let i = 0; i < idx; i++) {
      if (sizes[i] !== 0xffffffff) skip += Math.ceil(sizes[i] / bs);
    }
    const sz = sizes[idx];
    const nb = Math.ceil(sz / bs);
    const out = Buffer.allocUnsafe(sz);
    let written = 0;
    for (let i = 0; i < nb; i++) {
      const blk = dirBuf.readUInt32LE(bpos + (skip + i) * 4);
      const take = Math.min(bs, sz - written);
      raw.copy(out, written, blk * bs, blk * bs + take);
      written += take;
    }
    return out;
  };

  let h = FNV_OFFSET;

  // 1. Stream 1: PDB Info
  const s1 = getStream(1);
  const sig = s1.readUInt32LE(4);
  const age = s1.readUInt32LE(8);
  const guidRfc = Buffer.from([
    s1[15], s1[14], s1[13], s1[12],
    s1[17], s1[16],
    s1[19], s1[18],
    s1[20], s1[21], s1[22], s1[23], s1[24], s1[25], s1[26], s1[27],
  ]);
  h = mix(h, sig);
  h = mix(h, age);
  h = foldBytes(h, guidRfc);
  const namesSize = s1.readUInt32LE(28);
  let np = 32 + namesSize;
  const namedCount = s1.readUInt32LE(np);
  np += 8;
  const okW = s1.readUInt32LE(np);
  np += 4 + okW * 4;
  const delW = s1.readUInt32LE(np);
  np += 4 + delW * 4;
  for (let i = 0; i < namedCount; i++) {
    const noff = s1.readUInt32LE(np);
    const sid = s1.readUInt32LE(np + 4);
    np += 8;
    const [nm] = readCstr(s1.subarray(32, 32 + namesSize), noff);
    h = mix(h, sid);
    h = foldBytes(h, nm);
  }
  h = mix(h, namedCount);

  // 2. Stream 3: DBI
  const s3 = getStream(3);
  const dbiAge = s3.readUInt32LE(8);
  const symStreamIdx = s3.readUInt16LE(20);
  const modSize = s3.readUInt32LE(24);
  const machine = s3.readUInt16LE(58);
  if (machine !== 0x8664) throw new Error("expected AMD64");
  h = mix(h, 0x8664);
  h = mix(h, dbiAge);
  const modBuf = s3.subarray(64, 64 + modSize);
  let mp = 0;
  let modCount = 0;
  while (mp < modBuf.length) {
    const [mn, p1] = readCstr(modBuf, mp + 64);
    const [on, p2] = readCstr(modBuf, p1);
    mp = (p2 + 3) & ~3;
    h = mix(h, mn.length);
    h = foldBytes(h, mn);
    h = mix(h, on.length);
    h = foldBytes(h, on);
    modCount++;
  }
  h = mix(h, modCount);

  // 3. Stream 2: TPI
  const s2 = getStream(2);
  const hdrSz = s2.readUInt32LE(4);
  const minIdx = s2.readUInt32LE(8);
  const maxIdx = s2.readUInt32LE(12);
  const recBytes = s2.readUInt32LE(16);
  h = mix(h, maxIdx - minIdx);
  const recs = s2.subarray(hdrSz, hdrSz + recBytes);
  let tp = 0;
  let curTi = minIdx;
  let typeCount = 0;
  while (tp < recs.length) {
    const rlen = recs.readUInt16LE(tp);
    const rec = recs.subarray(tp + 2, tp + 2 + rlen);
    tp += 2 + rlen;
    const kind = rec.readUInt16LE(0);
    const body = rec.subarray(2);
    h = mix(h, curTi++);
    h = mix(h, kind);

    if (kind === 0x1001) {
      // LF_MODIFIER
      const ut = body.readUInt32LE(0);
      const fl = body.readUInt16LE(4) & 7;
      h = mix(h, 1);
      h = mix(h, ut);
      h = mix(h, fl);
    } else if (kind === 0x1002) {
      // LF_POINTER
      const ut = body.readUInt32LE(0);
      const attr = body.readUInt32LE(4);
      const mode = (attr >>> 5) & 7;
      let sz = (attr >>> 13) & 0x3f;
      if (sz === 0) {
        const pk = attr & 0x1f;
        sz = pk === 0x0c ? 8 : (pk === 0x0a || pk === 0x0b) ? 4 : 0;
      }
      const pflags = ((attr & 0x400) ? 1 : 0) | ((attr & 0x200) ? 2 : 0) | ((mode === 1 || mode === 4) ? 4 : 0);
      const cc = (mode === 2 || mode === 3) ? body.readUInt32LE(8) : 0;
      h = mix(h, 2);
      h = mix(h, ut);
      h = mix(h, sz);
      h = mix(h, pflags);
      h = mix(h, cc);
    } else if (kind === 0x1008) {
      // LF_PROCEDURE
      const rt = body.readUInt32LE(0);
      const cc = body[4];
      const pc = body.readUInt16LE(6);
      const al = body.readUInt32LE(8);
      h = mix(h, 3);
      h = mix(h, rt === 0xffff ? 0 : rt);
      h = mix(h, cc);
      h = mix(h, pc);
      h = mix(h, al);
    } else if (kind === 0x1009) {
      // LF_MFUNCTION
      const rt = body.readUInt32LE(0);
      const ct = body.readUInt32LE(4);
      const tpt = body.readUInt32LE(8);
      const cc = body[12];
      const pc = body.readUInt16LE(14);
      const al = body.readUInt32LE(16);
      const adj = body.readUInt32LE(20);
      h = mix(h, 4);
      h = mix(h, rt);
      h = mix(h, ct);
      h = mix(h, tpt === 0xffff ? 0 : tpt);
      h = mix(h, cc);
      h = mix(h, pc);
      h = mix(h, al);
      h = mix(h, adj);
    } else if (kind === 0x1201) {
      // LF_ARGLIST
      const n = body.readUInt32LE(0);
      h = mix(h, 5);
      h = mix(h, n);
      for (let i = 0; i < n; i++) h = mix(h, body.readUInt32LE(4 + i * 4));
    } else if (kind === 0x1503) {
      // LF_ARRAY
      const et = body.readUInt32LE(0);
      const it = body.readUInt32LE(4);
      const dims = [];
      let ap = 8;
      while (true) {
        const [d, np2] = parseNumericU64(body, ap);
        dims.push(d);
        ap = np2;
        if (body[ap] === 0) {
          ap++;
          break;
        }
      }
      h = mix(h, 6);
      h = mix(h, et);
      h = mix(h, it);
      h = mix(h, 0); // stride none
      h = mix(h, dims.length);
      for (const d of dims) h = mix(h, d);
    } else if (kind === 0x1205) {
      // LF_BITFIELD
      h = mix(h, 7);
      h = mix(h, body.readUInt32LE(0));
      h = mix(h, body[4]);
      h = mix(h, body[5]);
    } else if (kind === 0x1504 || kind === 0x1505) {
      // LF_CLASS / LF_STRUCTURE
      const ckind = kind === 0x1504 ? 1 : 2;
      const cnt = body.readUInt16LE(0);
      const props = body.readUInt16LE(2);
      const fields = body.readUInt32LE(4);
      const [sz, p1] = parseNumericU64(body, 16);
      const [nm, p2] = readCstr(body, p1);
      h = mix(h, 8);
      h = mix(h, ckind);
      h = mix(h, cnt);
      h = mix(h, fields === 0xffff ? 0 : fields);
      h = mix(h, sz);
      h = mix(h, nm.length);
      h = foldBytes(h, nm);
      if (props & 0x0200) {
        const [un] = readCstr(body, p2);
        h = mix(h, 1);
        h = mix(h, un.length);
        h = foldBytes(h, un);
      } else {
        h = mix(h, 0);
      }
    } else if (kind === 0x1506) {
      // LF_UNION
      const cnt = body.readUInt16LE(0);
      const props = body.readUInt16LE(2);
      const fields = body.readUInt32LE(4);
      const [sz, p1] = parseNumericU64(body, 8);
      const [nm, p2] = readCstr(body, p1);
      h = mix(h, 9);
      h = mix(h, cnt);
      h = mix(h, fields);
      h = mix(h, sz);
      h = mix(h, nm.length);
      h = foldBytes(h, nm);
      if (props & 0x0200) {
        const [un] = readCstr(body, p2);
        h = mix(h, 1);
        h = mix(h, un.length);
        h = foldBytes(h, un);
      } else {
        h = mix(h, 0);
      }
    } else if (kind === 0x1507) {
      // LF_ENUM
      const cnt = body.readUInt16LE(0);
      const props = body.readUInt16LE(2);
      const ut = body.readUInt32LE(4);
      const fields = body.readUInt32LE(8);
      const [nm, p2] = readCstr(body, 12);
      h = mix(h, 10);
      h = mix(h, cnt);
      h = mix(h, ut);
      h = mix(h, fields);
      h = mix(h, nm.length);
      h = foldBytes(h, nm);
      if (props & 0x0200) {
        const [un] = readCstr(body, p2);
        h = mix(h, 1);
        h = mix(h, un.length);
        h = foldBytes(h, un);
      } else {
        h = mix(h, 0);
      }
    } else if (kind === 0x1203) {
      // LF_FIELDLIST
      h = mix(h, 11);
      let fp = 0;
      let fcnt = 0;
      while (fp < body.length) {
        fp = skipCvPad(body, fp);
        if (fp >= body.length) break;
        const fk = body.readUInt16LE(fp);
        fp += 2;
        if (fk === 0x150d) {
          const acc = body.readUInt16LE(fp) & 3;
          const ft = body.readUInt32LE(fp + 2);
          const [off, p1] = parseNumericU64(body, fp + 6);
          const [nm, p2] = readCstr(body, p1);
          fp = skipCvPad(body, p2);
          h = mix(h, 1);
          h = mix(h, acc);
          h = mix(h, ft);
          h = mix(h, off);
          h = mix(h, nm.length);
          h = foldBytes(h, nm);
        } else if (fk === 0x1502) {
          const acc = body.readUInt16LE(fp) & 3;
          const [val, p1] = parseNumericVariantU64(body, fp + 2);
          const [nm, p2] = readCstr(body, p1);
          fp = skipCvPad(body, p2);
          h = mix(h, 2);
          h = mix(h, acc);
          h = mix(h, val);
          h = mix(h, nm.length);
          h = foldBytes(h, nm);
        } else if (fk === 0x150e) {
          const acc = body.readUInt16LE(fp) & 3;
          const ft = body.readUInt32LE(fp + 2);
          const [nm, p2] = readCstr(body, fp + 6);
          fp = skipCvPad(body, p2);
          h = mix(h, 3);
          h = mix(h, acc);
          h = mix(h, ft);
          h = mix(h, nm.length);
          h = foldBytes(h, nm);
        } else if (fk === 0x1400) {
          const acc = body.readUInt16LE(fp) & 3;
          const bc = body.readUInt32LE(fp + 2);
          const [off, p1] = parseNumericU64(body, fp + 6);
          fp = skipCvPad(body, p1);
          h = mix(h, 4);
          h = mix(h, acc);
          h = mix(h, bc);
          h = mix(h, off);
        } else {
          throw new Error(`unexpected field leaf 0x${fk.toString(16)}`);
        }
        fcnt++;
      }
      h = mix(h, fcnt);
    } else {
      throw new Error(`unexpected type leaf 0x${kind.toString(16)}`);
    }
    typeCount++;
  }
  h = mix(h, typeCount);

  // 4. Stream 5: Global Symbol Table
  const s5 = getStream(symStreamIdx);
  let sp = 0;
  let symCount = 0;
  while (sp < s5.length) {
    const startOff = sp;
    const slen = s5.readUInt16LE(sp);
    const srec = s5.subarray(sp + 2, sp + 2 + slen);
    sp += 2 + slen;
    const skind = srec.readUInt16LE(0);
    if (skind === 0x0402 || skind === 0x0007) continue;
    const sbody = srec.subarray(2);
    h = mix(h, startOff);
    h = mix(h, skind);

    if (skind === 0x110e) {
      const fl = sbody.readUInt32LE(0) & 0x0f;
      const off = sbody.readUInt32LE(4);
      const sec = sbody.readUInt16LE(8);
      const [nm] = readCstr(sbody, 10);
      h = mix(h, 1);
      h = mix(h, fl);
      h = mix(h, sec);
      h = mix(h, off);
      h = mix(h, nm.length);
      h = foldBytes(h, nm);
    } else if (skind === 0x110d || skind === 0x110c) {
      const glob = skind === 0x110d ? 1 : 0;
      const ti = sbody.readUInt32LE(0);
      const off = sbody.readUInt32LE(4);
      const sec = sbody.readUInt16LE(8);
      const [nm] = readCstr(sbody, 10);
      h = mix(h, 2);
      h = mix(h, glob);
      h = mix(h, ti);
      h = mix(h, sec);
      h = mix(h, off);
      h = mix(h, nm.length);
      h = foldBytes(h, nm);
    } else if (skind === 0x1110 || skind === 0x110f) {
      const glob = skind === 0x1110 ? 1 : 0;
      const len = sbody.readUInt32LE(12);
      const dStart = sbody.readUInt32LE(16);
      const dEnd = sbody.readUInt32LE(20);
      const ti = sbody.readUInt32LE(24);
      const off = sbody.readUInt32LE(28);
      const sec = sbody.readUInt16LE(32);
      const fl = sbody[34];
      const [nm] = readCstr(sbody, 35);
      h = mix(h, 3);
      h = mix(h, glob);
      h = mix(h, len);
      h = mix(h, dStart);
      h = mix(h, dEnd);
      h = mix(h, ti);
      h = mix(h, sec);
      h = mix(h, off);
      h = mix(h, fl);
      h = mix(h, nm.length);
      h = foldBytes(h, nm);
    } else if (skind === 0x1108) {
      const ti = sbody.readUInt32LE(0);
      const [nm] = readCstr(sbody, 4);
      h = mix(h, 4);
      h = mix(h, ti);
      h = mix(h, nm.length);
      h = foldBytes(h, nm);
    } else if (skind === 0x1107) {
      const ti = sbody.readUInt32LE(0);
      const [val, p1] = parseNumericVariantU64(sbody, 4);
      const [nm] = readCstr(sbody, p1);
      h = mix(h, 5);
      h = mix(h, ti);
      h = mix(h, val);
      h = mix(h, nm.length);
      h = foldBytes(h, nm);
    } else {
      throw new Error(`unexpected symbol kind 0x${skind.toString(16)}`);
    }
    symCount++;
  }
  h = mix(h, symCount);

  return h === REJECTED ? (h ^ 1n) : h;
}

// Generate fixture
const rng = makeRng(0x1560_cafe);
const s0 = Buffer.alloc(0);
const s1 = buildStream1PdbInfo();
const tpi = buildStream2Tpi(rng);
const dbi = buildStream3Dbi();
const s4 = buildStream4Ipi();
const syms = buildStream5Symbols(rng, tpi);
const s6 = Buffer.alloc(0);
const s7 = Buffer.alloc(0);

const msf = buildMsf7([s0, s1, tpi.stream, dbi.stream, s4, syms.stream, s6, s7], 4096);
fs.writeFileSync(OUT_PATH, msf.image);

const sha256 = crypto.createHash("sha256").update(msf.image).digest("hex");
const cs = oracleOneCall(msf.image);
console.log(
  JSON.stringify(
    {
      path: OUT_PATH,
      bytes: msf.image.length,
      kib: Number((msf.image.length / 1024).toFixed(2)),
      blocks: msf.totalBlocks,
      dir_bytes: msf.dirLen,
      stream1_pdb_info_bytes: s1.length,
      stream2_tpi_bytes: tpi.stream.length,
      stream3_dbi_bytes: dbi.stream.length,
      stream4_ipi_bytes: s4.length,
      stream5_syms_bytes: syms.stream.length,
      modules: dbi.moduleCount,
      types: tpi.totalTypes,
      symbols: syms.symbolCount,
      sha256,
      oracle_checksum_hex: `0x${cs.toString(16).padStart(16, "0")}`,
      oracle_checksum_dec: cs.toString(10),
    },
    null,
    2,
  ),
);

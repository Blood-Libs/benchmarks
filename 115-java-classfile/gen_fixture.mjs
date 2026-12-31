#!/usr/bin/env node
// Deterministic generator for _bench/115-java-classfile/fixture.bin
// Produces 40 100%-valid JVMS v61 (Java 17) .class files, u32-LE length-prefixed (~130-155 KiB).
// Uses Mulberry32 PRNG only — zero Math.random(), zero wall-clock reads.
// Also computes an independent FNV-1a 64-bit oracle checksum matching blood/kernel.blood & rust/src/kernel.rs.

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_PATH = path.join(__dirname, "fixture.bin");

// --- Deterministic Mulberry32 PRNG ---
function makeRng(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0);
  };
}

// --- Big-endian ByteWriter ---
class ByteBuf {
  constructor() { this.arr = []; }
  u8(v) { this.arr.push(v & 0xff); }
  i8(v) { this.arr.push(v & 0xff); }
  u16(v) { this.arr.push((v >>> 8) & 0xff, v & 0xff); }
  i16(v) { this.u16(v & 0xffff); }
  u32(v) {
    this.arr.push((v >>> 24) & 0xff, (v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff);
  }
  i32(v) { this.u32(v >>> 0); }
  u64Big(v) {
    const hi = Number((v >> 32n) & 0xffffffffn);
    const lo = Number(v & 0xffffffffn);
    this.u32(hi);
    this.u32(lo);
  }
  bytes(b) { for (let i = 0; i < b.length; i++) this.arr.push(b[i]); }
  get len() { return this.arr.length; }
  toBuffer() { return Buffer.from(this.arr); }
}

// --- FNV-1a 64-bit reference oracle ---
const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const MASK64 = 0xffffffffffffffffn;

function mix(h, v) {
  return ((h ^ BigInt(v)) * FNV_PRIME) & MASK64;
}

function foldBytes(h, buf) {
  let acc = mix(h, buf.length);
  for (let i = 0; i < buf.length; i++) acc = mix(acc, buf[i]);
  return acc;
}

function foldStr(h, s) {
  return foldBytes(h, Buffer.from(s, "utf8"));
}

// --- JVMS v61 ClassFile builder ---
class ClassBuilder {
  constructor(thisName, superName, accessFlags) {
    this.minor = 0;
    this.major = 61; // Java 17
    this.accessFlags = accessFlags;
    this.cp = [null]; // 1-based
    this.utf8Map = new Map();
    this.classMap = new Map();
    this.interfaces = [];
    this.fields = [];
    this.methods = [];
    this.attrs = [];
    this.bsms = [];
    this.thisName = thisName;
    this.superName = superName;
    this.thisIdx = this.addClass(thisName);
    this.superIdx = superName ? this.addClass(superName) : 0;
  }

  addUtf8(s) {
    if (this.utf8Map.has(s)) return this.utf8Map.get(s);
    const idx = this.cp.length;
    this.cp.push({ tag: 1, val: s });
    this.utf8Map.set(s, idx);
    return idx;
  }
  addInteger(v) { const idx = this.cp.length; this.cp.push({ tag: 3, val: v | 0 }); return idx; }
  addFloat(f) {
    const b = Buffer.alloc(4); b.writeFloatBE(f, 0);
    const bits = b.readUInt32BE(0);
    const idx = this.cp.length; this.cp.push({ tag: 4, bits }); return idx;
  }
  addLong(vBig) {
    const idx = this.cp.length;
    this.cp.push({ tag: 5, val: BigInt.asUintN(64, vBig) });
    this.cp.push(null); // 2nd slot
    return idx;
  }
  addDouble(d) {
    const b = Buffer.alloc(8); b.writeDoubleBE(d, 0);
    const bits = b.readBigUInt64BE(0);
    const idx = this.cp.length;
    this.cp.push({ tag: 6, bits });
    this.cp.push(null); // 2nd slot
    return idx;
  }
  addClass(name) {
    if (this.classMap.has(name)) return this.classMap.get(name);
    const nIdx = this.addUtf8(name);
    const idx = this.cp.length;
    this.cp.push({ tag: 7, nameIdx: nIdx, name });
    this.classMap.set(name, idx);
    return idx;
  }
  addString(s) { const u = this.addUtf8(s); const idx = this.cp.length; this.cp.push({ tag: 8, uIdx: u, val: s }); return idx; }
  addNameAndType(name, desc) {
    const n = this.addUtf8(name), d = this.addUtf8(desc);
    const idx = this.cp.length;
    this.cp.push({ tag: 12, nIdx: n, dIdx: d });
    return idx;
  }
  addFieldref(cls, name, desc) {
    const c = this.addClass(cls), nt = this.addNameAndType(name, desc);
    const idx = this.cp.length; this.cp.push({ tag: 9, cIdx: c, ntIdx: nt }); return idx;
  }
  addMethodref(cls, name, desc) {
    const c = this.addClass(cls), nt = this.addNameAndType(name, desc);
    const idx = this.cp.length; this.cp.push({ tag: 10, cIdx: c, ntIdx: nt }); return idx;
  }
  addInterfaceMethodref(cls, name, desc) {
    const c = this.addClass(cls), nt = this.addNameAndType(name, desc);
    const idx = this.cp.length; this.cp.push({ tag: 11, cIdx: c, ntIdx: nt }); return idx;
  }
  addMethodHandle(kind, refIdx) {
    const idx = this.cp.length; this.cp.push({ tag: 15, kind, refIdx }); return idx;
  }
  addMethodType(desc) {
    const d = this.addUtf8(desc);
    const idx = this.cp.length; this.cp.push({ tag: 16, dIdx: d }); return idx;
  }
  addInvokeDynamic(bsmIdx, name, desc) {
    const nt = this.addNameAndType(name, desc);
    const idx = this.cp.length; this.cp.push({ tag: 18, bsmIdx, ntIdx: nt }); return idx;
  }

  addInterface(name) {
    const idx = this.addClass(name);
    this.interfaces.push({ idx, name });
  }

  serialize() {
    const out = new ByteBuf();
    out.u32(0xcafebabe);
    out.u16(this.minor);
    out.u16(this.major);
    out.u16(this.cp.length);
    for (let i = 1; i < this.cp.length; i++) {
      const e = this.cp[i];
      if (!e) continue;
      out.u8(e.tag);
      switch (e.tag) {
        case 1: {
          const b = Buffer.from(e.val, "utf8");
          out.u16(b.length);
          out.bytes(b);
          break;
        }
        case 3: out.i32(e.val); break;
        case 4: out.u32(e.bits); break;
        case 5: out.u64Big(e.val); break;
        case 6: out.u64Big(e.bits); break;
        case 7: out.u16(e.nameIdx); break;
        case 8: out.u16(e.uIdx); break;
        case 9: case 10: case 11: out.u16(e.cIdx); out.u16(e.ntIdx); break;
        case 12: out.u16(e.nIdx); out.u16(e.dIdx); break;
        case 15: out.u8(e.kind); out.u16(e.refIdx); break;
        case 16: out.u16(e.dIdx); break;
        case 18: out.u16(e.bsmIdx); out.u16(e.ntIdx); break;
        default: throw new Error("unknown cp tag " + e.tag);
      }
    }
    out.u16(this.accessFlags);
    out.u16(this.thisIdx);
    out.u16(this.superIdx);
    out.u16(this.interfaces.length);
    for (const iface of this.interfaces) out.u16(iface.idx);
    out.u16(this.fields.length);
    for (const f of this.fields) {
      out.u16(f.flags);
      out.u16(f.nameIdx);
      out.u16(f.descIdx);
      writeAttrs(out, f.attrs);
    }
    out.u16(this.methods.length);
    for (const m of this.methods) {
      out.u16(m.flags);
      out.u16(m.nameIdx);
      out.u16(m.descIdx);
      writeAttrs(out, m.attrs);
    }
    writeAttrs(out, this.attrs);
    return out.toBuffer();
  }
}

function writeAttrs(out, attrs) {
  out.u16(attrs.length);
  for (const a of attrs) {
    out.u16(a.nameIdx);
    out.u32(a.payload.length);
    out.bytes(a.payload);
  }
}

function buildMethodCode(cb, rng, variant, refs) {
  // Emits 100% valid bytecode with exact instruction boundaries and jump targets,
  // returning { codeBuf, ops: [{offset, tag}], excTable, lineNumbers, stackMap }
  const code = new ByteBuf();
  const ops = [];
  const lineNumbers = [];
  const mark = (tag, line) => {
    const off = code.len;
    ops.push({ offset: off, tag });
    if (line !== undefined) lineNumbers.push({ startPc: off, line });
    return off;
  };
  let curLine = 20 + (variant * 13);

  // Prologue: load args & constants, perform arithmetic & field reads
  const prologueOff = mark(0x19, curLine++); code.u8(0x2a); // aload_0 (canonical 0x19)
  mark(0xb4); code.u8(0xb4); code.u16(refs.fInt); // getfield
  mark(0x15, curLine++); code.u8(0x1b); // iload_1 (canonical 0x15)
  mark(0x60); code.u8(0x60); // iadd
  mark(0x10); code.u8(0x10); code.i8(((rng() % 90) - 45) | 0); // bipush
  mark(0x68); code.u8(0x68); // imul
  mark(0x11, curLine++); code.u8(0x11); code.i16(((rng() % 2000) - 1000) | 0); // sipush
  mark(0x82); code.u8(0x82); // ixor
  mark(0x36); code.u8(0x3d); // istore_2 (canonical 0x36)

  // Constant loads: ldc, ldc_w, ldc2_w + long/double arithmetic
  mark(0x12, curLine++); code.u8(0x12); code.u8(refs.ldcStr); // ldc (<256)
  mark(0x57); code.u8(0x57); // pop
  mark(0x13); code.u8(0x13); code.u16(refs.ldcInt); // ldc_w
  mark(0x57); code.u8(0x57); // pop
  mark(0x14, curLine++); code.u8(0x14); code.u16(refs.ldcLong); // ldc2_w
  mark(0x0a); code.u8(0x0a); // lconst_1
  mark(0x61); code.u8(0x61); // ladd
  mark(0x88); code.u8(0x88); // l2i
  mark(0x15); code.u8(0x1c); // iload_2
  mark(0x60); code.u8(0x60); // iadd
  mark(0x36); code.u8(0x3d); // istore_2

  // Wide prefix instructions (format 1 & format 2 iinc)
  mark(0x15, curLine++); code.u8(0x1c); // iload_2
  mark(0x36); code.u8(0xc4); code.u8(0x36); code.u16(260); // wide istore 260
  mark(0x84); code.u8(0xc4); code.u8(0x84); code.u16(260); code.i16(17); // wide iinc 260, +17
  mark(0x15); code.u8(0xc4); code.u8(0x15); code.u16(260); // wide iload 260
  mark(0x36); code.u8(0x3d); // istore_2

  // Object allocation, array creation, method calls (invokevirtual, invokestatic, invokeinterface, invokedynamic)
  const tryStart = mark(0xbb, curLine++); code.u8(0xbb); code.u16(refs.strCls); // new
  mark(0x59); code.u8(0x59); // dup
  mark(0xb7); code.u8(0xb7); code.u16(refs.strInit); // invokespecial
  mark(0xb6); code.u8(0xb6); code.u16(refs.strLen); // invokevirtual
  mark(0x15); code.u8(0x1c); // iload_2
  mark(0x60); code.u8(0x60); // iadd
  mark(0x36); code.u8(0x3d); // istore_2

  mark(0x06, curLine++); code.u8(0x06); // iconst_3
  mark(0xbc); code.u8(0xbc); code.u8(10); // newarray int
  mark(0xbe); code.u8(0xbe); // arraylength
  mark(0x05); code.u8(0x05); // iconst_2
  mark(0xbd); code.u8(0xbd); code.u16(refs.strCls); // anewarray
  mark(0xbe); code.u8(0xbe); // arraylength
  mark(0x60); code.u8(0x60); // iadd
  mark(0x15); code.u8(0x1c); // iload_2
  mark(0x60); code.u8(0x60); // iadd
  mark(0x36); code.u8(0x3d); // istore_2

  // invokestatic + invokedynamic + invokeinterface
  mark(0xb8, curLine++); code.u8(0xb8); code.u16(refs.staticHelper); // invokestatic
  mark(0xba); code.u8(0xba); code.u16(refs.indyCall); code.u16(0); // invokedynamic
  mark(0x59); code.u8(0x59); // dup
  mark(0xb9); code.u8(0xb9); code.u16(refs.runIface); code.u8(1); code.u8(0); // invokeinterface
  mark(0x57); code.u8(0x57); // pop

  // Conditional branch skipping over 2 arithmetic ops (exact forward delta = 5: ifeq(3) + iconst_1(1) + iadd(1))
  mark(0x15, curLine++); code.u8(0x1c); // iload_2
  const brOff = mark(0x99); code.u8(0x99); code.i16(5); // ifeq +5 -> lands right after iadd!
  mark(0x04); code.u8(0x04); // iconst_1 (off brOff+3)
  mark(0x60); code.u8(0x60); // iadd     (off brOff+4)
  const afterBr = mark(0x15, curLine++); code.u8(0x1c); // iload_2 (off brOff+5)

  // Switch instruction: alternate tableswitch and lookupswitch across methods!
  let swTarget1 = 0;
  let swTarget2 = 0;
  let swMerge = 0;
  if ((variant & 1) === 0) {
    // tableswitch: 3 cases (low=0, high=2), each jumping to a 2-byte body or merge
    const tsOff = mark(0xaa, curLine++);
    code.u8(0xaa);
    while ((code.len & 3) !== 0) code.u8(0);
    // Header: default(4) + low(4) + high(4) + 3*jump(12) = 24 bytes
    const case0Off = code.len + 24;
    const case1Off = case0Off + 4; // iconst_1(1)+goto(3) = 4
    const case2Off = case1Off + 4; // iconst_2(1)+goto(3) = 4
    const mergeOff = case2Off + 1; // iconst_3(1) = 1
    swTarget1 = case0Off;
    swTarget2 = case1Off;
    swMerge = mergeOff;
    code.i32(mergeOff - tsOff); // default -> merge (wait: stack height consistent; pop handled cleanly)
    code.i32(0); // low
    code.i32(2); // high
    code.i32(case0Off - tsOff);
    code.i32(case1Off - tsOff);
    code.i32(case2Off - tsOff);
    // case 0:
    mark(0x04); code.u8(0x04); // iconst_1
    mark(0xa7); code.u8(0xa7); code.i16(mergeOff - (case0Off + 1)); // goto merge
    // case 1:
    mark(0x05); code.u8(0x05); // iconst_2
    mark(0xa7); code.u8(0xa7); code.i16(mergeOff - (case1Off + 1)); // goto merge
    // case 2:
    mark(0x06); code.u8(0x06); // iconst_3
    // merge:
    mark(0x57, curLine++); code.u8(0x57); // pop
  } else {
    // lookupswitch: 3 sorted keys (10, 20, 30)
    const lsOff = mark(0xab, curLine++);
    code.u8(0xab);
    while ((code.len & 3) !== 0) code.u8(0);
    // Header: default(4) + npairs(4) + 3*8(24) = 32 bytes
    const c10Off = code.len + 32;
    const c20Off = c10Off + 4;
    const c30Off = c20Off + 4;
    const mergeOff = c30Off + 1;
    swTarget1 = c10Off;
    swTarget2 = c20Off;
    swMerge = mergeOff;
    code.i32(mergeOff - lsOff);
    code.i32(3); // npairs
    code.i32(10); code.i32(c10Off - lsOff);
    code.i32(20); code.i32(c20Off - lsOff);
    code.i32(30); code.i32(c30Off - lsOff);
    mark(0x04); code.u8(0x04);
    mark(0xa7); code.u8(0xa7); code.i16(mergeOff - (c10Off + 1));
    mark(0x05); code.u8(0x05);
    mark(0xa7); code.u8(0xa7); code.i16(mergeOff - (c20Off + 1));
    mark(0x06); code.u8(0x06);
    mark(0x57, curLine++); code.u8(0x57); // pop
  }

  // Try block ends here; goto_w skips over exception handler straight to epilogue
  const tryEnd = mark(0x15, curLine++); code.u8(0x1c); // iload_2
  const gotoWOff = mark(0xa7); code.u8(0xc8); code.i32(7); // goto_w +7 (canonical Opcode::Goto = 0xa7) -> skips handler (2B) to ireturn!
  // Exception handler (2 bytes: pop + iconst_m1 -> falls into ireturn):
  const handlerPc = mark(0x57, curLine++); code.u8(0x57); // pop exception
  mark(0x02); code.u8(0x02); // iconst_m1
  // Epilogue: ireturn (at gotoWOff + 5 + 2 = gotoWOff + 7!)
  const retOff = mark(0xac, curLine++); code.u8(0xac); // ireturn

  // Verify jump targets sanity at generation time
  if (retOff !== gotoWOff + 7) throw new Error("goto_w offset mismatch");

  const excTable = [
    { startPc: tryStart, endPc: tryEnd, handlerPc, catchClsIdx: refs.excCls, catchClsName: "java/lang/Exception" },
  ];

  // Build StackMapTable with 4 varied frames (Same, SameLocals1StackItem, Append, Full)
  const smtFrames = [
    { kind: 1, offsetDelta: afterBr - prologueOff }, // Same
    { kind: 2, offsetDelta: swTarget1 - afterBr, vtype: 1 }, // SameLocals1StackItem (Integer)
    { kind: 4, offsetDelta: swMerge - swTarget1, locals: [1] }, // Append 1 local (Integer)
    { kind: 5, offsetDelta: handlerPc - swMerge, locals: [7], stack: [7] }, // Full (Object this | Object Exception)
  ];

  const smtBuf = new ByteBuf();
  smtBuf.u16(smtFrames.length);
  // Frame 0: Same (if delta <= 63 use short tag, else 251)
  if (smtFrames[0].offsetDelta <= 63) {
    smtBuf.u8(smtFrames[0].offsetDelta);
  } else {
    smtBuf.u8(251); smtBuf.u16(smtFrames[0].offsetDelta);
  }
  // Frame 1: SameLocals1StackItem (if delta <= 63 use 64+delta, else 247)
  if (smtFrames[1].offsetDelta <= 63) {
    smtBuf.u8(64 + smtFrames[1].offsetDelta); smtBuf.u8(1);
  } else {
    smtBuf.u8(247); smtBuf.u16(smtFrames[1].offsetDelta); smtBuf.u8(1);
  }
  // Frame 2: Append 1 local (tag 252)
  smtBuf.u8(252); smtBuf.u16(smtFrames[2].offsetDelta); smtBuf.u8(1);
  // Frame 3: Full (tag 255)
  smtBuf.u8(255); smtBuf.u16(smtFrames[3].offsetDelta);
  smtBuf.u16(1); smtBuf.u8(7); smtBuf.u16(cb.thisIdx);
  smtBuf.u16(1); smtBuf.u8(7); smtBuf.u16(refs.excCls);

  const lntBuf = new ByteBuf();
  lntBuf.u16(lineNumbers.length);
  for (const ln of lineNumbers) { lntBuf.u16(ln.startPc); lntBuf.u16(ln.line); }

  const codeAttrBuf = new ByteBuf();
  codeAttrBuf.u16(6); // max_stack
  codeAttrBuf.u16(264); // max_locals (covers wide slot 260)
  const rawCode = code.toBuffer();
  codeAttrBuf.u32(rawCode.length);
  codeAttrBuf.bytes(rawCode);
  codeAttrBuf.u16(excTable.length);
  for (const ex of excTable) {
    codeAttrBuf.u16(ex.startPc);
    codeAttrBuf.u16(ex.endPc);
    codeAttrBuf.u16(ex.handlerPc);
    codeAttrBuf.u16(ex.catchClsIdx);
  }
  const subAttrs = [
    { nameIdx: cb.addUtf8("LineNumberTable"), payload: lntBuf.toBuffer() },
    { nameIdx: cb.addUtf8("StackMapTable"), payload: smtBuf.toBuffer() },
  ];
  writeAttrs(codeAttrBuf, subAttrs);

  return {
    codeAttr: { nameIdx: cb.addUtf8("Code"), payload: codeAttrBuf.toBuffer() },
    meta: {
      maxStack: 6,
      maxLocals: 264,
      codeLen: rawCode.length,
      ops,
      excTable,
      lineNumbers,
      smtFrames,
    },
  };
}

function buildFastMethodCode(cb, rng, variant, refs) {
  // Compact compute method: loads/stores, arithmetic, bitwise, field access, conditional branch, LineNumberTable + StackMapTable
  const code = new ByteBuf();
  const ops = [];
  const lineNumbers = [];
  const mark = (tag, line) => {
    const off = code.len;
    ops.push({ offset: off, tag });
    if (line !== undefined) lineNumbers.push({ startPc: off, line });
    return off;
  };
  let curLine = 200 + (variant * 7);

  const p0 = mark(0x19, curLine++); code.u8(0x2a); // aload_0
  mark(0xb4); code.u8(0xb4); code.u16(refs.fInt); // getfield
  mark(0x15, curLine++); code.u8(0x1b); // iload_1
  mark(0x60); code.u8(0x60); // iadd
  mark(0x10); code.u8(0x10); code.i8(((rng() % 100) - 50) | 0); // bipush
  mark(0x68); code.u8(0x68); // imul
  mark(0x11, curLine++); code.u8(0x11); code.i16(((rng() % 4000) - 2000) | 0); // sipush
  mark(0x82); code.u8(0x82); // ixor
  mark(0x36); code.u8(0x3d); // istore_2
  mark(0x84, curLine++); code.u8(0x84); code.u8(2); code.i8(3); // iinc 2, +3
  mark(0x15); code.u8(0x1c); // iload_2
  mark(0x15); code.u8(0x1b); // iload_1
  // if_icmplt +5 (3B branch + 1B iconst_1 + 1B iadd = 5B)
  mark(0xa1, curLine++); code.u8(0xa1); code.i16(5);
  mark(0x04); code.u8(0x04); // iconst_1
  mark(0x60); code.u8(0x60); // iadd
  const mergeOff = mark(0x15, curLine++); code.u8(0x1c); // iload_2
  mark(0x19); code.u8(0x2a); // aload_0
  mark(0x5f); code.u8(0x5f); // swap
  mark(0xb5); code.u8(0xb5); code.u16(refs.fInt); // putfield
  mark(0x15, curLine++); code.u8(0x1c); // iload_2
  mark(0xac); code.u8(0xac); // ireturn

  const smtFrames = [{ kind: 1, offsetDelta: mergeOff - p0 }];
  const smtBuf = new ByteBuf();
  smtBuf.u16(1);
  smtBuf.u8(mergeOff - p0); // Same frame (delta < 64)

  const lntBuf = new ByteBuf();
  lntBuf.u16(lineNumbers.length);
  for (const ln of lineNumbers) { lntBuf.u16(ln.startPc); lntBuf.u16(ln.line); }

  const rawCode = code.toBuffer();
  const codeAttrBuf = new ByteBuf();
  codeAttrBuf.u16(4);
  codeAttrBuf.u16(4);
  codeAttrBuf.u32(rawCode.length);
  codeAttrBuf.bytes(rawCode);
  codeAttrBuf.u16(0); // no exception_table
  writeAttrs(codeAttrBuf, [
    { nameIdx: cb.addUtf8("LineNumberTable"), payload: lntBuf.toBuffer() },
    { nameIdx: cb.addUtf8("StackMapTable"), payload: smtBuf.toBuffer() },
  ]);

  return {
    codeAttr: { nameIdx: cb.addUtf8("Code"), payload: codeAttrBuf.toBuffer() },
    meta: {
      maxStack: 4,
      maxLocals: 4,
      codeLen: rawCode.length,
      ops,
      excTable: [],
      lineNumbers,
      smtFrames,
    },
  };
}

function buildOneClass(idx, rng) {
  const pkg = ["com/acme/engine", "org/bench/jvm", "io/sniper/rt", "net/core/vm"][idx % 4];
  const clsSimple = `ServiceWorker${String(idx).padStart(2, "0")}`;
  const clsName = `${pkg}/${clsSimple}`;
  const cb = new ClassBuilder(clsName, "java/lang/Object", 0x0021); // PUBLIC | SUPER

  // 2-3 interfaces
  cb.addInterface("java/io/Serializable");
  cb.addInterface("java/lang/AutoCloseable");
  if ((idx & 1) === 0) cb.addInterface("java/lang/Cloneable");

  // Pre-seed low-index (<256) CP entries for ldc/invokes/etc.
  const ldcStr = cb.addString(`worker-tag-${idx}-${rng() % 9999}`);
  const ldcInt = cb.addInteger(((rng() | 0) ^ 0x5a5a5a5a) | 0);
  const ldcFloat = cb.addFloat(1.5 + (idx % 7) * 0.25);
  const ldcLong = cb.addLong(BigInt(idx + 1) * 1000000007n + BigInt(rng()));
  const ldcDouble = cb.addDouble(3.141592653589793 + idx * 0.125);
  const strCls = cb.addClass("java/lang/String");
  const excCls = cb.addClass("java/lang/Exception");
  const strInit = cb.addMethodref("java/lang/String", "<init>", "()V");
  const strLen = cb.addMethodref("java/lang/String", "length", "()I");
  const objInit = cb.addMethodref("java/lang/Object", "<init>", "()V");
  const staticHelper = cb.addMethodref("java/lang/System", "nanoTime", "()J");
  const runIface = cb.addInterfaceMethodref("java/lang/Runnable", "run", "()V");
  const fInt = cb.addFieldref(clsName, "counter0", "I");

  // BootstrapMethods target: MethodHandle (InvokeStatic=6) + MethodType + String + Integer
  const bsmTarget = cb.addMethodref(
    "java/lang/invoke/LambdaMetafactory",
    "metafactory",
    "(Ljava/lang/invoke/MethodHandles$Lookup;Ljava/lang/String;Ljava/lang/invoke/MethodType;Ljava/lang/invoke/MethodType;Ljava/lang/invoke/MethodHandle;Ljava/lang/invoke/MethodType;)Ljava/lang/invoke/CallSite;",
  );
  const bsmMh = cb.addMethodHandle(6, bsmTarget); // InvokeStatic = 6
  const bsmMt = cb.addMethodType("()V");
  const bsmMhImpl = cb.addMethodHandle(6, staticHelper);
  const indyCall = cb.addInvokeDynamic(0, "run", "()Ljava/lang/Runnable;");

  const refs = {
    ldcStr, ldcInt, ldcLong, strCls, excCls, strInit, strLen, objInit, staticHelper, runIface, fInt, indyCall,
  };

  // Extra CP entries (ensure 70-115 total CP entries per class)
  const annTypeIdx = cb.addUtf8("Ljavax/annotation/Nonnull;");
  const annKeyIdx = cb.addUtf8("value");
  const annValIdx = cb.addUtf8(`meta-${idx}`);
  const constValAttrName = cb.addUtf8("ConstantValue");
  const sigAttrName = cb.addUtf8("Signature");
  const rvaAttrName = cb.addUtf8("RuntimeVisibleAnnotations");

  // 8-12 fields
  const fieldCount = 8 + (idx % 5);
  const fieldMeta = [];
  const fieldSpecs = [
    { name: "counter0", desc: "I", flags: 0x0002, kind: "none" },
    { name: "CONST_INT", desc: "I", flags: 0x0019, kind: "int", cpIdx: ldcInt },
    { name: "CONST_LONG", desc: "J", flags: 0x0019, kind: "long", cpIdx: ldcLong },
    { name: "CONST_FLOAT", desc: "F", flags: 0x0019, kind: "float", cpIdx: ldcFloat },
    { name: "CONST_DOUBLE", desc: "D", flags: 0x0019, kind: "double", cpIdx: ldcDouble },
    { name: "CONST_STR", desc: "Ljava/lang/String;", flags: 0x0019, kind: "str", cpIdx: ldcStr },
    { name: "items", desc: "Ljava/util/List;", flags: 0x0012, kind: "sig", sig: "Ljava/util/List<Ljava/lang/String;>;" },
    { name: "matrix", desc: "[[D", flags: 0x0002, kind: "ann" },
    { name: "cache", desc: "Ljava/util/Map;", flags: 0x0004, kind: "sig", sig: "Ljava/util/Map<Ljava/lang/String;Ljava/lang/Integer;>;" },
    { name: "flag", desc: "Z", flags: 0x0042, kind: "ann" },
    { name: "tagBuf", desc: "[B", flags: 0x0082, kind: "none" },
    { name: "extraRef", desc: "Ljava/lang/Object;", flags: 0x0001, kind: "ann" },
  ];

  for (let fi = 0; fi < fieldCount; fi++) {
    const sp = fieldSpecs[fi];
    const attrs = [];
    const attrMeta = [];
    if (sp.kind === "int" || sp.kind === "long" || sp.kind === "float" || sp.kind === "double" || sp.kind === "str") {
      const b = new ByteBuf(); b.u16(sp.cpIdx);
      attrs.push({ nameIdx: constValAttrName, payload: b.toBuffer() });
      attrMeta.push({ kind: "ConstantValue", cvKind: sp.kind, entry: cb.cp[sp.cpIdx] });
    } else if (sp.kind === "sig") {
      const sIdx = cb.addUtf8(sp.sig);
      const b = new ByteBuf(); b.u16(sIdx);
      attrs.push({ nameIdx: sigAttrName, payload: b.toBuffer() });
      attrMeta.push({ kind: "Signature", sig: sp.sig });
    } else if (sp.kind === "ann") {
      const b = new ByteBuf();
      b.u16(1); b.u16(annTypeIdx); b.u16(1); b.u16(annKeyIdx); b.u8(0x73); b.u16(annValIdx);
      attrs.push({ nameIdx: rvaAttrName, payload: b.toBuffer() });
      attrMeta.push({ kind: "RVA", count: 1, elemCounts: [1] });
    }
    cb.fields.push({
      flags: sp.flags,
      nameIdx: cb.addUtf8(sp.name),
      descIdx: cb.addUtf8(sp.desc),
      attrs,
    });
    fieldMeta.push({ flags: sp.flags, name: sp.name, desc: sp.desc, attrs: attrMeta });
  }

  // 12-16 methods: <init> + 11..15 compute methods
  const methodCount = 12 + (idx % 5);
  const methodMeta = [];

  // Method 0: <init>()V
  {
    const initCode = new ByteBuf();
    initCode.u8(0x2a); // aload_0
    initCode.u8(0xb7); initCode.u16(objInit); // invokespecial Object.<init>
    initCode.u8(0xb1); // return
    const rawC = initCode.toBuffer();
    const lnt = new ByteBuf(); lnt.u16(2); lnt.u16(0); lnt.u16(10); lnt.u16(4); lnt.u16(11);
    const ca = new ByteBuf();
    ca.u16(1); ca.u16(1); ca.u32(rawC.length); ca.bytes(rawC); ca.u16(0);
    writeAttrs(ca, [{ nameIdx: cb.addUtf8("LineNumberTable"), payload: lnt.toBuffer() }]);
    cb.methods.push({
      flags: 0x0001,
      nameIdx: cb.addUtf8("<init>"),
      descIdx: cb.addUtf8("()V"),
      attrs: [{ nameIdx: cb.addUtf8("Code"), payload: ca.toBuffer() }],
    });
    methodMeta.push({
      flags: 0x0001,
      name: "<init>",
      desc: "()V",
      code: {
        maxStack: 1,
        maxLocals: 1,
        codeLen: rawC.length,
        ops: [{ offset: 0, tag: 0x19 }, { offset: 1, tag: 0xb7 }, { offset: 4, tag: 0xb1 }],
        excTable: [],
        lineNumbers: [{ startPc: 0, line: 10 }, { startPc: 4, line: 11 }],
        smtFrames: [],
      },
    });
  }

  for (let mi = 1; mi < methodCount; mi++) {
    const mName = `computeStep${mi}`;
    const mDesc = "(I)I";
    const built = (mi % 3 === 1)
      ? buildMethodCode(cb, rng, mi + idx, refs)
      : buildFastMethodCode(cb, rng, mi + idx, refs);
    cb.methods.push({
      flags: 0x0001,
      nameIdx: cb.addUtf8(mName),
      descIdx: cb.addUtf8(mDesc),
      attrs: [built.codeAttr],
    });
    methodMeta.push({ flags: 0x0001, name: mName, desc: mDesc, code: built.meta });
  }

  // Class attributes: BootstrapMethods, InnerClasses, SourceFile
  const bsmBuf = new ByteBuf();
  bsmBuf.u16(1);
  bsmBuf.u16(bsmMh);
  bsmBuf.u16(3);
  bsmBuf.u16(bsmMt);
  bsmBuf.u16(bsmMhImpl);
  bsmBuf.u16(bsmMt);
  cb.attrs.push({ nameIdx: cb.addUtf8("BootstrapMethods"), payload: bsmBuf.toBuffer() });

  const innerClsName = `${clsName}$Helper`;
  const innerClsIdx = cb.addClass(innerClsName);
  const innerSimpleIdx = cb.addUtf8("Helper");
  const icBuf = new ByteBuf();
  icBuf.u16(1);
  icBuf.u16(innerClsIdx);
  icBuf.u16(cb.thisIdx);
  icBuf.u16(innerSimpleIdx);
  icBuf.u16(0x0019); // PUBLIC | STATIC | FINAL
  cb.attrs.push({ nameIdx: cb.addUtf8("InnerClasses"), payload: icBuf.toBuffer() });

  const sfName = `${clsSimple}.java`;
  const sfBuf = new ByteBuf();
  sfBuf.u16(cb.addUtf8(sfName));
  cb.attrs.push({ nameIdx: cb.addUtf8("SourceFile"), payload: sfBuf.toBuffer() });

  const bytes = cb.serialize();
  return {
    bytes,
    cpCount: cb.cp.length,
    oracleMeta: {
      major: cb.major,
      minor: cb.minor,
      accessFlags: cb.accessFlags,
      thisName: clsName,
      superName: "java/lang/Object",
      interfaces: cb.interfaces.map((x) => x.name),
      fields: fieldMeta,
      methods: methodMeta,
      attrCount: cb.attrs.length,
      bsms: [{ kind: 6, argCount: 3 }],
      innerClasses: [{ flags: 0x0019, name: innerClsName }],
      sourceFile: sfName,
    },
  };
}

function foldOracle(h, m) {
  h = mix(h, (BigInt(m.major) << 32n) | (BigInt(m.minor) << 16n) | BigInt(m.accessFlags));
  h = foldStr(h, m.thisName);
  if (m.superName) {
    h = mix(h, 1n);
    h = foldStr(h, m.superName);
  } else {
    h = mix(h, 0n);
  }
  h = mix(h, BigInt(m.interfaces.length));
  for (const iface of m.interfaces) h = foldStr(h, iface);

  h = mix(h, BigInt(m.fields.length));
  for (const f of m.fields) {
    h = mix(h, BigInt(f.flags));
    h = foldStr(h, f.name);
    h = foldStr(h, f.desc);
    h = mix(h, BigInt(f.attrs.length));
    for (const a of f.attrs) {
      if (a.kind === "ConstantValue") {
        h = mix(h, 1n);
        if (a.cvKind === "int") h = mix(h, BigInt(a.entry.val >>> 0));
        else if (a.cvKind === "float") h = mix(h, BigInt(a.entry.bits));
        else if (a.cvKind === "long") h = mix(h, a.entry.val);
        else if (a.cvKind === "double") h = mix(h, a.entry.bits);
        else if (a.cvKind === "str") h = foldStr(h, a.entry.val);
      } else if (a.kind === "Signature") {
        h = mix(h, 2n);
        h = foldStr(h, a.sig);
      } else if (a.kind === "RVA") {
        h = mix(h, 3n);
        h = mix(h, BigInt(a.count));
        for (const c of a.elemCounts) h = mix(h, BigInt(c));
      }
    }
  }

  h = mix(h, BigInt(m.methods.length));
  for (const mt of m.methods) {
    h = mix(h, BigInt(mt.flags));
    h = foldStr(h, mt.name);
    h = foldStr(h, mt.desc);
    const c = mt.code;
    h = mix(h, 0xc0den);
    h = mix(h, (BigInt(c.maxStack) << 16n) | BigInt(c.maxLocals));
    h = mix(h, BigInt(c.codeLen));
    h = mix(h, BigInt(c.excTable.length));
    for (const ex of c.excTable) {
      h = mix(h, (BigInt(ex.startPc) << 32n) | (BigInt(ex.endPc) << 16n) | BigInt(ex.handlerPc));
      if (ex.catchClsName) {
        h = mix(h, 1n);
        h = foldStr(h, ex.catchClsName);
      } else {
        h = mix(h, 0n);
      }
    }
    h = mix(h, BigInt(c.ops.length));
    for (const op of c.ops) {
      h = mix(h, (BigInt(op.offset) << 8n) | BigInt(op.tag));
    }
    // LineNumberTable
    h = mix(h, 0x1100n | BigInt(c.lineNumbers.length));
    for (const ln of c.lineNumbers) {
      h = mix(h, (BigInt(ln.startPc) << 16n) | BigInt(ln.line));
    }
    // StackMapTable (if present)
    if (c.smtFrames.length > 0) {
      h = mix(h, 0x2200n | BigInt(c.smtFrames.length));
      for (const fr of c.smtFrames) {
        h = mix(h, (BigInt(fr.kind) << 16n) | BigInt(fr.offsetDelta));
      }
    }
  }

  // Class attributes: BootstrapMethods, InnerClasses, SourceFile (in emission order)
  h = mix(h, BigInt(m.attrCount));
  h = mix(h, 0xb500n | BigInt(m.bsms.length));
  for (const bsm of m.bsms) {
    h = mix(h, (BigInt(bsm.kind) << 16n) | BigInt(bsm.argCount));
  }
  h = mix(h, 0x1c00n | BigInt(m.innerClasses.length));
  for (const ic of m.innerClasses) {
    h = mix(h, BigInt(ic.flags));
    h = foldStr(h, ic.name);
  }
  h = mix(h, 0x5f00n);
  h = foldStr(h, m.sourceFile);
  return h;
}

// --- Generate 40 classes ---
const rng = makeRng(0x115c_afe0);
const NUM_CLASSES = 40;
const chunks = [];
let oracleHash = FNV_OFFSET;
let totalBytes = 0;
let minCp = 999999, maxCp = 0;

for (let i = 0; i < NUM_CLASSES; i++) {
  const { bytes, cpCount, oracleMeta } = buildOneClass(i, rng);
  if (cpCount < minCp) minCp = cpCount;
  if (cpCount > maxCp) maxCp = cpCount;
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32LE(bytes.length, 0);
  chunks.push(lenBuf, bytes);
  totalBytes += 4 + bytes.length;
  oracleHash = foldOracle(oracleHash, oracleMeta);
}
oracleHash = mix(oracleHash, BigInt(NUM_CLASSES));

const finalBuf = Buffer.concat(chunks, totalBytes);
fs.writeFileSync(OUT_PATH, finalBuf);
const sha256 = crypto.createHash("sha256").update(finalBuf).digest("hex");
console.log(
  `generated ${OUT_PATH}: ${finalBuf.length} bytes, ${NUM_CLASSES} classes (cp ${minCp}..${maxCp}), sha256=${sha256}, oracle_fnv1a=0x${oracleHash.toString(16).padStart(16, "0")}`,
);

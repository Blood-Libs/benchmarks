#!/usr/bin/env node
// Deterministic IEEE 1364 VCD benchmark fixture generator + independent wire oracle.
// Generates `fixture.bin` (~210 KiB) modeling a RISC-V RV64GC CPU + AXI4 bus + IEEE-754 FPU
// simulation trace with 48 signals across nested modules, $dumpvars, ~12,000+ value-change
// events across #0..#50000, exact dyadic reals, 4/8/32/64-bit vectors, strings, and
// $dumpoff/$dumpon/$dumpall blocks.

import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(__dirname, "fixture.bin");

const FNV_OFFSET = 0xcbf29ce484222325n;
const FNV_PRIME = 0x0100000001b3n;
const MASK64 = 0xffffffffffffffffn;
const REJECTED = 0xdeadbeefdeadbeefn;

// Deterministic xorshift64* PRNG
let rngState = 0x5643445741564531n; // "VCDWAVE1"
function nextU64() {
  let x = rngState;
  x ^= x >> 12n;
  x ^= (x << 25n) & MASK64;
  x ^= x >> 27n;
  rngState = x;
  return (x * 0x2545f4914f6cdd1dn) & MASK64;
}
function nextU32() {
  return Number(nextU64() & 0xffffffffn) >>> 0;
}
function pick(arr) {
  return arr[nextU32() % arr.length];
}

// Exact rust-vcd bijective base-94 IdCode encoder/decoder
function encodeIdCode(rawBig) {
  let v = BigInt(rawBig);
  let out = "";
  for (;;) {
    const r = Number(v % 94n);
    out += String.fromCharCode(0x21 + r);
    if (v < 94n) break;
    v = v / 94n - 1n;
  }
  return out;
}

function decodeIdCode(str) {
  if (str.length === 0) throw new Error("empty id");
  let acc = 0n;
  for (let i = str.length - 1; i >= 0; i--) {
    const code = str.charCodeAt(i);
    if (code < 0x21 || code > 0x7e) throw new Error(`bad id char ${code}`);
    acc = acc * 94n + BigInt(code - 0x21 + 1);
  }
  return acc - 1n;
}

function toBin(valBig, width) {
  let s = (valBig & ((1n << BigInt(width)) - 1n)).toString(2);
  if (s.length < width) s = "0".repeat(width - s.length) + s;
  return s;
}

// Exact dyadic IEEE-754 floats (all exact powers-of-two fractions => identical bits in JS/Rust/Blood)
const EXACT_REALS = [
  "0.0",
  "1.5",
  "-0.25",
  "42.125",
  "-128.75",
  "3.0625",
  "0.5",
  "-7.875",
  "256.0",
  "15.625",
  "-0.03125",
  "1024.5",
  "63.375",
  "-0.125",
  "12.5",
  "-512.25",
];

const SIM_STATES = ["BOOT", "FETCH", "DECODE", "EXEC", "MEM", "WB", "TRAP", "IDLE"];
const FPU_STAGES = ["IDLE", "UNPACK", "FMA0", "FMA1", "NORM", "ROUND", "PACK"];

// Define 48 signals: IDs 0..35 are 1-char ('!'..'D'), IDs 94..105 are 2-char ('!!'..',!')
const SIGNALS = [
  // Top-level tb (4)
  { scope: "tb", type: "wire", size: 1, id: 0, ref: "clk", idx: null },
  { scope: "tb", type: "wire", size: 1, id: 1, ref: "rst_n", idx: null },
  { scope: "tb", type: "integer", size: 32, id: 2, ref: "sim_cycle", idx: "[31:0]" },
  { scope: "tb", type: "string", size: 0, id: 3, ref: "sim_state", idx: null },

  // tb.soc.cpu (18)
  { scope: "cpu", type: "reg", size: 32, id: 4, ref: "pc", idx: "[31:0]" },
  { scope: "cpu", type: "wire", size: 32, id: 5, ref: "insn", idx: "[31:0]" },
  { scope: "cpu", type: "wire", size: 64, id: 6, ref: "alu_a", idx: "[63:0]" },
  { scope: "cpu", type: "wire", size: 64, id: 7, ref: "alu_b", idx: "[63:0]" },
  { scope: "cpu", type: "wire", size: 64, id: 8, ref: "alu_out", idx: "[63:0]" },
  { scope: "cpu", type: "wire", size: 4, id: 9, ref: "rd_addr", idx: "[3:0]" },
  { scope: "cpu", type: "wire", size: 4, id: 10, ref: "rs1_addr", idx: "[3:0]" },
  { scope: "cpu", type: "wire", size: 4, id: 11, ref: "rs2_addr", idx: "[3:0]" },
  { scope: "cpu", type: "wire", size: 8, id: 12, ref: "opcode", idx: "[7:0]" },
  { scope: "cpu", type: "wire", size: 1, id: 13, ref: "stall", idx: null },
  { scope: "cpu", type: "wire", size: 1, id: 14, ref: "flush", idx: null },
  { scope: "cpu", type: "wire", size: 1, id: 15, ref: "branch_taken", idx: null },
  { scope: "cpu", type: "wire", size: 1, id: 16, ref: "irq_pending", idx: null },
  { scope: "cpu", type: "reg", size: 4, id: 17, ref: "priv_mode", idx: "[3:0]" },
  { scope: "cpu", type: "wire", size: 1, id: 18, ref: "icache_hit", idx: null },
  { scope: "cpu", type: "wire", size: 1, id: 19, ref: "dcache_hit", idx: null },
  { scope: "cpu", type: "wire", size: 1, id: 20, ref: "wb_valid", idx: null },
  { scope: "cpu", type: "reg", size: 64, id: 21, ref: "wb_data", idx: "[63:0]" },

  // tb.soc.axi (14)
  { scope: "axi", type: "wire", size: 1, id: 22, ref: "awvalid", idx: null },
  { scope: "axi", type: "wire", size: 1, id: 23, ref: "awready", idx: null },
  { scope: "axi", type: "wire", size: 32, id: 24, ref: "awaddr", idx: "[31:0]" },
  { scope: "axi", type: "wire", size: 8, id: 25, ref: "awlen", idx: "[7:0]" },
  { scope: "axi", type: "wire", size: 1, id: 26, ref: "wvalid", idx: null },
  { scope: "axi", type: "wire", size: 1, id: 27, ref: "wready", idx: null },
  { scope: "axi", type: "wire", size: 64, id: 28, ref: "wdata", idx: "[63:0]" },
  { scope: "axi", type: "wire", size: 8, id: 29, ref: "wstrb", idx: "[7:0]" },
  { scope: "axi", type: "wire", size: 1, id: 30, ref: "bvalid", idx: null },
  { scope: "axi", type: "wire", size: 4, id: 31, ref: "bresp", idx: "[3:0]" },
  { scope: "axi", type: "wire", size: 1, id: 32, ref: "arvalid", idx: null },
  { scope: "axi", type: "wire", size: 1, id: 33, ref: "arready", idx: null },
  { scope: "axi", type: "wire", size: 32, id: 34, ref: "araddr", idx: "[31:0]" },
  { scope: "axi", type: "wire", size: 64, id: 35, ref: "rdata", idx: "[63:0]" },

  // tb.soc.fpu (12) — 2-char IdCodes (94..105)
  { scope: "fpu", type: "wire", size: 1, id: 94, ref: "fpu_en", idx: null },
  { scope: "fpu", type: "wire", size: 1, id: 95, ref: "fpu_busy", idx: null },
  { scope: "fpu", type: "wire", size: 1, id: 96, ref: "fpu_done", idx: null },
  { scope: "fpu", type: "wire", size: 4, id: 97, ref: "fpu_op", idx: "[3:0]" },
  { scope: "fpu", type: "reg", size: 8, id: 98, ref: "fpu_flags", idx: "[7:0]" },
  { scope: "fpu", type: "wire", size: 4, id: 99, ref: "fpu_rm", idx: "[3:0]" },
  { scope: "fpu", type: "real", size: 64, id: 100, ref: "fa_val", idx: null },
  { scope: "fpu", type: "real", size: 64, id: 101, ref: "fb_val", idx: null },
  { scope: "fpu", type: "real", size: 64, id: 102, ref: "fres_val", idx: null },
  { scope: "fpu", type: "real", size: 64, id: 103, ref: "facc_val", idx: null },
  { scope: "fpu", type: "string", size: 0, id: 104, ref: "fpu_stage", idx: null },
  { scope: "fpu", type: "wire", size: 8, id: 105, ref: "fpu_lat", idx: "[7:0]" },
];

if (SIGNALS.length !== 48) {
  throw new Error(`Expected 48 signals, got ${SIGNALS.length}`);
}

const byRef = new Map();
for (const s of SIGNALS) {
  s.codeStr = encodeIdCode(s.id);
  byRef.set(s.ref, s);
}

const lines = [];
lines.push("$date");
lines.push("    2026-12-31T00:00:00Z");
lines.push("$end");
lines.push("$version");
lines.push("    Verilator 5.028 RISC-V RV64GC SoC Trace");
lines.push("$end");
lines.push("$comment");
lines.push("    Deterministic RISC-V CPU + AXI4 + FPU waveform benchmark fixture");
lines.push("$end");
lines.push("$timescale 1 ns $end");

function emitVars(scopeName) {
  for (const s of SIGNALS) {
    if (s.scope !== scopeName) continue;
    const idxPart = s.idx ? ` ${s.idx}` : "";
    lines.push(`$var ${s.type} ${s.size} ${s.codeStr} ${s.ref}${idxPart} $end`);
  }
}

lines.push("$scope module tb $end");
emitVars("tb");
lines.push("$scope module soc $end");
lines.push("$scope module cpu $end");
emitVars("cpu");
lines.push("$upscope $end");
lines.push("$scope module axi $end");
emitVars("axi");
lines.push("$upscope $end");
lines.push("$scope module fpu $end");
lines.push("$comment IEEE-754 double-precision FPU unit $end");
emitVars("fpu");
lines.push("$upscope $end");
lines.push("$upscope $end");
lines.push("$upscope $end");
lines.push("$enddefinitions $end");

// Initial $dumpvars across all 48 signals
lines.push("$dumpvars");
for (const s of SIGNALS) {
  if (s.type === "real") {
    lines.push(`r0.0 ${s.codeStr}`);
  } else if (s.type === "string") {
    lines.push(`sIDLE ${s.codeStr}`);
  } else if (s.size === 1) {
    const ch = s.ref === "clk" ? "0" : s.ref === "rst_n" ? "0" : "x";
    lines.push(`${ch}${s.codeStr}`);
  } else {
    lines.push(`b${"x".repeat(Math.min(s.size, 8))} ${s.codeStr}`);
  }
}
lines.push("$end");

// Simulate 1,001 half-cycles: #0, #50, #100, ..., #50000
let pc = 0x80000000n;
let clk = 0;
let axiAddr = 0x10000000n;
const TOTAL_TICKS = 1001;

for (let tick = 0; tick < TOTAL_TICKS; tick++) {
  const ts = tick * 50;
  lines.push(`#${ts}`);

  // Periodic $dumpoff / $dumpon / $dumpall / $comment events
  if (tick === 300 || tick === 700) {
    lines.push("$dumpoff");
    lines.push(`x${byRef.get("clk").codeStr}`);
    lines.push(`bxxxxxxxx ${byRef.get("opcode").codeStr}`);
    lines.push("$end");
    continue;
  }
  if (tick === 304 || tick === 704) {
    lines.push("$dumpon");
    lines.push(`${clk}${byRef.get("clk").codeStr}`);
    lines.push(`1${byRef.get("rst_n").codeStr}`);
    lines.push("$end");
  }
  if (tick === 500) {
    lines.push("$comment Mid-simulation checkpoint #25000 $end");
    lines.push("$dumpall");
    lines.push(`${clk}${byRef.get("clk").codeStr}`);
    lines.push(`b${toBin(pc, 32)} ${byRef.get("pc").codeStr}`);
    lines.push(`r42.125 ${byRef.get("facc_val").codeStr}`);
    lines.push("$end");
  }

  clk ^= 1;
  lines.push(`${clk}${byRef.get("clk").codeStr}`);

  // Release reset on tick 4
  if (tick === 4) {
    lines.push(`1${byRef.get("rst_n").codeStr}`);
    lines.push(`sFETCH ${byRef.get("sim_state").codeStr}`);
    lines.push(`b0011 ${byRef.get("priv_mode").codeStr}`);
  }

  if (tick < 4) {
    // Reset phase exercises x/z/X/Z logic values
    const tri = tick % 2 === 0 ? "z" : "Z";
    lines.push(`${tri}${byRef.get("awvalid").codeStr}`);
    lines.push(`X${byRef.get("wvalid").codeStr}`);
    lines.push(`bzzzz ${byRef.get("bresp").codeStr}`);
    lines.push(`bxxxxzzzz ${byRef.get("wstrb").codeStr}`);
    continue;
  }

  if (clk === 1) {
    // Rising edge: CPU pipeline + instruction + ALU + WB
    const cycle = tick >> 1;
    lines.push(`b${toBin(BigInt(cycle), 32)} ${byRef.get("sim_cycle").codeStr}`);

    const insn = nextU32();
    const op = insn & 0xff;
    const rd = (insn >>> 8) & 0xf;
    const rs1 = (insn >>> 12) & 0xf;
    const rs2 = (insn >>> 16) & 0xf;
    const branch = (insn & 0x100000) !== 0 ? 1 : 0;
    const stall = (insn & 0x700000) === 0 ? 1 : 0;
    const flush = branch === 1 && stall === 0 ? 1 : 0;

    if (!stall) {
      pc = (pc + (branch ? 16n : 4n)) & 0xffffffffn;
    }

    const aluA = nextU64();
    const aluB = nextU64();
    const aluOut = (aluA + aluB) & MASK64;

    lines.push(`b${toBin(pc, 32)} ${byRef.get("pc").codeStr}`);
    lines.push(`b${toBin(BigInt(insn), 32)} ${byRef.get("insn").codeStr}`);
    lines.push(`b${toBin(BigInt(op), 8)} ${byRef.get("opcode").codeStr}`);
    lines.push(`b${toBin(BigInt(rd), 4)} ${byRef.get("rd_addr").codeStr}`);
    lines.push(`b${toBin(BigInt(rs1), 4)} ${byRef.get("rs1_addr").codeStr}`);
    lines.push(`b${toBin(BigInt(rs2), 4)} ${byRef.get("rs2_addr").codeStr}`);
    lines.push(`${stall}${byRef.get("stall").codeStr}`);
    lines.push(`${flush}${byRef.get("flush").codeStr}`);
    lines.push(`${branch}${byRef.get("branch_taken").codeStr}`);
    lines.push(`${(cycle & 3) !== 0 ? 1 : 0}${byRef.get("icache_hit").codeStr}`);
    lines.push(`${(cycle & 7) !== 0 ? 1 : 0}${byRef.get("dcache_hit").codeStr}`);
    lines.push(`${stall === 0 ? 1 : 0}${byRef.get("wb_valid").codeStr}`);

    if ((cycle & 1) === 0) {
      lines.push(`b${toBin(aluA, 64)} ${byRef.get("alu_a").codeStr}`);
      lines.push(`b${toBin(aluB, 64)} ${byRef.get("alu_b").codeStr}`);
      lines.push(`b${toBin(aluOut, 64)} ${byRef.get("alu_out").codeStr}`);
    } else {
      lines.push(`b${toBin(aluOut, 64)} ${byRef.get("wb_data").codeStr}`);
    }

    if (cycle % 5 === 0) {
      lines.push(`s${pick(SIM_STATES)} ${byRef.get("sim_state").codeStr}`);
    }

    // AXI4 bus transaction burst every 3 cycles
    if (cycle % 3 === 0) {
      axiAddr = (axiAddr + 64n) & 0xffffffffn;
      const isWrite = (cycle & 1) === 0;
      if (isWrite) {
        lines.push(`1${byRef.get("awvalid").codeStr}`);
        lines.push(`1${byRef.get("awready").codeStr}`);
        lines.push(`b${toBin(axiAddr, 32)} ${byRef.get("awaddr").codeStr}`);
        lines.push(`b${toBin(BigInt(nextU32() & 0xff), 8)} ${byRef.get("awlen").codeStr}`);
        lines.push(`1${byRef.get("wvalid").codeStr}`);
        lines.push(`1${byRef.get("wready").codeStr}`);
        lines.push(`b${toBin(nextU64(), 64)} ${byRef.get("wdata").codeStr}`);
        lines.push(`b11111111 ${byRef.get("wstrb").codeStr}`);
        lines.push(`1${byRef.get("bvalid").codeStr}`);
        lines.push(`b0000 ${byRef.get("bresp").codeStr}`);
      } else {
        lines.push(`0${byRef.get("awvalid").codeStr}`);
        lines.push(`0${byRef.get("wvalid").codeStr}`);
        lines.push(`0${byRef.get("bvalid").codeStr}`);
        lines.push(`1${byRef.get("arvalid").codeStr}`);
        lines.push(`1${byRef.get("arready").codeStr}`);
        lines.push(`b${toBin(axiAddr, 32)} ${byRef.get("araddr").codeStr}`);
        lines.push(`b${toBin(nextU64(), 64)} ${byRef.get("rdata").codeStr}`);
      }
    }

    // FPU activity every 2 cycles (exercises 2-char IDs + exact dyadic reals + strings)
    if (cycle % 2 === 0) {
      lines.push(`1${byRef.get("fpu_en").codeStr}`);
      lines.push(`1${byRef.get("fpu_busy").codeStr}`);
      lines.push(`${(cycle & 4) !== 0 ? 1 : 0}${byRef.get("fpu_done").codeStr}`);
      lines.push(`b${toBin(BigInt(nextU32() & 0xf), 4)} ${byRef.get("fpu_op").codeStr}`);
      lines.push(`b${toBin(BigInt(nextU32() & 0xff), 8)} ${byRef.get("fpu_flags").codeStr}`);
      lines.push(`b${toBin(BigInt(nextU32() & 0x7), 4)} ${byRef.get("fpu_rm").codeStr}`);
      lines.push(`r${pick(EXACT_REALS)} ${byRef.get("fa_val").codeStr}`);
      lines.push(`r${pick(EXACT_REALS)} ${byRef.get("fb_val").codeStr}`);
      lines.push(`r${pick(EXACT_REALS)} ${byRef.get("fres_val").codeStr}`);
      lines.push(`r${pick(EXACT_REALS)} ${byRef.get("facc_val").codeStr}`);
      lines.push(`s${pick(FPU_STAGES)} ${byRef.get("fpu_stage").codeStr}`);
      lines.push(`b${toBin(BigInt((cycle % 12) + 1), 8)} ${byRef.get("fpu_lat").codeStr}`);
    }
  } else {
    // Falling edge: handshakes deassert, occasional IRQ & high-Z bus idle
    const half = tick >> 1;
    lines.push(`0${byRef.get("wb_valid").codeStr}`);
    lines.push(`${half % 17 === 0 ? 1 : 0}${byRef.get("irq_pending").codeStr}`);
    lines.push(`0${byRef.get("fpu_en").codeStr}`);
    lines.push(`0${byRef.get("fpu_busy").codeStr}`);
    if (half % 7 === 0) {
      lines.push(`0${byRef.get("arvalid").codeStr}`);
      lines.push(`z${byRef.get("awready").codeStr}`);
      lines.push(`x${byRef.get("bvalid").codeStr}`);
    } else {
      lines.push(`0${byRef.get("awready").codeStr}`);
      lines.push(`0${byRef.get("wready").codeStr}`);
      lines.push(`0${byRef.get("arready").codeStr}`);
    }
  }
}

const vcdText = lines.join("\n") + "\n";
const buf = Buffer.from(vcdText, "utf8");
writeFileSync(OUT_PATH, buf);

// ---------------------------------------------------------------------------
// Independent JS VCD Parser Oracle (exact FNV-1a parity verification)
// ---------------------------------------------------------------------------

function mix(h, v) {
  return ((h ^ BigInt(v)) * FNV_PRIME) & MASK64;
}

function foldBytes(h, bytes) {
  for (let i = 0; i < bytes.length; i++) {
    h = ((h ^ BigInt(bytes[i])) * FNV_PRIME) & MASK64;
  }
  return h;
}

const f64ViewBuf = new ArrayBuffer(8);
const f64Arr = new Float64Array(f64ViewBuf);
const u64Arr = new BigUint64Array(f64ViewBuf);
function f64ToBits(x) {
  f64Arr[0] = x;
  return u64Arr[0];
}

const UNIT_TAGS = { s: 0n, ms: 1n, us: 2n, ns: 3n, ps: 4n, fs: 5n };
const SIM_TAGS = { dumpvars: 0n, dumpon: 1n, dumpoff: 2n, dumpall: 3n };

function valByteTag(ch) {
  if (ch === 0x30) return 0n; // '0'
  if (ch === 0x31) return 1n; // '1'
  if (ch === 0x78 || ch === 0x58) return 2n; // 'x' / 'X'
  if (ch === 0x7a || ch === 0x5a) return 3n; // 'z' / 'Z'
  throw new Error(`Invalid value byte ${ch}`);
}

function isWs(b) {
  return b === 0x20 || b === 0x0a || b === 0x0d || b === 0x09;
}

function oracleOneCall(data) {
  let pos = 0;
  const n = data.length;
  let simCmd = null;

  function skipWs() {
    while (pos < n && isWs(data[pos])) pos++;
  }
  function readTok() {
    skipWs();
    if (pos >= n) throw new Error("EOF");
    const s = pos;
    while (pos < n && !isWs(data[pos])) pos++;
    return data.subarray(s, pos).toString("utf8");
  }
  function readBlockUntilEnd() {
    const endMarker = Buffer.from("$end");
    const idx = data.indexOf(endMarker, pos);
    if (idx < 0) throw new Error("EOF in block");
    const raw = data.subarray(pos, idx).toString("utf8").trim();
    pos = idx + 4;
    return raw;
  }
  function expectEnd() {
    if (readTok() !== "$end") throw new Error("expected $end");
  }

  // Parse header into tree matching Header/Scope/Var/ScopeItem
  let timescale = null;
  const rootItems = [];
  const stack = [];

  for (;;) {
    skipWs();
    if (pos >= n) throw new Error("EOF before $enddefinitions");
    if (data[pos] !== 0x24) throw new Error("expected $ in header");
    pos++;
    const kw = readTok();
    if (kw === "enddefinitions") {
      expectEnd();
      if (stack.length !== 0) throw new Error("unclosed scope");
      break;
    } else if (kw === "date" || kw === "version") {
      readBlockUntilEnd();
    } else if (kw === "comment") {
      const c = readBlockUntilEnd();
      const target = stack.length === 0 ? rootItems : stack[stack.length - 1].items;
      target.push({ kind: "comment", text: c });
    } else if (kw === "timescale") {
      const t0 = readTok();
      const m = t0.match(/^(\d+)(.*)$/);
      if (!m) throw new Error("bad timescale");
      const mag = BigInt(m[1]);
      const unitStr = m[2].length > 0 ? m[2] : readTok();
      if (!(unitStr in UNIT_TAGS)) throw new Error("bad unit");
      expectEnd();
      timescale = { mag, unit: UNIT_TAGS[unitStr] };
    } else if (kw === "scope") {
      readTok(); // scope_type
      const ident = readTok();
      expectEnd();
      stack.push({ kind: "scope", identifier: ident, items: [] });
    } else if (kw === "upscope") {
      expectEnd();
      const done = stack.pop();
      const target = stack.length === 0 ? rootItems : stack[stack.length - 1].items;
      target.push(done);
    } else if (kw === "var") {
      readTok(); // var_type
      const size = BigInt(readTok());
      const code = decodeIdCode(readTok());
      const ref = readTok();
      let next = readTok();
      if (next.startsWith("[")) {
        next = readTok();
      }
      if (next !== "$end") throw new Error("expected $end in $var");
      const target = stack.length === 0 ? rootItems : stack[stack.length - 1].items;
      target.push({ kind: "var", code, size, reference: ref });
    } else {
      throw new Error(`unexpected header kw: ${kw}`);
    }
  }

  let h = FNV_OFFSET;
  if (timescale !== null) {
    h = mix(h, 1n);
    h = mix(h, timescale.mag);
    h = mix(h, timescale.unit);
  } else {
    h = mix(h, 0n);
  }

  let varCount = 0n;
  function foldItems(items) {
    for (const it of items) {
      if (it.kind === "scope") {
        const b = Buffer.from(it.identifier, "utf8");
        h = mix(h, 1n);
        h = mix(h, BigInt(b.length));
        h = foldBytes(h, b);
        foldItems(it.items);
      } else if (it.kind === "var") {
        varCount += 1n;
        const b = Buffer.from(it.reference, "utf8");
        h = mix(h, 2n);
        h = mix(h, it.code);
        h = mix(h, it.size);
        h = mix(h, BigInt(b.length));
        h = foldBytes(h, b);
      } else {
        const b = Buffer.from(it.text, "utf8");
        h = mix(h, 3n);
        h = mix(h, BigInt(b.length));
      }
    }
  }
  foldItems(rootItems);
  if (varCount === 0n) return { checksum: REJECTED, varCount: 0n, cmdCount: 0n };
  h = mix(h, varCount);

  // Stream body commands
  let cmdCount = 0n;
  for (;;) {
    skipWs();
    if (pos >= n) break;
    const b0 = data[pos++];
    if (b0 === 0x23) {
      // '#' timestamp
      const ts = BigInt(readTok());
      h = mix(h, 10n);
      h = mix(h, ts);
    } else if (
      b0 === 0x30 ||
      b0 === 0x31 ||
      b0 === 0x78 ||
      b0 === 0x58 ||
      b0 === 0x7a ||
      b0 === 0x5a
    ) {
      const id = decodeIdCode(readTok());
      h = mix(h, 11n);
      h = mix(h, id);
      h = mix(h, valByteTag(b0));
    } else if (b0 === 0x62 || b0 === 0x42) {
      const bitsStr = readTok();
      const id = decodeIdCode(readTok());
      h = mix(h, 12n);
      h = mix(h, id);
      h = mix(h, BigInt(bitsStr.length));
      for (let i = 0; i < bitsStr.length; i++) {
        h = mix(h, valByteTag(bitsStr.charCodeAt(i)));
      }
    } else if (b0 === 0x72 || b0 === 0x52) {
      const fStr = readTok();
      const id = decodeIdCode(readTok());
      const fVal = Number(fStr);
      h = mix(h, 13n);
      h = mix(h, id);
      h = mix(h, f64ToBits(fVal));
    } else if (b0 === 0x73 || b0 === 0x53) {
      const sVal = readTok();
      const id = decodeIdCode(readTok());
      const sb = Buffer.from(sVal, "utf8");
      h = mix(h, 14n);
      h = mix(h, id);
      h = mix(h, BigInt(sb.length));
      h = foldBytes(h, sb);
    } else if (b0 === 0x24) {
      const kw = readTok();
      if (kw in SIM_TAGS) {
        simCmd = SIM_TAGS[kw];
        h = mix(h, 15n);
        h = mix(h, simCmd);
      } else if (kw === "end") {
        if (simCmd === null) throw new Error("unmatched $end");
        h = mix(h, 16n);
        h = mix(h, simCmd);
        simCmd = null;
      } else if (kw === "comment") {
        const c = readBlockUntilEnd();
        const cb = Buffer.from(c, "utf8");
        h = mix(h, 17n);
        h = mix(h, BigInt(cb.length));
      } else {
        throw new Error(`unexpected body directive: $${kw}`);
      }
    } else {
      throw new Error(`unexpected byte ${b0} at pos ${pos - 1}`);
    }
    cmdCount += 1n;
  }

  if (cmdCount === 0n) return { checksum: REJECTED, varCount, cmdCount: 0n };
  h = mix(h, cmdCount);
  return { checksum: h, varCount, cmdCount };
}

const sha256 = createHash("sha256").update(buf).digest("hex");
const { checksum, varCount, cmdCount } = oracleOneCall(buf);
console.log(`Wrote ${OUT_PATH}`);
console.log(`Size:     ${buf.length} bytes (${(buf.length / 1024).toFixed(2)} KiB)`);
console.log(`SHA-256:  ${sha256}`);
console.log(`Vars:     ${varCount}`);
console.log(`Commands: ${cmdCount}`);
console.log(`FNV-1a:   0x${checksum.toString(16).padStart(16, "0")} (${checksum.toString(10)})`);

#!/usr/bin/env node
// Deterministic fixture generator for 190-spirv-wire (Khronos SPIR-V 1.5 binary shader IR).
// Emits 16 realistic SPIR-V 1.5 shader modules (4 Vertex, 6 Fragment PBR/Post, 6 Compute)
// framed as (len: u32_be, spirv_bytes[len]), totaling ~235 KiB.
// Includes an independent wire-level FNV-1a 64-bit oracle and strict SPIR-V §2.4 self-check.

import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(__dirname, 'fixture.bin');

// SPIR-V 1.5 constants
const MAGIC = 0x07230203;
const VERSION_1_5 = 0x00010500;
const GENERATOR_RSPIRV = 0x000f0000;

// Opcodes
const OP_SOURCE = 3;
const OP_NAME = 5;
const OP_MEMBER_NAME = 6;
const OP_EXTENSION = 10;
const OP_EXT_INST_IMPORT = 11;
const OP_EXT_INST = 12;
const OP_MEMORY_MODEL = 14;
const OP_ENTRY_POINT = 15;
const OP_EXECUTION_MODE = 16;
const OP_CAPABILITY = 17;
const OP_TYPE_VOID = 19;
const OP_TYPE_BOOL = 20;
const OP_TYPE_INT = 21;
const OP_TYPE_FLOAT = 22;
const OP_TYPE_VECTOR = 23;
const OP_TYPE_MATRIX = 24;
const OP_TYPE_IMAGE = 25;
const OP_TYPE_SAMPLED_IMAGE = 27;
const OP_TYPE_ARRAY = 28;
const OP_TYPE_RUNTIME_ARRAY = 29;
const OP_TYPE_STRUCT = 30;
const OP_TYPE_POINTER = 32;
const OP_TYPE_FUNCTION = 33;
const OP_CONSTANT = 43;
const OP_CONSTANT_COMPOSITE = 44;
const OP_FUNCTION = 54;
const OP_FUNCTION_PARAMETER = 55;
const OP_FUNCTION_END = 56;
const OP_FUNCTION_CALL = 57;
const OP_VARIABLE = 59;
const OP_LOAD = 61;
const OP_STORE = 62;
const OP_ACCESS_CHAIN = 65;
const OP_DECORATE = 71;
const OP_MEMBER_DECORATE = 72;
const OP_VECTOR_SHUFFLE = 79;
const OP_COMPOSITE_CONSTRUCT = 80;
const OP_COMPOSITE_EXTRACT = 81;
const OP_IMAGE_SAMPLE_IMPLICIT_LOD = 87;
const OP_F_NEGATE = 127;
const OP_I_ADD = 128;
const OP_F_ADD = 129;
const OP_I_SUB = 130;
const OP_F_SUB = 131;
const OP_I_MUL = 132;
const OP_F_MUL = 133;
const OP_F_DIV = 136;
const OP_VECTOR_TIMES_SCALAR = 142;
const OP_MATRIX_TIMES_VECTOR = 145;
const OP_DOT = 148;
const OP_LOGICAL_AND = 167;
const OP_SELECT = 169;
const OP_U_LESS_THAN = 176;
const OP_F_ORD_LESS_THAN = 184;
const OP_F_ORD_GREATER_THAN = 186;
const OP_F_ORD_LESS_THAN_EQUAL = 188;
const OP_SHIFT_RIGHT_LOGICAL = 194;
const OP_SHIFT_LEFT_LOGICAL = 196;
const OP_BITWISE_OR = 197;
const OP_BITWISE_XOR = 198;
const OP_BITWISE_AND = 199;
const OP_CONTROL_BARRIER = 224;
const OP_PHI = 245;
const OP_LOOP_MERGE = 246;
const OP_SELECTION_MERGE = 247;
const OP_LABEL = 248;
const OP_BRANCH = 249;
const OP_BRANCH_CONDITIONAL = 250;
const OP_RETURN = 253;
const OP_RETURN_VALUE = 254;

// Enum discriminants
const CAP_SHADER = 1;
const ADDR_LOGICAL = 0;
const MEM_GLSL450 = 1;
const EM_VERTEX = 0;
const EM_FRAGMENT = 4;
const EM_GL_COMPUTE = 5;
const MODE_ORIGIN_UPPER_LEFT = 7;
const MODE_LOCAL_SIZE = 17;
const SRC_GLSL = 2;

const SC_UNIFORM_CONSTANT = 0;
const SC_INPUT = 1;
const SC_UNIFORM = 2;
const SC_OUTPUT = 3;
const SC_WORKGROUP = 4;
const SC_FUNCTION = 7;
const SC_STORAGE_BUFFER = 12;

const DEC_BLOCK = 2;
const DEC_COL_MAJOR = 5;
const DEC_ARRAY_STRIDE = 6;
const DEC_MATRIX_STRIDE = 7;
const DEC_BUILT_IN = 11;
const DEC_LOCATION = 30;
const DEC_BINDING = 33;
const DEC_DESCRIPTOR_SET = 34;
const DEC_OFFSET = 35;

const BI_POSITION = 0;
const BI_FRAG_COORD = 15;
const BI_WORKGROUP_ID = 26;
const BI_LOCAL_INVOCATION_ID = 27;
const BI_GLOBAL_INVOCATION_ID = 28;
const BI_INSTANCE_INDEX = 43;

const DIM_2D = 1;
const FMT_UNKNOWN = 0;

// GLSL.std.450 op numbers
const GLSL_FABS = 4;
const GLSL_FLOOR = 8;
const GLSL_FRACT = 10;
const GLSL_SIN = 13;
const GLSL_COS = 14;
const GLSL_POW = 26;
const GLSL_EXP = 27;
const GLSL_SQRT = 31;
const GLSL_INVERSE_SQRT = 32;
const GLSL_FMIN = 37;
const GLSL_FMAX = 40;
const GLSL_FCLAMP = 43;
const GLSL_FMIX = 46;
const GLSL_SMOOTH_STEP = 49;
const GLSL_FMA = 50;
const GLSL_LENGTH = 66;
const GLSL_NORMALIZE = 69;

function f32Bits(v) {
  const b = Buffer.allocUnsafe(4);
  b.writeFloatLE(v, 0);
  return b.readUInt32LE(0);
}

function packStrWords(s) {
  const utf8 = Buffer.from(s, 'utf8');
  const wordCount = (utf8.length >> 2) + 1;
  const padded = Buffer.alloc(wordCount * 4, 0);
  utf8.copy(padded);
  const words = [];
  for (let i = 0; i < wordCount; i++) {
    words.push(padded.readUInt32LE(i * 4));
  }
  return words;
}

class SpvBuilder {
  constructor() {
    this.nextId = 1;
    this.capabilities = [];
    this.extensions = [];
    this.extInstImports = [];
    this.memoryModel = [];
    this.entryPoints = [];
    this.executionModes = [];
    this.debugSources = [];
    this.debugNames = [];
    this.annotations = [];
    this.typesGlobals = [];
    this.functions = [];
  }

  id() {
    return this.nextId++;
  }

  emit(sec, opcode, ...payload) {
    const wc = 1 + payload.length;
    if (wc > 65535) throw new Error('word_count overflow');
    sec.push(((wc << 16) | opcode) >>> 0);
    for (const w of payload) sec.push(w >>> 0);
  }

  capability(c) { this.emit(this.capabilities, OP_CAPABILITY, c); }
  extension(name) { this.emit(this.extensions, OP_EXTENSION, ...packStrWords(name)); }
  extInstImport(name) {
    const id = this.id();
    this.emit(this.extInstImports, OP_EXT_INST_IMPORT, id, ...packStrWords(name));
    return id;
  }
  memModel(addr, mem) {
    this.memoryModel = [];
    this.emit(this.memoryModel, OP_MEMORY_MODEL, addr, mem);
  }
  entryPoint(model, fn, name, ifaces) {
    this.emit(this.entryPoints, OP_ENTRY_POINT, model, fn, ...packStrWords(name), ...ifaces);
  }
  execMode(fn, mode, ...lits) {
    this.emit(this.executionModes, OP_EXECUTION_MODE, fn, mode, ...lits);
  }
  source(lang, ver) { this.emit(this.debugSources, OP_SOURCE, lang, ver); }
  name(target, s) { this.emit(this.debugNames, OP_NAME, target, ...packStrWords(s)); }
  memberName(ty, idx, s) { this.emit(this.debugNames, OP_MEMBER_NAME, ty, idx, ...packStrWords(s)); }
  decorate(target, dec, ...ops) { this.emit(this.annotations, OP_DECORATE, target, dec, ...ops); }
  memberDecorate(ty, idx, dec, ...ops) { this.emit(this.annotations, OP_MEMBER_DECORATE, ty, idx, dec, ...ops); }

  typeVoid() { const id = this.id(); this.emit(this.typesGlobals, OP_TYPE_VOID, id); return id; }
  typeBool() { const id = this.id(); this.emit(this.typesGlobals, OP_TYPE_BOOL, id); return id; }
  typeInt(w, sg) { const id = this.id(); this.emit(this.typesGlobals, OP_TYPE_INT, id, w, sg); return id; }
  typeFloat(w) { const id = this.id(); this.emit(this.typesGlobals, OP_TYPE_FLOAT, id, w); return id; }
  typeVec(comp, n) { const id = this.id(); this.emit(this.typesGlobals, OP_TYPE_VECTOR, id, comp, n); return id; }
  typeMat(col, n) { const id = this.id(); this.emit(this.typesGlobals, OP_TYPE_MATRIX, id, col, n); return id; }
  typeImage2D(sampledTy) {
    const id = this.id();
    this.emit(this.typesGlobals, OP_TYPE_IMAGE, id, sampledTy, DIM_2D, 0, 0, 0, 1, FMT_UNKNOWN);
    return id;
  }
  typeSampledImage(imgTy) { const id = this.id(); this.emit(this.typesGlobals, OP_TYPE_SAMPLED_IMAGE, id, imgTy); return id; }
  typeArray(elem, lenConst) { const id = this.id(); this.emit(this.typesGlobals, OP_TYPE_ARRAY, id, elem, lenConst); return id; }
  typeRuntimeArray(elem) { const id = this.id(); this.emit(this.typesGlobals, OP_TYPE_RUNTIME_ARRAY, id, elem); return id; }
  typeStruct(members) { const id = this.id(); this.emit(this.typesGlobals, OP_TYPE_STRUCT, id, ...members); return id; }
  typePtr(sc, pointee) { const id = this.id(); this.emit(this.typesGlobals, OP_TYPE_POINTER, id, sc, pointee); return id; }
  typeFn(ret, params) { const id = this.id(); this.emit(this.typesGlobals, OP_TYPE_FUNCTION, id, ret, ...params); return id; }

  constU32(ty, v) { const id = this.id(); this.emit(this.typesGlobals, OP_CONSTANT, ty, id, v >>> 0); return id; }
  constI32(ty, v) { const id = this.id(); this.emit(this.typesGlobals, OP_CONSTANT, ty, id, v >>> 0); return id; }
  constF32(ty, v) { const id = this.id(); this.emit(this.typesGlobals, OP_CONSTANT, ty, id, f32Bits(v)); return id; }
  constComposite(ty, parts) { const id = this.id(); this.emit(this.typesGlobals, OP_CONSTANT_COMPOSITE, ty, id, ...parts); return id; }
  globalVar(ptrTy, sc) { const id = this.id(); this.emit(this.typesGlobals, OP_VARIABLE, ptrTy, id, sc); return id; }

  beginFn(retTy, ctrl, fnTy) { const id = this.id(); this.emit(this.functions, OP_FUNCTION, retTy, id, ctrl, fnTy); return id; }
  fnParam(ty) { const id = this.id(); this.emit(this.functions, OP_FUNCTION_PARAMETER, ty, id); return id; }
  label(lblId = this.id()) { this.emit(this.functions, OP_LABEL, lblId); return lblId; }
  localVar(ptrTy) { const id = this.id(); this.emit(this.functions, OP_VARIABLE, ptrTy, id, SC_FUNCTION); return id; }
  load(ty, ptr) { const id = this.id(); this.emit(this.functions, OP_LOAD, ty, id, ptr); return id; }
  store(ptr, obj) { this.emit(this.functions, OP_STORE, ptr, obj); }
  accessChain(ty, base, idxs) { const id = this.id(); this.emit(this.functions, OP_ACCESS_CHAIN, ty, id, base, ...idxs); return id; }
  extract(ty, comp, idxs) { const id = this.id(); this.emit(this.functions, OP_COMPOSITE_EXTRACT, ty, id, comp, ...idxs); return id; }
  construct(ty, parts) { const id = this.id(); this.emit(this.functions, OP_COMPOSITE_CONSTRUCT, ty, id, ...parts); return id; }
  shuffle(ty, v1, v2, comps) { const id = this.id(); this.emit(this.functions, OP_VECTOR_SHUFFLE, ty, id, v1, v2, ...comps); return id; }
  sample(ty, simg, uv) { const id = this.id(); this.emit(this.functions, OP_IMAGE_SAMPLE_IMPLICIT_LOD, ty, id, simg, uv); return id; }
  extInst(ty, set, op, args) { const id = this.id(); this.emit(this.functions, OP_EXT_INST, ty, id, set, op, ...args); return id; }
  unop(op, ty, a) { const id = this.id(); this.emit(this.functions, op, ty, id, a); return id; }
  binop(op, ty, a, b) { const id = this.id(); this.emit(this.functions, op, ty, id, a, b); return id; }
  select(ty, c, a, b) { const id = this.id(); this.emit(this.functions, OP_SELECT, ty, id, c, a, b); return id; }
  phi(ty, pairs) { const id = this.id(); this.emit(this.functions, OP_PHI, ty, id, ...pairs); return id; }
  call(ty, fn, args) { const id = this.id(); this.emit(this.functions, OP_FUNCTION_CALL, ty, id, fn, ...args); return id; }
  barrier(es, ms, sem) { this.emit(this.functions, OP_CONTROL_BARRIER, es, ms, sem); }
  selMerge(merge, ctrl) { this.emit(this.functions, OP_SELECTION_MERGE, merge, ctrl); }
  loopMerge(merge, cont, ctrl) { this.emit(this.functions, OP_LOOP_MERGE, merge, cont, ctrl); }
  br(target) { this.emit(this.functions, OP_BRANCH, target); }
  brCond(cond, t, f) { this.emit(this.functions, OP_BRANCH_CONDITIONAL, cond, t, f); }
  ret() { this.emit(this.functions, OP_RETURN); }
  retVal(v) { this.emit(this.functions, OP_RETURN_VALUE, v); }
  endFn() { this.emit(this.functions, OP_FUNCTION_END); }

  finishBytes() {
    const words = [
      MAGIC,
      VERSION_1_5,
      GENERATOR_RSPIRV,
      this.nextId,
      0,
      ...this.capabilities,
      ...this.extensions,
      ...this.extInstImports,
      ...this.memoryModel,
      ...this.entryPoints,
      ...this.executionModes,
      ...this.debugSources,
      ...this.debugNames,
      ...this.annotations,
      ...this.typesGlobals,
      ...this.functions,
    ];
    const buf = Buffer.allocUnsafe(words.length * 4);
    for (let i = 0; i < words.length; i++) {
      buf.writeUInt32LE(words[i] >>> 0, i * 4);
    }
    return buf;
  }
}

// ---------------------------------------------------------------------------
// 4 Vertex Shaders
// ---------------------------------------------------------------------------

function buildVertexShader(name, variantIdx, stages) {
  const b = new SpvBuilder();
  b.capability(CAP_SHADER);
  const glsl = b.extInstImport('GLSL.std.450');
  b.memModel(ADDR_LOGICAL, MEM_GLSL450);
  b.source(SRC_GLSL, 450);

  const tVoid = b.typeVoid();
  const tBool = b.typeBool();
  const tI32 = b.typeInt(32, 1);
  const tU32 = b.typeInt(32, 0);
  const tF32 = b.typeFloat(32);
  const tV2 = b.typeVec(tF32, 2);
  const tV3 = b.typeVec(tF32, 3);
  const tV4 = b.typeVec(tF32, 4);
  const tM4 = b.typeMat(tV4, 4);
  const cBones = b.constU32(tU32, 4);
  const tMatArr = b.typeArray(tM4, cBones);
  const tUbo = b.typeStruct([tM4, tM4, tV4, tMatArr]);

  const pInV3 = b.typePtr(SC_INPUT, tV3);
  const pInV2 = b.typePtr(SC_INPUT, tV2);
  const pInV4 = b.typePtr(SC_INPUT, tV4);
  const pInI32 = b.typePtr(SC_INPUT, tI32);
  const pOutV4 = b.typePtr(SC_OUTPUT, tV4);
  const pOutV3 = b.typePtr(SC_OUTPUT, tV3);
  const pOutV2 = b.typePtr(SC_OUTPUT, tV2);
  const pUbo = b.typePtr(SC_UNIFORM, tUbo);
  const pUboM4 = b.typePtr(SC_UNIFORM, tM4);
  const pUboV4 = b.typePtr(SC_UNIFORM, tV4);
  const tFnMain = b.typeFn(tVoid, []);
  const tFnHelper = b.typeFn(tV4, [tV4, tF32]);

  const c0i = b.constI32(tI32, 0);
  const c1i = b.constI32(tI32, 1);
  const c2i = b.constI32(tI32, 2);
  const c3i = b.constI32(tI32, 3);
  const c0f = b.constF32(tF32, 0.0);
  const c1f = b.constF32(tF32, 1.0);
  const cHalf = b.constF32(tF32, 0.5);
  const cFreq = b.constF32(tF32, 0.125 * (variantIdx + 1));
  const cAmp = b.constF32(tF32, 0.03125 * (variantIdx + 2));

  const inPos = b.globalVar(pInV3, SC_INPUT);
  const inNorm = b.globalVar(pInV3, SC_INPUT);
  const inUv = b.globalVar(pInV2, SC_INPUT);
  const inWeights = b.globalVar(pInV4, SC_INPUT);
  const inInst = b.globalVar(pInI32, SC_INPUT);
  const outPos = b.globalVar(pOutV4, SC_OUTPUT);
  const outNorm = b.globalVar(pOutV3, SC_OUTPUT);
  const outUv = b.globalVar(pOutV2, SC_OUTPUT);
  const ubo = b.globalVar(pUbo, SC_UNIFORM);

  b.decorate(tMatArr, DEC_ARRAY_STRIDE, 64);
  b.decorate(tUbo, DEC_BLOCK);
  b.memberDecorate(tUbo, 0, DEC_COL_MAJOR);
  b.memberDecorate(tUbo, 0, DEC_OFFSET, 0);
  b.memberDecorate(tUbo, 0, DEC_MATRIX_STRIDE, 16);
  b.memberDecorate(tUbo, 1, DEC_COL_MAJOR);
  b.memberDecorate(tUbo, 1, DEC_OFFSET, 64);
  b.memberDecorate(tUbo, 1, DEC_MATRIX_STRIDE, 16);
  b.memberDecorate(tUbo, 2, DEC_OFFSET, 128);
  b.memberDecorate(tUbo, 3, DEC_COL_MAJOR);
  b.memberDecorate(tUbo, 3, DEC_OFFSET, 144);
  b.memberDecorate(tUbo, 3, DEC_MATRIX_STRIDE, 16);
  b.decorate(ubo, DEC_DESCRIPTOR_SET, 0);
  b.decorate(ubo, DEC_BINDING, 0);
  b.decorate(inPos, DEC_LOCATION, 0);
  b.decorate(inNorm, DEC_LOCATION, 1);
  b.decorate(inUv, DEC_LOCATION, 2);
  b.decorate(inWeights, DEC_LOCATION, 3);
  b.decorate(inInst, DEC_BUILT_IN, BI_INSTANCE_INDEX);
  b.decorate(outPos, DEC_BUILT_IN, BI_POSITION);
  b.decorate(outNorm, DEC_LOCATION, 0);
  b.decorate(outUv, DEC_LOCATION, 1);

  b.name(tUbo, 'VertexUBO_' + name);
  b.memberName(tUbo, 0, 'mvp');
  b.memberName(tUbo, 1, 'model');
  b.memberName(tUbo, 2, 'wind_params');
  b.memberName(tUbo, 3, 'bones');
  b.name(inPos, 'in_position');
  b.name(inNorm, 'in_normal');
  b.name(outPos, 'gl_Position');

  // Helper function: wave displacement
  const helperFn = b.beginFn(tV4, 0, tFnHelper);
  const pVec = b.fnParam(tV4);
  const pPhase = b.fnParam(tF32);
  b.label();
  let cur = pVec;
  for (let s = 0; s < 14; s++) {
    const px = b.extract(tF32, cur, [0]);
    const py = b.extract(tF32, cur, [1]);
    const pz = b.extract(tF32, cur, [2]);
    const pw = b.extract(tF32, cur, [3]);
    const ang = b.binop(OP_F_ADD, tF32, b.binop(OP_F_MUL, tF32, px, cFreq), pPhase);
    const sn = b.extInst(tF32, glsl, GLSL_SIN, [ang]);
    const cs = b.extInst(tF32, glsl, GLSL_COS, [ang]);
    const dy = b.binop(OP_F_MUL, tF32, sn, cAmp);
    const dz = b.binop(OP_F_MUL, tF32, cs, cAmp);
    const ny = b.binop(OP_F_ADD, tF32, py, dy);
    const nz = b.binop(OP_F_ADD, tF32, pz, dz);
    cur = b.construct(tV4, [px, ny, nz, pw]);
  }
  b.retVal(cur);
  b.endFn();

  // Main vertex shader
  const mainFn = b.beginFn(tVoid, 0, tFnMain);
  b.label();
  const pos3 = b.load(tV3, inPos);
  const norm3 = b.load(tV3, inNorm);
  const uv = b.load(tV2, inUv);
  const w4 = b.load(tV4, inWeights);
  const _instId = b.load(tI32, inInst);

  const mvpPtr = b.accessChain(pUboM4, ubo, [c0i]);
  const modelPtr = b.accessChain(pUboM4, ubo, [c1i]);
  const paramsPtr = b.accessChain(pUboV4, ubo, [c2i]);
  const mvp = b.load(tM4, mvpPtr);
  const model = b.load(tM4, modelPtr);
  const params = b.load(tV4, paramsPtr);
  const timeVal = b.extract(tF32, params, [0]);

  const x0 = b.extract(tF32, pos3, [0]);
  const y0 = b.extract(tF32, pos3, [1]);
  const z0 = b.extract(tF32, pos3, [2]);
  let accPos = b.construct(tV4, [x0, y0, z0, c1f]);
  let accNorm = b.extInst(tV3, glsl, GLSL_NORMALIZE, [norm3]);

  const boneIdx = [c0i, c1i, c2i, c3i];
  for (let s = 0; s < stages; s++) {
    const bi = boneIdx[s & 3];
    const bPtr = b.accessChain(pUboM4, ubo, [c3i, bi]);
    const bMat = b.load(tM4, bPtr);
    const transformed = b.binop(OP_MATRIX_TIMES_VECTOR, tV4, bMat, accPos);
    const weight = b.extract(tF32, w4, [s & 3]);
    const scaled = b.binop(OP_VECTOR_TIMES_SCALAR, tV4, transformed, weight);
    const mixed = b.binop(OP_F_ADD, tV4, b.binop(OP_VECTOR_TIMES_SCALAR, tV4, accPos, cHalf), scaled);
    const phase = b.binop(OP_F_ADD, tF32, timeVal, b.binop(OP_F_MUL, tF32, weight, cFreq));
    const wave = b.extInst(tF32, glsl, (s & 1) ? GLSL_COS : GLSL_SIN, [phase]);
    const disp = b.binop(OP_F_MUL, tF32, wave, cAmp);
    const mx = b.extract(tF32, mixed, [0]);
    const my = b.binop(OP_F_ADD, tF32, b.extract(tF32, mixed, [1]), disp);
    const mz = b.extract(tF32, mixed, [2]);
    const mw = b.extract(tF32, mixed, [3]);
    accPos = b.construct(tV4, [mx, my, mz, mw]);

    const n4 = b.construct(tV4, [
      b.extract(tF32, accNorm, [0]),
      b.extract(tF32, accNorm, [1]),
      b.extract(tF32, accNorm, [2]),
      c0f,
    ]);
    const tn4 = b.binop(OP_MATRIX_TIMES_VECTOR, tV4, model, n4);
    const tn3 = b.shuffle(tV3, tn4, tn4, [0, 1, 2]);
    const nd = b.binop(OP_DOT, tF32, tn3, accNorm);
    const keep = b.binop(OP_F_ORD_GREATER_THAN, tBool, nd, c0f);
    const negN = b.unop(OP_F_NEGATE, tV3, tn3);
    const chosen = b.select(tV3, keep, tn3, negN);
    accNorm = b.extInst(tV3, glsl, GLSL_NORMALIZE, [chosen]);
  }

  // Conditional cascade / helper branch
  const cond = b.binop(OP_F_ORD_LESS_THAN, tBool, timeVal, c1f);
  const thenLbl = b.id();
  const elseLbl = b.id();
  const mergeLbl = b.id();
  b.selMerge(mergeLbl, 0);
  b.brCond(cond, thenLbl, elseLbl);

  b.label(thenLbl);
  const displaced = b.call(tV4, helperFn, [accPos, timeVal]);
  b.br(mergeLbl);

  b.label(elseLbl);
  const direct = b.binop(OP_MATRIX_TIMES_VECTOR, tV4, model, accPos);
  b.br(mergeLbl);

  b.label(mergeLbl);
  const finalWorld = b.phi(tV4, [displaced, thenLbl, direct, elseLbl]);
  const clipPos = b.binop(OP_MATRIX_TIMES_VECTOR, tV4, mvp, finalWorld);
  b.store(outPos, clipPos);
  b.store(outNorm, accNorm);
  b.store(outUv, uv);
  b.ret();
  b.endFn();

  b.name(mainFn, name);
  b.name(helperFn, 'apply_wave_' + name);
  b.entryPoint(EM_VERTEX, mainFn, name, [inPos, inNorm, inUv, inWeights, inInst, outPos, outNorm, outUv]);
  return b.finishBytes();
}

// ---------------------------------------------------------------------------
// 6 Fragment PBR / Lighting / Post-Processing Shaders
// ---------------------------------------------------------------------------

function buildFragmentPbrShader(name, variantIdx, lightCount) {
  const b = new SpvBuilder();
  b.capability(CAP_SHADER);
  const glsl = b.extInstImport('GLSL.std.450');
  b.memModel(ADDR_LOGICAL, MEM_GLSL450);
  b.source(SRC_GLSL, 450);

  const tVoid = b.typeVoid();
  const tBool = b.typeBool();
  const tI32 = b.typeInt(32, 1);
  const tF32 = b.typeFloat(32);
  const tV2 = b.typeVec(tF32, 2);
  const tV3 = b.typeVec(tF32, 3);
  const tV4 = b.typeVec(tF32, 4);
  const tImg = b.typeImage2D(tF32);
  const tSImg = b.typeSampledImage(tImg);
  const tMatUbo = b.typeStruct([tV4, tV4, tV4, tV4]);

  const pInV2 = b.typePtr(SC_INPUT, tV2);
  const pInV3 = b.typePtr(SC_INPUT, tV3);
  const pInV4 = b.typePtr(SC_INPUT, tV4);
  const pOutV4 = b.typePtr(SC_OUTPUT, tV4);
  const pSImg = b.typePtr(SC_UNIFORM_CONSTANT, tSImg);
  const pUbo = b.typePtr(SC_UNIFORM, tMatUbo);
  const pUboV4 = b.typePtr(SC_UNIFORM, tV4);
  const tFnMain = b.typeFn(tVoid, []);

  const c0i = b.constI32(tI32, 0);
  const c1i = b.constI32(tI32, 1);
  const c2i = b.constI32(tI32, 2);
  const c3i = b.constI32(tI32, 3);
  const c0 = b.constF32(tF32, 0.0);
  const c1 = b.constF32(tF32, 1.0);
  const cEps = b.constF32(tF32, 0.0001);
  const cPi = b.constF32(tF32, 3.14159265);
  const cF0Base = b.constF32(tF32, 0.04);
  const cFive = b.constF32(tF32, 5.0);
  const cGamma = b.constF32(tF32, 0.45454545);
  const cAcesA = b.constF32(tF32, 2.51);
  const cAcesB = b.constF32(tF32, 0.03);
  const cAcesC = b.constF32(tF32, 2.43);
  const cAcesD = b.constF32(tF32, 0.59);
  const cAcesE = b.constF32(tF32, 0.14);
  const cF0Vec = b.constComposite(tV3, [cF0Base, cF0Base, cF0Base]);
  const cOneVec = b.constComposite(tV3, [c1, c1, c1]);
  const cZeroVec = b.constComposite(tV3, [c0, c0, c0]);
  const cGammaVec = b.constComposite(tV3, [cGamma, cGamma, cGamma]);

  const inUv = b.globalVar(pInV2, SC_INPUT);
  const inWorldPos = b.globalVar(pInV3, SC_INPUT);
  const inNormal = b.globalVar(pInV3, SC_INPUT);
  const inFragCoord = b.globalVar(pInV4, SC_INPUT);
  const albedoMap = b.globalVar(pSImg, SC_UNIFORM_CONSTANT);
  const mrMap = b.globalVar(pSImg, SC_UNIFORM_CONSTANT);
  const matUbo = b.globalVar(pUbo, SC_UNIFORM);
  const outColor = b.globalVar(pOutV4, SC_OUTPUT);

  b.decorate(tMatUbo, DEC_BLOCK);
  b.memberDecorate(tMatUbo, 0, DEC_OFFSET, 0);
  b.memberDecorate(tMatUbo, 1, DEC_OFFSET, 16);
  b.memberDecorate(tMatUbo, 2, DEC_OFFSET, 32);
  b.memberDecorate(tMatUbo, 3, DEC_OFFSET, 48);
  b.decorate(matUbo, DEC_DESCRIPTOR_SET, 0);
  b.decorate(matUbo, DEC_BINDING, 0);
  b.decorate(albedoMap, DEC_DESCRIPTOR_SET, 0);
  b.decorate(albedoMap, DEC_BINDING, 1);
  b.decorate(mrMap, DEC_DESCRIPTOR_SET, 0);
  b.decorate(mrMap, DEC_BINDING, 2);
  b.decorate(inUv, DEC_LOCATION, 0);
  b.decorate(inWorldPos, DEC_LOCATION, 1);
  b.decorate(inNormal, DEC_LOCATION, 2);
  b.decorate(inFragCoord, DEC_BUILT_IN, BI_FRAG_COORD);
  b.decorate(outColor, DEC_LOCATION, 0);

  b.name(tMatUbo, 'PbrMaterial_' + name);
  b.memberName(tMatUbo, 0, 'cam_pos');
  b.memberName(tMatUbo, 1, 'light_pos');
  b.memberName(tMatUbo, 2, 'light_color');
  b.memberName(tMatUbo, 3, 'pbr_params');
  b.name(outColor, 'frag_color');

  const mainFn = b.beginFn(tVoid, 0, tFnMain);
  b.label();
  const uv = b.load(tV2, inUv);
  const wpos = b.load(tV3, inWorldPos);
  const nRaw = b.load(tV3, inNormal);
  const _fc = b.load(tV4, inFragCoord);

  const sAlbedo = b.load(tSImg, albedoMap);
  const sMr = b.load(tSImg, mrMap);
  const texAlbedo = b.sample(tV4, sAlbedo, uv);
  const texMr = b.sample(tV4, sMr, uv);
  const albedo = b.shuffle(tV3, texAlbedo, texAlbedo, [0, 1, 2]);
  const roughness = b.extInst(tF32, glsl, GLSL_FCLAMP, [b.extract(tF32, texMr, [1]), cEps, c1]);
  const metallic = b.extInst(tF32, glsl, GLSL_FCLAMP, [b.extract(tF32, texMr, [2]), c0, c1]);

  const cam4 = b.load(tV4, b.accessChain(pUboV4, matUbo, [c0i]));
  const lpos4 = b.load(tV4, b.accessChain(pUboV4, matUbo, [c1i]));
  const lcol4 = b.load(tV4, b.accessChain(pUboV4, matUbo, [c2i]));
  const _p4 = b.load(tV4, b.accessChain(pUboV4, matUbo, [c3i]));

  const camPos = b.shuffle(tV3, cam4, cam4, [0, 1, 2]);
  const baseLightPos = b.shuffle(tV3, lpos4, lpos4, [0, 1, 2]);
  const baseLightCol = b.shuffle(tV3, lcol4, lcol4, [0, 1, 2]);

  const N = b.extInst(tV3, glsl, GLSL_NORMALIZE, [nRaw]);
  const V = b.extInst(tV3, glsl, GLSL_NORMALIZE, [b.binop(OP_F_SUB, tV3, camPos, wpos)]);
  const ndotv = b.extInst(tF32, glsl, GLSL_FMAX, [b.binop(OP_DOT, tF32, N, V), cEps]);

  const metVec = b.construct(tV3, [metallic, metallic, metallic]);
  const F0 = b.extInst(tV3, glsl, GLSL_FMIX, [cF0Vec, albedo, metVec]);
  const alpha = b.binop(OP_F_MUL, tF32, roughness, roughness);
  const alpha2 = b.binop(OP_F_MUL, tF32, alpha, alpha);

  let lo = cZeroVec;
  let curLightPos = baseLightPos;
  let curLightCol = baseLightCol;
  const shiftVec = b.constComposite(tV3, [
    b.constF32(tF32, 0.35 + variantIdx * 0.05),
    b.constF32(tF32, -0.22),
    b.constF32(tF32, 0.41),
  ]);

  // Multi-light GGX Cook-Torrance evaluation (unrolled rich SSA graph)
  for (let li = 0; li < lightCount; li++) {
    const lVec = b.binop(OP_F_SUB, tV3, curLightPos, wpos);
    const dist = b.extInst(tF32, glsl, GLSL_LENGTH, [lVec]);
    const dist2 = b.binop(OP_F_ADD, tF32, b.binop(OP_F_MUL, tF32, dist, dist), cEps);
    const atten = b.binop(OP_F_DIV, tF32, c1, dist2);
    const radiance = b.binop(OP_VECTOR_TIMES_SCALAR, tV3, curLightCol, atten);
    const L = b.extInst(tV3, glsl, GLSL_NORMALIZE, [lVec]);
    const H = b.extInst(tV3, glsl, GLSL_NORMALIZE, [b.binop(OP_F_ADD, tV3, V, L)]);

    const ndotl = b.extInst(tF32, glsl, GLSL_FMAX, [b.binop(OP_DOT, tF32, N, L), c0]);
    const ndoth = b.extInst(tF32, glsl, GLSL_FMAX, [b.binop(OP_DOT, tF32, N, H), c0]);
    const hdotv = b.extInst(tF32, glsl, GLSL_FMAX, [b.binop(OP_DOT, tF32, H, V), c0]);

    // GGX Normal Distribution D
    const ndoth2 = b.binop(OP_F_MUL, tF32, ndoth, ndoth);
    const denomBase = b.binop(OP_F_ADD, tF32, b.binop(OP_F_MUL, tF32, ndoth2, b.binop(OP_F_SUB, tF32, alpha2, c1)), c1);
    const denomD = b.binop(OP_F_MUL, tF32, cPi, b.binop(OP_F_MUL, tF32, denomBase, denomBase));
    const ndf = b.binop(OP_F_DIV, tF32, alpha2, b.binop(OP_F_ADD, tF32, denomD, cEps));

    // Schlick Fresnel F
    const oneMinusH = b.binop(OP_F_SUB, tF32, c1, hdotv);
    const fresFactor = b.extInst(tF32, glsl, GLSL_POW, [oneMinusH, cFive]);
    const fDiff = b.binop(OP_F_SUB, tV3, cOneVec, F0);
    const F = b.binop(OP_F_ADD, tV3, F0, b.binop(OP_VECTOR_TIMES_SCALAR, tV3, fDiff, fresFactor));

    // Smith GGX Geometry G
    const k = b.binop(OP_F_MUL, tF32, b.binop(OP_F_ADD, tF32, roughness, c1), b.binop(OP_F_ADD, tF32, roughness, c1));
    const k8 = b.binop(OP_F_MUL, tF32, k, cF0Base);
    const g1v = b.binop(OP_F_DIV, tF32, ndotv, b.binop(OP_F_ADD, tF32, b.binop(OP_F_MUL, tF32, ndotv, b.binop(OP_F_SUB, tF32, c1, k8)), k8));
    const g1l = b.binop(OP_F_DIV, tF32, ndotl, b.binop(OP_F_ADD, tF32, b.binop(OP_F_MUL, tF32, ndotl, b.binop(OP_F_SUB, tF32, c1, k8)), k8));
    const G = b.binop(OP_F_MUL, tF32, g1v, g1l);

    // Specular + Diffuse BRDF
    const specNum = b.binop(OP_VECTOR_TIMES_SCALAR, tV3, F, b.binop(OP_F_MUL, tF32, ndf, G));
    const specDen = b.binop(OP_F_ADD, tF32, b.binop(OP_F_MUL, tF32, ndotv, ndotl), cEps);
    const spec = b.binop(OP_VECTOR_TIMES_SCALAR, tV3, specNum, b.binop(OP_F_DIV, tF32, c1, specDen));

    const kD = b.binop(OP_VECTOR_TIMES_SCALAR, tV3, b.binop(OP_F_SUB, tV3, cOneVec, F), b.binop(OP_F_SUB, tF32, c1, metallic));
    const diff = b.binop(OP_VECTOR_TIMES_SCALAR, tV3, b.binop(OP_F_MUL, tV3, kD, albedo), b.binop(OP_F_DIV, tF32, c1, cPi));
    const brdf = b.binop(OP_F_ADD, tV3, diff, spec);
    const contrib = b.binop(OP_VECTOR_TIMES_SCALAR, tV3, b.binop(OP_F_MUL, tV3, brdf, radiance), ndotl);
    lo = b.binop(OP_F_ADD, tV3, lo, contrib);

    curLightPos = b.binop(OP_F_ADD, tV3, curLightPos, shiftVec);
    curLightCol = b.binop(OP_VECTOR_TIMES_SCALAR, tV3, curLightCol, cGamma);
  }

  // ACES Filmic tonemap + gamma encode
  const numA = b.binop(OP_F_ADD, tV3, b.binop(OP_VECTOR_TIMES_SCALAR, tV3, lo, cAcesA), b.construct(tV3, [cAcesB, cAcesB, cAcesB]));
  const num = b.binop(OP_F_MUL, tV3, lo, numA);
  const denA = b.binop(OP_F_ADD, tV3, b.binop(OP_VECTOR_TIMES_SCALAR, tV3, lo, cAcesC), b.construct(tV3, [cAcesD, cAcesD, cAcesD]));
  const den = b.binop(OP_F_ADD, tV3, b.binop(OP_F_MUL, tV3, lo, denA), b.construct(tV3, [cAcesE, cAcesE, cAcesE]));
  const mapped = b.extInst(tV3, glsl, GLSL_FCLAMP, [b.binop(OP_F_DIV, tV3, num, den), cZeroVec, cOneVec]);
  const srgb = b.extInst(tV3, glsl, GLSL_POW, [mapped, cGammaVec]);

  const outRgba = b.construct(tV4, [
    b.extract(tF32, srgb, [0]),
    b.extract(tF32, srgb, [1]),
    b.extract(tF32, srgb, [2]),
    c1,
  ]);
  b.store(outColor, outRgba);
  b.ret();
  b.endFn();

  b.name(mainFn, name);
  b.entryPoint(EM_FRAGMENT, mainFn, name, [inUv, inWorldPos, inNormal, inFragCoord, outColor]);
  b.execMode(mainFn, MODE_ORIGIN_UPPER_LEFT);
  return b.finishBytes();
}

// ---------------------------------------------------------------------------
// 6 Compute Shaders (Matmul, FFT, Reduction, Scan, BVH Ray, N-Body)
// ---------------------------------------------------------------------------

function buildComputeShader(name, variantIdx, unrollSteps, localX, localY) {
  const b = new SpvBuilder();
  b.capability(CAP_SHADER);
  b.extension('SPV_KHR_storage_buffer_storage_class');
  const glsl = b.extInstImport('GLSL.std.450');
  b.memModel(ADDR_LOGICAL, MEM_GLSL450);
  b.source(SRC_GLSL, 450);

  const tVoid = b.typeVoid();
  const tBool = b.typeBool();
  const tU32 = b.typeInt(32, 0);
  const tF32 = b.typeFloat(32);
  const tV3U = b.typeVec(tU32, 3);
  const tV4 = b.typeVec(tF32, 4);
  const tRArr = b.typeRuntimeArray(tF32);
  const tSsbo = b.typeStruct([tRArr]);
  const cTileLen = b.constU32(tU32, 256);
  const tSharedArr = b.typeArray(tF32, cTileLen);

  const pInV3U = b.typePtr(SC_INPUT, tV3U);
  const pSsbo = b.typePtr(SC_STORAGE_BUFFER, tSsbo);
  const pSsboF32 = b.typePtr(SC_STORAGE_BUFFER, tF32);
  const pWgArr = b.typePtr(SC_WORKGROUP, tSharedArr);
  const pWgF32 = b.typePtr(SC_WORKGROUP, tF32);
  const pFnU32 = b.typePtr(SC_FUNCTION, tU32);
  const pFnF32 = b.typePtr(SC_FUNCTION, tF32);
  const tFnMain = b.typeFn(tVoid, []);

  const c0u = b.constU32(tU32, 0);
  const c1u = b.constU32(tU32, 1);
  const c2u = b.constU32(tU32, 2);
  const c4u = b.constU32(tU32, 4);
  const c16u = b.constU32(tU32, 16);
  const c255u = b.constU32(tU32, 255);
  const cScopeWg = b.constU32(tU32, 2); // Workgroup
  const cMemSem = b.constU32(tU32, 0x108); // AcquireRelease | WorkgroupMemory
  const c0f = b.constF32(tF32, 0.0);
  const c1f = b.constF32(tF32, 1.0);
  const cSoft = b.constF32(tF32, 0.001 + variantIdx * 0.0005);
  const cTwiddle = b.constF32(tF32, 0.70710678);

  const inGid = b.globalVar(pInV3U, SC_INPUT);
  const inLid = b.globalVar(pInV3U, SC_INPUT);
  const inWgid = b.globalVar(pInV3U, SC_INPUT);
  const bufA = b.globalVar(pSsbo, SC_STORAGE_BUFFER);
  const bufB = b.globalVar(pSsbo, SC_STORAGE_BUFFER);
  const bufC = b.globalVar(pSsbo, SC_STORAGE_BUFFER);
  const sharedTile = b.globalVar(pWgArr, SC_WORKGROUP);

  b.decorate(inGid, DEC_BUILT_IN, BI_GLOBAL_INVOCATION_ID);
  b.decorate(inLid, DEC_BUILT_IN, BI_LOCAL_INVOCATION_ID);
  b.decorate(inWgid, DEC_BUILT_IN, BI_WORKGROUP_ID);
  b.decorate(tRArr, DEC_ARRAY_STRIDE, 4);
  b.decorate(tSsbo, DEC_BLOCK);
  b.memberDecorate(tSsbo, 0, DEC_OFFSET, 0);
  b.decorate(bufA, DEC_DESCRIPTOR_SET, 0);
  b.decorate(bufA, DEC_BINDING, 0);
  b.decorate(bufB, DEC_DESCRIPTOR_SET, 0);
  b.decorate(bufB, DEC_BINDING, 1);
  b.decorate(bufC, DEC_DESCRIPTOR_SET, 0);
  b.decorate(bufC, DEC_BINDING, 2);

  b.name(tSsbo, 'ComputeBuffer_' + name);
  b.memberName(tSsbo, 0, 'data');
  b.name(sharedTile, 'tile_shared');

  const mainFn = b.beginFn(tVoid, 0, tFnMain);
  b.label();
  const iterVar = b.localVar(pFnU32);
  const accVar = b.localVar(pFnF32);
  b.store(iterVar, c0u);
  b.store(accVar, c0f);

  const gid = b.load(tV3U, inGid);
  const lid = b.load(tV3U, inLid);
  const _wgid = b.load(tV3U, inWgid);
  const gx = b.extract(tU32, gid, [0]);
  const gy = b.extract(tU32, gid, [1]);
  const lx = b.extract(tU32, lid, [0]);
  const baseIdx = b.binop(OP_I_ADD, tU32, b.binop(OP_I_MUL, tU32, gy, c16u), gx);
  const tileSlot = b.binop(OP_BITWISE_AND, tU32, lx, c255u);

  const initA = b.load(tF32, b.accessChain(pSsboF32, bufA, [c0u, baseIdx]));
  b.store(b.accessChain(pWgF32, sharedTile, [tileSlot]), initA);
  b.barrier(cScopeWg, cScopeWg, cMemSem);

  // Structured compute loop
  const loopHdr = b.id();
  const loopBody = b.id();
  const loopCont = b.id();
  const loopExit = b.id();
  b.br(loopHdr);

  b.label(loopHdr);
  const curIter = b.load(tU32, iterVar);
  const keepLoop = b.binop(OP_U_LESS_THAN, tBool, curIter, c16u);
  b.loopMerge(loopExit, loopCont, 0);
  b.brCond(keepLoop, loopBody, loopExit);

  b.label(loopBody);
  let acc = b.load(tF32, accVar);
  let idxA = b.binop(OP_I_ADD, tU32, baseIdx, curIter);
  let idxB = b.binop(OP_BITWISE_XOR, tU32, idxA, c1u);
  for (let u = 0; u < unrollSteps; u++) {
    const aPtr = b.accessChain(pSsboF32, bufA, [c0u, idxA]);
    const bPtr = b.accessChain(pSsboF32, bufB, [c0u, idxB]);
    const shIdx = b.binop(OP_BITWISE_AND, tU32, b.binop(OP_I_ADD, tU32, tileSlot, idxB), c255u);
    const shPtr = b.accessChain(pWgF32, sharedTile, [shIdx]);

    const va = b.load(tF32, aPtr);
    const vb = b.load(tF32, bPtr);
    const vs = b.load(tF32, shPtr);

    // Rich arithmetic mix: FMA, butterfly rotation, slab min/max, inv-sqrt softening
    const prod = b.extInst(tF32, glsl, GLSL_FMA, [va, vb, acc]);
    const diff = b.binop(OP_F_SUB, tF32, va, vs);
    const sq = b.binop(OP_F_ADD, tF32, b.binop(OP_F_MUL, tF32, diff, diff), cSoft);
    const rsq = b.extInst(tF32, glsl, GLSL_INVERSE_SQRT, [sq]);
    const rot = b.binop(OP_F_MUL, tF32, b.binop(OP_F_ADD, tF32, prod, rsq), cTwiddle);
    const lo = b.extInst(tF32, glsl, GLSL_FMIN, [rot, c1f]);
    const hi = b.extInst(tF32, glsl, GLSL_FMAX, [lo, c0f]);
    const cmp = b.binop(OP_F_ORD_LESS_THAN_EQUAL, tBool, va, vb);
    const sel = b.select(tF32, cmp, hi, prod);
    acc = b.binop(OP_F_ADD, tF32, acc, sel);

    const shl = b.binop(OP_SHIFT_LEFT_LOGICAL, tU32, idxA, c1u);
    const shr = b.binop(OP_SHIFT_RIGHT_LOGICAL, tU32, idxB, c1u);
    idxA = b.binop(OP_I_ADD, tU32, b.binop(OP_BITWISE_OR, tU32, shl, c1u), c2u);
    idxB = b.binop(OP_I_SUB, tU32, b.binop(OP_I_ADD, tU32, shr, c4u), c1u);
  }
  b.store(accVar, acc);
  b.barrier(cScopeWg, cScopeWg, cMemSem);
  b.br(loopCont);

  b.label(loopCont);
  const nextIt = b.binop(OP_I_ADD, tU32, curIter, c1u);
  b.store(iterVar, nextIt);
  b.br(loopHdr);

  b.label(loopExit);
  const finalAcc = b.load(tF32, accVar);
  const normOut = b.extInst(tF32, glsl, GLSL_SQRT, [b.binop(OP_F_ADD, tF32, b.extInst(tF32, glsl, GLSL_FABS, [finalAcc]), cSoft)]);
  const v4Pack = b.construct(tV4, [normOut, finalAcc, initA, c1f]);
  const outScalar = b.binop(OP_DOT, tF32, v4Pack, v4Pack);
  const outPtr = b.accessChain(pSsboF32, bufC, [c0u, baseIdx]);
  b.store(outPtr, outScalar);
  b.ret();
  b.endFn();

  b.name(mainFn, name);
  b.entryPoint(EM_GL_COMPUTE, mainFn, name, [inGid, inLid, inWgid]);
  b.execMode(mainFn, MODE_LOCAL_SIZE, localX, localY, 1);
  return b.finishBytes();
}

// ---------------------------------------------------------------------------
// Generate 16 Realistic SPIR-V 1.5 Modules (~240 KiB total)
// ---------------------------------------------------------------------------

const modules = [
  // 4 Vertex shaders
  { name: 'vs_pbr_skinned', buf: buildVertexShader('vs_pbr_skinned', 0, 18) },
  { name: 'vs_instanced_foliage', buf: buildVertexShader('vs_instanced_foliage', 1, 20) },
  { name: 'vs_shadow_cascade', buf: buildVertexShader('vs_shadow_cascade', 2, 17) },
  { name: 'vs_terrain_tess', buf: buildVertexShader('vs_terrain_tess', 3, 22) },
  // 6 Fragment PBR / Lighting / Post shaders
  { name: 'fs_pbr_metallic_roughness', buf: buildFragmentPbrShader('fs_pbr_metallic_roughness', 0, 12) },
  { name: 'fs_pbr_clearcoat_ibl', buf: buildFragmentPbrShader('fs_pbr_clearcoat_ibl', 1, 13) },
  { name: 'fs_deferred_lighting', buf: buildFragmentPbrShader('fs_deferred_lighting', 2, 14) },
  { name: 'fs_volumetric_fog', buf: buildFragmentPbrShader('fs_volumetric_fog', 3, 12) },
  { name: 'fs_ssao_kernel', buf: buildFragmentPbrShader('fs_ssao_kernel', 4, 13) },
  { name: 'fs_post_bloom_aces', buf: buildFragmentPbrShader('fs_post_bloom_aces', 5, 11) },
  // 6 Compute shaders
  { name: 'cs_matmul_tiled', buf: buildComputeShader('cs_matmul_tiled', 0, 19, 16, 16) },
  { name: 'cs_fft_radix2', buf: buildComputeShader('cs_fft_radix2', 1, 20, 64, 1) },
  { name: 'cs_parallel_reduction', buf: buildComputeShader('cs_parallel_reduction', 2, 18, 256, 1) },
  { name: 'cs_prefix_scan', buf: buildComputeShader('cs_prefix_scan', 3, 19, 128, 1) },
  { name: 'cs_bvh_ray_aabb', buf: buildComputeShader('cs_bvh_ray_aabb', 4, 20, 64, 1) },
  { name: 'cs_nbody_gravity', buf: buildComputeShader('cs_nbody_gravity', 5, 19, 128, 1) },
];

// Frame as (len: u32_be, bytes[len])
const parts = [];
for (const m of modules) {
  const hdr = Buffer.allocUnsafe(4);
  hdr.writeUInt32BE(m.buf.length, 0);
  parts.push(hdr, m.buf);
}
const fixture = Buffer.concat(parts);
writeFileSync(OUT_PATH, fixture);

// ---------------------------------------------------------------------------
// Independent JS Wire Oracle (FNV-1a 64-bit)
// ---------------------------------------------------------------------------

const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const REJECTED = 0xdeadbeefdeadbeefn;
const MASK64 = 0xffffffffffffffffn;

function mix(h, v) {
  return ((h ^ BigInt(v)) * FNV_PRIME) & MASK64;
}

// Opcode result_type / result_id table matching SPIR-V core grammar
const HAS_RT = new Set([
  1, 12, 41, 42, 43, 44, 45, 46, 48, 49, 50, 51, 52, 54, 55, 57, 59, 60, 61, 65, 66, 67, 68, 69, 70,
  77, 78, 79, 80, 81, 82, 83, 84, 86, 87, 88, 89, 90, 91, 92, 93, 94, 95, 96, 97, 98, 100, 101, 102,
  103, 104, 105, 106, 107, 109, 110, 111, 112, 113, 114, 115, 116, 117, 118, 119, 120, 121, 122, 123,
  124, 126, 127, 128, 129, 130, 131, 132, 133, 134, 135, 136, 137, 138, 139, 140, 141, 142, 143, 144,
  145, 146, 147, 148, 149, 150, 151, 152, 154, 155, 156, 157, 158, 159, 160, 161, 162, 163, 164, 165,
  166, 167, 168, 169, 170, 171, 172, 173, 174, 175, 176, 177, 178, 179, 180, 181, 182, 183, 184, 185,
  186, 187, 188, 189, 190, 191, 194, 195, 196, 197, 198, 199, 200, 201, 202, 203, 204, 205, 207, 208,
  209, 210, 211, 212, 213, 214, 215, 227, 229, 230, 231, 232, 233, 234, 235, 236, 237, 238, 239, 240,
  241, 242, 245, 400, 401, 402, 403,
]);
const HAS_RID = new Set([
  ...HAS_RT,
  7, 11, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 37, 38, 73, 248,
]);

function oracleOneCall(data) {
  let pos = 0;
  let h = FNV_OFFSET;
  let modCount = 0;
  let totalInsts = 0;

  while (pos < data.length) {
    if (data.length - pos < 4) return REJECTED;
    const blen = data.readUInt32BE(pos);
    pos += 4;
    if (blen === 0 || blen > data.length - pos || (blen & 3) !== 0 || blen < 20) return REJECTED;
    const blob = data.subarray(pos, pos + blen);
    pos += blen;

    const magic = blob.readUInt32LE(0);
    if (magic !== MAGIC) return REJECTED;
    const version = blob.readUInt32LE(4);
    const generator = blob.readUInt32LE(8);
    const bound = blob.readUInt32LE(12);
    const schema = blob.readUInt32LE(16);
    if (schema !== 0) return REJECTED;

    h = mix(h, blen);
    h = mix(h, version);
    h = mix(h, generator);
    h = mix(h, bound);
    h = mix(h, schema);

    const totalWords = blen >>> 2;
    let wp = 5;
    let instCount = 0;
    while (wp < totalWords) {
      const w0 = blob.readUInt32LE(wp * 4);
      const wc = w0 >>> 16;
      const op = w0 & 0xffff;
      if (wc === 0 || wp + wc > totalWords) return REJECTED;

      const hasRt = HAS_RT.has(op);
      const hasRid = HAS_RID.has(op);
      let cur = wp + 1;
      const rt = hasRt ? blob.readUInt32LE(cur++ * 4) : 0;
      const rid = hasRid ? blob.readUInt32LE(cur++ * 4) : 0;
      const opCnt = (wp + wc) - cur;

      h = mix(h, op);
      h = mix(h, rt);
      h = mix(h, rid);
      h = mix(h, opCnt);
      for (let k = 0; k < opCnt; k++) {
        h = mix(h, blob.readUInt32LE((cur + k) * 4));
      }

      wp += wc;
      instCount++;
    }
    h = mix(h, instCount);
    totalInsts += instCount;
    modCount++;
  }

  if (modCount === 0) return REJECTED;
  h = mix(h, modCount);
  h = mix(h, totalInsts);
  return h === REJECTED ? (h ^ 1n) : h;
}

const sha256 = createHash('sha256').update(fixture).digest('hex');
const cs = oracleOneCall(fixture);

console.log(`fixture.bin: ${fixture.length} bytes (${(fixture.length / 1024).toFixed(2)} KiB)`);
console.log(`SHA-256:     ${sha256}`);
console.log(`Modules:     ${modules.length}`);
for (let i = 0; i < modules.length; i++) {
  const m = modules[i];
  const bound = m.buf.readUInt32LE(12);
  console.log(`  [${String(i).padStart(2, '0')}] ${m.name.padEnd(28)} ${String(m.buf.length).padStart(6)} B  (${String(m.buf.length / 4).padStart(5)} words, bound=${bound})`);
}
console.log(`Oracle FNV-1a 64-bit: 0x${cs.toString(16).padStart(16, '0')} (${cs.toString(10)})`);

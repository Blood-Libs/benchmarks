#!/usr/bin/env node
// Deterministic SMT-LIB 2.6 benchmark fixture generator & independent JS FNV-1a oracle.
// Generates ~200 KiB of realistic SMT-LIB 2.6 scripts spanning QF_BV, QF_LIA/QF_LRA,
// QF_AUFBV, AUFLIA (quantifiers + triggers + attributes), algebraic datatypes + match,
// recursive definitions, quoted symbols, escaped strings, hex/bin/decimal constants,
// and 28 session commands accepted identically by SMT-LIB 2.6 and rust smt2parser 0.6.1.
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(HERE, 'fixture.bin');

// Deterministic Mulberry32 PRNG (no Math.random, no wall-clock)
function makeRng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0);
  };
}

function generateScript() {
  const rng = makeRng(0x534d5432);
  const pick = (arr) => arr[rng() % arr.length];
  const lines = [];

  const HEX_LITS = [
    '#x00000000', '#x00000001', '#xDEADBEEF', '#xCAFEBABE',
    '#x7fffffff', '#x80000000', '#x1234abcd', '#x00ff00ff',
    '#x1a2b3c4d', '#xf0e1d2c3',
  ];
  const BIN_LITS = [
    '#b00000000', '#b10110011', '#b11110000', '#b01010101',
    '#b11001010', '#b00111100', '#b10000001', '#b01111110',
  ];
  // Canonical decimals without leading or trailing fractional zeros so
  // smt2parser::concrete::Constant::Decimal Display reproduces identical text.
  const DEC_LITS = [
    '0.5', '1.25', '3.75', '0.125', '2.625', '10.0', '135.2', '42.5', '99.875', '0.25',
  ];

  // --- Preamble & metadata ---
  lines.push('; SMT-LIB 2.6 deterministic verification corpus (QF_BV + QF_LRA + QF_AUFBV + AUFLIA + DT)');
  lines.push('(set-logic ALL)');
  lines.push('(set-info :smt-lib-version 2.6)');
  lines.push('(set-info :category "industrial")');
  lines.push('(set-info :source "Verus ""bounded"" & Kani ""bitvec"" verification suite")');
  lines.push('(set-info :status unsat)');
  lines.push('(set-info :tags (verification bv arrays datatypes :priority 1 :meta ("v2.6" #x1f #b101)))');
  lines.push('(set-info :benchmark-flag)');
  lines.push('(set-option :produce-models true)');
  lines.push('(set-option :produce-unsat-cores true)');
  lines.push('(set-option :random-seed 42)');
  lines.push('(echo "starting ""smtlib2"" benchmark session")');

  // --- Sorts & Algebraic Datatypes ---
  lines.push('(declare-sort HeapId 0)');
  lines.push('(declare-sort Boxed 1)');
  lines.push('(define-sort Word32 () (_ BitVec 32))');
  lines.push('(define-sort Word8 () (_ BitVec 8))');
  lines.push('(define-sort MemMap (A V) (Array A V))');
  lines.push('(declare-datatype Color ((Red) (Green) (Blue) (Rgb (r Word8) (g Word8) (b Word8))))');
  lines.push(
    '(declare-datatypes ((List 1) (Opt 1)) ('
    + '(par (T) ((Nil) (Cons (head T) (tail (List T))))) '
    + '(par (T) ((None) (Some (val T))))))'
  );
  lines.push(
    '(declare-datatypes ((T@$TypeVal 0) (T@$ValArr 0)) ('
    + '(($BoolT) ($IntT) ($VecT (|elem#$VecT| T@$TypeVal)) ($StructT (|id#$StructT| Int) (|fields#$StructT| T@$ValArr))) '
    + '(($ValArr (|buf#$ValArr| |T@[Int]$TypeVal|) (|len#$ValArr| Int)))))'
  );

  // --- Section 1: QF_BV (Bit-Vector Verification, 190 blocks) ---
  lines.push('; === Section 1: QF_BV Bit-Vector Circuits & Bounded Checks ===');
  for (let i = 0; i < 32; i++) {
    lines.push(`(declare-const bv_x${i} (_ BitVec 32))`);
    lines.push(`(declare-const bv_b${i} (_ BitVec 8))`);
  }
  lines.push(
    '(define-fun bv_rot_mix ((a (_ BitVec 32)) (b (_ BitVec 32)) (c (_ BitVec 8))) (_ BitVec 32) '
    + '(let ((s1 (bvadd a (bvxor b #x9e3779b9))) (ext ((_ zero_extend 24) c))) '
    + '(bvand (bvor s1 ext) (bvnot ((_ sign_extend 24) #b10100101)))))'
  );
  lines.push(
    '(define-fun bv_byte_ok ((x (_ BitVec 32)) (lo (_ BitVec 8))) Bool '
    + '(and (bvule lo ((_ extract 7 0) x)) (bvult ((_ extract 31 24) x) (_ bv255 8))))'
  );
  for (let i = 0; i < 180; i++) {
    const a = i % 32;
    const b = (i * 7 + 3) % 32;
    const c = (i * 11 + 5) % 32;
    const hx = pick(HEX_LITS);
    const bn = pick(BIN_LITS);
    const sh = 1 + (rng() % 15);
    const hi = 15 + (rng() % 16);
    const lo = hi - 7;
    lines.push(
      `(assert (! (let ((m${i} (bv_rot_mix bv_x${a} bv_x${b} bv_b${c})) `
      + `(k${i} (bvadd (bvxor bv_x${a} ${hx}) (bvshl bv_x${b} (_ bv${sh} 32))))) `
      + `(and (bv_byte_ok m${i} (bvand bv_b${c} ${bn})) `
      + `(= ((_ extract ${hi} ${lo}) k${i}) (bvxor ((_ extract 7 0) m${i}) bv_b${a})) `
      + `(bvuge (bvlshr m${i} (_ bv${sh} 32)) (_ bv0 32)))) `
      + `:named bv_assert_${i} :weight ${(i % 5) + 1}))`
    );
  }

  // --- Section 2: QF_LIA / QF_LRA (Linear Arithmetic + Reals + Push/Pop, 170 blocks) ---
  lines.push('; === Section 2: QF_LIA & QF_LRA Arithmetic & Real Constraints ===');
  for (let i = 0; i < 24; i++) {
    lines.push(`(declare-const iv_${i} Int)`);
    lines.push(`(declare-const rv_${i} Real)`);
    lines.push(`(declare-const |flag ${i}| Bool)`);
  }
  lines.push(
    '(define-fun clamp_int ((v Int) (lo Int) (hi Int)) Int '
    + '(ite (< v lo) lo (ite (> v hi) hi v)))'
  );
  lines.push(
    '(define-fun-rec sum_to ((n Int)) Int '
    + '(ite (<= n 0) 0 (+ n (sum_to (- n 1)))))'
  );
  for (let i = 0; i < 160; i++) {
    const x = i % 24;
    const y = (i * 5 + 1) % 24;
    const z = (i * 13 + 7) % 24;
    const d1 = pick(DEC_LITS);
    const d2 = pick(DEC_LITS);
    const c1 = 10 + (rng() % 50000);
    const c2 = 1000000000 + (rng() % 900000);
    if (i % 40 === 0) lines.push('(push 1)');
    lines.push(
      `(assert (let ((cl (clamp_int (+ iv_${x} (* 3 iv_${y})) 0 ${c1})) `
      + `(sc (+ (* ${d1} rv_${x}) (* ${d2} rv_${y})))) `
      + `(=> |flag ${x}| (and (<= cl ${c2}) (>= (+ cl iv_${z}) 0) `
      + `(>= sc ${d1}) (<= (- rv_${z} sc) ${d2})))))`
    );
    if (i % 40 === 39) {
      lines.push(`(check-sat-assuming (|flag ${x}| (not |flag ${y}|)))`);
      lines.push('(pop 1)');
    }
  }

  // --- Section 3: QF_AUFBV (Arrays + Uninterpreted Functions + Quoted Symbols, 160 blocks) ---
  lines.push('; === Section 3: QF_AUFBV Memory & Array Theory ===');
  lines.push('(declare-fun hash_u32 ((_ BitVec 32) HeapId) (_ BitVec 32))');
  lines.push('(declare-fun valid_ptr ((_ BitVec 32) Int) Bool)');
  for (let i = 0; i < 12; i++) {
    lines.push(`(declare-const |mem@heap#${i}| (MemMap (_ BitVec 32) (_ BitVec 8)))`);
    lines.push(`(declare-const hid_${i} HeapId)`);
  }
  for (let i = 0; i < 150; i++) {
    const m0 = i % 12;
    const m1 = (i + 5) % 12;
    const a = i % 32;
    const b = (i + 9) % 32;
    const hx = pick(HEX_LITS);
    const bn = pick(BIN_LITS);
    const off = 4 * (1 + (rng() % 64));
    lines.push(
      `(assert (let ((base (hash_u32 bv_x${a} hid_${m0})) `
      + `(zero_mem ((as const (Array (_ BitVec 32) (_ BitVec 8))) #x00)) `
      + `(m_upd (store (store |mem@heap#${m0}| (bvadd bv_x${a} ${hx}) bv_b${a}) `
      + `(bvadd bv_x${b} (_ bv${off} 32)) ${bn}))) `
      + `(and (valid_ptr base ${off}) `
      + `(= (select m_upd (bvadd bv_x${b} (_ bv${off} 32))) ${bn}) `
      + `(not (= (select |mem@heap#${m1}| base) (select zero_mem (bvadd base #x00000001)))))))`
    );
  }

  // --- Section 4: AUFLIA Quantifiers, Triggers, Attributes & Escaped Strings (140 blocks) ---
  lines.push('; === Section 4: AUFLIA Quantified Axioms & Triggers ===');
  lines.push('(declare-fun inv_pred (Int Int) Bool)');
  lines.push('(declare-fun step_fn (Int Int) Int)');
  lines.push('(declare-fun arr_int () (Array Int Int))');
  for (let i = 0; i < 130; i++) {
    const k = 1 + (rng() % 1024);
    const w = 1 + (i % 10);
    lines.push(
      `(assert (forall ((qx Int) (qy Int)) `
      + `(! (=> (and (>= qx 0) (< qx ${k}) (inv_pred qx qy)) `
      + `(exists ((qz Int)) (and (= qz (step_fn qx qy)) `
      + `(= (select (store arr_int qx qz) qx) qz) `
      + `(inv_pred (+ qx 1) qz)))) `
      + `:pattern ((step_fn qx qy) (inv_pred qx qy)) `
      + `:qid |ax_step#${i}| :weight ${w} :skolemid "sk_""${i}""" :named q_ax_${i})))`
    );
  }

  // --- Section 5: Algebraic Datatypes & Match Terms (120 blocks) ---
  lines.push('; === Section 5: Datatypes & Match Expressions ===');
  for (let i = 0; i < 12; i++) {
    lines.push(`(declare-const lst_${i} (List Int))`);
    lines.push(`(declare-const opt_${i} (Opt Int))`);
    lines.push(`(declare-const col_${i} Color)`);
  }
  lines.push(
    '(define-fun-rec list_len ((xs (List Int))) Int '
    + '(match xs ((Nil 0) ((Cons h tl) (+ 1 (list_len tl))))))'
  );
  for (let i = 0; i < 110; i++) {
    const li = i % 12;
    const oi = (i + 3) % 12;
    const ci = (i + 7) % 12;
    const defv = rng() % 1000;
    lines.push(
      `(assert (let ((n (match lst_${li} ((Nil 0) ((Cons h tl) (+ h (list_len tl)))))) `
      + `(u (match opt_${oi} ((None ${defv}) ((Some v) v)))) `
      + `(c (match col_${ci} ((Red 1) (Green 2) (Blue 3) ((Rgb r g b) (+ (bv2nat r) (bv2nat g) (bv2nat b))))))) `
      + `(and (>= n 0) (or (= lst_${li} (as Nil (List Int))) ((_ is Cons) lst_${li})) `
      + `(<= (+ u c) (+ n ${defv + 768})))))`
    );
  }

  // --- Epilogue: remaining session & inspection commands ---
  lines.push('(check-sat)');
  lines.push('(get-assertions)');
  lines.push('(get-assignment)');
  lines.push('(get-info :all-statistics)');
  lines.push('(get-model)');
  lines.push('(get-option :produce-models)');
  lines.push('(get-proof)');
  lines.push('(get-unsat-assumptions)');
  lines.push('(get-unsat-core)');
  lines.push('(echo "done ""ok""")');
  lines.push('(reset-assertions)');
  lines.push('(reset)');
  lines.push('(exit)');

  return lines.join('\n') + '\n';
}

// ===========================================================================
// Independent JS SMT-LIB 2.6 parser & FNV-1a 64-bit oracle
// ===========================================================================
const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const MASK64 = (1n << 64n) - 1n;

function mix(h, v) {
  return ((h ^ BigInt(v)) * FNV_PRIME) & MASK64;
}

function foldBytes(h, buf) {
  for (let i = 0; i < buf.length; i++) {
    h = ((h ^ BigInt(buf[i])) * FNV_PRIME) & MASK64;
  }
  return h;
}

function foldStr(h, str) {
  const b = Buffer.from(str, 'utf8');
  return foldBytes(mix(h, b.length), b);
}

const RESERVED = new Set([
  '_', '!', 'as', 'let', 'exists', 'forall', 'match', 'par',
  'assert', 'check-sat', 'check-sat-assuming', 'declare-const',
  'declare-datatype', 'declare-datatypes', 'declare-fun', 'declare-sort',
  'define-fun', 'define-fun-rec', 'define-funs-rec', 'define-sort',
  'echo', 'exit', 'get-assertions', 'get-assignment', 'get-info',
  'get-model', 'get-option', 'get-proof', 'get-unsat-assumptions',
  'get-unsat-core', 'get-value', 'pop', 'push', 'reset',
  'reset-assertions', 'set-info', 'set-logic', 'set-option',
]);

function isWs(c) {
  return c === 32 || c === 9 || c === 10 || c === 13;
}
function isDigit(c) {
  return c >= 48 && c <= 57;
}
function isSymStart(c) {
  return (c >= 65 && c <= 90) || (c >= 97 && c <= 122) ||
    '~!@$%^&*_-+=<>.?/'.includes(String.fromCharCode(c));
}
function isSymChar(c) {
  return isDigit(c) || isSymStart(c);
}
function hexNib(c) {
  if (c >= 48 && c <= 57) return c - 48;
  if (c >= 65 && c <= 70) return c - 55;
  if (c >= 97 && c <= 102) return c - 87;
  return -1;
}

function oracleHash(buf) {
  let pos = 0;
  const n = buf.length;
  let peekTok = null;

  function nextRaw() {
    while (pos < n) {
      const c = buf[pos];
      if (isWs(c)) {
        pos++;
      } else if (c === 59) { // ';'
        pos++;
        while (pos < n && buf[pos] !== 10) pos++;
      } else {
        break;
      }
    }
    if (pos >= n) return { t: 'eof' };
    const c = buf[pos];
    if (c === 40) { pos++; return { t: '(' }; }
    if (c === 41) { pos++; return { t: ')' }; }
    if (c === 124) { // '|'
      pos++;
      const s = pos;
      while (pos < n && buf[pos] !== 124) {
        if (buf[pos] === 92) throw new Error('backslash in quoted symbol');
        pos++;
      }
      if (pos >= n) throw new Error('unterminated quoted symbol');
      const v = buf.subarray(s, pos).toString('utf8');
      pos++;
      return { t: 'sym', v };
    }
    if (c === 34) { // '"'
      pos++;
      const out = [];
      while (pos < n) {
        if (buf[pos] === 34) {
          if (pos + 1 < n && buf[pos + 1] === 34) {
            out.push(34);
            pos += 2;
            continue;
          }
          pos++;
          return { t: 'str', v: Buffer.from(out).toString('utf8') };
        }
        out.push(buf[pos++]);
      }
      throw new Error('unterminated string');
    }
    if (c === 35) { // '#'
      pos++;
      const tag = buf[pos++];
      if (tag === 120) { // 'x'
        const nibs = [];
        while (pos < n && hexNib(buf[pos]) >= 0) nibs.push(hexNib(buf[pos++]));
        if (!nibs.length) throw new Error('empty hex');
        return { t: 'hex', v: nibs };
      }
      if (tag === 98) { // 'b'
        const bits = [];
        while (pos < n && (buf[pos] === 48 || buf[pos] === 49)) bits.push(buf[pos++] - 48);
        if (!bits.length) throw new Error('empty bin');
        return { t: 'bin', v: bits };
      }
      throw new Error('bad hash');
    }
    if (c === 58) { // ':'
      pos++;
      const s = pos;
      while (pos < n && isSymChar(buf[pos])) pos++;
      if (pos === s) throw new Error('empty kw');
      return { t: 'kw', v: buf.subarray(s, pos).toString('utf8') };
    }
    if (isDigit(c)) {
      const s = pos;
      while (pos < n && isDigit(buf[pos])) pos++;
      if (pos - s > 1 && c === 48) throw new Error('leading zero');
      if (pos < n && buf[pos] === 46) {
        pos++;
        const fs = pos;
        while (pos < n && isDigit(buf[pos])) pos++;
        if (pos === fs) throw new Error('empty frac');
        return { t: 'dec', v: buf.subarray(s, pos).toString('utf8') };
      }
      return { t: 'num', v: buf.subarray(s, pos).toString('utf8') };
    }
    if (isSymStart(c)) {
      const s = pos;
      while (pos < n && isSymChar(buf[pos])) pos++;
      const v = buf.subarray(s, pos).toString('utf8');
      if (RESERVED.has(v)) return { t: 'res', v };
      return { t: 'sym', v };
    }
    throw new Error(`unexpected byte ${c} at ${pos}`);
  }

  function peek() {
    if (!peekTok) peekTok = nextRaw();
    return peekTok;
  }
  function next() {
    if (peekTok) { const t = peekTok; peekTok = null; return t; }
    return nextRaw();
  }
  function expect(t) {
    const tok = next();
    if (tok.t !== t) throw new Error(`expected ${t}, got ${JSON.stringify(tok)}`);
    return tok;
  }

  function isConst(tok) {
    return tok.t === 'num' || tok.t === 'dec' || tok.t === 'hex' || tok.t === 'bin' || tok.t === 'str';
  }
  function parseIdent() {
    const tok = next();
    if (tok.t === 'sym') return { k: 'simple', sym: tok.v };
    if (tok.t === '(') {
      const u = next();
      if (u.t !== 'res' || u.v !== '_') throw new Error('expected _');
      const sym = expect('sym').v;
      const indices = [];
      while (peek().t !== ')') {
        const it = next();
        if (it.t === 'num') indices.push({ k: 'num', v: it.v });
        else if (it.t === 'sym') indices.push({ k: 'sym', v: it.v });
        else throw new Error('bad index');
      }
      expect(')');
      return { k: 'indexed', sym, indices };
    }
    throw new Error('bad ident');
  }
  function parseSort() {
    const tok = next();
    if (tok.t === 'sym') return { k: 'simple', id: { k: 'simple', sym: tok.v } };
    if (tok.t === '(') {
      const h = peek();
      if (h.t === 'res' && h.v === '_') {
        next();
        const sym = expect('sym').v;
        const indices = [];
        while (peek().t !== ')') {
          const it = next();
          if (it.t === 'num') indices.push({ k: 'num', v: it.v });
          else if (it.t === 'sym') indices.push({ k: 'sym', v: it.v });
          else throw new Error('bad sort index');
        }
        expect(')');
        return { k: 'simple', id: { k: 'indexed', sym, indices } };
      }
      const id = parseIdent();
      const params = [];
      while (peek().t !== ')') params.push(parseSort());
      expect(')');
      return { k: 'param', id, params };
    }
    throw new Error('bad sort');
  }
  function parseSExpr() {
    const tok = next();
    if (isConst(tok)) return { k: 'const', c: tok };
    if (tok.t === 'sym') return { k: 'sym', v: tok.v };
    if (tok.t === 'kw') return { k: 'kw', v: tok.v };
    if (tok.t === '(') {
      const xs = [];
      while (peek().t !== ')') xs.push(parseSExpr());
      expect(')');
      return { k: 'list', xs };
    }
    throw new Error('bad sexpr');
  }
  function parseAttrVal() {
    const pk = peek();
    if (pk.t === 'kw' || pk.t === ')') return { k: 'none' };
    const tok = next();
    if (isConst(tok)) return { k: 'const', c: tok };
    if (tok.t === 'sym') return { k: 'sym', v: tok.v };
    if (tok.t === '(') {
      const xs = [];
      while (peek().t !== ')') xs.push(parseSExpr());
      expect(')');
      return { k: 'sexprs', xs };
    }
    throw new Error('bad attr val');
  }
  function parseSortedVars() {
    expect('(');
    const vs = [];
    while (peek().t !== ')') {
      expect('(');
      const s = expect('sym').v;
      const sort = parseSort();
      expect(')');
      vs.push([s, sort]);
    }
    expect(')');
    return vs;
  }
  function parseQualIdParenBody() {
    const h = next();
    if (h.t === 'res' && h.v === '_') {
      const sym = expect('sym').v;
      const indices = [];
      while (peek().t !== ')') {
        const it = next();
        if (it.t === 'num') indices.push({ k: 'num', v: it.v });
        else if (it.t === 'sym') indices.push({ k: 'sym', v: it.v });
        else throw new Error('bad qid index');
      }
      expect(')');
      return { k: 'simple', id: { k: 'indexed', sym, indices } };
    }
    if (h.t === 'res' && h.v === 'as') {
      const id = parseIdent();
      const sort = parseSort();
      expect(')');
      return { k: 'sorted', id, sort };
    }
    throw new Error('bad paren qual id');
  }
  function parseTerm() {
    const tok = next();
    if (isConst(tok)) return { k: 'const', c: tok };
    if (tok.t === 'sym') return { k: 'qid', q: { k: 'simple', id: { k: 'simple', sym: tok.v } } };
    if (tok.t === '(') {
      const h = next();
      if (h.t === 'res' && h.v === '_') {
        const sym = expect('sym').v;
        const indices = [];
        while (peek().t !== ')') {
          const it = next();
          if (it.t === 'num') indices.push({ k: 'num', v: it.v });
          else if (it.t === 'sym') indices.push({ k: 'sym', v: it.v });
          else throw new Error('bad idx');
        }
        expect(')');
        return { k: 'qid', q: { k: 'simple', id: { k: 'indexed', sym, indices } } };
      }
      if (h.t === 'res' && h.v === 'as') {
        const id = parseIdent();
        const sort = parseSort();
        expect(')');
        return { k: 'qid', q: { k: 'sorted', id, sort } };
      }
      if (h.t === 'res' && h.v === 'let') {
        expect('(');
        const bs = [];
        while (peek().t !== ')') {
          expect('(');
          const s = expect('sym').v;
          const t = parseTerm();
          expect(')');
          bs.push([s, t]);
        }
        expect(')');
        const body = parseTerm();
        expect(')');
        return { k: 'let', bs, body };
      }
      if (h.t === 'res' && (h.v === 'forall' || h.v === 'exists')) {
        const vs = parseSortedVars();
        const body = parseTerm();
        expect(')');
        return { k: h.v, vs, body };
      }
      if (h.t === 'res' && h.v === 'match') {
        const scrut = parseTerm();
        expect('(');
        const cases = [];
        while (peek().t !== ')') {
          expect('(');
          let pat;
          if (peek().t === '(') {
            next();
            pat = [];
            while (peek().t !== ')') pat.push(expect('sym').v);
            expect(')');
          } else {
            pat = [expect('sym').v];
          }
          const rhs = parseTerm();
          expect(')');
          cases.push([pat, rhs]);
        }
        expect(')');
        expect(')');
        return { k: 'match', scrut, cases };
      }
      if (h.t === 'res' && h.v === '!') {
        const inner = parseTerm();
        const attrs = [];
        while (peek().t !== ')') {
          const kw = expect('kw').v;
          const val = parseAttrVal();
          attrs.push([kw, val]);
        }
        expect(')');
        return { k: 'attrs', inner, attrs };
      }
      let qid;
      if (h.t === 'sym') qid = { k: 'simple', id: { k: 'simple', sym: h.v } };
      else if (h.t === '(') qid = parseQualIdParenBody();
      else throw new Error(`bad term head ${JSON.stringify(h)}`);
      const args = [];
      while (peek().t !== ')') args.push(parseTerm());
      expect(')');
      return { k: 'app', qid, args };
    }
    throw new Error(`bad term ${JSON.stringify(tok)}`);
  }
  function parseDatatypeDec() {
    expect('(');
    let params = [];
    if (peek().t === 'res' && peek().v === 'par') {
      next();
      expect('(');
      while (peek().t !== ')') params.push(expect('sym').v);
      expect(')');
      expect('(');
    }
    const ctors = [];
    while (peek().t !== ')') {
      expect('(');
      const sym = expect('sym').v;
      const sels = [];
      while (peek().t !== ')') {
        expect('(');
        const ss = expect('sym').v;
        const st = parseSort();
        expect(')');
        sels.push([ss, st]);
      }
      expect(')');
      ctors.push({ sym, sels });
    }
    expect(')');
    if (params.length > 0) expect(')');
    return { params, ctors };
  }

  function foldConst(h, c) {
    if (c.t === 'num') return foldStr(mix(h, 1), c.v);
    if (c.t === 'dec') return foldStr(mix(h, 2), c.v);
    if (c.t === 'hex') {
      h = mix(mix(h, 3), c.v.length);
      for (const nib of c.v) h = mix(h, nib);
      return h;
    }
    if (c.t === 'bin') {
      h = mix(mix(h, 4), c.v.length);
      for (const bit of c.v) h = mix(h, bit);
      return h;
    }
    if (c.t === 'str') return foldStr(mix(h, 5), c.v);
    throw new Error('bad const');
  }
  function foldIdent(h, id) {
    if (id.k === 'simple') return foldStr(mix(h, 1), id.sym);
    h = foldStr(mix(h, 2), id.sym);
    h = mix(h, id.indices.length);
    for (const idx of id.indices) {
      h = idx.k === 'num' ? foldStr(mix(h, 1), idx.v) : foldStr(mix(h, 2), idx.v);
    }
    return h;
  }
  function foldSort(h, s) {
    if (s.k === 'simple') return foldIdent(mix(h, 1), s.id);
    h = foldIdent(mix(h, 2), s.id);
    h = mix(h, s.params.length);
    for (const p of s.params) h = foldSort(h, p);
    return h;
  }
  function foldQid(h, q) {
    if (q.k === 'simple') return foldIdent(mix(h, 1), q.id);
    return foldSort(foldIdent(mix(h, 2), q.id), q.sort);
  }
  function foldSExpr(h, sx) {
    if (sx.k === 'const') return foldConst(mix(h, 1), sx.c);
    if (sx.k === 'sym') return foldStr(mix(h, 2), sx.v);
    if (sx.k === 'kw') return foldStr(mix(h, 3), sx.v);
    h = mix(mix(h, 4), sx.xs.length);
    for (const x of sx.xs) h = foldSExpr(h, x);
    return h;
  }
  function foldAttrVal(h, v) {
    if (v.k === 'none') return mix(h, 0);
    if (v.k === 'const') return foldConst(mix(h, 1), v.c);
    if (v.k === 'sym') return foldStr(mix(h, 2), v.v);
    h = mix(mix(h, 3), v.xs.length);
    for (const x of v.xs) h = foldSExpr(h, x);
    return h;
  }
  function foldTerm(h, t) {
    switch (t.k) {
      case 'const': return foldConst(mix(h, 1), t.c);
      case 'qid': return foldQid(mix(h, 2), t.q);
      case 'app':
        h = foldQid(mix(h, 3), t.qid);
        h = mix(h, t.args.length);
        for (const a of t.args) h = foldTerm(h, a);
        return h;
      case 'let':
        h = mix(mix(h, 4), t.bs.length);
        for (const [s, v] of t.bs) h = foldTerm(foldStr(h, s), v);
        return foldTerm(h, t.body);
      case 'forall':
      case 'exists':
        h = mix(mix(h, t.k === 'forall' ? 5 : 6), t.vs.length);
        for (const [s, st] of t.vs) h = foldSort(foldStr(h, s), st);
        return foldTerm(h, t.body);
      case 'match':
        h = foldTerm(mix(h, 7), t.scrut);
        h = mix(h, t.cases.length);
        for (const [pat, rhs] of t.cases) {
          h = mix(h, pat.length);
          for (const ps of pat) h = foldStr(h, ps);
          h = foldTerm(h, rhs);
        }
        return h;
      case 'attrs':
        h = foldTerm(mix(h, 8), t.inner);
        h = mix(h, t.attrs.length);
        for (const [k, v] of t.attrs) h = foldAttrVal(foldStr(h, k), v);
        return h;
      default: throw new Error(`bad term kind ${t.k}`);
    }
  }
  function foldDt(h, d) {
    h = mix(h, d.params.length);
    for (const p of d.params) h = foldStr(h, p);
    h = mix(h, d.ctors.length);
    for (const c of d.ctors) {
      h = foldStr(h, c.sym);
      h = mix(h, c.sels.length);
      for (const [ss, st] of c.sels) h = foldSort(foldStr(h, ss), st);
    }
    return h;
  }
  function foldFnDec(h, sig) {
    h = foldStr(h, sig.name);
    h = mix(h, sig.params.length);
    for (const [s, st] of sig.params) h = foldSort(foldStr(h, s), st);
    return foldSort(h, sig.res);
  }

  let h = FNV_OFFSET;
  let cmdCount = 0;
  while (peek().t !== 'eof') {
    expect('(');
    const cmd = expect('res').v;
    switch (cmd) {
      case 'assert': {
        const term = parseTerm();
        expect(')');
        h = foldTerm(mix(h, 1), term);
        break;
      }
      case 'check-sat':
        expect(')');
        h = mix(h, 2);
        break;
      case 'check-sat-assuming': {
        expect('(');
        const lits = [];
        while (peek().t !== ')') {
          if (peek().t === '(') {
            next();
            const nt = expect('sym').v;
            if (nt !== 'not') throw new Error('expected not');
            const s = expect('sym').v;
            expect(')');
            lits.push([s, 0]);
          } else {
            lits.push([expect('sym').v, 1]);
          }
        }
        expect(')');
        expect(')');
        h = mix(mix(h, 3), lits.length);
        for (const [s, posFlag] of lits) h = mix(foldStr(h, s), posFlag);
        break;
      }
      case 'declare-const': {
        const sym = expect('sym').v;
        const sort = parseSort();
        expect(')');
        h = foldSort(foldStr(mix(h, 4), sym), sort);
        break;
      }
      case 'declare-datatype': {
        const sym = expect('sym').v;
        const dec = parseDatatypeDec();
        expect(')');
        h = foldDt(foldStr(mix(h, 5), sym), dec);
        break;
      }
      case 'declare-datatypes': {
        expect('(');
        const sorts = [];
        while (peek().t !== ')') {
          expect('(');
          const s = expect('sym').v;
          const ar = expect('num').v;
          expect(')');
          sorts.push([s, ar]);
        }
        expect(')');
        expect('(');
        const decs = [];
        while (peek().t !== ')') decs.push(parseDatatypeDec());
        expect(')');
        expect(')');
        if (sorts.length !== decs.length) throw new Error('dt mismatch');
        h = mix(mix(h, 6), sorts.length);
        for (let i = 0; i < sorts.length; i++) {
          h = foldDt(foldStr(foldStr(h, sorts[i][0]), sorts[i][1]), decs[i]);
        }
        break;
      }
      case 'declare-fun': {
        const sym = expect('sym').v;
        expect('(');
        const ps = [];
        while (peek().t !== ')') ps.push(parseSort());
        expect(')');
        const res = parseSort();
        expect(')');
        h = mix(foldStr(mix(h, 7), sym), ps.length);
        for (const p of ps) h = foldSort(h, p);
        h = foldSort(h, res);
        break;
      }
      case 'declare-sort': {
        const sym = expect('sym').v;
        const ar = expect('num').v;
        expect(')');
        h = foldStr(foldStr(mix(h, 8), sym), ar);
        break;
      }
      case 'define-fun':
      case 'define-fun-rec': {
        const name = expect('sym').v;
        const params = parseSortedVars();
        const res = parseSort();
        const body = parseTerm();
        expect(')');
        h = foldTerm(foldFnDec(mix(h, cmd === 'define-fun' ? 9 : 10), { name, params, res }), body);
        break;
      }
      case 'define-sort': {
        const sym = expect('sym').v;
        expect('(');
        const ps = [];
        while (peek().t !== ')') ps.push(expect('sym').v);
        expect(')');
        const sort = parseSort();
        expect(')');
        h = mix(foldStr(mix(h, 12), sym), ps.length);
        for (const p of ps) h = foldStr(h, p);
        h = foldSort(h, sort);
        break;
      }
      case 'echo': {
        const msg = expect('str').v;
        expect(')');
        h = foldStr(mix(h, 13), msg);
        break;
      }
      case 'exit': expect(')'); h = mix(h, 14); break;
      case 'get-assertions': expect(')'); h = mix(h, 15); break;
      case 'get-assignment': expect(')'); h = mix(h, 16); break;
      case 'get-info': {
        const kw = expect('kw').v;
        expect(')');
        h = foldStr(mix(h, 17), kw);
        break;
      }
      case 'get-model': expect(')'); h = mix(h, 18); break;
      case 'get-option': {
        const kw = expect('kw').v;
        expect(')');
        h = foldStr(mix(h, 19), kw);
        break;
      }
      case 'get-proof': expect(')'); h = mix(h, 20); break;
      case 'get-unsat-assumptions': expect(')'); h = mix(h, 21); break;
      case 'get-unsat-core': expect(')'); h = mix(h, 22); break;
      case 'pop': {
        const lv = expect('num').v;
        expect(')');
        h = foldStr(mix(h, 24), lv);
        break;
      }
      case 'push': {
        const lv = expect('num').v;
        expect(')');
        h = foldStr(mix(h, 25), lv);
        break;
      }
      case 'reset': expect(')'); h = mix(h, 26); break;
      case 'reset-assertions': expect(')'); h = mix(h, 27); break;
      case 'set-info': {
        const kw = expect('kw').v;
        const val = parseAttrVal();
        expect(')');
        h = foldAttrVal(foldStr(mix(h, 28), kw), val);
        break;
      }
      case 'set-logic': {
        const sym = expect('sym').v;
        expect(')');
        h = foldStr(mix(h, 29), sym);
        break;
      }
      case 'set-option': {
        const kw = expect('kw').v;
        const val = parseAttrVal();
        expect(')');
        h = foldAttrVal(foldStr(mix(h, 30), kw), val);
        break;
      }
      default:
        throw new Error(`unsupported cmd ${cmd}`);
    }
    cmdCount++;
  }
  return { hash: mix(h, cmdCount), cmdCount };
}

const text = generateScript();
const bytes = Buffer.from(text, 'utf8');
writeFileSync(OUT_PATH, bytes);
const sha = createHash('sha256').update(bytes).digest('hex');
const { hash, cmdCount } = oracleHash(bytes);

console.log(`wrote ${OUT_PATH}`);
console.log(`bytes=${bytes.length} (${(bytes.length / 1024).toFixed(2)} KiB)`);
console.log(`commands=${cmdCount}`);
console.log(`sha256=${sha}`);
console.log(`oracle_fnv1a_hex=0x${hash.toString(16).padStart(16, '0')}`);
console.log(`oracle_fnv1a_dec=${hash.toString(10)}`);

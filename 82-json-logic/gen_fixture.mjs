#!/usr/bin/env node
// Deterministic generator for _bench/82-json-logic/fixture.bin ("JLOG" format)
// Generates 20 rich standard JSONLogic rules x 160 realistic JSON data contexts (~60 KB total, 3,200 evals)
// plus an independent JSONLogic evaluator oracle (--oracle) for FNV-1a parity verification.

import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(__dirname, 'fixture.bin');

function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// 20 diverse standard JSONLogic rules (100% standard spec, zero ambiguous edge cases)
const RULES = [
  // 1. Nested var + default fallback
  { var: ['coupon', 'NONE'] },
  // 2. Multi-branch if/elif/else credit tier
  {
    if: [
      { '>=': [{ var: 'score' }, 800] }, 'PRIME',
      { '>=': [{ var: 'score' }, 680] }, 'STANDARD',
      { '>=': [{ var: 'score' }, 580] }, 'REVIEW',
      'DECLINE',
    ],
  },
  // 3. Chained <= between check on age & score
  {
    and: [
      { '<=': [18, { var: 'user.age' }, 65] },
      { '<': [500, { var: 'score' }, 900] },
    ],
  },
  // 4. Short-circuit or/and + strict equality + boolean negation
  {
    and: [
      { '!': { var: 'flags.blocked' } },
      {
        or: [
          { '===': [{ var: 'user.tier' }, 'gold'] },
          { and: [{ '===': [{ var: 'user.tier' }, 'silver'] }, { '>=': [{ var: 'account.balance' }, 1500] }] },
        ],
      },
    ],
  },
  // 5. Arithmetic (+, -, *, / by exact power of 2, %)
  {
    '+': [
      { '/': [{ '*': [{ var: 'account.balance' }, 3] }, 8] },
      { '-': [{ var: 'score' }, { '%': [{ var: 'id' }, 97] }] },
    ],
  },
  // 6. min & max bounds clamping
  {
    min: [
      10000,
      { max: [100, { '+': [{ var: 'account.balance' }, { '*': [{ var: 'user.age' }, 25] }] }] },
    ],
  },
  // 7. map over numeric array
  { map: [{ var: 'scores' }, { '+': [{ '*': [{ var: '' }, 2] }, 5] }] },
  // 8. filter over numeric array
  { filter: [{ var: 'scores' }, { '>=': [{ var: '' }, 60] }] },
  // 9. reduce sum over numeric array
  { reduce: [{ var: 'scores' }, { '+': [{ var: 'current' }, { var: 'accumulator' }] }, 0] },
  // 10. reduce order total over array of objects (qty * price)
  {
    reduce: [
      { var: 'items' },
      { '+': [{ '*': [{ var: 'current.qty' }, { var: 'current.price' }] }, { var: 'accumulator' }] },
      0,
    ],
  },
  // 11. map line totals from items array
  { map: [{ var: 'items' }, { '*': [{ var: 'qty' }, { var: 'price' }] }] },
  // 12. filter high-value order items and reduce count
  {
    reduce: [
      { filter: [{ var: 'items' }, { '>=': [{ '*': [{ var: 'qty' }, { var: 'price' }] }, 120] }] },
      { '+': [{ var: 'accumulator' }, 1] },
      0,
    ],
  },
  // 13. quantifiers: all & some & none over scores
  {
    and: [
      { all: [{ var: 'scores' }, { '>': [{ var: '' }, 0] }] },
      { some: [{ var: 'scores' }, { '>=': [{ var: '' }, 85] }] },
      { none: [{ var: 'scores' }, { '>': [{ var: '' }, 100] }] },
    ],
  },
  // 14. in operator: array membership & substring search
  {
    or: [
      { in: ['vip', { var: 'tags' }] },
      { and: [{ in: ['pro', { var: 'plan' }] }, { in: ['verified', { var: 'tags' }] }] },
    ],
  },
  // 15. cat canonical label construction
  { cat: ['ORD-', { var: 'id' }, '-', { var: 'user.tier' }, '-', { var: 'region' }] },
  // 16. substr positive & negative slice
  { cat: [{ substr: [{ var: 'plan' }, 0, 3] }, ':', { substr: [{ var: 'region' }, -2] }] },
  // 17. missing required fields check (all omitted or non-null)
  { missing: ['user.name', 'coupon', 'referral', 'account.balance'] },
  // 18. missing_some requiring at least 2 of 4 optional/present fields
  { missing_some: [2, ['coupon', 'referral', 'promo_code', 'user.tier']] },
  // 19. Composite antifraud policy
  {
    if: [
      { var: 'flags.blocked' }, 'BLOCK',
      {
        and: [
          { '<=': [21, { var: 'user.age' }, 70] },
          {
            '>=': [
              { reduce: [{ var: 'items' }, { '+': [{ '*': [{ var: 'current.qty' }, { var: 'current.price' }] }, { var: 'accumulator' }] }, 0] },
              250,
            ],
          },
          { '!': { in: ['trusted', { var: 'tags' }] } },
        ],
      }, 'MANUAL_CHECK',
      'APPROVE',
    ],
  },
  // 20. Dynamic discount calculation (exact dyadic / 4)
  {
    if: [
      { or: [{ in: ['vip', { var: 'tags' }] }, { '>=': [{ var: 'score' }, 780] }] },
      { '/': [{ reduce: [{ var: 'items' }, { '+': [{ '*': [{ var: 'current.qty' }, { var: 'current.price' }] }, { var: 'accumulator' }] }, 0] }, 4] },
      { '/': [{ reduce: [{ var: 'items' }, { '+': [{ '*': [{ var: 'current.qty' }, { var: 'current.price' }] }, { var: 'accumulator' }] }, 0] }, 8] },
    ],
  },
];

const TIERS = ['bronze', 'silver', 'gold', 'platinum'];
const PLANS = ['starter_v1', 'pro_annual', 'pro_monthly', 'enterprise_v2', 'basic_free'];
const REGIONS = ['sa-east-01', 'us-east-02', 'eu-west-03', 'ap-east-04'];
const TAG_POOL = ['verified', 'vip', 'trusted', 'beta', 'mobile', 'recurring'];

function buildData(idx, rng) {
  const rint = (lo, hi) => lo + Math.floor(rng() * (hi - lo + 1));
  const pick = (arr) => arr[Math.floor(rng() * arr.length)];

  const tags = [];
  for (const t of TAG_POOL) {
    if (rng() < 0.42) tags.push(t);
  }
  const nScores = 4 + (idx % 4);
  const scores = Array.from({ length: nScores }, () => rint(15, 100));
  const nItems = 2 + (idx % 4);
  const items = Array.from({ length: nItems }, (_, j) => ({
    sku: `SKU-${idx}-${j}`,
    qty: rint(1, 6),
    price: rint(15, 180),
  }));

  const obj = {
    id: 1000 + idx,
    score: rint(450, 920),
    plan: pick(PLANS),
    region: pick(REGIONS),
    user: {
      name: `User${idx + 1}`,
      age: rint(16, 78),
      tier: pick(TIERS),
    },
    account: {
      balance: rint(50, 6000),
    },
    flags: {
      blocked: (idx % 11) === 0,
    },
    tags,
    scores,
    items,
  };
  if (idx % 3 === 0) obj.coupon = `SAVE${10 + (idx % 20)}`;
  if (idx % 4 === 0) obj.referral = `REF${idx}`;
  if (idx % 5 === 0) obj.promo_code = `PROMO${idx % 7}`;
  return obj;
}

// --- Independent JSONLogic Evaluator Oracle (for 100% parity verification) ---
function isTruthy(v) {
  if (v === null || v === undefined || v === false || v === 0 || v === '') return false;
  if (Array.isArray(v)) return v.length > 0;
  if (typeof v === 'object') return Object.keys(v).length > 0;
  return Boolean(v);
}

function getPath(data, path) {
  if (path === '' || path === null || path === undefined) return { found: true, val: data };
  const parts = String(path).split('.');
  let cur = data;
  for (const p of parts) {
    if (cur === null || cur === undefined || typeof cur !== 'object') return { found: false, val: null };
    if (Array.isArray(cur)) {
      const idx = Number(p);
      if (!Number.isInteger(idx) || idx < 0 || idx >= cur.length) return { found: false, val: null };
      cur = cur[idx];
    } else {
      if (!Object.prototype.hasOwnProperty.call(cur, p)) return { found: false, val: null };
      cur = cur[p];
    }
  }
  return { found: true, val: cur };
}

function toNum(v) {
  if (typeof v === 'number') return v;
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (v === null) return 0;
  if (typeof v === 'string') return v === '' ? 0 : Number(v);
  return NaN;
}

function toStr(v) {
  if (v === null || v === undefined) return '';
  if (typeof v === 'string') return v;
  if (typeof v === 'boolean') return v ? 'true' : 'false';
  if (typeof v === 'number') return Object.is(v, -0) ? '0' : String(v);
  return JSON.stringify(v);
}

function evalLogic(rule, data) {
  if (rule === null || typeof rule !== 'object') return rule;
  if (Array.isArray(rule)) return rule.map((r) => evalLogic(r, data));
  const keys = Object.keys(rule);
  if (keys.length !== 1) return rule;
  const op = keys[0];
  let rawArgs = rule[op];
  const args = Array.isArray(rawArgs) ? rawArgs : [rawArgs];

  switch (op) {
    case 'var': {
      const p = evalLogic(args[0], data);
      const res = getPath(data, p);
      if (res.found) return res.val;
      return args.length > 1 ? evalLogic(args[1], data) : null;
    }
    case 'if': {
      let i = 0;
      while (i + 1 < args.length) {
        if (isTruthy(evalLogic(args[i], data))) return evalLogic(args[i + 1], data);
        i += 2;
      }
      return i < args.length ? evalLogic(args[i], data) : null;
    }
    case 'and': {
      let last = true;
      for (const a of args) {
        last = evalLogic(a, data);
        if (!isTruthy(last)) return last;
      }
      return last;
    }
    case 'or': {
      let last = false;
      for (const a of args) {
        last = evalLogic(a, data);
        if (isTruthy(last)) return last;
      }
      return last;
    }
    case '!': return !isTruthy(evalLogic(args[0], data));
    case '!!': return isTruthy(evalLogic(args[0], data));
    case '===': return evalLogic(args[0], data) === evalLogic(args[1], data);
    case '!==': return evalLogic(args[0], data) !== evalLogic(args[1], data);
    case '<': {
      const vs = args.map((a) => toNum(evalLogic(a, data)));
      for (let i = 0; i + 1 < vs.length; i++) if (!(vs[i] < vs[i + 1])) return false;
      return true;
    }
    case '<=': {
      const vs = args.map((a) => toNum(evalLogic(a, data)));
      for (let i = 0; i + 1 < vs.length; i++) if (!(vs[i] <= vs[i + 1])) return false;
      return true;
    }
    case '>': {
      const vs = args.map((a) => toNum(evalLogic(a, data)));
      for (let i = 0; i + 1 < vs.length; i++) if (!(vs[i] > vs[i + 1])) return false;
      return true;
    }
    case '>=': {
      const vs = args.map((a) => toNum(evalLogic(a, data)));
      for (let i = 0; i + 1 < vs.length; i++) if (!(vs[i] >= vs[i + 1])) return false;
      return true;
    }
    case '+': return args.reduce((acc, a) => acc + toNum(evalLogic(a, data)), 0);
    case '-': {
      if (args.length === 1) return -toNum(evalLogic(args[0], data));
      return toNum(evalLogic(args[0], data)) - toNum(evalLogic(args[1], data));
    }
    case '*': return args.reduce((acc, a) => acc * toNum(evalLogic(a, data)), 1);
    case '/': return toNum(evalLogic(args[0], data)) / toNum(evalLogic(args[1], data));
    case '%': return toNum(evalLogic(args[0], data)) % toNum(evalLogic(args[1], data));
    case 'min': return Math.min(...args.map((a) => toNum(evalLogic(a, data))));
    case 'max': return Math.max(...args.map((a) => toNum(evalLogic(a, data))));
    case 'map': {
      const arr = evalLogic(args[0], data);
      if (!Array.isArray(arr)) return [];
      return arr.map((el) => evalLogic(args[1], el));
    }
    case 'filter': {
      const arr = evalLogic(args[0], data);
      if (!Array.isArray(arr)) return [];
      return arr.filter((el) => isTruthy(evalLogic(args[1], el)));
    }
    case 'reduce': {
      const arr = evalLogic(args[0], data);
      let acc = args.length > 2 ? evalLogic(args[2], data) : null;
      if (!Array.isArray(arr)) return acc;
      for (const el of arr) {
        acc = evalLogic(args[1], { current: el, accumulator: acc });
      }
      return acc;
    }
    case 'all': {
      const arr = evalLogic(args[0], data);
      if (!Array.isArray(arr) || arr.length === 0) return false;
      return arr.every((el) => isTruthy(evalLogic(args[1], el)));
    }
    case 'some': {
      const arr = evalLogic(args[0], data);
      if (!Array.isArray(arr) || arr.length === 0) return false;
      return arr.some((el) => isTruthy(evalLogic(args[1], el)));
    }
    case 'none': {
      const arr = evalLogic(args[0], data);
      if (!Array.isArray(arr) || arr.length === 0) return true;
      return arr.every((el) => !isTruthy(evalLogic(args[1], el)));
    }
    case 'in': {
      const needle = evalLogic(args[0], data);
      const hay = evalLogic(args[1], data);
      if (typeof hay === 'string') return hay.includes(toStr(needle));
      if (Array.isArray(hay)) return hay.includes(needle);
      return false;
    }
    case 'cat': return args.map((a) => toStr(evalLogic(a, data))).join('');
    case 'substr': {
      const s = toStr(evalLogic(args[0], data));
      const chars = [...s];
      let start = Math.trunc(toNum(evalLogic(args[1], data)));
      if (start < 0) start = Math.max(0, chars.length + start);
      if (args.length < 3) return chars.slice(start).join('');
      let len = Math.trunc(toNum(evalLogic(args[2], data)));
      if (len < 0) {
        const end = Math.max(start, chars.length + len);
        return chars.slice(start, end).join('');
      }
      return chars.slice(start, start + len).join('');
    }
    case 'missing': {
      const list = [];
      for (const a of args) {
        const v = evalLogic(a, data);
        if (Array.isArray(v)) list.push(...v);
        else list.push(v);
      }
      const out = [];
      for (const k of list) {
        const r = getPath(data, k);
        if (!r.found || r.val === null || r.val === undefined) out.push(String(k));
      }
      return out;
    }
    case 'missing_some': {
      const minReq = toNum(evalLogic(args[0], data));
      const list = evalLogic(args[1], data);
      const miss = [];
      let found = 0;
      for (const k of list) {
        const r = getPath(data, k);
        if (!r.found || r.val === null || r.val === undefined) miss.push(String(k));
        else found++;
      }
      return found >= minReq ? [] : miss;
    }
    default:
      throw new Error(`unsupported op in oracle: ${op}`);
  }
}

const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const MASK = (1n << 64n) - 1n;
const mix = (h, v) => ((h ^ BigInt.asUintN(64, BigInt(v))) * FNV_PRIME) & MASK;
function foldBytes(h, buf) {
  for (let i = 0; i < buf.length; i++) {
    h = ((h ^ BigInt(buf[i])) * FNV_PRIME) & MASK;
  }
  return h;
}
const f64View = new DataView(new ArrayBuffer(8));
function f64ToBits(x) {
  f64View.setFloat64(0, x, true);
  return f64View.getBigUint64(0, true);
}

function foldVal(h, v) {
  if (v === null || v === undefined) return mix(h, 1);
  if (typeof v === 'boolean') return mix(mix(h, 2), v ? 1 : 0);
  if (typeof v === 'number') {
    if (v === 0) return mix(mix(h, 3), 0);
    if (Math.trunc(v) === v && v >= -9007199254740992 && v <= 9007199254740992) {
      return mix(mix(h, 3), BigInt.asUintN(64, BigInt(Math.trunc(v))));
    }
    return mix(mix(h, 4), f64ToBits(v));
  }
  if (typeof v === 'string') {
    const b = Buffer.from(v, 'utf8');
    return foldBytes(mix(mix(h, 5), b.length), b);
  }
  if (Array.isArray(v)) {
    h = mix(mix(h, 6), v.length);
    for (const el of v) h = foldVal(h, el);
    return h;
  }
  const ks = Object.keys(v).sort();
  h = mix(mix(h, 7), ks.length);
  for (const k of ks) {
    const kb = Buffer.from(k, 'utf8');
    h = foldBytes(mix(h, kb.length), kb);
    h = foldVal(h, v[k]);
  }
  return h;
}

const rng = mulberry32(0x821061c4);
const DATA_COUNT = 160;
const ruleStrs = RULES.map((r) => JSON.stringify(r));
const dataObjs = [];
const dataStrs = [];
for (let i = 0; i < DATA_COUNT; i++) {
  const obj = buildData(i, rng);
  dataObjs.push(obj);
  dataStrs.push(JSON.stringify(obj));
}

// Compute independent oracle checksum
let oracleHash = FNV_OFFSET;
let evalCount = 0;
for (let r = 0; r < RULES.length; r++) {
  for (let d = 0; d < dataObjs.length; d++) {
    const res = evalLogic(RULES[r], dataObjs[d]);
    oracleHash = foldVal(oracleHash, res);
    evalCount++;
  }
}
oracleHash = mix(oracleHash, evalCount);

// Serialize "JLOG" fixture:
// [magic "JLOG"][num_rules: u32 LE]([rlen: u32 LE][rule_json])*[num_data: u32 LE]([dlen: u32 LE][data_json])*
const parts = [];
parts.push(Buffer.from('JLOG', 'ascii'));
const nr = Buffer.alloc(4);
nr.writeUInt32LE(ruleStrs.length, 0);
parts.push(nr);
for (const rs of ruleStrs) {
  const rb = Buffer.from(rs, 'utf8');
  const rl = Buffer.alloc(4);
  rl.writeUInt32LE(rb.length, 0);
  parts.push(rl, rb);
}
const nd = Buffer.alloc(4);
nd.writeUInt32LE(dataStrs.length, 0);
parts.push(nd);
for (const ds of dataStrs) {
  const db = Buffer.from(ds, 'utf8');
  const dl = Buffer.alloc(4);
  dl.writeUInt32LE(db.length, 0);
  parts.push(dl, db);
}

const fixtureBuf = Buffer.concat(parts);
writeFileSync(OUT_PATH, fixtureBuf);

const sha = createHash('sha256').update(fixtureBuf).digest('hex');
console.log(
  `wrote ${OUT_PATH}: ${fixtureBuf.length} bytes (${RULES.length} rules x ${DATA_COUNT} contexts = ${evalCount} evals), sha256=${sha}`,
);
if (process.argv.includes('--oracle')) {
  console.log(
    `oracle_fnv1a=0x${oracleHash.toString(16).padStart(16, '0')} (${oracleHash.toString()})`,
  );
}

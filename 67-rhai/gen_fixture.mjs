#!/usr/bin/env node
// Deterministic fixture generator for 67-rhai benchmark (~20 KB).
// Generates 48 varied Rhai scripts separated by NUL (0x00) bytes, each evaluating to a deterministic i64.
// Zero Math.random(), zero wall-clock reads — 100% reproducible across runs.
// Compatible with both Blood `rhai` v0.1.0 and Rust `rhai` 1.28.0 (`std`, `no_time`).

import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(__dirname, 'fixture.bin');

function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const rng = mulberry32(0x67a4a100);
const randInt = (lo, hi) => lo + Math.floor(rng() * (hi - lo + 1));

// Family 1: Arithmetic, bitwise, shifts, compound assignments, and precedence
function makeArithScript(k) {
  const a = randInt(12, 95);
  const b = randInt(3, 19);
  const c = randInt(2, 7);
  const d = randInt(10, 40);
  const sign = k % 2 === 0 ? 1 : -1;

  const src = `// arith #${k}
let x = ${a};
let y = ${b};
let p = (x + y) * ${c} - (x / y) + (x % y);
let q = ((2 ** ${c}) + ((x & 63) | (y & 31))) ^ (x << 2);
x += ${d};
x -= ${b};
x *= 3;
x /= 2;
x %= 97;
let r = ((p + q + x) - (y >> 1)) * ${sign};
r`;

  // Exact JS oracle matching Rhai i64 truncation division & bitwise ops
  const p = (a + b) * c - Math.trunc(a / b) + (a % b);
  const q = ((2 ** c) + ((a & 63) | (b & 31))) ^ (a << 2);
  let x = a;
  x += d;
  x -= b;
  x *= 3;
  x = Math.trunc(x / 2);
  x = x % 97;
  const expected = BigInt(((p + q + x) - (b >> 1)) * sign);
  return { src, expected };
}

// Family 2: Loops (for, while, do-while, do-until, loop, break val, continue, stepped range)
function makeLoopScript(k) {
  const limit = 24 + k * 5;
  const start = 7 + k * 3;
  const step = 2 + (k % 3);

  const src = `// loops #${k}
let s1 = 0;
for i in 1..=${limit} {
    if i % 4 == 0 { continue; }
    s1 += i * i;
}
let s2 = 0;
for v in range(1, ${limit}, ${step}) {
    s2 += v * 3;
}
let n = ${start};
let steps = 0;
while n != 1 {
    if n % 2 == 0 {
        n /= 2;
    } else {
        n = n * 3 + 1;
    }
    steps += 1;
}
let d = 0;
let acc = 0;
do {
    d += 1;
    acc += d * 5;
} until d == ${6 + k};
let hit = loop {
    d += 1;
    if d * d > ${100 + k * 25} {
        break d * 10;
    }
};
s1 + s2 + steps * 17 + acc + hit`;

  let s1 = 0;
  for (let i = 1; i <= limit; i++) {
    if (i % 4 === 0) continue;
    s1 += i * i;
  }
  let s2 = 0;
  for (let v = 1; v < limit; v += step) s2 += v * 3;
  let n = start;
  let steps = 0;
  while (n !== 1) {
    n = n % 2 === 0 ? Math.trunc(n / 2) : n * 3 + 1;
    steps++;
  }
  let d = 0;
  let acc = 0;
  do {
    d++;
    acc += d * 5;
  } while (d !== 6 + k);
  let hit = 0;
  while (true) {
    d++;
    if (d * d > 100 + k * 25) {
      hit = d * 10;
      break;
    }
  }
  return { src, expected: BigInt(s1 + s2 + steps * 17 + acc + hit) };
}

// Family 3: Recursive functions (Fibonacci, Factorial, GCD), arity overloading & `this` mutation
function makeRecursionScript(k) {
  const fibN = 10 + (k % 5); // 10..14 -> fast in VM and native
  const factN = 7 + (k % 5); // 7..11
  const ga = 84 + k * 18;
  const gb = 36 + k * 12;

  const src = `// recursion & overloading #${k}
fn fib(n) {
    if n <= 1 { return n; }
    fib(n - 1) + fib(n - 2)
}
fn fact(n) {
    if n <= 1 { return 1; }
    n * fact(n - 1)
}
fn gcd(a, b) {
    if b == 0 { return a; }
    gcd(b, a % b)
}
fn score(a) { a * 7 }
fn score(a, b) { a * 3 + b * 5 }
fn score(a, b, c) { a + b * 2 + c * 4 }
fn bump(delta) { this += delta; }

let base = fib(${fibN}) + fact(${factN}) + gcd(${ga}, ${gb});
let ov = score(${k + 2}) + score(${k + 3}, ${k + 4}) + score(${k + 1}, ${k + 2}, ${k + 5});
let box_val = base + ov;
box_val.bump(${11 + k * 3});
box_val`;

  const fib = (n) => (n <= 1 ? n : fib(n - 1) + fib(n - 2));
  const fact = (n) => (n <= 1 ? 1 : n * fact(n - 1));
  const gcd = (a, b) => (b === 0 ? a : gcd(b, a % b));
  const base = fib(fibN) + fact(factN) + gcd(ga, gb);
  const ov = (k + 2) * 7 + ((k + 3) * 3 + (k + 4) * 5) + ((k + 1) + (k + 2) * 2 + (k + 5) * 4);
  return { src, expected: BigInt(base + ov + 11 + k * 3) };
}

// Family 4: Arrays with map, filter, reduce, reduce_rev, sort, dedup, reverse, push/pop/shift
function makeArrayHofScript(k) {
  const nums = [];
  for (let i = 0; i < 12; i++) nums.push(randInt(1, 30));
  const thresh = 15 + (k % 8) * 3;
  const mul = 2 + (k % 3);

  const src = `// arrays & HOFs #${k}
let arr = [${nums.join(', ')}];
let mapped = arr.map(|x| x * ${mul} + ${k + 1});
let filtered = mapped.filter(|x| x > ${thresh});
let sum1 = filtered.reduce(|acc, v| acc + v, 0);
let weighted = arr.reduce(|acc, v, i| acc + v * (i + 1), 0);
let rev_acc = [1, 2, 3, 4].reduce_rev(|acc, v| acc * 10 + v, 0);
let flags = (if arr.some(|x| x > 20) { 100 } else { 0 }) + (if arr.all(|x| x > 0) { 25 } else { 0 });

let work = [${nums.slice(0, 8).join(', ')}, ${nums[0]}, ${nums[0]}];
work.push(${50 + k});
let popped = work.pop();
let first_el = work.shift();
work.sort(|a, b| a - b);
work.dedup();
work.reverse();
let head_sum = work[0] * 7 + work[-1] * 3 + work.len() * 11;
sum1 + weighted + rev_acc + flags + popped + first_el + head_sum`;

  const mapped = nums.map((x) => x * mul + (k + 1));
  const filtered = mapped.filter((x) => x > thresh);
  const sum1 = filtered.reduce((acc, v) => acc + v, 0);
  const weighted = nums.reduce((acc, v, i) => acc + v * (i + 1), 0);
  const rev_acc = [1, 2, 3, 4].reduceRight((acc, v) => acc * 10 + v, 0);
  const flags = (nums.some((x) => x > 20) ? 100 : 0) + (nums.every((x) => x > 0) ? 25 : 0);

  const work = [...nums.slice(0, 8), nums[0], nums[0]];
  work.push(50 + k);
  const popped = work.pop();
  const first_el = work.shift();
  work.sort((a, b) => a - b);
  const deduped = [];
  for (const v of work) {
    if (deduped.length === 0 || deduped[deduped.length - 1] !== v) deduped.push(v);
  }
  deduped.reverse();
  const head_sum = deduped[0] * 7 + deduped[deduped.length - 1] * 3 + deduped.length * 11;
  return { src, expected: BigInt(sum1 + weighted + rev_acc + flags + popped + first_el + head_sum) };
}

// Family 5: Maps / Objects, optional chaining, mixin/fill_with/remove, OOP `this` method, large map >= 20 keys
function makeMapScript(k) {
  const baseVal = 100 + k * 13;
  const inc1 = 7 + k;
  const inc2 = 11 + k * 2;
  const bigN = 20 + (k % 5);

  const src = `// maps & OOP #${k}
let cfg = #{ host_port: ${8000 + k * 10}, retries: ${3 + (k % 4)}, timeout: 500 };
cfg.mixin(#{ timeout: ${600 + k * 20}, workers: ${4 + k} });
cfg.fill_with(#{ retries: 99, pool: ${16 + k} });
let removed = cfg.remove("host_port");
let has_host = if cfg.contains("host_port") { 1 } else { 0 };
let has_pool = if cfg.contains("pool") { 10 } else { 0 };

let nested = #{ svc: #{ quota: #{ limit: ${baseVal} } } };
let q1 = nested?.svc?.quota?.limit ?? 0;
let q2 = nested?.missing?.quota?.limit ?? ${19 + k};

let counter = #{
    val: ${baseVal},
    add: |n| {
        this.val += n;
        this.val
    }
};
let c1 = counter.add(${inc1});
let c2 = counter.add(${inc2});

let big = #{};
for i in 0..${bigN} {
    big[\`k_\${i}\`] = (i + 1) * ${k + 2};
}
let big_sum = 0;
for i in 0..${bigN} {
    big_sum += big[\`k_\${i}\`];
}

removed + cfg.retries * 5 + cfg.timeout + cfg.workers * 3 + cfg.pool + cfg.len() * 13 + has_host + has_pool + q1 + q2 + c1 + c2 + counter.val + big.len() * 7 + big_sum`;

  const removed = 8000 + k * 10;
  const retries = 3 + (k % 4);
  const timeout = 600 + k * 20;
  const workers = 4 + k;
  const pool = 16 + k;
  const cfgLen = 4; // retries, timeout, workers, pool
  const hasHost = 0;
  const hasPool = 10;
  const q1 = baseVal;
  const q2 = 19 + k;
  const c1 = baseVal + inc1;
  const c2 = c1 + inc2;
  let bigSum = 0;
  for (let i = 0; i < bigN; i++) bigSum += (i + 1) * (k + 2);
  const expected = BigInt(
    removed + retries * 5 + timeout + workers * 3 + pool + cfgLen * 13 +
    hasHost + hasPool + q1 + q2 + c1 + c2 + c2 + bigN * 7 + bigSum
  );
  return { src, expected };
}

// Family 6: Strings, slicing, case/trim/replace, split/join, interpolation, parse_int
function makeStringScript(k) {
  const numHex = (0x2a + k * 17).toString(16);
  const numBin = (13 + k * 5).toString(2);
  const tag = ['alpha', 'beta', 'gamma', 'delta', 'omega', 'sigma'][k % 6];

  const src = `// strings #${k}
let raw = "   blood-rhai-${tag}-${k}   ";
raw.trim();
raw.replace("-", "_");
let up = raw.to_upper();
let lo = up.to_lower();
let parts = lo.split("_");
let joined = parts.reduce(|acc, v| if acc == "" { v } else { acc + "::" + v }, "");
let slice = lo.sub_string(6..10);
let idx = joined.index_of("${tag}");
let ok = (if up.starts_with("BLOOD") { 10 } else { 0 })
       + (if lo.ends_with("${k}") { 20 } else { 0 })
       + (if joined.contains("rhai::${tag}") { 30 } else { 0 })
       + (if slice == "rhai" { 40 } else { 0 });
let label = "${tag}";
let msg = \`tag=\${label}:n=\${parts.len()}\`;
let parsed = parse_int("${100 + k * 11}") + parse_int("${numHex}", 16) + parse_int("${numBin}", 2);
raw.len() * 3 + joined.len() * 5 + parts.len() * 7 + idx * 11 + ok + msg.len() * 13 + parsed`;

  const raw = `blood_rhai_${tag}_${k}`;
  const up = raw.toUpperCase();
  const lo = up.toLowerCase();
  const parts = lo.split('_');
  const joined = parts.join('::');
  const slice = lo.slice(6, 10);
  const idx = joined.indexOf(tag);
  const ok =
    (up.startsWith('BLOOD') ? 10 : 0) +
    (lo.endsWith(String(k)) ? 20 : 0) +
    (joined.includes(`rhai::${tag}`) ? 30 : 0) +
    (slice === 'rhai' ? 40 : 0);
  const msg = `tag=${tag}:n=${parts.length}`;
  const parsed = (100 + k * 11) + parseInt(numHex, 16) + parseInt(numBin, 2);
  const expected = BigInt(
    raw.length * 3 + joined.length * 5 + parts.length * 7 + idx * 11 + ok + msg.length * 13 + parsed
  );
  return { src, expected };
}

// Family 7: `switch` with multi-patterns, exclusive & inclusive ranges, guards, and compound expressions
function makeSwitchScript(k) {
  const offset = k * 3;
  const src = `// switch #${k}
let total = 0;
for i in 0..32 {
    let v = i + ${offset};
    let score = switch v {
        0 | 1 | 2 => 5,
        21 | 25 | 29 => 100 + v,
        3..10 if v % 2 == 0 => v * 4,
        3..10 => v * 2 + 1,
        10..=20 if v % 3 == 0 => { let t = v * 3; t + 7 },
        10..=20 => v + 10,
        22..35 => v * 2 - 5,
        _ => v - 10,
    };
    total += score;
}
let tag_score = switch [${k}, ${k + 1}] {
    [0, 1] => 111,
    [1, 2] => 222,
    [2, 3] => 333,
    _ => ${444 + k},
};
total + tag_score`;

  let total = 0;
  for (let i = 0; i < 32; i++) {
    const v = i + offset;
    let score;
    if (v === 0 || v === 1 || v === 2) score = 5;
    else if (v >= 3 && v < 10 && v % 2 === 0) score = v * 4;
    else if (v >= 3 && v < 10) score = v * 2 + 1;
    else if (v >= 10 && v <= 20 && v % 3 === 0) score = v * 3 + 7;
    else if (v >= 10 && v <= 20) score = v + 10;
    else if (v === 21 || v === 25 || v === 29) score = 100 + v;
    else if (v >= 22 && v < 35) score = v * 2 - 5;
    else score = v - 10;
    total += score;
  }
  const tagScore = k === 0 ? 111 : k === 1 ? 222 : k === 2 ? 333 : 444 + k;
  return { src, expected: BigInt(total + tagScore) };
}

// Family 8: Closures, currying, mutable shared captures, `this` binding, try/catch/throw
function makeClosureScript(k) {
  const init = 20 + k * 7;
  const cArg = 5 + k;
  const xVal = 8 + k;

  const src = `// closures & try/catch #${k}
let add3 = |a, b, c| a * 2 + b * 3 + c;
let cur1 = add3.curry(${cArg});
let cur2 = cur1.curry(${cArg + 2});
let r1 = cur2.call(${cArg + 4});

let acc = ${init};
let bump = |n| { acc += n * 2; };
for i in 1..=6 {
    bump.call(i);
}
let shared_bonus = if acc.is_shared() { 50 } else { 0 };

let x = ${xVal};
let nested = (|y, z| {
    let w = 12;
    return (|| x + y + z + w).call();
}).curry(15).call(${k + 3});

let box_obj = #{ factor: ${3 + (k % 5)}, bias: ${10 + k} };
let calc = |m| this.factor * m + this.bias;
let bound = box_obj.call(calc, ${7 + k});

let caught = 0;
try {
    if ${k} >= 0 {
        throw #{ code: ${400 + k * 10}, delta: ${9 + k} };
    }
} catch (e) {
    caught = e.code + e.delta;
}

let div_err = 0;
try {
    let z = 100 / 0;
    div_err = z;
} catch {
    div_err = ${77 + k};
}

r1 + acc + shared_bonus + nested + bound + caught + div_err`;

  const r1 = cArg * 2 + (cArg + 2) * 3 + (cArg + 4);
  let acc = init;
  for (let i = 1; i <= 6; i++) acc += i * 2;
  const sharedBonus = 50;
  const nested = xVal + 15 + (k + 3) + 12;
  const bound = (3 + (k % 5)) * (7 + k) + (10 + k);
  const caught = (400 + k * 10) + (9 + k);
  const divErr = 77 + k;
  return { src, expected: BigInt(r1 + acc + sharedBonus + nested + bound + caught + divErr) };
}

const FAMILIES = [
  makeArithScript,
  makeLoopScript,
  makeRecursionScript,
  makeArrayHofScript,
  makeMapScript,
  makeStringScript,
  makeSwitchScript,
  makeClosureScript,
];

const scripts = [];
for (let round = 0; round < 6; round++) {
  for (const fn of FAMILIES) {
    scripts.push(fn(round));
  }
}

const fixtureBuf = Buffer.from(scripts.map((s) => s.src).join('\0'), 'utf8');
writeFileSync(OUT_PATH, fixtureBuf);

// --- Independent JS Oracle computing exact FNV-1a checksum ---
const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const MASK = (1n << 64n) - 1n;

function mix(h, v) {
  return ((h ^ BigInt.asUintN(64, BigInt(v))) * FNV_PRIME) & MASK;
}

let h = FNV_OFFSET;
for (const s of scripts) {
  h = mix(h, s.expected);
}
h = mix(h, scripts.length);

const sha = createHash('sha256').update(fixtureBuf).digest('hex');
console.log(`67-rhai fixture.bin: ${fixtureBuf.length} bytes, ${scripts.length} scripts`);
console.log(`SHA-256: ${sha}`);
console.log(`Oracle FNV-1a: 0x${h.toString(16).padStart(16, '0')} (${h.toString()})`);

#!/usr/bin/env node
// Deterministic fixture generator + independent oracle for 71-starlark.
// Zero Math.random(), zero wall-clock reads. Emits NUL-delimited Standard Starlark
// modules (~24 KB) where every module defines `RESULT` as an exact deterministic i64.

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

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0);
  };
}

// Family 1: Bazel-style build target graph + transitive dep closure + sorted flags
function makeBuildRuleModule(round, rng) {
  const n = 7 + (round % 4); // 7..10 targets
  const targets = [];
  for (let i = 0; i < n; i++) {
    const deps = [];
    for (let j = 0; j < i; j++) {
      if ((rng() % 3) === 0 || j === i - 1) deps.push(`lib_${j}`);
    }
    const cost = 10 + (rng() % 90);
    const opt = (rng() % 2) === 0 ? '-O2' : '-O3';
    const warn = (rng() % 2) === 0 ? '-Wall' : '-Wextra';
    const defFlag = `-DMOD_${i}=${(rng() % 17) + 1}`;
    targets.push({ name: `lib_${i}`, deps, cost, flags: [opt, warn, defFlag] });
  }
  const rootName = `lib_${n - 1}`;

  // Independent JS oracle
  const byName = new Map(targets.map((t) => [t.name, t]));
  const visited = [];
  const seen = new Set();
  const stack = [rootName];
  while (stack.length > 0) {
    const cur = stack.pop();
    if (seen.has(cur)) continue;
    seen.add(cur);
    visited.push(cur);
    const deps = byName.get(cur).deps;
    for (let i = deps.length - 1; i >= 0; i--) {
      if (!seen.has(deps[i])) stack.push(deps[i]);
    }
  }
  const allFlags = [];
  let totalCost = 0;
  for (const name of visited) {
    const t = byName.get(name);
    totalCost += t.cost * (t.deps.length + 1);
    for (const f of t.flags) {
      if (!allFlags.includes(f)) allFlags.push(f);
    }
  }
  allFlags.sort();
  let flagWeight = 0;
  for (let idx = 0; idx < allFlags.length; idx++) {
    const s = allFlags[idx];
    flagWeight += (idx + 1) * (s.length * 7 + s.charCodeAt(0) + s.charCodeAt(s.length - 1));
  }
  const expected = BigInt(totalCost) * 1000n + BigInt(visited.length * 37) + BigInt(flagWeight);

  const specLines = targets
    .map(
      (t) =>
        `    cc_library("${t.name}", [${t.deps.map((d) => `"${d}"`).join(', ')}], ${t.cost}, [${t.flags.map((f) => `"${f}"`).join(', ')}]),`,
    )
    .join('\n');

  const src = `# Family 1 round ${round}: Bazel-style build graph & transitive flag closure
def cc_library(name, deps, cost, copts):
    return {"name": name, "deps": list(deps), "cost": cost, "copts": list(copts)}

def resolve_closure(rules, root):
    by_name = {r["name"]: r for r in rules}
    visited = []
    seen = {}
    stack = [root]
    for _ in range(len(rules) * 8 + 8):
        if len(stack) == 0:
            break
        cur = stack.pop()
        if cur in seen:
            continue
        seen[cur] = True
        visited.append(cur)
        deps = by_name[cur]["deps"]
        for d in reversed(deps):
            if d not in seen:
                stack.append(d)
    all_flags = []
    flag_seen = {}
    total_cost = 0
    for name in visited:
        t = by_name[name]
        total_cost += t["cost"] * (len(t["deps"]) + 1)
        for f in t["copts"]:
            if f not in flag_seen:
                flag_seen[f] = True
                all_flags.append(f)
    ordered = sorted(all_flags)
    fw = 0
    for idx, fl in enumerate(ordered):
        fw += (idx + 1) * (len(fl) * 7 + ord(fl[0]) + ord(fl[-1]))
    return total_cost * 1000 + len(visited) * 37 + fw

RULES = [
${specLines}
]
RESULT = resolve_closure(RULES, "${rootName}")
`;
  return { src, expected };
}

// Family 2: Nested list & dict comprehensions, zip, enumerate, tuple unpacking
function makeCompModule(round, rng) {
  const n = 10 + (round % 5);
  const k = 4 + (round % 3);
  const xs = Array.from({ length: n }, () => (rng() % 29) + 1);
  const ys = Array.from({ length: n }, () => (rng() % 23) + 1);
  const bias = (rng() % 13) + 3;

  // Oracle
  const pairs = [];
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < k; j++) {
      const v = xs[i] * (j + 2) + ys[(i + j) % n];
      if (v % 3 !== 0) pairs.push([i, j, v]);
    }
  }
  const bucket = new Map();
  for (const [i, j, v] of pairs) {
    const key = (i + j) % 7;
    bucket.set(key, (bucket.get(key) || 0) + v);
  }
  let acc = 0n;
  for (const [idx, [a, b]] of xs.map((x, idx) => [idx, [x, ys[idx]]])) {
    acc += BigInt((idx + 1) * (a * 3 + b * 2));
  }
  const filtered = [];
  for (const [bk, bv] of bucket.entries()) {
    if (bv > bias * 5) filtered.push(bk * 17 + bv);
  }
  let fsum = 0n;
  for (const v of filtered) fsum += BigInt(v);
  const expected = acc + fsum * 5n - BigInt(pairs.length * bias);

  const src = `# Family 2 round ${round}: comprehensions, zip, enumerate, unpacking
def run_pipeline(xs, ys, k, bias):
    n = len(xs)
    pairs = [(i, j, xs[i] * (j + 2) + ys[(i + j) % n]) for i in range(n) for j in range(k) if (xs[i] * (j + 2) + ys[(i + j) % n]) % 3 != 0]
    buckets = {}
    for i, j, v in pairs:
        key = (i + j) % 7
        buckets[key] = buckets.get(key, 0) + v
    acc = 0
    for idx, pair in enumerate(zip(xs, ys)):
        a, b = pair
        acc += (idx + 1) * (a * 3 + b * 2)
    filtered = [bk * 17 + bv for bk, bv in buckets.items() if bv > bias * 5]
    fsum = 0
    for v in filtered:
        fsum += v
    return acc + fsum * 5 - len(pairs) * bias

RESULT = run_pipeline([${xs.join(', ')}], [${ys.join(', ')}], ${k}, ${bias})
`;
  return { src, expected };
}

// Family 3: Sorting with lambda keys, reverse, negative-step slicing, list mutations
function makeSortSliceModule(round, rng) {
  const n = 16 + (round % 6);
  const items = [];
  for (let i = 0; i < n; i++) {
    items.push([`item_${String(i).padStart(2, '0')}`, (rng() % 40) - 10, (rng() % 9) + 1]);
  }

  // Oracle
  const byKey = [...items].sort((a, b) => {
    const ka0 = a[1] * a[2];
    const kb0 = b[1] * b[2];
    if (ka0 !== kb0) return ka0 - kb0;
    return a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0;
  });
  const revNums = byKey.map((x) => x[1] + x[2] * 3).reverse();
  // slice [1:-1:2]
  const stepped = [];
  for (let i = 1; i < revNums.length - 1; i += 2) stepped.push(revNums[i]);
  // negative step [::-2]
  const negStep = [];
  for (let i = revNums.length - 1; i >= 0; i -= 2) negStep.push(revNums[i]);
  const work = [...stepped, ...negStep];
  work.sort((a, b) => b - a);
  const top = work[0];
  const popped = work.pop();
  let total = 0n;
  for (let i = 0; i < work.length; i++) {
    total += BigInt((i + 1) * work[i]);
  }
  const expected = total + BigInt(top * 13 - popped * 7 + minInt(revNums) + maxInt(revNums));

  const itemsLit = items.map(([nm, sc, wt]) => `("${nm}", ${sc}, ${wt})`).join(', ');
  const src = `# Family 3 round ${round}: sorted(key=lambda), reverse, negative slices
def score_records(records):
    ordered = sorted(records, key = lambda r: (r[1] * r[2], r[0]))
    vals = [r[1] + r[2] * 3 for r in ordered]
    rev = vals[::-1]
    stepped = rev[1:-1:2]
    neg_step = rev[::-2]
    work = list(stepped)
    work.extend(neg_step)
    work = sorted(work, reverse = True)
    top = work[0]
    popped = work.pop()
    total = 0
    for idx, v in enumerate(work):
        total += (idx + 1) * v
    return total + top * 13 - popped * 7 + min(rev) + max(rev)

RESULT = score_records([${itemsLit}])
`;
  return { src, expected };
}

function minInt(arr) {
  let m = arr[0];
  for (const x of arr) if (x < m) m = x;
  return m;
}
function maxInt(arr) {
  let m = arr[0];
  for (const x of arr) if (x > m) m = x;
  return m;
}

// Family 4: String parsing, split/join/strip/replace/upper/lower/find/count/format
function makeStringModule(round, rng) {
  const tags = ['alpha', 'beta', 'gamma', 'delta', 'omega', 'sigma', 'kappa', 'theta'];
  const envs = ['prod', 'stage', 'dev', 'canary'];
  const lines = [];
  const count = 8 + (round % 4);
  for (let i = 0; i < count; i++) {
    const t = tags[rng() % tags.length];
    const e = envs[rng() % envs.length];
    const port = 8000 + (rng() % 900);
    const replicas = 1 + (rng() % 9);
    lines.push(`  svc-${t}-${i} : ${e} : ${port} : ${replicas}  `);
  }

  // Oracle
  let score = 0n;
  const kept = [];
  for (const raw of lines) {
    const clean = raw.trim().toLowerCase().replaceAll(' ', '');
    const parts = clean.split(':');
    const name = parts[0];
    const env = parts[1];
    const port = parseInt(parts[2], 10);
    const rep = parseInt(parts[3], 10);
    const bonus = env === 'prod' ? 50 : env === 'canary' ? 30 : 10;
    const hasAlpha = name.indexOf('alpha') >= 0 ? 1 : 0;
    const dashes = name.split('-').length - 1;
    const starts = name.startsWith('svc-') ? 1 : 0;
    const ends = env.endsWith('d') ? 1 : 0;
    const formatted = `${name.toUpperCase()}=${port + rep}`;
    kept.push(formatted);
    score += BigInt(port * rep + bonus + hasAlpha * 19 + dashes * 11 + starts * 5 + ends * 7 + formatted.length * 3);
  }
  const joined = kept.join('|');
  let charSum = 0n;
  for (let i = 0; i < joined.length; i++) {
    charSum += BigInt(joined.charCodeAt(i) * ((i % 7) + 1));
  }
  const expected = score + charSum;

  const linesLit = lines.map((l) => `"${l}"`).join(',\n    ');
  const src = `# Family 4 round ${round}: string tokenization, methods, formatting
def parse_services(raw_lines):
    score = 0
    kept = []
    for raw in raw_lines:
        clean = raw.strip().lower().replace(" ", "")
        parts = clean.split(":")
        name = parts[0]
        env = parts[1]
        port = int(parts[2])
        rep = int(parts[3])
        bonus = 50 if env == "prod" else (30 if env == "canary" else 10)
        has_alpha = 1 if name.find("alpha") >= 0 else 0
        dashes = name.count("-")
        starts = 1 if name.startswith("svc-") else 0
        ends = 1 if env.endswith("d") else 0
        formatted = "{}={}".format(name.upper(), port + rep)
        kept.append(formatted)
        score += port * rep + bonus + has_alpha * 19 + dashes * 11 + starts * 5 + ends * 7 + len(formatted) * 3
    joined = "|".join(kept)
    char_sum = 0
    for i in range(len(joined)):
        char_sum += ord(joined[i]) * ((i % 7) + 1)
    return score + char_sum

RAW = [
    ${linesLit},
]
RESULT = parse_services(RAW)
`;
  return { src, expected };
}

// Family 5: Recursion, memoized DP, closures, *args, **kwargs, defaults
function makeAlgoModule(round, rng) {
  const fibN = 14 + (round % 5); // 14..18 (memoized -> tiny steps)
  const gcdA = 1000 + (rng() % 9000);
  const gcdB = 100 + (rng() % 899);
  const cap = 10 + (round % 5);
  const weights = [2, 3, 4, 5, 6];
  const values = Array.from({ length: 5 }, () => 5 + (rng() % 25));
  const extra1 = 3 + (rng() % 11);
  const extra2 = 7 + (rng() % 13);

  // Oracle
  const memo = new Map([[0, 0n], [1, 1n]]);
  function fib(n) {
    if (memo.has(n)) return memo.get(n);
    const v = fib(n - 1) + fib(n - 2);
    memo.set(n, v);
    return v;
  }
  function gcd(a, b) {
    if (b === 0) return a;
    return gcd(b, a % b);
  }
  // 0/1 knapsack DP
  const dp = new Array(cap + 1).fill(0);
  for (let i = 0; i < weights.length; i++) {
    for (let w = cap; w >= weights[i]; w--) {
      const cand = dp[w - weights[i]] + values[i];
      if (cand > dp[w]) dp[w] = cand;
    }
  }
  const fval = fib(fibN);
  const gval = BigInt(gcd(gcdA, gcdB));
  const kval = BigInt(dp[cap]);
  // closure + *args + **kwargs
  const baseScale = 3n + BigInt(round);
  const mixVal = (BigInt(extra1) + BigInt(extra2) + 17n) * baseScale + BigInt(extra1 * 2 + extra2 * 3);
  const expected = fval * 11n + gval * 29n + kval * 17n + mixVal;

  const src = `# Family 5 round ${round}: memoized recursion, DP, closures, *args/**kwargs
def fib_memo(n, cache):
    if n in cache:
        return cache[n]
    res = fib_memo(n - 1, cache) + fib_memo(n - 2, cache)
    cache[n] = res
    return res

def gcd(a, b):
    if b == 0:
        return a
    return gcd(b, a % b)

def knapsack(cap, weights, values):
    dp = [0 for _ in range(cap + 1)]
    for i in range(len(weights)):
        wi = weights[i]
        vi = values[i]
        for w in range(cap, wi - 1, -1):
            cand = dp[w - wi] + vi
            if cand > dp[w]:
                dp[w] = cand
    return dp[cap]

def make_scorer(scale):
    def score(bias = 17, *args, **kwargs):
        s = bias
        for x in args:
            s += x
        kw = kwargs.get("a", 0) * 2 + kwargs.get("b", 0) * 3
        return s * scale + kw
    return score

def main():
    cache = {0: 0, 1: 1}
    f = fib_memo(${fibN}, cache)
    g = gcd(${gcdA}, ${gcdB})
    k = knapsack(${cap}, [${weights.join(', ')}], [${values.join(', ')}])
    sc = make_scorer(${3 + round})
    m = sc(17, ${extra1}, ${extra2}, a = ${extra1}, b = ${extra2})
    return f * 11 + g * 29 + k * 17 + m

RESULT = main()
`;
  return { src, expected };
}

// Family 6: Build matrix expansion, dict methods, bitwise & floored arithmetic, all/any
function makeMatrixModule(round, rng) {
  const osList = ['linux', 'darwin', 'windows'];
  const archList = ['x86_64', 'aarch64', 'wasm32'];
  const modes = ['debug', 'release', 'size'];
  const salt = (rng() % 50) + 11;

  // Oracle
  const baseScores = { linux: 19, darwin: 23, windows: 17, x86_64: 31, aarch64: 29, wasm32: 41, debug: 7, release: 13, size: 11 };
  const overrides = { wasm32: 47 + round, release: 19 + (round % 5) };
  const merged = { ...baseScores, ...overrides };
  let total = 0n;
  const active = [];
  for (const os of osList) {
    for (const arch of archList) {
      if (os === 'windows' && arch === 'wasm32') continue;
      for (const mode of modes) {
        const s = merged[os] * 100 + merged[arch] * 10 + merged[mode];
        const bits = ((s ^ (salt * 7)) & 0x3ff) + ((s >> 2) | (salt & 15));
        const q = Math.floor(bits / 5);
        const r = bits % 5;
        const entry = q * 11 + r * 3 + ((s << 1) & 0x1ff);
        active.push(entry);
        total += BigInt(entry);
      }
    }
  }
  const allPos = active.every((x) => x > 0) ? 100 : 0;
  const anyBig = active.some((x) => x > 1200) ? 50 : 0;
  const poppedVal = merged.debug;
  const expected = total + BigInt(allPos + anyBig + poppedVal * active.length);

  const src = `# Family 6 round ${round}: matrix expansion, dict.update/pop, bitwise, all/any
def evaluate_matrix(salt, round_id):
    os_list = ["linux", "darwin", "windows"]
    arch_list = ["x86_64", "aarch64", "wasm32"]
    modes = ["debug", "release", "size"]
    scores = {
        "linux": 19,
        "darwin": 23,
        "windows": 17,
        "x86_64": 31,
        "aarch64": 29,
        "wasm32": 41,
        "debug": 7,
        "release": 13,
        "size": 11,
    }
    scores.update({"wasm32": 47 + round_id, "release": 19 + (round_id % 5)})
    total = 0
    active = []
    for os_name in os_list:
        for arch in arch_list:
            if os_name == "windows" and arch == "wasm32":
                continue
            for mode in modes:
                s = scores[os_name] * 100 + scores[arch] * 10 + scores[mode]
                bits = ((s ^ (salt * 7)) & 1023) + ((s >> 2) | (salt & 15))
                q = bits // 5
                r = bits % 5
                entry = q * 11 + r * 3 + ((s << 1) & 511)
                active.append(entry)
                total += entry
    all_pos = 100 if all([x > 0 for x in active]) else 0
    any_big = 50 if any([x > 1200 for x in active]) else 0
    popped = scores.pop("debug")
    return total + all_pos + any_big + popped * len(active)

RESULT = evaluate_matrix(${salt}, ${round})
`;
  return { src, expected };
}

const rng = mulberry32(0x7157a12b);
const factories = [
  makeBuildRuleModule,
  makeCompModule,
  makeSortSliceModule,
  makeStringModule,
  makeAlgoModule,
  makeMatrixModule,
];

const modules = [];
let oracleHash = FNV_OFFSET;
for (let round = 0; round < 4; round++) {
  for (const fn of factories) {
    const { src, expected } = fn(round, rng);
    modules.push(src);
    oracleHash = mix(oracleHash, expected);
  }
}
oracleHash = mix(oracleHash, BigInt(modules.length));

const payload = Buffer.from(modules.join('\0'), 'utf8');
const outPath = join(__dirname, 'fixture.bin');
writeFileSync(outPath, payload);

const sha = createHash('sha256').update(payload).digest('hex');
console.log(
  JSON.stringify(
    {
      slug: '71-starlark',
      modules: modules.length,
      bytes: payload.length,
      sha256: sha,
      oracle_fnv1a_hex: '0x' + oracleHash.toString(16).padStart(16, '0'),
      oracle_fnv1a_dec: oracleHash.toString(10),
    },
    null,
    2,
  ),
);

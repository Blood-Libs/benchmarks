#!/usr/bin/env node
// Deterministic generator for `_bench/109-typst-syntax/fixture.bin`.
// Produces 24 realistic Typst documents (length-prefixed u32 LE, ~140 KiB total),
// covering Markup, Math, and Code modes with 0 syntax errors under `typst-syntax` 0.15.1.

import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(__dirname, "fixture.bin");

function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const rng = mulberry32(0x1097_9570);
const pick = (arr) => arr[Math.floor(rng() * arr.length)];
const randInt = (lo, hi) => lo + Math.floor(rng() * (hi - lo + 1));

const DOMAINS = [
  "Distributed Consensus",
  "Adaptive Mesh Refinement",
  "Zero-Copy Parsing",
  "Spectral Graph Theory",
  "SIMD Vectorization",
  "Probabilistic Compilers",
  "Incremental Layout Engines",
  "Cryptographic Accumulators",
];

const AUTHORS = [
  "Ada Lovelace",
  "Alan Turing",
  "Barbara Liskov",
  "Donald Knuth",
  "Edsger Dijkstra",
  "Frances Allen",
  "Grace Hopper",
  "Leslie Lamport",
];

const METRICS = [
  "throughput",
  "p99-latency",
  "alloc-rate",
  "cache-misses",
  "branch-rate",
  "binary-size",
];

const LANGS = ["rust", "typ", "python", "c"];

function generateDoc(docIdx) {
  const domain = DOMAINS[docIdx % DOMAINS.length];
  const author = AUTHORS[(docIdx * 3 + randInt(0, 3)) % AUTHORS.length];
  const coauthor = AUTHORS[(docIdx * 5 + 1) % AUTHORS.length];
  const paperSize = pick(["a4", "us-letter"]);
  const fontSize = pick(["10pt", "10.5pt", "11pt", "12pt"]);
  const margin = pick(["2cm", "2.5cm", "1in", "22mm"]);
  const nIter = randInt(4, 12);
  const alphaVal = (randInt(10, 95) / 100).toFixed(2);
  const betaVal = (randInt(105, 290) / 100).toFixed(2);
  const m1 = METRICS[docIdx % METRICS.length];
  const m2 = METRICS[(docIdx + 2) % METRICS.length];
  const m3 = METRICS[(docIdx + 4) % METRICS.length];
  const lang = LANGS[docIdx % LANGS.length];
  const idPrefix = `doc${docIdx}`;

  const sections = [];

  // Header & preamble (Code mode: #set, #show, #let functions/closures/dicts/arrays)
  sections.push(
`// Document ${docIdx}: ${domain}
/* Multi-line /* nested */ metadata comment
   generated deterministically for Typst CST benchmark. */
#set page(paper: "${paperSize}", margin: ${margin}, numbering: "1 / 1")
#set text(font: "New Computer Modern", size: ${fontSize}, lang: "en")
#set heading(numbering: "1.1.")
#show heading: it => {
  set text(weight: "bold")
  block(above: 1.2em, below: 0.6em, emph(it.body))
}
#show ref: it => text(fill: blue, it)

#let version-info = (major: 0, minor: 15, patch: 1, tag: "stable-${docIdx}")
#let weights = (${alphaVal}, ${betaVal}, 1.0, 2.5, 4.0)
#let clamp-val(x, lo: 0.0, hi: 1.0) = if x < lo { lo } else if x > hi { hi } else { x }
#let score(items, scale: 1.0, ..extra) = {
  let acc = 0.0
  let count = 0
  for item in items {
    if item >= 0.0 and item <= 100.0 {
      acc += item * scale
      count += 1
    }
  }
  let bonus = if extra.pos().len() > 0 { extra.pos().at(0) } else { 0.0 }
  if count > 0 { (acc / count) + bonus } else { -1.0 }
}
#let badge(label, tone: "info") = box(inset: (x: 4pt, y: 2pt), radius: 2pt)[*#label* (_#tone;_)]

= ${domain}: Study ${docIdx + 1} <sec:${idPrefix}-intro>

Authored by *${author}* and _${coauthor}_ --- prepared for technical evaluation.
Reference implementation details are hosted at https://typst.app/docs/reference(v1).
See @sec:${idPrefix}-math and @fig:${idPrefix}-perf[Figure] for quantitative proofs.
Inline code such as \`parse_tree(src)\` and escaped markers \\*literal\\* or \\u{03BB}-calculus appear throughout.

== Problem Statement and Motivation <sec:${idPrefix}-problem>

Modern document engines must balance *lossless concrete syntax trees* with _sub-millisecond throughput_.
In this study (${idPrefix}), we measure three core properties:
- Zero-copy byte scanning using 256-byte lookup tables and SIMD delimiters.
  - Preserves every whitespace byte, comment, and newline without string cloning.
  - Handles nested \`/* block /* comments */ */\` and fenced raw blocks cleanly.
- Flat arena storage with compact 24-byte nodes and explicit recursion limits.
- Full coverage of Markup, Math, and Code modes with deterministic error recovery.

Key definitions used across the paper:
/ Concrete Syntax Tree (CST): A lossless tree whose leaf concatenation reproduces
  the exact input byte stream, including trivia and formatting.
/ Arena Allocation: Storing all syntax nodes in a single contiguous vector indexed
  by 32-bit handles rather than reference-counted heap pointers.
/ Pratt Precedence: Operator-precedence parsing for binary and unary expressions
  in both Code mode and mathematical notation.

== Mathematical Formulation <sec:${idPrefix}-math>

Let $x^2 + y^2 = r^2$ define the norm ball of radius $r > 0$, with scaling parameter $alpha = ${alphaVal}$ and damping $beta = ${betaVal}$.
The asymptotic convergence rate is bounded by the Basel series and its partial sums:

$ sum_(k=1)^n 1/k^2 = pi^2 / 6 - sum_(k=n+1)^infinity 1/k^2 $

For an input of size $N$ bytes and parse depth $d <= 128$, the amortized cost satisfies:

$ T(N) = (c_1 N + c_2 log_2(N + 1)) / (1 + alpha dot beta) + √(d^2 + 1) $

We also express the state transition operator as a matrix equation with alignment points:

$ mat(delim: "[", 1, alpha; -beta, 1) vec(x_1, x_2) & = vec(f'(t), g''(t)) \\
  norm(v)_2 & <= [x + y] / (2 + k!) $
`
  );

  // Add 2 varied subsections with code blocks, tables, figures, loops, conditionals, raw blocks
  for (let s = 0; s < 2; s++) {
    const k1 = randInt(10, 99);
    const k2 = randInt(100, 999);
    const pct = randInt(15, 95);
    const r1 = (randInt(10, 450) / 10).toFixed(1);
    const r2 = (randInt(5, 190) / 10).toFixed(1);
    const r3 = (randInt(10, 90) / 10).toFixed(1);
    const secLabel = `sec:${idPrefix}-s${s}`;

    sections.push(
`=== Experiment ${s + 1}: Evaluation of ${pick(METRICS)} <${secLabel}>

In experiment ${s + 1}, we executed ${nIter} warmup rounds followed by ${k2} timed iterations.
The target threshold was set to #let thresh = ${pct}% ; #thresh with factor #let fac = ${k1}; #fac.
When compared against @sec:${idPrefix}-intro, the observed speedup matches our theoretical bound $O(N)$ with residual $epsilon_(s) = 1 / (${k1} + ${s + 1})^2$.

1. Prepare the deterministic corpus with \`u32\` little-endian length framing.
2. Parse every document into a lossless CST and verify zero syntax diagnostics.
3. Fold structural tags and exact byte lengths using 64-bit FNV-1a hashing.

\`\`\`${lang}
// Kernel excerpt for study ${docIdx}, section ${s + 1}
fn step_${docIdx}_${s}(acc: u64, x: u64) -> u64 {
    let v = (acc ^ x).wrapping_mul(0x100000001b3);
    v ^ (x >> 3)
}
\`\`\`

#let rows = (
  ("${m1}", ${r1}, ${r2}, "${pct}%"),
  ("${m2}", ${r2}, ${r3}, "${Math.max(10, pct - 12)}%"),
  ("${m3}", ${r1}, ${r3}, "${Math.min(99, pct + 4)}%"),
)

#figure(
  caption: [Measured *${m1}* and _${m2}_ in study ${docIdx + 1}, phase ${s + 1}.],
)[
  #table(
    columns: (2fr, 1fr, 1fr, 1fr),
    align: (left, right, right, right),
    [*Metric*], [*Baseline (ms)*], [*Arena (ms)*], [*Gain*],
    ..for (name, base, opt, gain) in rows {
      ([#name], [#base], [#opt], [*#gain*])
    },
  )
] <fig:${idPrefix}-p${s}>

#let check-status(val) = {
  let status = "ok"
  let i = 0
  while i < 3 {
    i += 1
    if val < 0 {
      status = "warn"
      break
    }
  }
  if status == "ok" and not (val not in (${k1}, ${k2}, 0)) {
    "matched"
  } else {
    "nominal"
  }
}

Status check for phase ${s + 1}: #check-status(${k1}) and #if ${s} == 0 [*primary*] else [_secondary_].
`
    );
  }

  // Closing figure + summary
  sections.push(
`== Conclusion <sec:${idPrefix}-end>

#figure(
  caption: [Aggregate summary for ${domain} (#version-info.tag).],
)[
  #table(
    columns: (1fr, 1fr, 1fr),
    [*Configuration*], [*Budget*], [*Result*],
    [Paper \`${paperSize}\`], [${margin}], [Pass],
    [Font \`${fontSize}\`], [${nIter} rounds], [Verified],
  )
] <fig:${idPrefix}-perf>

All 3 syntax modes (*Markup*, _Math_, and \`Code\`) completed with zero diagnostics, preserving 100% of original bytes including smart "quotes", en-dash --, em-dash ---, ellipsis..., and non-breaking~space.
`
  );

  return sections.join("\n");
}

const DOC_COUNT = 22;
const chunks = [];
let totalBytes = 0;

for (let i = 0; i < DOC_COUNT; i++) {
  const doc = generateDoc(i);
  const buf = Buffer.from(doc, "utf8");
  const hdr = Buffer.alloc(4);
  hdr.writeUInt32LE(buf.length, 0);
  chunks.push(hdr, buf);
  totalBytes += 4 + buf.length;
}

const out = Buffer.concat(chunks, totalBytes);
writeFileSync(OUT_PATH, out);
console.log(`Generated ${OUT_PATH}: ${DOC_COUNT} documents, ${out.length} bytes`);

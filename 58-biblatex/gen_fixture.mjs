#!/usr/bin/env node
// Deterministic fixture generator for 58-biblatex benchmark (BibTeX & BibLaTeX).
// Emits 1 realistic .bib file (~55-65 KB) containing:
//   - @preamble
//   - 12 @string macro definitions (referenced with exact case for typst/biblatex parity)
//   - 80 entries rotating across @article, @book, @inproceedings, @techreport,
//     @online, and @phdthesis in scrambled key order
//   - Multi-author lists (`and`, `and others`) in all 3 BibTeX name forms with
//     verified LaTeX diacritics (\'e, \"u, \c{c}, \~{a}, \^{o}, \`a, \v{s})
//   - Titles with {Verbatim} protected acronyms, accents, and -- / --- dashes
//   - Mix of ISO/EDTF `date` fields and legacy `year` + `month` macro fields
//   - Pages, DOIs, journals/booktitles (via @string macros + `#` concatenation),
//     URLs, institutions, publishers, and realistic abstracts.
//
// Parity invariants (Blood biblatex vs Rust typst/biblatex 0.12.0):
//   - Avoids `` / '' / ~ (which Blood converts to smart quotes/NBSP while typst/biblatex
//     keeps literal) and avoids \o{} (which differs on empty-brace arg in typst/biblatex).
//   - Uses exact case for @string macro names.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const TOTAL_ENTRIES = 80;

const ENTRY_TYPES = [
  "article",
  "book",
  "inproceedings",
  "techreport",
  "online",
  "phdthesis",
];

const JOURNALS = ["JACM", "TOPLAS", "IEEE_TSE", "SIGPLAN"];
const CONFERENCES = ["SOSP", "OSDI", "PLDI", "POPL"];
const PUBLISHERS = ["MIT_PRESS", "SPRINGER", "CAMBRIDGE"];
const INSTITUTIONS = ["ETH_ZURICH", "INRIA_PARIS", "USP_IME"];
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

const AUTHOR_POOL = [
  "Jo\\~{a}o da Silva",
  "M\\\"{u}ller, Hans-J\\\"{u}rgen",
  "Fran\\c{c}ois, Ren\\'e",
  "Kov\\'a\\v{c}, Luk\\'a\\v{s}",
  "van der Berg, Willem",
  "Garc\\'ia, Mar\\'ia Elena",
  "de la Cruz, Andr\\'es",
  "B\\\"{o}hm, Klara",
  "S\\'anchez, Jr., Carlos",
  "C\\^{o}t\\'e, Genevi\\`eve",
  "Ch\\^{a}teau, Luc",
  "Almeida, Leonardo",
  "Lindqvist, Astrid",
  "Sato, Kenji",
  "O'Connor, Siobh\\'an",
  "von Neumann, Clara",
];

const TOPIC_PREFIXES = [
  "Deterministic {WASM} Compilation",
  "Zero-Copy {LLVM} Optimization",
  "Formal Verification of {RISC-V} Pipelines",
  "Cache-Oblivious {B-Trees} for {NVMe}",
  "Lock-Free {Raft} Consensus",
  "Structured {JSON} and {CBOR} Validation",
  "High-Throughput {TLS 1.3} Key Exchange",
  "Incremental {SQLite} Query Planning",
];

const TOPIC_SUFFIXES = [
  "--- A Pratical Study on Lat\\^{e}ncia and Composi\\c{c}\\~{a}o",
  "--- M\\'etodos Num\\'ericos for {POSIX} Runtimes",
  "--- Revisiting {IEEE 754} Precision in {Rust} and {Blood}",
  "--- Architectural Trade-offs for {HTTP/3} Edge Nodes",
  "--- Analysis of {UTF-8} Parsing and Verf\\\"{u}gbarkeit",
  "--- Empirical Benchmarks Across {x86-64} and {ARM64}",
];

const CITIES = [
  "S\\~{a}o Paulo",
  "Z\\\"{u}rich",
  "Montr\\'eal",
  "M\\\"{u}nchen",
  "Par\\'is",
  "Cambridge",
];

const ABSTRACT_TEMPLATES = [
  "We present an empirical evaluation of memory-safe systems parsers operating under strict freestanding constraints without runtime reflection. Across forty workloads spanning binary wire formats and structured text grammars, our implementation achieves predictable tail latency and compact code size while preserving full diagnostic fidelity.",
  "Modern compiler toolchains increasingly target both native machine code and sandboxed WebAssembly modules from a single codebase. This work examines algorithmic layouts, arena allocation strategies, and deterministic checksum verification across heterogeneous execution environments with zero external host imports.",
  "Reproducible benchmarking of language runtimes requires canonical semantic folding to eliminate dead-code elimination artifacts and encoder ambiguity. We formalize a suite of cross-implementation test fixtures and measure throughput, resident memory footprint, and compressed binary size across representative real-world corpora.",
];

function pad2(n) {
  return String(n).padStart(2, "0");
}

function pad3(n) {
  return String(n).padStart(3, "0");
}

// Scrambled permutation of 0..79 (coprime stride 29 mod 80) so key sorting is non-trivial
function scrambledIndices(n) {
  const out = [];
  for (let i = 0; i < n; i++) {
    out.push((i * 29 + 13) % n);
  }
  return out;
}

function makeAuthors(i) {
  const count = 2 + (i % 3); // 2..4 authors
  const chosen = [];
  for (let k = 0; k < count; k++) {
    chosen.push(AUTHOR_POOL[(i * 3 + k * 5) % AUTHOR_POOL.length]);
  }
  if (i % 10 === 9) {
    chosen.push("others");
  }
  return chosen.join(" and ");
}

function makeDateLines(i) {
  const year = 2008 + (i % 19); // 2008..2026
  const month = 1 + (i % 12);
  const day = 1 + ((i * 7) % 28);
  switch (i % 5) {
    case 0:
      return [`  date = {${year}-${pad2(month)}-${pad2(day)}},`];
    case 1:
      return [`  date = {${year}-${pad2(month)}},`];
    case 2:
      return [`  date = {${year}},`];
    case 3:
      return [
        `  year = {${year}},`,
        `  month = ${MONTHS[(month - 1) % 12]},`,
      ];
    default:
      return [`  year = {${year}},`];
  }
}

function makeEntry(i) {
  const ty = ENTRY_TYPES[i % ENTRY_TYPES.length];
  const key = `ref_${pad3(i + 1)}_${ty.slice(0, 4)}`;
  const authors = makeAuthors(i);
  const prefix = TOPIC_PREFIXES[i % TOPIC_PREFIXES.length];
  const suffix = TOPIC_SUFFIXES[(i * 3 + 1) % TOPIC_SUFFIXES.length];
  const title = `${prefix} ${suffix} (Part ${1 + (i % 6)})`;
  const startPage = 10 + (i * 11) % 220;
  const endPage = startPage + 12 + (i % 24);
  const doi = `10.1145/${3600000 + i * 137}.${3600000 + i * 137 + 42}`;
  const city = CITIES[i % CITIES.length];
  const abs = ABSTRACT_TEMPLATES[i % ABSTRACT_TEMPLATES.length];

  const fields = [
    `  author = {${authors}},`,
    `  title = {${title}},`,
    ...makeDateLines(i),
  ];

  if (ty === "article") {
    const jrn = JOURNALS[i % JOURNALS.length];
    fields.push(`  journaltitle = ${jrn} # " (Series " # "${1 + (i % 4)}" # ")",`);
    fields.push(`  volume = {${10 + (i % 40)}},`);
    fields.push(`  number = {${1 + (i % 6)}},`);
    fields.push(`  pages = {${startPage}--${endPage}},`);
    fields.push(`  doi = {${doi}},`);
  } else if (ty === "book") {
    const pub = PUBLISHERS[i % PUBLISHERS.length];
    fields.push(`  publisher = ${pub},`);
    fields.push(`  location = {${city}},`);
    fields.push(`  edition = {${1 + (i % 3)}},`);
    fields.push(`  isbn = {978-0-262-${String(10000 + i * 73).slice(0, 5)}-${i % 10}},`);
    fields.push(`  doi = {${doi}},`);
  } else if (ty === "inproceedings") {
    const conf = CONFERENCES[i % CONFERENCES.length];
    fields.push(`  booktitle = "Proceedings of " # ${conf},`);
    fields.push(`  location = {${city}},`);
    fields.push(`  pages = {${startPage}--${endPage}, ${endPage + 5}},`);
    fields.push(`  doi = {${doi}},`);
  } else if (ty === "techreport") {
    const inst = INSTITUTIONS[i % INSTITUTIONS.length];
    fields.push(`  institution = ${inst},`);
    fields.push(`  number = {TR-${2020 + (i % 7)}-${pad3(i + 1)}},`);
    fields.push(`  location = {${city}},`);
    fields.push(`  pages = {1--${24 + (i % 30)}},`);
  } else if (ty === "online") {
    fields.push(`  url = {https://archive.example.org/papers/${key}/spec.html},`);
    fields.push(`  urldate = {2026-04-${pad2(1 + (i % 28))}},`);
    fields.push(`  organization = {Systems Research Consortium},`);
    if (i % 2 === 0) {
      fields.push(`  doi = {${doi}},`);
    }
  } else {
    // phdthesis
    const inst = INSTITUTIONS[i % INSTITUTIONS.length];
    fields.push(`  institution = ${inst},`);
    fields.push(`  location = {${city}},`);
    fields.push(`  pagetotal = {${140 + (i % 120)}},`);
    fields.push(`  doi = {${doi}},`);
  }

  fields.push(`  keywords = {compilers, benchmarking, ${ty}, systems},`);
  fields.push(`  abstract = {${abs}}`);

  return `@${ty}{${key},\n${fields.join("\n")}\n}`;
}

const header = `% Deterministic BibLaTeX benchmark fixture (58-biblatex)
% 1 preamble, 12 @string macros, 80 entries across 6 standard types

@preamble{ "Systems Bibliography Generated for Deterministic Parity Benchmarking" }

@string{JACM = "Journal of the {ACM}"}
@string{TOPLAS = "{ACM} Transactions on Programming Languages and Systems"}
@string{IEEE_TSE = "{IEEE} Transactions on Software Engineering"}
@string{SIGPLAN = "{ACM} {SIGPLAN} Notices"}
@string{SOSP = "Symposium on Operating Systems Principles ({SOSP})"}
@string{OSDI = "Symposium on Operating Systems Design and Implementation ({OSDI})"}
@string{PLDI = "Programming Language Design and Implementation ({PLDI})"}
@string{POPL = "Principles of Programming Languages ({POPL})"}
@string{MIT_PRESS = "The {MIT} Press"}
@string{SPRINGER = "Springer-Verlag"}
@string{CAMBRIDGE = "Cambridge University Press"}
@string{ETH_ZURICH = "{ETH} Z\\\"{u}rich"}
@string{INRIA_PARIS = "{INRIA} Paris"}
@string{USP_IME = "Universidade de S\\~{a}o Paulo ({IME-USP})"}
`;

const order = scrambledIndices(TOTAL_ENTRIES);
const blocks = [header];
for (const idx of order) {
  blocks.push(makeEntry(idx));
}

const bytes = Buffer.from(blocks.join("\n\n") + "\n", "utf8");
const outPath = path.join(__dirname, "fixture.bin");
fs.writeFileSync(outPath, bytes);
console.log(
  `wrote ${outPath}: ${bytes.length} bytes (${TOTAL_ENTRIES} BibLaTeX entries + @preamble + 14 @string macros)`
);

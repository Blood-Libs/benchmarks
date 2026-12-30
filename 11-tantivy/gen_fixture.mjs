#!/usr/bin/env node
// Deterministic fixture generator for 11-tantivy benchmark.
// Format: DOCS_SECTION \x00 QUERIES_SECTION
//   DOCS_SECTION: 400 lines of "<id>\t<price>\t<category>\t<title>\t<body>"
//   QUERIES_SECTION: 30 lines of Tantivy QueryParser query strings
//
// Each of the 30 queries has a uniquely dominant champion document (repeated target
// terms in both title & body, versus at most 1 body occurrence in non-champion hits),
// guaranteeing a >3x BM25 score margin so Blood BM25 (f64) and Rust Tantivy BM25 (f32)
// agree 100% on both total_hits and top1_doc_id.

import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT = join(HERE, 'fixture.bin');

// Deterministic xorshift32 PRNG (no Math.random)
let rngState = 0x51a7_c0de;
function nextU32() {
  let x = rngState >>> 0;
  x ^= (x << 13) >>> 0;
  x ^= x >>> 17;
  x ^= (x << 5) >>> 0;
  rngState = x >>> 0;
  return rngState;
}

const NUM_DOCS = 400;

const CATEGORIES = [
  '/tech/systems',
  '/tech/compilers',
  '/tech/databases',
  '/tech/network',
  '/science/physics',
  '/science/biology',
  '/media/audio',
  '/media/video',
];

// Neutral background vocabulary (strictly disjoint from all 30 query keywords & exclusions)
const FILLER = [
  'alpha', 'bravo', 'charlie', 'delta', 'echo', 'foxtrot', 'golf', 'hotel',
  'india', 'juliet', 'kilo', 'lima', 'mango', 'nectar', 'oscar', 'papa',
  'quartz', 'romeo', 'sierra', 'tango', 'uniform', 'victor', 'whiskey', 'xray',
  'yankee', 'zulu', 'amber', 'basalt', 'cedar', 'drift', 'ember', 'flint',
  'granite', 'harbor', 'ivory', 'jasper', 'kelp', 'lantern', 'marble', 'nimbus',
  'obsidian', 'pebble', 'quiver', 'ridge', 'slate', 'timber', 'umber', 'velvet',
  'willow', 'zenith', 'acorn', 'breeze', 'canyon', 'dune', 'estuary', 'fjord',
  'glacier', 'horizon', 'island', 'jungle', 'lagoon', 'meadow', 'nebula', 'orchard',
];

// 30 queries with distinct target terms and distinct champion doc IDs.
// Each spec declares how to craft its champion doc and background matching docs.
const QUERY_SPECS = [
  // Group 1: Single terms (6)
  { query: 'compiler', champ: 5, kind: 'term', terms: ['compiler'] },
  { query: 'database', champ: 18, kind: 'term', terms: ['database'] },
  { query: 'network', champ: 31, kind: 'term', terms: ['network'] },
  { query: 'quantum', champ: 44, kind: 'term', terms: ['quantum'] },
  { query: 'storage', champ: 57, kind: 'term', terms: ['storage'] },
  { query: 'scheduler', champ: 70, kind: 'term', terms: ['scheduler'] },

  // Group 2: Boolean AND / OR / NOT / parentheses (9)
  { query: 'optimizer AND pipeline', champ: 83, kind: 'and', terms: ['optimizer', 'pipeline'] },
  { query: 'transaction AND isolation', champ: 96, kind: 'and', terms: ['transaction', 'isolation'] },
  { query: 'routing AND congestion', champ: 109, kind: 'and', terms: ['routing', 'congestion'] },
  { query: 'microkernel OR hypervisor', champ: 122, kind: 'or', terms: ['microkernel', 'hypervisor'] },
  { query: 'lexer OR grammar', champ: 135, kind: 'or', terms: ['lexer', 'grammar'] },
  { query: 'snapshot AND -legacy', champ: 148, kind: 'andnot', terms: ['snapshot'], exclude: 'legacy' },
  { query: '+encryption -deprecated', champ: 161, kind: 'andnot', terms: ['encryption'], exclude: 'deprecated' },
  { query: '(shader OR rasterizer) AND graphics', champ: 174, kind: 'orand', orTerms: ['shader', 'rasterizer'], andTerm: 'graphics' },
  { query: '(consensus OR replication) AND -experimental', champ: 187, kind: 'ornot', orTerms: ['consensus', 'replication'], exclude: 'experimental' },

  // Group 3: Exact phrases (6)
  { query: '"memory safety"', champ: 200, kind: 'phrase', phrase: 'memory safety' },
  { query: '"inverted index"', champ: 213, kind: 'phrase', phrase: 'inverted index' },
  { query: '"zero copy"', champ: 226, kind: 'phrase', phrase: 'zero copy' },
  { query: '"binary tree"', champ: 239, kind: 'phrase', phrase: 'binary tree' },
  { query: '"query planner"', champ: 252, kind: 'phrase', phrase: 'query planner' },
  { query: 'title:"distributed lock"', champ: 265, kind: 'title_phrase', phrase: 'distributed lock' },

  // Group 4: Numeric u64 ranges + Facet filters (9)
  { query: 'bytecode AND price:[200 TO 600]', champ: 278, kind: 'range_term', terms: ['bytecode'], price: 350 },
  { query: 'protocol AND price:[400 TO 900]', champ: 291, kind: 'range_term', terms: ['protocol'], price: 650 },
  { query: 'memcached AND price:[100 TO 450]', champ: 304, kind: 'range_term', terms: ['memcached'], price: 250 },
  { query: 'vectorized AND price:{150 TO 550}', champ: 317, kind: 'range_term', terms: ['vectorized'], price: 350 },
  { query: 'cat:/tech/systems AND syscall', champ: 330, kind: 'facet_term', terms: ['syscall'], cat: '/tech/systems' },
  { query: 'cat:/tech AND benchmark', champ: 343, kind: 'facet_term', terms: ['benchmark'], cat: '/tech/compilers' },
  { query: 'cat:/science/physics AND photon', champ: 356, kind: 'facet_term', terms: ['photon'], cat: '/science/physics' },
  { query: 'cat:/tech/databases AND checkpoint AND price:[300 TO 800]', champ: 369, kind: 'facet_range_term', terms: ['checkpoint'], cat: '/tech/databases', price: 520 },
  { query: 'price:[9950 TO 9999]', champ: 382, kind: 'unique_range', price: 9980 },
];

if (QUERY_SPECS.length !== 30) {
  throw new Error(`Expected 30 queries, got ${QUERY_SPECS.length}`);
}

const champMap = new Map();
for (let q = 0; q < QUERY_SPECS.length; q++) {
  const c = QUERY_SPECS[q].champ;
  if (champMap.has(c)) throw new Error(`Duplicate champion doc ${c}`);
  champMap.set(c, q);
}

function fillerWords(n) {
  const out = [];
  for (let i = 0; i < n; i++) {
    out.push(FILLER[nextU32() % FILLER.length]);
  }
  return out;
}

const docs = [];
for (let i = 0; i < NUM_DOCS; i++) {
  const cat = CATEGORIES[i % CATEGORIES.length];
  const price = 50 + ((i * 37 + 19) % 1000); // always in [50, 1049]
  const titleWords = fillerWords(5);
  const bodyWords = fillerWords(32);
  docs.push({ id: i, price, cat, titleWords, bodyWords });
}

const ODD_STRIDES = [7, 9, 11, 13, 15];

// Inject controlled background matches (at most 1 occurrence in body, 0 in title)
// into non-champion documents so every query matches ~8-60 docs and exercises
// real posting-list intersection, BM25 scoring, and TopDocs heap maintenance.
for (let q = 0; q < QUERY_SPECS.length; q++) {
  const spec = QUERY_SPECS[q];
  if (spec.kind === 'unique_range') continue;

  // All strides are odd (coprime to 2 and 8 = CATEGORIES.length).
  // Use tighter stride (3) on selective facet / facet+range queries so plenty of
  // both matching and non-matching docs exercise the intersection.
  const stride = (spec.kind === 'facet_term' || spec.kind === 'facet_range_term')
    ? 3
    : ODD_STRIDES[q % ODD_STRIDES.length];
  const offset = (q * 11 + 3) % stride;
  let seen = 0;
  for (let i = offset; i < NUM_DOCS; i += stride) {
    if (champMap.has(i)) continue;
    const idx = seen++;
    const d = docs[i];
    const insertPos = 4 + ((i + q) % 20);
    if (spec.kind === 'term' || spec.kind === 'range_term' || spec.kind === 'facet_term' || spec.kind === 'facet_range_term') {
      d.bodyWords.splice(insertPos, 0, spec.terms[0]);
    } else if (spec.kind === 'and') {
      d.bodyWords.splice(insertPos, 0, spec.terms[0]);
      if (idx % 2 === 0) {
        d.bodyWords.splice(insertPos + 3, 0, spec.terms[1]);
      }
    } else if (spec.kind === 'or') {
      const chosen = idx % 2 === 0 ? spec.terms[0] : spec.terms[1];
      d.bodyWords.splice(insertPos, 0, chosen);
    } else if (spec.kind === 'andnot') {
      d.bodyWords.splice(insertPos, 0, spec.terms[0]);
      if (idx % 3 === 0) {
        d.bodyWords.splice(insertPos + 2, 0, spec.exclude);
      }
    } else if (spec.kind === 'orand') {
      const chosen = idx % 2 === 0 ? spec.orTerms[0] : spec.orTerms[1];
      d.bodyWords.splice(insertPos, 0, chosen);
      if ((idx >> 1) % 2 === 0) {
        d.bodyWords.splice(insertPos + 2, 0, spec.andTerm);
      }
    } else if (spec.kind === 'ornot') {
      const chosen = idx % 2 === 0 ? spec.orTerms[0] : spec.orTerms[1];
      d.bodyWords.splice(insertPos, 0, chosen);
      if (idx % 3 === 0) {
        d.bodyWords.splice(insertPos + 2, 0, spec.exclude);
      }
    } else if (spec.kind === 'phrase') {
      const parts = spec.phrase.split(' ');
      if (idx % 3 === 0) {
        // Non-adjacent words (tests true positional phrase rejection)
        d.bodyWords.splice(insertPos, 0, parts[0], 'bridge', parts[1]);
      } else {
        d.bodyWords.splice(insertPos, 0, parts[0], parts[1]);
      }
    } else if (spec.kind === 'title_phrase') {
      const parts = spec.phrase.split(' ');
      // Long title with single phrase occurrence
      d.titleWords.push('overview', 'guide', 'section', parts[0], parts[1], 'notes', 'summary');
    }
  }
}

// Configure each of the 30 champion documents cleanly with unmistakable BM25 dominance
for (let q = 0; q < QUERY_SPECS.length; q++) {
  const spec = QUERY_SPECS[q];
  const d = docs[spec.champ];
  if (spec.price !== undefined) d.price = spec.price;
  if (spec.cat !== undefined) d.cat = spec.cat;

  if (spec.kind === 'unique_range') {
    d.titleWords = ['rare', 'edition', 'vault', 'item'];
    d.bodyWords = ['exclusive', 'catalog', 'entry', ...fillerWords(16)];
    continue;
  }

  let repeatTokens = [];
  if (spec.kind === 'term' || spec.kind === 'range_term' || spec.kind === 'facet_term' || spec.kind === 'facet_range_term') {
    repeatTokens = [spec.terms[0]];
  } else if (spec.kind === 'and') {
    repeatTokens = [spec.terms[0], spec.terms[1]];
  } else if (spec.kind === 'or') {
    repeatTokens = [spec.terms[0], spec.terms[1]];
  } else if (spec.kind === 'andnot') {
    repeatTokens = [spec.terms[0]];
  } else if (spec.kind === 'orand') {
    repeatTokens = [spec.orTerms[0], spec.orTerms[1], spec.andTerm];
  } else if (spec.kind === 'ornot') {
    repeatTokens = [spec.orTerms[0], spec.orTerms[1]];
  } else if (spec.kind === 'phrase' || spec.kind === 'title_phrase') {
    repeatTokens = spec.phrase.split(' ');
  }

  // Repeat target pattern 5x in title and 6x in body for >3x BM25 margin over every other doc
  const tWords = [];
  for (let r = 0; r < 5; r++) tWords.push(...repeatTokens);
  const bWords = [];
  for (let r = 0; r < 6; r++) bWords.push(...repeatTokens);
  bWords.push(...fillerWords(8));

  d.titleWords = tWords;
  d.bodyWords = bWords;
}

const docLines = docs.map((d) => {
  const title = d.titleWords.join(' ');
  const body = d.bodyWords.join(' ');
  if (title.includes('\t') || body.includes('\t') || title.includes('\n') || body.includes('\n')) {
    throw new Error(`Invalid delimiter character in doc ${d.id}`);
  }
  return `${d.id}\t${d.price}\t${d.cat}\t${title}\t${body}`;
});

const queryLines = QUERY_SPECS.map((s) => s.query);

const payload = Buffer.from(docLines.join('\n') + '\0' + queryLines.join('\n'), 'utf8');
writeFileSync(OUT, payload);
console.log(`wrote ${OUT} (${payload.length} bytes, ${docLines.length} docs, ${queryLines.length} queries)`);

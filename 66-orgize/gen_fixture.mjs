#!/usr/bin/env node
// Deterministic fixture generator for 66-orgize benchmark (~110 KB).
// Generates 24 rich Emacs Org-mode documents separated by NUL (0x00) bytes.
// Zero Math.random(), zero wall-clock reads — 100% reproducible across runs.
// Compatible with both Blood `orgize` v0.1.0 and Rust `orgize` 0.10.0-alpha.10.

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

const rng = mulberry32(0x660a912e);
const pick = (arr) => arr[Math.floor(rng() * arr.length)];
const randInt = (lo, hi) => lo + Math.floor(rng() * (hi - lo + 1));

const PROJECTS = [
  'Compiler Core', 'Storage Engine', 'Query Planner', 'Edge Gateway',
  'Telemetry Pipeline', 'Artifact Registry', 'Auth Broker', 'Build Cache',
  'Search Index', 'Billing Ledger', 'Queue Scheduler', 'Metrics Store',
];
const AUTHORS = ['Ada Lovelace', 'Grace Hopper', 'Alan Turing', 'Barbara Liskov', 'Donald Knuth', 'Ken Thompson'];
const LANGS = ['rust', 'blood', 'python', 'bash', 'sql', 'json'];
const TAG_SETS = [
  ['backend', 'perf'],
  ['frontend', 'ux'],
  ['infra', 'ops', 'release'],
  ['security', 'audit'],
  ['docs'],
  ['parser', 'ast', 'wasm'],
];
const PRIORITIES = ['A', 'B', 'C'];
const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'];

function buildDocument(docIdx) {
  const proj = PROJECTS[docIdx % PROJECTS.length];
  const author = AUTHORS[docIdx % AUTHORS.length];
  const year = 2026;
  const month = String(1 + (docIdx % 12)).padStart(2, '0');
  const day = String(10 + (docIdx % 15)).padStart(2, '0');
  const dow = DAYS[docIdx % DAYS.length];
  const title = `${proj} Engineering Notebook Vol ${docIdx + 1}`;

  const meta = {
    title,
    fileProps: [
      ['ID', `notebook-${docIdx + 1}`],
      ['CATEGORY', proj.toLowerCase().replace(/ /g, '-')],
    ],
    headlines: [],
    codeBlocks: [],
    links: [],
    tables: 0,
    tablesWithHeader: 0,
    tableStdRows: 0,
    tableRuleRows: 0,
    lists: 0,
    orderedLists: 0,
    descriptiveLists: 0,
    listItems: 0,
    cbUnchecked: 0,
    cbChecked: 0,
    cbPartial: 0,
    drawers: 0,
    quoteBlocks: 0,
    exampleBlocks: 0,
    bold: 0,
    italic: 0,
    code: 0,
    verbatim: 0,
    inlineTimestamps: 0,
  };

  const lines = [];
  lines.push(':PROPERTIES:');
  lines.push(`:ID: notebook-${docIdx + 1}`);
  lines.push(`:CATEGORY: ${proj.toLowerCase().replace(/ /g, '-')}`);
  lines.push(':END:');
  lines.push(`#+TITLE: ${title}`);
  lines.push(`#+AUTHOR: ${author}`);
  lines.push(`#+DATE: ${year}-${month}-${day}`);
  lines.push('');

  const introLinkTarget = `https://docs.example.org/${proj.toLowerCase().replace(/ /g, '-')}/v${docIdx + 1}`;
  lines.push(
    `Overview for *${proj}* led by /${author}/ using ~orgize~ and =flat-arena= nodes, tracked at [[${introLinkTarget}][Architecture Spec]] since [${year}-${month}-${day} ${dow}].`
  );
  meta.bold += 1;
  meta.italic += 1;
  meta.code += 1;
  meta.verbatim += 1;
  meta.links.push({ target: introLinkTarget, hasDesc: true });
  meta.inlineTimestamps += 1;
  lines.push('');

  // 4 top-level sections per document with nested levels 1..4
  const NUM_SECTIONS = 4;
  for (let s = 0; s < NUM_SECTIONS; s++) {
    const isTodo = (docIdx + s) % 3 === 0;
    const isDone = (docIdx + s) % 3 === 1;
    const todoKw = isTodo ? 'TODO' : isDone ? 'DONE' : null;
    const todoCode = isTodo ? 1 : isDone ? 2 : 0;
    const prio = (docIdx + s) % 2 === 0 ? PRIORITIES[(docIdx + s) % PRIORITIES.length] : null;
    const tags = TAG_SETS[(docIdx + s) % TAG_SETS.length];
    const h1Title = `Phase ${s + 1} ${proj} Milestone ${docIdx + 1}`;
    const h1Props = [
      ['CUSTOM_ID', `phase-${docIdx + 1}-${s + 1}`],
      ['OWNER', author],
      ['EFFORT', `${randInt(2, 16)}:00`],
    ];

    let h1Line = '*';
    if (todoKw) h1Line += ` ${todoKw}`;
    if (prio) h1Line += ` [#${prio}]`;
    h1Line += ` ${h1Title} :${tags.join(':')}:`;
    lines.push(h1Line);

    const hasSched = s % 2 === 0;
    const hasDeadline = s % 3 === 0;
    const hasClosed = isDone;
    const planParts = [];
    if (hasSched) planParts.push(`SCHEDULED: <${year}-${month}-${day} ${dow} 09:30 +1w>`);
    if (hasDeadline) planParts.push(`DEADLINE: <${year}-${month}-${day} ${dow} 18:00 -2d>`);
    if (hasClosed) planParts.push(`CLOSED: [${year}-${month}-${day} ${dow} 17:45]`);
    if (planParts.length > 0) lines.push(planParts.join(' '));
    const planMask = (hasSched ? 1 : 0) | (hasDeadline ? 2 : 0) | (hasClosed ? 4 : 0);

    lines.push(':PROPERTIES:');
    for (const [pk, pv] of h1Props) lines.push(`:${pk}: ${pv}`);
    lines.push(':END:');

    meta.headlines.push({
      level: 1,
      todoCode,
      todoKw,
      prio,
      titleRaw: h1Title,
      tags,
      planMask,
      props: h1Props,
    });

    // Custom drawer (:LOGBOOK: or :NOTES:)
    if (s % 2 === 0) {
      lines.push(':LOGBOOK:');
      lines.push(`CLOCK: [${year}-${month}-${day} ${dow} 09:30]--[${year}-${month}-${day} ${dow} 11:00] =>  1:30`);
      lines.push(`CLOCK: [${year}-${month}-${day} ${dow} 13:15]--[${year}-${month}-${day} ${dow} 14:45] =>  1:30`);
      lines.push(':END:');
      meta.drawers += 1;
    } else {
      lines.push(':NOTES:');
      lines.push(`Verify checksum stability and zero-copy paths for milestone ${docIdx + 1}.${s + 1}.`);
      lines.push(':END:');
      meta.drawers += 1;
    }
    lines.push('');

    // Body paragraph with bold, italic, code, verbatim, links, and timestamp
    const issueUrl = `https://issues.example.org/ticket/${docIdx * 100 + s + 1}`;
    const wikiUrl = `https://wiki.example.org/design/${s + 1}`;
    lines.push(
      `Section notes cover *throughput*, /latency/, ~parse_bytes~, and =fnv1a= validation. See [[${issueUrl}][Issue #${docIdx * 100 + s + 1}]] and [[${wikiUrl}]] scheduled for <${year}-${month}-${day} ${dow} 10:00>.`
    );
    meta.bold += 1;
    meta.italic += 1;
    meta.code += 1;
    meta.verbatim += 1;
    meta.links.push({ target: issueUrl, hasDesc: true });
    meta.links.push({ target: wikiUrl, hasDesc: false });
    meta.inlineTimestamps += 1;
    lines.push('');

    // Level 2 headline: Pipe Table + Ordered/Unordered/Descriptive Lists
    const h2aTitle = `Benchmark Matrix ${s + 1}`;
    const h2aTodo = s % 2 === 0 ? 'TODO' : 'DONE';
    const h2aCode = s % 2 === 0 ? 1 : 2;
    lines.push(`** ${h2aTodo} ${h2aTitle} :metrics:`);
    meta.headlines.push({
      level: 2,
      todoCode: h2aCode,
      todoKw: h2aTodo,
      prio: null,
      titleRaw: h2aTitle,
      tags: ['metrics'],
      planMask: 0,
      props: [],
    });

    // Pipe table (with header separator when s % 3 !== 2, without header otherwise)
    const hasHeader = s % 3 !== 2;
    lines.push(`| Component | Mode | p50 | Status |`);
    if (hasHeader) {
      lines.push(`|-----------+------+-----+--------|`);
      meta.tableRuleRows += 1;
      meta.tablesWithHeader += 1;
    }
    const nRows = 3 + (s % 2);
    for (let r = 0; r < nRows; r++) {
      lines.push(`| ~mod_${s}_${r}~ | *fast* | ${12 + r * 5}us | ok |`);
      meta.code += 1;
      meta.bold += 1;
    }
    meta.tables += 1;
    meta.tableStdRows += 1 + nRows;
    lines.push('');

    // Nested unordered list with checkboxes
    lines.push(`- [X] Validate *lexer* tokens against [[https://orgmode.org][Org Spec]]`);
    lines.push(`  - [ ] Check /emphasis/ boundaries`);
    lines.push(`  - [-] Profile ~arena~ allocations`);
    lines.push(`- [ ] Emit deterministic =FNV-1a= digest`);
    meta.lists += 2; // outer + nested
    meta.listItems += 4;
    meta.cbChecked += 1;
    meta.cbUnchecked += 2;
    meta.cbPartial += 1;
    meta.bold += 1;
    meta.italic += 1;
    meta.code += 1;
    meta.verbatim += 1;
    meta.links.push({ target: 'https://orgmode.org', hasDesc: true });
    lines.push('');
    lines.push('');

    // Ordered list + Descriptive list on alternating sections
    if (s % 2 === 0) {
      lines.push(`1. Parse *document* preamble`);
      lines.push(`2. Build /headline/ hierarchy`);
      lines.push(`3. Collect ~links~ and code blocks`);
      meta.lists += 1;
      meta.orderedLists += 1;
      meta.listItems += 3;
      meta.bold += 1;
      meta.italic += 1;
      meta.code += 1;
      lines.push('');
    } else {
      lines.push(`- Arena :: contiguous *vector* storage for AST nodes`);
      lines.push(`- Checksum :: deterministic =u64= fold over ~ast~ fields`);
      meta.lists += 1;
      meta.descriptiveLists += 1;
      meta.listItems += 2;
      meta.bold += 1;
      meta.verbatim += 1;
      meta.code += 1;
      lines.push('');
    }

    // Level 3 headline: Babel Source Block + Quote / Example Block
    const lang = LANGS[(docIdx + s) % LANGS.length];
    const h3Title = `Implementation Snippet ${s + 1}`;
    lines.push(`*** [#${PRIORITIES[s % 3]}] ${h3Title} :code:${lang}:`);
    meta.headlines.push({
      level: 3,
      todoCode: 0,
      todoKw: null,
      prio: PRIORITIES[s % 3],
      titleRaw: h3Title,
      tags: ['code', lang],
      planMask: 0,
      props: [],
    });

    const srcParams = `:tangle yes :results output`;
    const srcRawLines = [
      `// doc=${docIdx + 1} section=${s + 1} lang=${lang}`,
      `let total = ${randInt(10, 99)} + ${randInt(1, 50)};`,
      `,* escaped headline marker inside src`,
      `,#+escaped keyword marker`,
      `return total;`,
    ];
    const srcUnescaped = [
      `// doc=${docIdx + 1} section=${s + 1} lang=${lang}`,
      `let total = ${srcRawLines[1].slice(12)}`,
      `* escaped headline marker inside src`,
      `#+escaped keyword marker`,
      `return total;`,
    ];
    // Re-sync line 1 cleanly
    srcUnescaped[1] = srcRawLines[1];

    lines.push(`#+BEGIN_SRC ${lang} ${srcParams}`);
    for (const sl of srcRawLines) lines.push(sl);
    lines.push(`#+END_SRC`);
    meta.codeBlocks.push({
      lang,
      params: srcParams,
      content: srcUnescaped.join('\n'),
    });
    lines.push('');

    if (s % 2 === 0) {
      lines.push(`#+BEGIN_QUOTE`);
      lines.push(`Simplicity is *prerequisite* for /reliability/ — see [[https://example.org/quote/${docIdx}/${s}][Reference]].`);
      lines.push(`#+END_QUOTE`);
      meta.quoteBlocks += 1;
      meta.bold += 1;
      meta.italic += 1;
      meta.links.push({ target: `https://example.org/quote/${docIdx}/${s}`, hasDesc: true });
      lines.push('');
    } else {
      lines.push(`#+BEGIN_EXAMPLE`);
      lines.push(`sample-output: ok (doc=${docIdx + 1}, sec=${s + 1})`);
      lines.push(`#+END_EXAMPLE`);
      meta.exampleBlocks += 1;
      lines.push('');
    }

    // Level 4 headline: Leaf action item
    const h4Title = `Verify Edge Cases ${docIdx + 1}.${s + 1}`;
    const h4Todo = (docIdx + s) % 2 === 0 ? 'DONE' : 'TODO';
    const h4Code = (docIdx + s) % 2 === 0 ? 2 : 1;
    lines.push(`**** ${h4Todo} ${h4Title}`);
    lines.push(`:PROPERTIES:`);
    lines.push(`:CHECKED: true`);
    lines.push(`:END:`);
    lines.push(`Confirmed at [${year}-${month}-${day} ${dow} 16:20] with ~100%~ parity.`);
    meta.headlines.push({
      level: 4,
      todoCode: h4Code,
      todoKw: h4Todo,
      prio: null,
      titleRaw: h4Title,
      tags: [],
      planMask: 0,
      props: [['CHECKED', 'true']],
    });
    meta.inlineTimestamps += 1;
    meta.code += 1;
    lines.push('');
  }

  return { text: lines.join('\n'), meta };
}

const NUM_DOCS = 20;
const built = [];
for (let i = 0; i < NUM_DOCS; i++) {
  built.push(buildDocument(i));
}

const fixtureBuf = Buffer.from(built.map((b) => b.text).join('\0'), 'utf8');
writeFileSync(OUT_PATH, fixtureBuf);

// --- Independent JS Oracle computing exact FNV-1a checksum ---
const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const MASK = (1n << 64n) - 1n;

function mix(h, v) {
  return ((h ^ BigInt(v)) * FNV_PRIME) & MASK;
}

function foldBytes(h, buf) {
  for (let i = 0; i < buf.length; i++) {
    h = ((h ^ BigInt(buf[i])) * FNV_PRIME) & MASK;
  }
  return h;
}

function foldStr(h, s) {
  const b = Buffer.from(s, 'utf8');
  return foldBytes(mix(h, b.length), b);
}

function foldOptStr(h, s) {
  if (s === null || s === undefined) return mix(h, 0);
  return foldStr(mix(h, 1), s);
}

let h = FNV_OFFSET;
let totalHeadlines = 0;
let totalTodos = 0;
let totalDones = 0;
let totalSrc = 0;
let totalLinks = 0;

for (const { meta } of built) {
  h = foldOptStr(h, meta.title);
  h = mix(h, meta.fileProps.length);
  for (const [k, v] of meta.fileProps) {
    h = foldStr(h, k);
    h = foldStr(h, v);
  }

  h = mix(h, meta.headlines.length);
  totalHeadlines += meta.headlines.length;
  for (const hd of meta.headlines) {
    if (hd.todoCode === 1) totalTodos++;
    if (hd.todoCode === 2) totalDones++;
    h = mix(h, hd.level);
    h = mix(h, hd.todoCode);
    h = foldOptStr(h, hd.todoKw);
    h = foldOptStr(h, hd.prio);
    h = foldStr(h, hd.titleRaw);
    h = mix(h, hd.tags.length);
    for (const t of hd.tags) h = foldStr(h, t);
    h = mix(h, hd.planMask);
    h = mix(h, hd.props.length);
    for (const [pk, pv] of hd.props) {
      h = foldStr(h, pk);
      h = foldStr(h, pv);
    }
  }

  h = mix(h, meta.codeBlocks.length);
  totalSrc += meta.codeBlocks.length;
  for (const cb of meta.codeBlocks) {
    h = foldOptStr(h, cb.lang);
    h = foldOptStr(h, cb.params);
    h = foldStr(h, cb.content);
  }

  h = mix(h, meta.links.length);
  totalLinks += meta.links.length;
  for (const lk of meta.links) {
    h = foldStr(h, lk.target);
    h = mix(h, lk.hasDesc ? 1 : 0);
  }

  h = mix(h, meta.tables);
  h = mix(h, meta.tablesWithHeader);
  h = mix(h, meta.tableStdRows);
  h = mix(h, meta.tableRuleRows);
  h = mix(h, meta.lists);
  h = mix(h, meta.orderedLists);
  h = mix(h, meta.descriptiveLists);
  h = mix(h, meta.listItems);
  h = mix(h, meta.cbUnchecked);
  h = mix(h, meta.cbChecked);
  h = mix(h, meta.cbPartial);
  h = mix(h, meta.drawers);
  h = mix(h, meta.quoteBlocks);
  h = mix(h, meta.exampleBlocks);
  h = mix(h, meta.bold);
  h = mix(h, meta.italic);
  h = mix(h, meta.code);
  h = mix(h, meta.verbatim);
  h = mix(h, meta.inlineTimestamps);
}

h = mix(h, built.length);
h = mix(h, totalHeadlines);
h = mix(h, totalTodos);
h = mix(h, totalDones);
h = mix(h, totalSrc);
h = mix(h, totalLinks);

const sha = createHash('sha256').update(fixtureBuf).digest('hex');
console.log(
  `66-orgize fixture.bin: ${fixtureBuf.length} bytes, ${built.length} docs, ${totalHeadlines} headlines (${totalTodos} TODO, ${totalDones} DONE), ${totalSrc} SRC blocks, ${totalLinks} links`
);
console.log(`SHA-256: ${sha}`);
console.log(`Oracle FNV-1a: 0x${h.toString(16).padStart(16, '0')} (${h.toString()})`);

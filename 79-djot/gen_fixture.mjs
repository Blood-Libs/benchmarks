#!/usr/bin/env node
// Deterministic generator for _bench/79-djot/fixture.bin
// Generates 36 rich Djot documents separated by NUL (0x00) (~120 KB total)
// and includes an independent jotdown-spec HTML oracle (--oracle) for FNV-1a parity verification.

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

function escText(s) {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function escAttr(s) {
  return escText(s).replace(/"/g, '&quot;');
}

const TOPICS = [
  'Compiler Architecture',
  'Memory Safety',
  'Stream Parsing',
  'Binary Framing',
  'Query Optimization',
  'Vector Indexing',
  'Deterministic Builds',
  'Static Verification',
  'Wire Protocols',
  'Arena Allocation',
  'Zero Copy Readers',
  'Schema Validation',
];

const ADJS = [
  'compact',
  'reproducible',
  'fast',
  'bounded',
  'strict',
  'portable',
  'typed',
  'layered',
  'canonical',
  'explicit',
];

const LANGS = ['rust', 'blood', 'toml', 'sql', 'json'];

const METRICS = [
  'Throughput',
  'Latency',
  'Footprint',
  'Allocations',
  'Parity',
  'Coverage',
];

const SYMBOLS = ['check', 'warn', 'gear', 'bolt', 'shield', 'spark'];

function buildDocument(idx, rng) {
  const pick = (arr) => arr[Math.floor(rng() * arr.length)];
  const topic = TOPICS[idx % TOPICS.length];
  const adj1 = pick(ADJS);
  const adj2 = pick(ADJS);
  const lang1 = pick(LANGS);
  const lang2 = pick(LANGS);
  const sym = pick(SYMBOLS);
  const docId = `doc-${idx + 1}`;
  const secClass = `sec-${(idx % 5) + 1}`;
  const refKey = `ref${idx + 1}`;
  const refUrl = `https://example.org/specs/${docId}/v${(idx % 4) + 1}`;
  const fn1 = `n${idx + 1}a`;
  const fn2 = `n${idx + 1}b`;
  const ordStart = 2 + (idx % 5);
  const yearLo = 2020 + (idx % 5);
  const yearHi = yearLo + 4;
  const scoreA = 80 + Math.floor(rng() * 20);
  const scoreB = 60 + Math.floor(rng() * 35);
  const scoreC = 70 + Math.floor(rng() * 30);
  const m1 = METRICS[idx % METRICS.length];
  const m2 = METRICS[(idx + 2) % METRICS.length];
  const m3 = METRICS[(idx + 4) % METRICS.length];
  const imgAlt = `Diagram ${idx + 1}`;
  const imgSrc = `/assets/fig-${idx + 1}.svg`;
  const email = `ops${idx + 1}@example.org`;
  const autolink = `https://docs.example.org/guide/${idx + 1}`;

  const dj = [];
  const html = [];

  // 1. Top-level heading with explicit attributes (class before id -> source order preserved!)
  const h1Title = `${topic} Guide ${idx + 1}`;
  dj.push(`{.${secClass} #${docId} data-tier="p${(idx % 3) + 1}"}`);
  dj.push(`# ${h1Title}`);
  dj.push('');
  html.push(`<section class="${secClass}" id="${docId}" data-tier="p${(idx % 3) + 1}">`);
  html.push(`<h1>${escText(h1Title)}</h1>`);

  // 2. Rich lead paragraph with attributes, inline styles, smart punctuation, math, verbatim, escapes, links, footnote
  dj.push(`{.lead}`);
  dj.push(
    `This _${adj1}_ and *${adj2}* spec covers \`a < b && c > d\` plus \`\` \`nested\` \`\` tokens, ` +
    `{=highlighted=} notes, {+added+} rules, {-legacy-} paths, H~2~O, 2^16^, ` +
    `$` + '`x^2 + y^2`' + ` and [badge text]{.tag data-k="v1"}[^${fn1}].`,
  );
  dj.push(
    `"Quoted phrase" and 'single' with ${yearLo}--${yearHi}, dash---clause, ellipsis..., ` +
    `no\\ break, \\*escaped\\*, :${sym}:, [Spec Ref][${refKey}], [inline](https://example.org/p/${idx}), ` +
    `[Overview][], <${autolink}>, <${email}>, and ![${imgAlt}](${imgSrc}).`,
  );
  dj.push('');
  html.push(
    `<p class="lead">This <em>${adj1}</em> and <strong>${adj2}</strong> spec covers ` +
    `<code>a &lt; b &amp;&amp; c &gt; d</code> plus <code>\`nested\`</code> tokens, ` +
    `<mark>highlighted</mark> notes, <ins>added</ins> rules, <del>legacy</del> paths, ` +
    `H<sub>2</sub>O, 2<sup>16</sup>, <span class="math inline">\\(x^2 + y^2\\)</span> and ` +
    `<span class="tag" data-k="v1">badge text</span><a id="fnref1" href="#fn1" role="doc-noteref"><sup>1</sup></a>.\n` +
    `“Quoted phrase” and ‘single’ with ${yearLo}–${yearHi}, dash—clause, ellipsis…, ` +
    `no&nbsp;break, *escaped*, :${sym}:, <a href="${refUrl}" title="Spec ${idx + 1}" rel="noopener">Spec Ref</a>, ` +
    `<a href="https://example.org/p/${idx}">inline</a>, <a href="#Overview">Overview</a>, ` +
    `<a href="${autolink}">${autolink}</a>, <a href="mailto:${email}">${email}</a>, and ` +
    `<img alt="${imgAlt}" src="${imgSrc}">.</p>`,
  );

  // 3. Subheading 1: Overview (referenced by implicit [Overview][] link above)
  dj.push(`## Overview`);
  dj.push('');
  html.push(`<section id="Overview">`);
  html.push(`<h2>Overview</h2>`);

  // 4. Blockquote with hardbreak and nested blockquote
  dj.push(`> First quoted line with _emphasis_ and *weight*\\`);
  dj.push(`> continued after hardbreak.`);
  dj.push(`>`);
  dj.push(`> > Inner nested quote with \`code > 0\` and "$$$" display:`);
  dj.push(`> > $$` + '`E = mc^2`');
  dj.push('');
  html.push(`<blockquote>`);
  html.push(`<p>First quoted line with <em>emphasis</em> and <strong>weight</strong><br>`);
  html.push(`continued after hardbreak.</p>`);
  html.push(`<blockquote>`);
  html.push(`<p>Inner nested quote with <code>code &gt; 0</code> and “$$$” display:\n<span class="math display">\\[E = mc^2\\]</span></p>`);
  html.push(`</blockquote>`);
  html.push(`</blockquote>`);

  // 5. Fenced div with explicit class + code block inside (backtick and tilde fences)
  dj.push(`{.callout}`);
  dj.push(`::: note`);
  dj.push(`\`\`\`${lang1}`);
  dj.push(`fn check_${idx}(x: u64) -> bool {`);
  dj.push(`    x > 0 && x < ${scoreA * 10} // "${adj1}"`);
  dj.push(`}`);
  dj.push(`\`\`\``);
  dj.push('');
  dj.push(`~~~${lang2}`);
  dj.push(`// Tilde fenced block #${idx + 1}: <a & b>`);
  dj.push(`let total = ${scoreA} + ${scoreB};`);
  dj.push(`~~~`);
  dj.push(`:::`);
  dj.push('');
  html.push(`<div class="callout note">`);
  html.push(
    `<pre><code class="language-${lang1}">fn check_${idx}(x: u64) -&gt; bool {\n` +
    `    x &gt; 0 &amp;&amp; x &lt; ${scoreA * 10} // "${adj1}"\n` +
    `}\n</code></pre>`,
  );
  html.push(
    `<pre><code class="language-${lang2}">// Tilde fenced block #${idx + 1}: &lt;a &amp; b&gt;\n` +
    `let total = ${scoreA} + ${scoreB};\n</code></pre>`,
  );
  html.push(`</div>`);

  // 6. Thematic break
  dj.push(`---`);
  dj.push('');
  html.push(`<hr>`);

  // 7. Subheading 2: Lists & Tasks (with duplicate heading auto-id deduplication test)
  dj.push(`## Metrics`);
  dj.push('');
  html.push(`</section>`); // closes Overview
  html.push(`<section id="Metrics">`);
  html.push(`<h2>Metrics</h2>`);

  // Tight bullet list
  dj.push(`- Alpha item with \`k=${idx}\``);
  dj.push(`- Beta item with _italic_ text`);
  dj.push(`- Gamma item referencing [^${fn2}]`);
  dj.push('');
  html.push(`<ul>`);
  html.push(`<li>\nAlpha item with <code>k=${idx}</code>\n</li>`);
  html.push(`<li>\nBeta item with <em>italic</em> text\n</li>`);
  html.push(`<li>\nGamma item referencing <a id="fnref2" href="#fn2" role="doc-noteref"><sup>2</sup></a>\n</li>`);
  html.push(`</ul>`);

  // Loose ordered list with custom start
  dj.push(`${ordStart}. First ordered step in *${adj1}* pipeline.`);
  dj.push('');
  dj.push(`${ordStart + 1}. Second ordered step validating <${scoreB}> bounds.`);
  dj.push('');
  html.push(`<ol start="${ordStart}">`);
  html.push(`<li>\n<p>First ordered step in <strong>${adj1}</strong> pipeline.</p>\n</li>`);
  html.push(`<li>\n<p>Second ordered step validating &lt;${scoreB}&gt; bounds.</p>\n</li>`);
  html.push(`</ol>`);

  // Task list (no explicit class attribute -> matches jotdown byte-for-byte)
  dj.push(`- [x] Verify deterministic fixture #${idx + 1}`);
  dj.push(`- [ ] Run cross-runtime parity check`);
  dj.push(`- [X] Confirm zero host imports`);
  dj.push('');
  html.push(`<ul class="task-list">`);
  html.push(`<li>\n<input disabled="" type="checkbox" checked=""/>\nVerify deterministic fixture #${idx + 1}\n</li>`);
  html.push(`<li>\n<input disabled="" type="checkbox"/>\nRun cross-runtime parity check\n</li>`);
  html.push(`<li>\n<input disabled="" type="checkbox" checked=""/>\nConfirm zero host imports\n</li>`);
  html.push(`</ul>`);

  // Description list
  dj.push(`: Term ${idx + 1}`);
  dj.push('');
  dj.push(`  Definition for _${topic}_ with \`v=${scoreC}\`.`);
  dj.push(`: Policy`);
  dj.push('');
  dj.push(`  Zero capabilities and strict bounds.`);
  dj.push('');
  html.push(`<dl>`);
  html.push(`<dt>Term ${idx + 1}</dt>`);
  html.push(`<dd>\n<p>Definition for <em>${topic}</em> with <code>v=${scoreC}</code>.</p>\n</dd>`);
  html.push(`<dt>Policy</dt>`);
  html.push(`<dd>\n<p>Zero capabilities and strict bounds.</p>\n</dd>`);
  html.push(`</dl>`);

  // 8. Pipe table with alignments & caption (jotdown omits <thead>/<tbody>)
  dj.push(`| Metric | Status | Score | Notes |`);
  dj.push(`|:-------|:------:|------:|-------|`);
  dj.push(`| ${m1} | *pass* | ${scoreA} | \`ok\` |`);
  dj.push(`| ${m2} | _warn_ | ${scoreB} | a & b |`);
  dj.push(`| ${m3} | {+new+} | ${scoreC} | 100% |`);
  dj.push(`^ Summary for ${topic} ${idx + 1}`);
  dj.push('');
  html.push(`<table>`);
  html.push(`<caption>Summary for ${escText(topic)} ${idx + 1}</caption>`);
  html.push(
    `<tr>\n` +
    `<th style="text-align: left;">Metric</th>\n` +
    `<th style="text-align: center;">Status</th>\n` +
    `<th style="text-align: right;">Score</th>\n` +
    `<th>Notes</th>\n` +
    `</tr>`,
  );
  html.push(
    `<tr>\n` +
    `<td style="text-align: left;">${m1}</td>\n` +
    `<td style="text-align: center;"><strong>pass</strong></td>\n` +
    `<td style="text-align: right;">${scoreA}</td>\n` +
    `<td><code>ok</code></td>\n` +
    `</tr>`,
  );
  html.push(
    `<tr>\n` +
    `<td style="text-align: left;">${m2}</td>\n` +
    `<td style="text-align: center;"><em>warn</em></td>\n` +
    `<td style="text-align: right;">${scoreB}</td>\n` +
    `<td>a &amp; b</td>\n` +
    `</tr>`,
  );
  html.push(
    `<tr>\n` +
    `<td style="text-align: left;">${m3}</td>\n` +
    `<td style="text-align: center;"><ins>new</ins></td>\n` +
    `<td style="text-align: right;">${scoreC}</td>\n` +
    `<td>100%</td>\n` +
    `</tr>`,
  );
  html.push(`</table>`);

  // 9. Duplicate subheading to exercise auto-ID deduplication (`Metrics-1`) + star thematic break
  dj.push(`### Metrics`);
  dj.push('');
  dj.push(`* * *`);
  dj.push('');
  dj.push(`Closing paragraph for ${docId} with a_b_c intraword emphasis and x\\_y\\_z escapes.`);
  dj.push('');
  html.push(`<section id="Metrics-1">`);
  html.push(`<h3>Metrics</h3>`);
  html.push(`<hr>`);
  html.push(`<p>Closing paragraph for ${docId} with a<em>b</em>c intraword emphasis and x_y_z escapes.</p>`);
  html.push(`</section>`);
  html.push(`</section>`); // closes Metrics
  html.push(`</section>`); // closes top-level docId

  // 10. Link reference definition with attributes & Footnote definitions
  dj.push(`{title="Spec ${idx + 1}" rel="noopener"}`);
  dj.push(`[${refKey}]: ${refUrl}`);
  dj.push('');
  dj.push(`[^${fn1}]: Primary footnote for *${topic}* #${idx + 1}.`);
  dj.push(`[^${fn2}]: Secondary footnote with \`score=${scoreA}\`.`);
  dj.push('');

  html.push(`<section role="doc-endnotes">`);
  html.push(`<hr>`);
  html.push(`<ol>`);
  html.push(`<li id="fn1">`);
  html.push(`<p>Primary footnote for <strong>${escText(topic)}</strong> #${idx + 1}.<a href="#fnref1" role="doc-backlink">\u21a9\ufe0e</a></p>`);
  html.push(`</li>`);
  html.push(`<li id="fn2">`);
  html.push(`<p>Secondary footnote with <code>score=${scoreA}</code>.<a href="#fnref2" role="doc-backlink">\u21a9\ufe0e</a></p>`);
  html.push(`</li>`);
  html.push(`</ol>`);
  html.push(`</section>`);

  return {
    djot: dj.join('\n'),
    expectedHtml: html.join('\n') + '\n',
  };
}

const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const MASK = (1n << 64n) - 1n;
const mix = (h, v) => ((h ^ BigInt(v)) * FNV_PRIME) & MASK;
function foldBytes(h, buf) {
  for (let i = 0; i < buf.length; i++) {
    h = ((h ^ BigInt(buf[i])) * FNV_PRIME) & MASK;
  }
  return h;
}

const rng = mulberry32(0x79d10742);
const DOC_COUNT = 60;
const docs = [];
let oracleHash = FNV_OFFSET;

for (let i = 0; i < DOC_COUNT; i++) {
  const { djot, expectedHtml } = buildDocument(i, rng);
  if (djot.includes('\0')) throw new Error(`doc ${i} contains NUL`);
  docs.push(djot);
  const hb = Buffer.from(expectedHtml, 'utf8');
  oracleHash = mix(oracleHash, hb.length);
  oracleHash = foldBytes(oracleHash, hb);
}
oracleHash = mix(oracleHash, DOC_COUNT);

const fixtureBuf = Buffer.from(docs.join('\0'), 'utf8');
writeFileSync(OUT_PATH, fixtureBuf);

const sha = createHash('sha256').update(fixtureBuf).digest('hex');
console.log(
  `wrote ${OUT_PATH}: ${fixtureBuf.length} bytes (${DOC_COUNT} docs), sha256=${sha}`,
);
if (process.argv.includes('--oracle')) {
  console.log(
    `oracle_fnv1a=0x${oracleHash.toString(16).padStart(16, '0')} (${oracleHash.toString()})`,
  );
}

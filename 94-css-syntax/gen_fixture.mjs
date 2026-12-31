#!/usr/bin/env node
// Deterministic W3C CSS Syntax Level 3 stylesheet benchmark fixture generator for 94-css-syntax.
// Format: NUL-separated (0x00) UTF-8 CSS3 stylesheets (no trailing NUL).
// Generates 32 realistic CSS3 stylesheets (~145 KB) containing qualified style rules,
// complex & attribute selectors, custom properties (--*), var()/calc()/rgb()/rgba()/linear-gradient(),
// hex colors (#rgb / #rrggbb), dimensions (px/rem/em/ms/deg/fr/%), !important, @import, @font-face,
// @media, @supports, @layer blocks, and /* ... */ comments.
// Pure deterministic Mulberry32 PRNG — zero Math.random(), zero wall-clock reads.

import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(__dirname, 'fixture.bin');

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const rng = mulberry32(0x94c55301);
const randInt = (lo, hi) => lo + Math.floor(rng() * (hi - lo + 1));
const pick = (arr) => arr[Math.floor(rng() * arr.length)];

const COMPONENTS = [
  'card', 'navbar', 'sidebar', 'modal', 'badge', 'button', 'panel', 'table',
  'tooltip', 'drawer', 'banner', 'footer', 'header', 'avatar', 'chip', 'tab',
];
const STATES = ['hover', 'focus', 'active', 'focus-visible', 'disabled'];
const COLORS_HEX = ['#0070f3', '#0f172a', '#1e293b', '#334155', '#f8fafc', '#e2e8f0', '#22c55e', '#ef4444', '#f59e0b', '#abc', '#fff', '#111'];
const COLORS_NAMED = ['transparent', 'currentcolor', 'inherit', 'rebeccapurple', 'steelblue'];
const SPACES_REM = ['0.25rem', '0.5rem', '0.75rem', '1rem', '1.25rem', '1.5rem', '2rem', '2.5rem'];
const SIZES_PX = ['0px', '1px', '2px', '4px', '8px', '12px', '16px', '24px', '32px', '48px', '64px'];
const DISPLAYS = ['flex', 'grid', 'block', 'inline-flex', 'inline-block'];
const BREAKPOINTS = ['640px', '768px', '1024px', '1280px', '1440px'];
const ATTR_OPS = ['=', '~=', '|=', '^=', '$=', '*='];
const ATTR_VALS = ['primary', 'dark', 'open', 'https', '.pdf', 'nerd'];

function makeSelector(idx) {
  const c1 = pick(COMPONENTS);
  const c2 = pick(COMPONENTS);
  const kind = idx % 7;
  if (kind === 0) return `.${c1}-${idx % 12}`;
  if (kind === 1) return `#app-${c1} > .${c2}:hover`;
  if (kind === 2) return `section.${c1} + article.${c2}::after`;
  if (kind === 3) return `.${c1}[data-state${pick(ATTR_OPS)}"${pick(ATTR_VALS)}"]`;
  if (kind === 4) return `ul.${c1} > li:nth-child(2n + 1)`;
  if (kind === 5) return `.${c1}:${pick(STATES)}, .${c2}:not(.hidden)`;
  return `main > div.${c1} ~ .${c2}::before`;
}

function makeDecls(idx, count) {
  const decls = [];
  for (let i = 0; i < count; i++) {
    const imp = (idx + i) % 7 === 0 ? ' !important' : '';
    const k = (idx + i * 3) % 14;
    if (k === 0) {
      decls.push(`  display: ${pick(DISPLAYS)}${imp};`);
    } else if (k === 1) {
      decls.push(`  color: ${pick(COLORS_HEX)}${imp};`);
    } else if (k === 2) {
      decls.push(`  background-color: rgba(${randInt(0, 255)}, ${randInt(0, 255)}, ${randInt(0, 255)}, 0.75)${imp};`);
    } else if (k === 3) {
      decls.push(`  padding: ${pick(SPACES_REM)} ${pick(SPACES_REM)}${imp};`);
    } else if (k === 4) {
      decls.push(`  margin-top: -${randInt(1, 12)}px${imp};`);
    } else if (k === 5) {
      decls.push(`  width: calc(100% - ${pick(SIZES_PX)})${imp};`);
    } else if (k === 6) {
      decls.push(`  border: 1px solid var(--border-color, ${pick(COLORS_HEX)})${imp};`);
    } else if (k === 7) {
      decls.push(`  border-radius: ${pick(SIZES_PX)}${imp};`);
    } else if (k === 8) {
      decls.push(`  box-shadow: 0px 4px 12px rgb(${randInt(10, 80)}, ${randInt(10, 80)}, ${randInt(10, 80)})${imp};`);
    } else if (k === 9) {
      decls.push(`  background-image: linear-gradient(${randInt(0, 360)}deg, ${pick(COLORS_HEX)} 0%, ${pick(COLORS_HEX)} 100%)${imp};`);
    } else if (k === 10) {
      decls.push(`  font-size: ${pick(SPACES_REM)}${imp};`);
    } else if (k === 11) {
      decls.push(`  line-height: 1.5${imp};`);
    } else if (k === 12) {
      decls.push(`  grid-template-columns: repeat(${randInt(2, 6)}, 1fr)${imp};`);
    } else {
      decls.push(`  outline-color: ${pick(COLORS_NAMED)}${imp};`);
    }
  }
  return decls.join('\n');
}

const N_SHEETS = 32;
const sheets = [];
let totalTopRules = 0;

for (let s = 0; s < N_SHEETS; s++) {
  const parts = [];
  parts.push(`/* Stylesheet bundle #${s + 1} — design tokens & layout rules */`);

  if (s % 2 === 0) {
    parts.push(`@import url("https://cdn.example.com/theme-${s + 1}.css") screen;`);
    totalTopRules++;
  }

  parts.push(`@layer tokens, base, components;`);
  totalTopRules++;

  parts.push(
    `@font-face {\n` +
    `  font-family: "InterVar";\n` +
    `  src: url(https://cdn.example.com/fonts/inter-${s}.woff2) format("woff2");\n` +
    `  font-weight: 400 700;\n` +
    `  font-display: swap;\n` +
    `}`
  );
  totalTopRules++;

  // :root custom properties
  parts.push(
    `:root {\n` +
    `  --brand-primary: ${pick(COLORS_HEX)};\n` +
    `  --surface-bg: ${pick(COLORS_HEX)};\n` +
    `  --border-color: ${pick(COLORS_HEX)};\n` +
    `  --space-unit: ${pick(SPACES_REM)};\n` +
    `  --radius-md: ${pick(SIZES_PX)};\n` +
    `  --z-modal: ${100 + s * 10};\n` +
    `}`
  );
  totalTopRules++;

  // Qualified rules at top level
  const nQual = randInt(10, 14);
  for (let r = 0; r < nQual; r++) {
    const sel = makeSelector(s * 31 + r);
    const decls = makeDecls(s * 17 + r, randInt(4, 7));
    if (r % 4 === 0) {
      parts.push(`/* rule ${s}.${r} */\n${sel} {\n${decls}\n}`);
    } else {
      parts.push(`${sel} {\n${decls}\n}`);
    }
    totalTopRules++;
  }

  // @media conditional group
  const bp = pick(BREAKPOINTS);
  const mediaChildren = [];
  const nMediaRules = randInt(3, 5);
  for (let mr = 0; mr < nMediaRules; mr++) {
    mediaChildren.push(`  ${makeSelector(s * 19 + mr + 5)} {\n  ${makeDecls(s + mr, randInt(3, 5)).replace(/\n/g, '\n  ')}\n  }`);
  }
  parts.push(`@media screen and (min-width: ${bp}) {\n${mediaChildren.join('\n')}\n}`);
  totalTopRules++;

  // @supports conditional group
  const supChildren = [];
  for (let sr = 0; sr < 2; sr++) {
    supChildren.push(`  ${makeSelector(s * 23 + sr + 9)} {\n  ${makeDecls(s * 5 + sr, 3).replace(/\n/g, '\n  ')}\n  }`);
  }
  parts.push(`@supports (display: grid) and (gap: 1rem) {\n${supChildren.join('\n')}\n}`);
  totalTopRules++;

  // @layer block
  parts.push(
    `@layer components {\n` +
    `  .${pick(COMPONENTS)}-shell {\n` +
    `    display: grid;\n` +
    `    gap: var(--space-unit, 1rem);\n` +
    `    background-color: var(--surface-bg, #fff) !important;\n` +
    `    padding: calc(var(--space-unit, 1rem) * 2);\n` +
    `  }\n` +
    `}`
  );
  totalTopRules++;

  sheets.push(parts.join('\n\n'));
}

const out = Buffer.from(sheets.join('\0'), 'utf8');
writeFileSync(OUT_PATH, out);
const sha = createHash('sha256').update(out).digest('hex');
console.log(
  `94-css-syntax fixture.bin: ${out.length} bytes (${sheets.length} CSS3 stylesheets, ${totalTopRules} top-level rules), sha256=${sha}`
);

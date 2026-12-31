#!/usr/bin/env node
// Deterministic generator for 280-cvss-score benchmark fixture ("CVS1")
// + independent JS oracle matching `cvss 3.0.0` (v2.0, v3.0, v3.1, v4.0).
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(__dirname, 'fixture.bin');

const TOTAL_COUNT = 3_200;
const INVALID_TARGET = 320; // exact 10% malformed
const VALID_TARGET = TOTAL_COUNT - INVALID_TARGET; // 2,880 valid

// Mulberry32 deterministic PRNG (no Math.random, no clock).
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0);
  };
}

// ---------------------------------------------------------------------------
// Independent Oracle matching `cvss 3.0.0` (v2.0 + v3.0/v3.1 + v4.0)
// ---------------------------------------------------------------------------

function roundRust(x) {
  const w = Math.trunc(x);
  const f = x - w;
  return f >= 0.5 ? w + 1 : f <= -0.5 ? w - 1 : w;
}

function roundupV2(x) {
  return roundRust((x + 1e-6) * 10.0) / 10.0;
}

function roundupV3(x, minor) {
  if (minor === 0) return Math.ceil(x * 10.0) / 10.0;
  if (x <= 0.0) return 0.0;
  const si = Math.trunc(x * 100_000.0);
  if (si % 10_000 === 0) return si / 100_000.0;
  return (Math.floor(si / 10_000.0) + 1.0) / 10.0;
}

function roundV4(x) {
  const c = x < 0.0 ? 0.0 : x > 10.0 ? 10.0 : x;
  return roundRust((c + 1e-6) * 10.0) / 10.0;
}

function sevV3(s) {
  if (s < 0.1) return 0;
  if (s < 4.0) return 1;
  if (s < 7.0) return 2;
  if (s < 9.0) return 3;
  return 4;
}

function sevV2(s) {
  if (s < 4.0) return 1;
  if (s < 7.0) return 2;
  return 3;
}

// V2 Oracle (exact case-sensitive keys/values)
const V2_METRICS = {
  AV: { L: 0.395, A: 0.646, N: 1.0 },
  AC: { H: 0.35, M: 0.61, L: 0.71 },
  Au: { M: 0.45, S: 0.56, N: 0.704 },
  C: { N: 0.0, P: 0.275, C: 0.660 },
  I: { N: 0.0, P: 0.275, C: 0.660 },
  A: { N: 0.0, P: 0.275, C: 0.660 },
  E: { U: 0.85, POC: 0.9, F: 0.95, H: 1.0, ND: 1.0 },
  RL: { OF: 0.87, TF: 0.90, W: 0.95, U: 1.0, ND: 1.0 },
  RC: { UC: 0.90, UR: 0.95, C: 1.0, ND: 1.0 },
  CDP: { N: 0.0, L: 0.1, LM: 0.3, MH: 0.4, H: 0.5, ND: 0.0 },
  TD: { N: 0.0, L: 0.25, M: 0.75, H: 1.0, ND: 1.0 },
  CR: { L: 0.5, M: 1.0, H: 1.51, ND: 1.0 },
  IR: { L: 0.5, M: 1.0, H: 1.51, ND: 1.0 },
  AR: { L: 0.5, M: 1.0, H: 1.51, ND: 1.0 },
};
const V2_ORDER = ['AV', 'AC', 'Au', 'C', 'I', 'A', 'E', 'RL', 'RC', 'CDP', 'TD', 'CR', 'IR', 'AR'];

function oracleParseV2(s) {
  const parts = s.split('/');
  const map = new Map();
  for (const comp of parts) {
    const kv = comp.split(':');
    if (kv.length !== 2) return null;
    const [k, v] = kv;
    const tbl = V2_METRICS[k];
    if (!tbl || tbl[v] === undefined) return null;
    if (map.has(k)) return null;
    map.set(k, v);
  }
  for (const req of ['AV', 'AC', 'Au', 'C', 'I', 'A']) {
    if (!map.has(req)) return null;
  }
  const av = V2_METRICS.AV[map.get('AV')];
  const ac = V2_METRICS.AC[map.get('AC')];
  const au = V2_METRICS.Au[map.get('Au')];
  const c = V2_METRICS.C[map.get('C')];
  const i = V2_METRICS.I[map.get('I')];
  const a = V2_METRICS.A[map.get('A')];
  const exp = 20.0 * av * ac * au;
  const imp = 10.41 * (1.0 - (1.0 - c) * (1.0 - i) * (1.0 - a));
  const fImp = imp === 0.0 ? 0.0 : 1.176;
  const raw = roundupV2(((0.6 * imp) + (0.4 * exp) - 1.5) * fImp);
  const score = Math.max(raw, 0.0);
  const out = [];
  for (const k of V2_ORDER) {
    if (map.has(k)) out.push(`${k}:${map.get(k)}`);
  }
  return {
    tenths: BigInt(roundRust(score * 10.0)),
    sev: BigInt(sevV2(score)),
    formatted: out.join('/'),
  };
}

// V3 Oracle
const V3_AV = { P: 0.20, L: 0.55, A: 0.62, N: 0.85 };
const V3_AC = { H: 0.44, L: 0.77 };
const V3_PR_U = { H: 0.27, L: 0.62, N: 0.85 };
const V3_PR_C = { H: 0.50, L: 0.68, N: 0.85 };
const V3_UI = { R: 0.62, N: 0.85 };
const V3_S = { U: 0, C: 1 };
const V3_IMP = { N: 0.0, L: 0.22, H: 0.56 };
const V3_E = { X: 1, H: 1, F: 1, P: 1, U: 1 };
const V3_RL = { X: 1, U: 1, W: 1, T: 1, O: 1 };
const V3_RC = { X: 1, C: 1, R: 1, U: 1 };
const V3_REQ = { X: 1, L: 1, M: 1, H: 1 };
const V3_VALID = {
  AV: V3_AV, AC: V3_AC, PR: V3_PR_U, UI: V3_UI, S: V3_S,
  C: V3_IMP, I: V3_IMP, A: V3_IMP,
  E: V3_E, RL: V3_RL, RC: V3_RC,
  CR: V3_REQ, IR: V3_REQ, AR: V3_REQ,
  MAV: { X: 1, ...V3_AV }, MAC: { X: 1, ...V3_AC }, MPR: { X: 1, ...V3_PR_U },
  MUI: { X: 1, ...V3_UI }, MS: { X: 1, ...V3_S },
  MC: { X: 1, ...V3_IMP }, MI: { X: 1, ...V3_IMP }, MA: { X: 1, ...V3_IMP },
};
const V3_ORDER = [
  'AV', 'AC', 'PR', 'UI', 'S', 'C', 'I', 'A',
  'E', 'RL', 'RC', 'CR', 'IR', 'AR',
  'MAV', 'MAC', 'MPR', 'MUI', 'MS', 'MC', 'MI', 'MA',
];

function oracleParseV3(s, expectedMinor) {
  const parts = s.split('/');
  const first = parts[0].split(':');
  if (first.length !== 2 || first[0] !== 'CVSS') return null;
  if (first[1] !== `3.${expectedMinor}`) return null;
  const map = new Map();
  for (let idx = 1; idx < parts.length; idx++) {
    const kv = parts[idx].split(':');
    if (kv.length !== 2) return null;
    const k = kv[0].toUpperCase();
    const v = kv[1].toUpperCase();
    const tbl = V3_VALID[k];
    if (!tbl || tbl[v] === undefined) return null;
    if (map.has(k)) return null;
    map.set(k, v);
  }
  const sc = map.get('S') === 'C';
  const av = map.has('AV') ? V3_AV[map.get('AV')] : 0.0;
  const ac = map.has('AC') ? V3_AC[map.get('AC')] : 0.0;
  const ui = map.has('UI') ? V3_UI[map.get('UI')] : 0.0;
  const pr = map.has('PR') ? (sc ? V3_PR_C[map.get('PR')] : V3_PR_U[map.get('PR')]) : 0.0;
  const c = map.has('C') ? V3_IMP[map.get('C')] : 0.0;
  const i = map.has('I') ? V3_IMP[map.get('I')] : 0.0;
  const a = map.has('A') ? V3_IMP[map.get('A')] : 0.0;
  const exp = 8.22 * av * ac * pr * ui;
  const iss = 1.0 - Math.abs((1.0 - c) * (1.0 - i) * (1.0 - a));
  const issScoped = !sc ? 6.42 * iss : (7.52 * (iss - 0.029)) - (3.25 * Math.pow(iss - 0.02, 15.0));
  const raw = issScoped <= 0.0 ? 0.0 : !sc ? Math.min(issScoped + exp, 10.0) : Math.min(1.08 * (issScoped + exp), 10.0);
  const score = roundupV3(raw, expectedMinor);
  const out = [`CVSS:3.${expectedMinor}`];
  for (const k of V3_ORDER) {
    if (map.has(k)) out.push(`${k}:${map.get(k)}`);
  }
  return {
    tenths: BigInt(roundRust(score * 10.0)),
    sev: BigInt(sevV3(score)),
    formatted: out.join('/'),
  };
}

// V4 Oracle (official FIRST 270-entry MacroVector lookup table + exact nested-loop scoring)
const V4_TABLE = [
  10.0, 9.9, 9.8, 9.5, 9.5, 9.2, 10.0, 9.6, 9.3, 8.7, 9.1, 8.1,
  9.3, 9.0, 8.9, 8.0, 8.1, 6.8, 9.8, 9.5, 9.5, 9.2, 9.0, 8.4,
  9.3, 9.2, 8.9, 8.1, 8.1, 6.5, 8.8, 8.0, 7.8, 7.0, 6.9, 4.8,
  -1.0, 9.2, -1.0, 8.2, -1.0, 7.2, -1.0, 7.9, -1.0, 6.9, -1.0, 5.0,
  -1.0, 6.9, -1.0, 5.5, -1.0, 2.7, 9.9, 9.7, 9.5, 9.2, 9.2, 8.5,
  9.5, 9.1, 9.0, 8.3, 8.4, 7.1, 9.2, 8.1, 8.2, 7.1, 7.2, 5.3,
  9.5, 9.3, 9.2, 8.5, 8.5, 7.3, 9.2, 8.2, 8.0, 7.2, 7.0, 5.9,
  8.4, 7.0, 7.1, 5.2, 5.0, 3.0, -1.0, 8.6, -1.0, 7.5, -1.0, 5.2,
  -1.0, 7.1, -1.0, 5.2, -1.0, 2.9, -1.0, 6.3, -1.0, 2.9, -1.0, 1.7,
  9.8, 9.5, 9.4, 8.7, 9.1, 8.1, 9.4, 8.9, 8.6, 7.4, 7.7, 6.4,
  8.7, 7.5, 7.4, 6.3, 6.3, 4.9, 9.4, 8.9, 8.8, 7.7, 7.6, 6.7,
  8.6, 7.6, 7.4, 5.8, 5.9, 5.0, 7.2, 5.7, 5.7, 5.2, 5.2, 2.5,
  -1.0, 8.3, -1.0, 7.0, -1.0, 5.4, -1.0, 6.5, -1.0, 5.8, -1.0, 2.6,
  -1.0, 5.3, -1.0, 2.1, -1.0, 1.3, 9.5, 9.0, 8.8, 7.6, 7.6, 7.0,
  9.0, 7.7, 7.5, 6.2, 6.1, 5.3, 7.7, 6.6, 6.8, 5.9, 5.2, 3.0,
  8.9, 7.8, 7.6, 6.7, 6.2, 5.8, 7.4, 5.9, 5.7, 5.7, 4.7, 2.3,
  6.1, 5.2, 5.7, 2.9, 2.4, 1.6, -1.0, 7.1, -1.0, 5.9, -1.0, 3.0,
  -1.0, 5.8, -1.0, 2.6, -1.0, 1.5, -1.0, 2.3, -1.0, 1.3, -1.0, 0.6,
  9.3, 8.7, 8.6, 7.2, 7.5, 5.8, 8.6, 7.4, 7.4, 6.1, 5.6, 3.4,
  7.0, 5.4, 5.2, 4.0, 4.0, 2.2, 8.5, 7.5, 7.4, 5.5, 6.2, 5.1,
  7.2, 5.7, 5.5, 4.1, 4.6, 1.9, 5.3, 3.6, 3.4, 1.9, 1.9, 0.8,
  -1.0, 6.4, -1.0, 5.1, -1.0, 2.0, -1.0, 4.7, -1.0, 2.1, -1.0, 1.1,
  -1.0, 2.4, -1.0, 0.9, -1.0, 0.4, 8.8, 7.5, 7.3, 5.3, 6.0, 5.0,
  7.3, 5.5, 5.9, 4.0, 4.1, 2.0, 5.4, 4.3, 4.5, 2.2, 2.0, 1.1,
  7.5, 5.5, 5.8, 4.5, 4.0, 2.1, 6.1, 5.1, 4.8, 1.8, 2.0, 0.9,
  4.6, 1.8, 1.7, 0.7, 0.8, 0.2, -1.0, 5.3, -1.0, 2.4, -1.0, 1.4,
  -1.0, 2.4, -1.0, 1.2, -1.0, 0.5, -1.0, 1.0, -1.0, 0.3, -1.0, 0.1,
];
function v4Lkp(e1, e2, e3, e4, e5, e6) {
  if (e1 > 2 || e2 > 1 || e3 > 2 || e4 > 2 || e5 > 2 || e6 > 1) return undefined;
  const v = V4_TABLE[((((e1 * 2 + e2) * 3 + e3) * 3 + e4) * 3 + e5) * 2 + e6];
  return v < 0 ? undefined : v;
}
const V4_MAX_C = {
  eq1: { 0: ['AV:N/PR:N/UI:N/'], 1: ['AV:A/PR:N/UI:N/', 'AV:N/PR:L/UI:N/', 'AV:N/PR:N/UI:P/'], 2: ['AV:P/PR:N/UI:N/', 'AV:A/PR:L/UI:P/'] },
  eq2: { 0: ['AC:L/AT:N/'], 1: ['AC:H/AT:N/', 'AC:L/AT:P/'] },
  eq36: {
    '00': ['VC:H/VI:H/VA:H/CR:H/IR:H/AR:H/'],
    '01': ['VC:H/VI:H/VA:L/CR:M/IR:M/AR:H/', 'VC:H/VI:H/VA:H/CR:M/IR:M/AR:M/'],
    '10': ['VC:L/VI:H/VA:H/CR:H/IR:H/AR:H/', 'VC:H/VI:L/VA:H/CR:H/IR:H/AR:H/'],
    '11': [
      'VC:L/VI:H/VA:L/CR:H/IR:M/AR:H/',
      'VC:L/VI:H/VA:H/CR:H/IR:M/AR:M/',
      'VC:H/VI:L/VA:H/CR:M/IR:H/AR:M/',
      'VC:H/VI:L/VA:L/CR:M/IR:H/AR:H/',
      'VC:L/VI:L/VA:H/CR:H/IR:H/AR:M/',
    ],
    '21': ['VC:L/VI:L/VA:L/CR:H/IR:H/AR:H/'],
  },
  eq4: { 0: ['SC:H/SI:S/SA:S/'], 1: ['SC:H/SI:H/SA:H/'], 2: ['SC:L/SI:L/SA:L/'] },
  eq5: { 0: ['E:A/'], 1: ['E:P/'], 2: ['E:U/'] },
};
const V4_MAX_SEV = {
  eq1: [1, 4, 5],
  eq2: [1, 2],
  eq36: { '00': 7, '01': 6, '10': 8, '11': 8, '21': 10 },
  eq4: [6, 5, 4],
};
const V4_LVL = {
  AV: { N: 0.0, A: 0.1, L: 0.2, P: 0.3 },
  PR: { N: 0.0, L: 0.1, H: 0.2 },
  UI: { N: 0.0, P: 0.1, A: 0.2 },
  AC: { L: 0.0, H: 0.1 },
  AT: { N: 0.0, P: 0.1 },
  VC: { H: 0.0, L: 0.1, N: 0.2 },
  VI: { H: 0.0, L: 0.1, N: 0.2 },
  VA: { H: 0.0, L: 0.1, N: 0.2 },
  SC: { H: 0.1, L: 0.2, N: 0.3 },
  SI: { S: 0.0, H: 0.1, L: 0.2, N: 0.3 },
  SA: { S: 0.0, H: 0.1, L: 0.2, N: 0.3 },
  CR: { H: 0.0, M: 0.1, L: 0.2 },
  IR: { H: 0.0, M: 0.1, L: 0.2 },
  AR: { H: 0.0, M: 0.1, L: 0.2 },
};
const V4_VALID = {
  AV: { N: 'N', A: 'A', L: 'L', P: 'P' },
  AC: { L: 'L', H: 'H' },
  AT: { N: 'N', P: 'P' },
  PR: { N: 'N', L: 'L', H: 'H' },
  UI: { N: 'N', P: 'P', A: 'A' },
  VC: { H: 'H', L: 'L', N: 'N' },
  VI: { H: 'H', L: 'L', N: 'N' },
  VA: { H: 'H', L: 'L', N: 'N' },
  SC: { H: 'H', L: 'L', N: 'N' },
  SI: { H: 'H', L: 'L', N: 'N' },
  SA: { H: 'H', L: 'L', N: 'N' },
  E: { X: 'X', A: 'A', P: 'P', U: 'U' },
  CR: { X: 'X', H: 'H', M: 'M', L: 'L' },
  IR: { X: 'X', H: 'H', M: 'M', L: 'L' },
  AR: { X: 'X', H: 'H', M: 'M', L: 'L' },
  MAV: { X: 'X', N: 'N', A: 'A', L: 'L', P: 'P' },
  MAC: { X: 'X', L: 'L', H: 'H' },
  MAT: { X: 'X', N: 'N', P: 'P' },
  MPR: { X: 'X', N: 'N', L: 'L', H: 'H' },
  MUI: { X: 'X', N: 'N', P: 'P', A: 'A' },
  MVC: { X: 'X', H: 'H', L: 'L', N: 'N' },
  MVI: { X: 'X', H: 'H', L: 'L', N: 'N' },
  MVA: { X: 'X', H: 'H', L: 'L', N: 'N' },
  MSC: { X: 'X', H: 'H', L: 'L', N: 'N' },
  MSI: { X: 'X', S: 'S', H: 'H', L: 'L', N: 'N' },
  MSA: { X: 'X', S: 'S', H: 'H', L: 'L', N: 'N' },
  S: { X: 'X', N: 'N', P: 'P' },
  AU: { X: 'X', N: 'N', Y: 'Y' },
  R: { X: 'X', A: 'A', U: 'U', I: 'I' },
  V: { X: 'X', D: 'D', C: 'C' },
  RE: { X: 'X', L: 'L', M: 'M', H: 'H' },
  U: { X: 'X', CLEAR: 'Clear', GREEN: 'Green', AMBER: 'Amber', RED: 'Red' },
};
const V4_ORDER = [
  'AV', 'AC', 'AT', 'PR', 'UI', 'VC', 'VI', 'VA', 'SC', 'SI', 'SA',
  'E', 'CR', 'IR', 'AR',
  'MAV', 'MAC', 'MAT', 'MPR', 'MUI', 'MVC', 'MVI', 'MVA', 'MSC', 'MSI', 'MSA',
  'S', 'AU', 'R', 'V', 'RE', 'U',
];
const V4_MANDATORY = ['AV', 'AC', 'AT', 'PR', 'UI', 'VC', 'VI', 'VA', 'SC', 'SI', 'SA'];

function oracleParseV4(s) {
  const parts = s.split('/');
  const first = parts[0].split(':');
  if (first.length !== 2 || first[0] !== 'CVSS' || first[1] !== '4.0') return null;
  const map = new Map();
  for (let idx = 1; idx < parts.length; idx++) {
    const kv = parts[idx].split(':');
    if (kv.length !== 2) return null;
    const k = kv[0].toUpperCase();
    const v = kv[1].toUpperCase();
    const tbl = V4_VALID[k];
    if (!tbl || tbl[v] === undefined) return null;
    if (map.has(k)) return null;
    map.set(k, v);
  }
  for (const req of V4_MANDATORY) {
    if (!map.has(req)) return null;
  }
  const mg = (b, mod) => (map.has(mod) && map.get(mod) !== 'X') ? map.get(mod) : map.get(b);
  const sv = {
    AV: mg('AV', 'MAV'), AC: mg('AC', 'MAC'), AT: mg('AT', 'MAT'), PR: mg('PR', 'MPR'), UI: mg('UI', 'MUI'),
    VC: mg('VC', 'MVC'), VI: mg('VI', 'MVI'), VA: mg('VA', 'MVA'),
    SC: mg('SC', 'MSC'), SI: mg('SI', 'MSI'), SA: mg('SA', 'MSA'),
    E: (map.has('E') && map.get('E') !== 'X') ? map.get('E') : 'A',
    CR: (map.has('CR') && map.get('CR') !== 'X') ? map.get('CR') : 'H',
    IR: (map.has('IR') && map.get('IR') !== 'X') ? map.get('IR') : 'H',
    AR: (map.has('AR') && map.get('AR') !== 'X') ? map.get('AR') : 'H',
  };
  let score = 0.0;
  if (!(sv.VC === 'N' && sv.VI === 'N' && sv.VA === 'N' && sv.SC === 'N' && sv.SI === 'N' && sv.SA === 'N')) {
    const eq1 = (sv.AV === 'N' && sv.PR === 'N' && sv.UI === 'N') ? 0
      : ((sv.AV === 'N' || sv.PR === 'N' || sv.UI === 'N') && sv.AV !== 'P') ? 1 : 2;
    const eq2 = (sv.AC === 'L' && sv.AT === 'N') ? 0 : 1;
    const eq3 = (sv.VC === 'H' && sv.VI === 'H') ? 0
      : (sv.VC === 'H' || sv.VI === 'H' || sv.VA === 'H') ? 1 : 2;
    const eq4 = (sv.SI === 'S' || sv.SA === 'S') ? 0
      : (sv.SC === 'H' || sv.SI === 'H' || sv.SA === 'H') ? 1 : 2;
    const eq5 = sv.E === 'A' ? 0 : sv.E === 'P' ? 1 : 2;
    const eq6 = ((sv.CR === 'H' && sv.VC === 'H') || (sv.IR === 'H' && sv.VI === 'H') || (sv.AR === 'H' && sv.VA === 'H')) ? 0 : 1;
    const value = v4Lkp(eq1, eq2, eq3, eq4, eq5, eq6);
    const l1 = v4Lkp(eq1 + 1, eq2, eq3, eq4, eq5, eq6);
    const l2 = v4Lkp(eq1, eq2 + 1, eq3, eq4, eq5, eq6);
    let l36;
    if (eq3 === 1 && eq6 === 1) l36 = v4Lkp(eq1, eq2, eq3 + 1, eq4, eq5, eq6);
    else if (eq3 === 0 && eq6 === 1) l36 = v4Lkp(eq1, eq2, eq3 + 1, eq4, eq5, eq6);
    else if (eq3 === 1 && eq6 === 0) l36 = v4Lkp(eq1, eq2, eq3, eq4, eq5, eq6 + 1);
    else if (eq3 === 0 && eq6 === 0) {
      const left = v4Lkp(eq1, eq2, eq3, eq4, eq5, eq6 + 1);
      const right = v4Lkp(eq1, eq2, eq3 + 1, eq4, eq5, eq6);
      l36 = left > right ? left : right;
    } else l36 = v4Lkp(eq1, eq2, eq3 + 1, eq4, eq5, eq6);
    const l4 = v4Lkp(eq1, eq2, eq3, eq4 + 1, eq5, eq6);
    const l5 = v4Lkp(eq1, eq2, eq3, eq4, eq5 + 1, eq6);

    let dist = null;
    outer: for (const s1 of V4_MAX_C.eq1[eq1])
      for (const s2 of V4_MAX_C.eq2[eq2])
        for (const s36 of V4_MAX_C.eq36[`${eq3}${eq6}`])
          for (const s4 of V4_MAX_C.eq4[eq4])
            for (const s5 of V4_MAX_C.eq5[eq5]) {
              const mv2 = {};
              for (const p of (s1 + s2 + s36 + s4 + s5).slice(0, -1).split('/')) {
                const [kk, vv] = p.split(':');
                mv2[kk] = vv;
              }
              const d = {};
              let ok = true;
              for (const k of ['AV', 'PR', 'UI', 'AC', 'AT', 'VC', 'VI', 'VA', 'SC', 'SI', 'SA', 'CR', 'IR', 'AR']) {
                d[k] = V4_LVL[k][sv[k]] - V4_LVL[k][mv2[k]];
                if (d[k] < 0) ok = false;
              }
              if (ok) { dist = d; break outer; }
            }
    const c1 = dist.AV + dist.PR + dist.UI;
    const c2 = dist.AC + dist.AT;
    const c36 = dist.VC + dist.VI + dist.VA + dist.CR + dist.IR + dist.AR;
    const c4 = dist.SC + dist.SI + dist.SA;
    let n = 0;
    let sum = 0.0;
    if (l1 !== undefined) { n++; sum += (value - l1) * (c1 / (V4_MAX_SEV.eq1[eq1] * 0.1)); }
    if (l2 !== undefined) { n++; sum += (value - l2) * (c2 / (V4_MAX_SEV.eq2[eq2] * 0.1)); }
    if (l36 !== undefined) { n++; sum += (value - l36) * (c36 / (V4_MAX_SEV.eq36[`${eq3}${eq6}`] * 0.1)); }
    if (l4 !== undefined) { n++; sum += (value - l4) * (c4 / (V4_MAX_SEV.eq4[eq4] * 0.1)); }
    if (l5 !== undefined) { n++; }
    score = roundV4(value - (n === 0 ? 0.0 : sum / n));
  }
  const out = ['CVSS:4.0'];
  for (const k of V4_ORDER) {
    if (map.has(k)) out.push(`${k}:${V4_VALID[k][map.get(k)]}`);
  }
  return {
    tenths: BigInt(roundRust(score * 10.0)),
    sev: BigInt(sevV3(score)),
    formatted: out.join('/'),
  };
}

function oracleParseUnified(s) {
  const slashIdx = s.indexOf('/');
  if (slashIdx === -1) return null;
  const id = s.slice(0, slashIdx);
  const colonIdx = id.indexOf(':');
  if (colonIdx === -1) return null;
  const prefix = id.slice(0, colonIdx);
  const version = id.slice(colonIdx + 1);
  const dotIdx = version.indexOf('.');
  if (dotIdx === -1) {
    return oracleParseV2(s);
  }
  if (prefix !== 'CVSS') return null;
  const maj = version.slice(0, dotIdx);
  const min = version.slice(dotIdx + 1);
  if (maj === '3' && min === '0') return oracleParseV3(s, 0);
  if (maj === '3' && min === '1') return oracleParseV3(s, 1);
  if (maj === '4' && min === '0') return oracleParseV4(s);
  return null;
}

// ---------------------------------------------------------------------------
// Fixture Record Generation (Curated FIRST CVEs + Stratified Mix + 10% Invalid)
// ---------------------------------------------------------------------------

const rng = mulberry32(0x280c_7551);
const pick = (arr) => arr[rng() % arr.length];

const validRecords = [];

// 1. Curated official FIRST & upstream vectors
const curatedValid = [
  'CVSS:3.1/AV:N/AC:L/PR:N/UI:R/S:C/C:L/I:L/A:N',
  'CVSS:3.0/AV:N/AC:L/PR:N/UI:R/S:C/C:L/I:L/A:N',
  'CVSS:3.1/AV:N/AC:L/PR:L/UI:N/S:C/C:L/I:L/A:N',
  'CVSS:3.1/AV:N/AC:H/PR:N/UI:R/S:U/C:L/I:N/A:N',
  'CVSS:3.1/AV:N/AC:L/PR:L/UI:N/S:C/C:H/I:H/A:H',
  'CVSS:3.1/AV:L/AC:L/PR:H/UI:N/S:U/C:L/I:L/A:L',
  'CVSS:3.1/AV:N/AC:L/PR:L/UI:N/S:U/C:H/I:H/A:H',
  'CVSS:3.1/AV:L/AC:L/PR:N/UI:R/S:U/C:H/I:H/A:H',
  'CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:N/A:N',
  'CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:H/A:H',
  'CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:C/C:H/I:H/A:H',
  'CVSS:3.1/AV:N/AC:H/PR:N/UI:N/S:C/C:N/I:H/A:N',
  'CVSS:3.1/AV:P/AC:L/PR:N/UI:N/S:U/C:H/I:H/A:H',
  'CVSS:3.1/AV:A/AC:L/PR:N/UI:N/S:C/C:H/I:N/A:H',
  'CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:C/C:N/I:N/A:N',
  'CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:N/I:N/A:N',
  'CVSS:3.1/AV:P/AC:H/PR:H/UI:R/S:U/C:N/I:N/A:L',
  'CVSS:3.1/AV:P/AC:H/PR:H/UI:R/S:C/C:N/I:N/A:L',
  'CVSS:3.1/AV:A/AC:H/PR:L/UI:N/S:U/C:L/I:L/A:N/E:P/RL:T/RC:R/CR:X/IR:X/AR:H/MAV:X/MAC:H/MPR:X/MUI:R/MS:C/MC:L/MI:X/MA:N',
  'CVSS:3.0/AV:N/AC:L/PR:N/UI:R/S:C/C:H/I:H/A:H',
  'CVSS:4.0/AV:N/AC:L/AT:N/PR:N/UI:N/VC:H/VI:H/VA:H/SC:H/SI:H/SA:H',
  'CVSS:4.0/AV:N/AC:L/AT:N/PR:N/UI:N/VC:N/VI:N/VA:N/SC:N/SI:N/SA:N',
  'CVSS:4.0/AV:N/AC:L/AT:N/PR:N/UI:N/VC:H/VI:H/VA:H/SC:N/SI:N/SA:N',
  'CVSS:4.0/AV:L/AC:L/AT:P/PR:L/UI:N/VC:H/VI:H/VA:H/SC:N/SI:N/SA:N',
  'CVSS:4.0/AV:N/AC:L/AT:N/PR:N/UI:P/VC:N/VI:N/VA:N/SC:L/SI:L/SA:N',
  'CVSS:4.0/AV:N/AC:L/AT:N/PR:N/UI:A/VC:N/VI:N/VA:N/SC:L/SI:L/SA:N',
  'CVSS:4.0/AV:P/AC:H/AT:P/PR:L/UI:P/VC:H/VI:H/VA:H/SC:L/SI:L/SA:L/E:A/S:P/AU:Y/R:A/V:D/RE:L/U:Red',
  'CVSS:4.0/AV:N/AC:L/AT:N/PR:H/UI:N/VC:L/VI:L/VA:N/SC:N/SI:N/SA:N/E:U/CR:L/IR:X/AR:L/MAV:A/MAC:H/MAT:N/MPR:N/MUI:P/MVC:X/MVI:N/MVA:H/MSC:N/MSI:L/MSA:S/S:N/AU:N/R:I/V:C/RE:H/U:Green',
  'CVSS:4.0/AV:N/AC:L/AT:N/PR:N/UI:N/VC:N/VI:H/VA:N/SC:N/SI:N/SA:N/E:P/CR:X/IR:X/AR:X/MAV:X/MAC:X/MAT:X/MPR:X/MUI:X/MVC:X/MVI:X/MVA:X/MSC:X/MSI:X/MSA:X/S:X/AU:X/R:X/V:X/RE:X/U:X',
  'AV:N/AC:L/Au:N/C:C/I:C/A:C',
  'AV:N/AC:L/Au:N/C:N/I:N/A:N',
  'AV:N/AC:L/Au:S/C:C/I:C/A:C/E:F/RL:U/RC:C',
  'AV:N/AC:L/Au:N/C:N/I:N/A:C/E:F/RL:OF/RC:C/CDP:H/TD:H/CR:M/IR:M/AR:H',
  'AV:N/AC:L/Au:N/C:C/I:C/A:C/E:F/RL:OF/RC:C/CDP:H/TD:H/CR:M/IR:M/AR:L',
  'AV:L/AC:H/Au:N/C:C/I:C/A:C/E:POC/RL:OF/RC:C/CDP:H/TD:H/CR:M/IR:M/AR:M',
];
for (const s of curatedValid) validRecords.push(s);

function genV3() {
  const ver = (rng() % 5 === 0) ? '3.0' : '3.1';
  const av = pick(['N', 'A', 'L', 'P']);
  const ac = pick(['L', 'H']);
  const pr = pick(['N', 'L', 'H']);
  const ui = pick(['N', 'R']);
  const sc = pick(['U', 'C']);
  const c = pick(['N', 'L', 'H']);
  const i = pick(['N', 'L', 'H']);
  const a = pick(['N', 'L', 'H']);
  const comps = [`AV:${av}`, `AC:${ac}`, `PR:${pr}`, `UI:${ui}`, `S:${sc}`, `C:${c}`, `I:${i}`, `A:${a}`];
  const mode = rng() % 10;
  if (mode >= 6) {
    comps.push(`E:${pick(['X', 'U', 'P', 'F', 'H'])}`);
    comps.push(`RL:${pick(['X', 'O', 'T', 'W', 'U'])}`);
    comps.push(`RC:${pick(['X', 'U', 'R', 'C'])}`);
  }
  if (mode >= 8) {
    comps.push(`CR:${pick(['X', 'L', 'M', 'H'])}`);
    comps.push(`IR:${pick(['X', 'L', 'M', 'H'])}`);
    comps.push(`AR:${pick(['X', 'L', 'M', 'H'])}`);
    if (rng() % 2 === 0) comps.push(`MAV:${pick(['X', 'N', 'A', 'L', 'P'])}`);
    if (rng() % 2 === 0) comps.push(`MS:${pick(['X', 'U', 'C'])}`);
    if (rng() % 2 === 0) comps.push(`MC:${pick(['X', 'N', 'L', 'H'])}`);
  }
  // Occasionally shuffle order or lowercase to exercise canonicalization
  if (rng() % 8 === 0) {
    for (let k = comps.length - 1; k > 0; k--) {
      const j = rng() % (k + 1);
      [comps[k], comps[j]] = [comps[j], comps[k]];
    }
  }
  let body = comps.join('/');
  if (rng() % 12 === 0) body = body.toLowerCase();
  return `CVSS:${ver}/${body}`;
}

function genV4() {
  const comps = [
    `AV:${pick(['N', 'A', 'L', 'P'])}`,
    `AC:${pick(['L', 'H'])}`,
    `AT:${pick(['N', 'P'])}`,
    `PR:${pick(['N', 'L', 'H'])}`,
    `UI:${pick(['N', 'P', 'A'])}`,
    `VC:${pick(['H', 'L', 'N'])}`,
    `VI:${pick(['H', 'L', 'N'])}`,
    `VA:${pick(['H', 'L', 'N'])}`,
    `SC:${pick(['H', 'L', 'N'])}`,
    `SI:${pick(['H', 'L', 'N'])}`,
    `SA:${pick(['H', 'L', 'N'])}`,
  ];
  const mode = rng() % 10;
  if (mode >= 5) {
    comps.push(`E:${pick(['X', 'A', 'P', 'U'])}`);
  }
  if (mode >= 7) {
    comps.push(`CR:${pick(['X', 'H', 'M', 'L'])}`);
    comps.push(`IR:${pick(['X', 'H', 'M', 'L'])}`);
    comps.push(`AR:${pick(['X', 'H', 'M', 'L'])}`);
    if (rng() % 2 === 0) comps.push(`MAV:${pick(['X', 'N', 'A', 'L', 'P'])}`);
    if (rng() % 2 === 0) comps.push(`MVC:${pick(['X', 'H', 'L', 'N'])}`);
    if (rng() % 2 === 0) comps.push(`MSI:${pick(['X', 'S', 'H', 'L', 'N'])}`);
    if (rng() % 2 === 0) comps.push(`MSA:${pick(['X', 'S', 'H', 'L', 'N'])}`);
  }
  if (mode === 9) {
    comps.push(`S:${pick(['X', 'N', 'P'])}`);
    comps.push(`AU:${pick(['X', 'N', 'Y'])}`);
    comps.push(`R:${pick(['X', 'A', 'U', 'I'])}`);
    comps.push(`U:${pick(['X', 'Clear', 'Green', 'Amber', 'Red'])}`);
  }
  return `CVSS:4.0/${comps.join('/')}`;
}

function genV2() {
  const comps = [
    `AV:${pick(['L', 'A', 'N'])}`,
    `AC:${pick(['H', 'M', 'L'])}`,
    `Au:${pick(['M', 'S', 'N'])}`,
    `C:${pick(['N', 'P', 'C'])}`,
    `I:${pick(['N', 'P', 'C'])}`,
    `A:${pick(['N', 'P', 'C'])}`,
  ];
  const mode = rng() % 6;
  if (mode >= 3) {
    comps.push(`E:${pick(['U', 'POC', 'F', 'H', 'ND'])}`);
    comps.push(`RL:${pick(['OF', 'TF', 'W', 'U', 'ND'])}`);
    comps.push(`RC:${pick(['UC', 'UR', 'C', 'ND'])}`);
  }
  if (mode >= 5) {
    comps.push(`CDP:${pick(['N', 'L', 'LM', 'MH', 'H', 'ND'])}`);
    comps.push(`TD:${pick(['N', 'L', 'M', 'H', 'ND'])}`);
    comps.push(`CR:${pick(['L', 'M', 'H', 'ND'])}`);
  }
  return comps.join('/');
}

// Fill remaining valid records: ~50% v3, ~38% v4, ~12% v2
while (validRecords.length < VALID_TARGET) {
  const r = rng() % 100;
  if (r < 50) validRecords.push(genV3());
  else if (r < 88) validRecords.push(genV4());
  else validRecords.push(genV2());
}

// 2. Malformed / invalid vectors (exact 10% = 320 records)
const invalidTemplates = [
  '',
  'garbage',
  'CVSS:3.1',
  'CVSS:5.0/AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:H/A:H',
  'CVSS:3.2/AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:H/A:H',
  'CVSS:2.0/AV:N/AC:L/Au:N/C:C/I:C/A:C',
  'CVSS:4.1/AV:N/AC:L/AT:N/PR:N/UI:N/VC:H/VI:H/VA:H/SC:N/SI:N/SA:N',
  'CSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:H/A:H',
  'cvss:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:H/A:H',
  'CSS:4.0/AV:N/AC:L/AT:N/PR:H/UI:N/VC:L/VI:L/VA:N/SC:N/SI:N/SA:N',
  'CVSS:3.1/AV:Z/AC:L/PR:N/UI:N/S:U/C:H/I:H/A:H',
  'CVSS:3.1/AV:N/AC:L/PR:N/UI:R/S:C/C:L/I:L/A:N/AV:L',
  'CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:H/A:H/',
  'CVSS:3.1/AV:N:X/AC:L/PR:N/UI:N/S:U/C:H/I:H/A:H',
  'CVSS:3.1/AVN/AC:L/PR:N/UI:N/S:U/C:H/I:H/A:H',
  'CVSS:3.1/ZZ:H/AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:H/A:H',
  'CVSS:3.1/MAV:Q/AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:H/A:H',
  'CVSS:4.0/AV:F/AC:L/AT:N/PR:N/UI:N/VC:N/VI:L/VA:N/SC:N/SI:N/SA:N',
  'CVSS:4.0/AV:N/AT:N/PR:H/UI:N/VC:L/VI:L/VA:N/SC:N/SI:N/SA:N',
  'CVSS:4.0/AV:N/AC:L/AT:N/PR:H/UI:N/VC:L/VI:L/VA:N/SC:N/SI:N/SA:N/AV:A',
  'CVSS:4.0/AV:N/AC:L/AT:N/PR:N/UI:N/VC:H/VI:H/VA:H/SC:N/SI:N/SA:N/U:Purple',
  'CVSS:4.0/AV:N/AC:L/AT:N/PR:N/UI:N/VC:H/VI:H/VA:H/SC:N/SI:N/SA:N/QQ:X',
  'AV:N/AC:L/AU:N/C:C/I:C/A:C',
  'AV:N/AC:L/Au:N/C:C/I:C',
  'AV:N/AC:L/Au:N/C:C/I:C/A:C/AV:L',
  'AV:X/AC:L/Au:N/C:C/I:C/A:C',
];

const invalidRecords = [];
for (let i = 0; i < INVALID_TARGET; i++) {
  invalidRecords.push(invalidTemplates[i % invalidTemplates.length]);
}

// Combine and deterministically Fisher-Yates shuffle
const allRecords = [...validRecords, ...invalidRecords];
for (let i = allRecords.length - 1; i > 0; i--) {
  const j = rng() % (i + 1);
  [allRecords[i], allRecords[j]] = [allRecords[j], allRecords[i]];
}

// ---------------------------------------------------------------------------
// Oracle Parity Pass + FNV-1a 64-bit Checksum
// ---------------------------------------------------------------------------

const MASK64 = (1n << 64n) - 1n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const FNV_PRIME = 0x0100000001b3n;
const REJECTED = 0xdeadbeefdeadbeefn;

const mix = (h, v) => ((h ^ v) * FNV_PRIME) & MASK64;
function foldBytes(h, buf) {
  for (let i = 0; i < buf.length; i++) {
    h = ((h ^ BigInt(buf[i])) * FNV_PRIME) & MASK64;
  }
  return h;
}

let h = FNV_OFFSET;
let okCount = 0n;
let errCount = 0n;
const sevCounts = [0, 0, 0, 0, 0];
const verCounts = { v2: 0, v30: 0, v31: 0, v40: 0 };

const encodedRecords = [];
for (const rec of allRecords) {
  const rawBuf = Buffer.from(rec, 'utf8');
  if (rawBuf.length > 255) throw new Error(`Record too long (${rawBuf.length}): ${rec}`);
  encodedRecords.push(rawBuf);

  const res = oracleParseUnified(rec);
  if (res !== null) {
    okCount += 1n;
    sevCounts[Number(res.sev)]++;
    if (res.formatted.startsWith('CVSS:3.0/')) verCounts.v30++;
    else if (res.formatted.startsWith('CVSS:3.1/')) verCounts.v31++;
    else if (res.formatted.startsWith('CVSS:4.0/')) verCounts.v40++;
    else verCounts.v2++;

    h = mix(h, 1n);
    h = mix(h, res.tenths);
    h = mix(h, res.sev);
    const fmtBuf = Buffer.from(res.formatted, 'utf8');
    h = foldBytes(mix(h, BigInt(fmtBuf.length)), fmtBuf);
  } else {
    errCount += 1n;
    h = mix(h, 0n);
  }
}

if (Number(okCount) !== VALID_TARGET || Number(errCount) !== INVALID_TARGET) {
  throw new Error(`Count mismatch: ok=${okCount} (want ${VALID_TARGET}), err=${errCount} (want ${INVALID_TARGET})`);
}

h = mix(h, okCount);
h = mix(h, errCount);
if (h === REJECTED) h ^= 1n;

// Write binary bundle "CVS1"
let totalBytes = 16;
for (const b of encodedRecords) totalBytes += 1 + b.length;
const out = Buffer.alloc(totalBytes);
out.write('CVS1', 0, 'ascii');
out.writeUInt32LE(TOTAL_COUNT, 4);
out.writeUInt32LE(VALID_TARGET, 8);
out.writeUInt32LE(0, 12);
let pos = 16;
for (const b of encodedRecords) {
  out[pos++] = b.length;
  b.copy(out, pos);
  pos += b.length;
}

writeFileSync(OUT_PATH, out);
const sha256 = createHash('sha256').update(out).digest('hex');

console.log(`Generated ${OUT_PATH}`);
console.log(`  size_bytes : ${out.length} (${(out.length / 1024).toFixed(2)} KiB)`);
console.log(`  sha256     : ${sha256}`);
console.log(`  records    : ${TOTAL_COUNT} (ok=${okCount}, err=${errCount})`);
console.log(`  versions   : v2.0=${verCounts.v2}, v3.0=${verCounts.v30}, v3.1=${verCounts.v31}, v4.0=${verCounts.v40}`);
console.log(`  severities : none=${sevCounts[0]}, low=${sevCounts[1]}, med=${sevCounts[2]}, high=${sevCounts[3]}, crit=${sevCounts[4]}`);
console.log(`  fnv1a_hex  : 0x${h.toString(16).padStart(16, '0')}`);
console.log(`  fnv1a_dec  : ${h.toString(10)}`);

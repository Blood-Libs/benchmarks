#!/usr/bin/env node
// Deterministic RFC 7644 §3.4.2.2 SCIM 2.0 Filter benchmark fixture generator for 85-ldap-scim.
// Format: NUL-separated (0x00) UTF-8 RFC 7644 §3.4.2.2 SCIM 2.0 filter expressions (no trailing NUL).
// Covers all 10 operators (pr/eq/ne/co/sw/ew/gt/ge/lt/le with mixed case), URN schema-prefixed paths,
// dotted sub-attributes, JSON scalar literals (strings with escapes & UTF-8, integers, booleans, null),
// ValuePath expressions (`attr[valFilter]`), `not (...)`, `and`/`or` precedence, and multi-term chains.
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

const rng = mulberry32(0x855c1a01);
const pick = (arr) => arr[Math.floor(rng() * arr.length)];
const randInt = (lo, hi) => lo + Math.floor(rng() * (hi - lo + 1));

const CORE_USER = 'urn:ietf:params:scim:schemas:core:2.0:User';
const ENT_USER = 'urn:ietf:params:scim:schemas:extension:enterprise:2.0:User';
const CORE_GROUP = 'urn:ietf:params:scim:schemas:core:2.0:Group';

const STR_ATTRS = [
  'userName',
  'displayName',
  'nickName',
  'title',
  'userType',
  'preferredLanguage',
  'locale',
  'timezone',
  'externalId',
  'name.familyName',
  'name.givenName',
  'name.middleName',
  'meta.resourceType',
  'meta.created',
  'meta.lastModified',
  `${CORE_USER}:userName`,
  `${CORE_USER}:name.familyName`,
  `${ENT_USER}:department`,
  `${ENT_USER}:division`,
  `${ENT_USER}:organization`,
  `${ENT_USER}:costCenter`,
  `${ENT_USER}:employeeNumber`,
  `${ENT_USER}:manager.displayName`,
  `${ENT_USER}:manager.value`,
  `${CORE_GROUP}:displayName`,
];

const PRESENCE_ATTRS = [
  'title',
  'nickName',
  'profileUrl',
  'externalId',
  'name.honorificPrefix',
  'meta.location',
  `${ENT_USER}:manager.value`,
  `${ENT_USER}:costCenter`,
];

const STR_VALUES = [
  'bjensen@example.com',
  'alice.silva@corp.dev',
  'Engineering',
  'Platform Security',
  'Senior Staff Engineer',
  'Employee',
  'Contractor',
  'São Paulo',
  'Zürich',
  '日本語チーム',
  'Line1\\nLine2',
  'Ops \\"Tier-1\\" Team',
  'C:\\\\IAM\\\\Users',
  '2026-01-15T08:30:00Z',
  '2026-11-30T23:59:59Z',
  'grp-prod-admins',
  'pt-BR',
  'en-US',
  'America/Sao_Paulo',
  'CC-4090',
];

const STR_OPS = ['eq', 'ne', 'co', 'sw', 'ew', 'gt', 'ge', 'lt', 'le', 'EQ', 'Co', 'SW', 'Ge'];
const NUM_OPS = ['eq', 'ne', 'gt', 'ge', 'lt', 'le'];
const AND_KW = ['and', 'and', 'and', 'AND', 'And'];
const OR_KW = ['or', 'or', 'or', 'OR', 'Or'];
const NOT_KW = ['not', 'not', 'NOT'];
const PR_KW = ['pr', 'pr', 'PR', 'Pr'];

function makeAtom(idx) {
  const kind = idx % 7;
  if (kind === 0) {
    return `${pick(PRESENCE_ATTRS)} ${pick(PR_KW)}`;
  }
  if (kind === 1) {
    const val = rng() < 0.5 ? 'true' : 'false';
    const op = rng() < 0.7 ? 'eq' : 'ne';
    const attr = rng() < 0.6 ? 'active' : `${CORE_USER}:active`;
    return `${attr} ${op} ${val}`;
  }
  if (kind === 2) {
    const n = randInt(-250, 100000);
    const attr = pick(['employeeRank', 'loginCount', `${ENT_USER}:costLevel`, 'meta.versionNum']);
    return `${attr} ${pick(NUM_OPS)} ${n}`;
  }
  if (kind === 3) {
    const attr = pick(['externalId', 'nickName', 'title', `${ENT_USER}:division`]);
    const op = rng() < 0.5 ? 'eq' : 'ne';
    return `${attr} ${op} null`;
  }
  const attr = pick(STR_ATTRS);
  const op = pick(STR_OPS);
  const val = pick(STR_VALUES);
  return `${attr} ${op} "${val}"`;
}

function makeValFilterAtom() {
  const kind = randInt(0, 4);
  if (kind === 0) return `type eq "${pick(['work', 'home', 'other', 'mobile'])}"`;
  if (kind === 1) return `value ${pick(['eq', 'co', 'sw', 'ew'])} "${pick(['@example.com', '@acme.io', 'grp-', 'role-admin', '+55-11'])}` + '"';
  if (kind === 2) return `primary eq ${rng() < 0.5 ? 'true' : 'false'}`;
  if (kind === 3) return `display ${pick(['co', 'sw', 'ne'])} "${pick(['Admin', 'Billing', 'Primary', 'São Paulo'])}"`;
  return `${pick(['value', 'display', 'country', 'postalCode'])} ${pick(PR_KW)}`;
}

function makeValuePath() {
  const attr = pick([
    'emails',
    'phoneNumbers',
    'addresses',
    'groups',
    'roles',
    'entitlements',
    `${CORE_USER}:emails`,
    `${CORE_USER}:addresses`,
  ]);
  const shape = randInt(0, 3);
  if (shape === 0) {
    return `${attr}[${makeValFilterAtom()}]`;
  }
  if (shape === 1) {
    return `${attr}[${makeValFilterAtom()} ${pick(AND_KW)} ${makeValFilterAtom()}]`;
  }
  if (shape === 2) {
    return `${attr}[(${makeValFilterAtom()} ${pick(OR_KW)} ${makeValFilterAtom()}) ${pick(AND_KW)} ${makeValFilterAtom()}]`;
  }
  return `${attr}[${pick(NOT_KW)} (${makeValFilterAtom()}) ${pick(AND_KW)} ${makeValFilterAtom()}]`;
}

function makeLeaf(idx) {
  return rng() < 0.32 ? makeValuePath() : makeAtom(idx);
}

const N_EXPRS = 450;
const exprs = [];

for (let i = 0; i < N_EXPRS; i++) {
  const pattern = i % 6;
  let expr;
  if (pattern === 0) {
    // Flattened multi-term AND chain with valuePath + URN
    expr = `${makeLeaf(i)} ${pick(AND_KW)} ${makeLeaf(i + 1)} ${pick(AND_KW)} ${makeLeaf(i + 2)} ${pick(AND_KW)} ${makeValuePath()}`;
  } else if (pattern === 1) {
    // Precedence: (A or B) and not (C or D)
    expr = `(${makeLeaf(i)} ${pick(OR_KW)} ${makeLeaf(i + 1)}) ${pick(AND_KW)} ${pick(NOT_KW)} (${makeLeaf(i + 2)} ${pick(OR_KW)} ${makeLeaf(i + 3)})`;
  } else if (pattern === 2) {
    // Mixed OR of AND conjunctions (DNF)
    expr = `${makeLeaf(i)} ${pick(AND_KW)} ${makeLeaf(i + 1)} ${pick(OR_KW)} ${makeLeaf(i + 2)} ${pick(AND_KW)} ${makeLeaf(i + 3)} ${pick(OR_KW)} ${makeValuePath()}`;
  } else if (pattern === 3) {
    // Nested grouping with right-nested AND to stress binary vs n-ary flattening
    expr = `${makeLeaf(i)} ${pick(AND_KW)} (${makeLeaf(i + 1)} ${pick(AND_KW)} (${makeLeaf(i + 2)} ${pick(OR_KW)} ${makeLeaf(i + 3)}))`;
  } else if (pattern === 4) {
    // Negated ValuePath + multi-clause enterprise filter
    expr = `${pick(NOT_KW)} (${makeValuePath()}) ${pick(AND_KW)} (${makeAtom(i)} ${pick(OR_KW)} ${makeAtom(i + 2)} ${pick(OR_KW)} ${makeAtom(i + 4)})`;
  } else {
    // Deeply structured IAM access policy filter
    expr = `(${makeValuePath()} ${pick(AND_KW)} ${makeAtom(i)}) ${pick(OR_KW)} (${pick(NOT_KW)} (${makeAtom(i + 1)} ${pick(AND_KW)} ${makeAtom(i + 2)}) ${pick(AND_KW)} ${makeValuePath()})`;
  }
  exprs.push(expr);
}

const out = Buffer.from(exprs.join('\0'), 'utf8');
writeFileSync(OUT_PATH, out);
const sha = createHash('sha256').update(out).digest('hex');
console.log(
  `85-ldap-scim fixture.bin: ${out.length} bytes (${exprs.length} SCIM 2.0 filters, avg ${(out.length / exprs.length).toFixed(1)} B), sha256=${sha}`
);

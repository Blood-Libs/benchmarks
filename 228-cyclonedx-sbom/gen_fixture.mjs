#!/usr/bin/env node
// Deterministic CycloneDX v1.5 SBOM JSON fixture generator (~300 KiB).
// Uses Mulberry32 PRNG (no Math.random(), no wall-clock timestamps).

import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(__dirname, 'fixture.bin');

function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const rng = mulberry32(0x228c_d501);
const HEX = '0123456789abcdef';

function randInt(max) {
  return Math.floor(rng() * max);
}

function randHex(len) {
  let s = '';
  for (let i = 0; i < len; i++) {
    s += HEX[randInt(16)];
  }
  return s;
}

const GROUPS = [
  'org.example.core',
  'org.example.net',
  'org.example.crypto',
  'org.example.storage',
  'org.example.runtime',
  'org.example.telemetry',
  'org.example.codec',
  'org.example.auth',
];

const STEMS = [
  'http-codec',
  'tls-frame',
  'ring-buf',
  'kv-store',
  'log-sink',
  'metric-agg',
  'jwt-verify',
  'cfg-loader',
  'json-scan',
  'pool-exec',
  'wire-proto',
  'hash-tree',
  'rate-guard',
  'trace-span',
  'schema-chk',
  'queue-bus',
];

const SPDX_IDS = ['Apache-2.0', 'MIT', 'BSD-3-Clause', 'ISC', 'MPL-2.0', 'Zlib'];
const SPDX_EXPRS = [
  'MIT OR Apache-2.0',
  'Apache-2.0 OR BSD-3-Clause',
  'MIT AND ISC',
  'Apache-2.0',
];
const NAMED_LICENSES = [
  'Example Commercial License 1.0',
  'Example Enterprise SDK Terms 2.1',
];

const COMP_TYPES = [
  'library',
  'library',
  'library',
  'library',
  'library',
  'library',
  'library',
  'framework',
  'application',
  'container',
];

const EXT_SECONDARY = ['documentation', 'website', 'distribution', 'issue-tracker'];
const TIERS = ['core', 'edge', 'runtime', 'tooling'];
const EDITIONS = ['2021', '2024'];

function makeLicenses(idx) {
  const mode = idx % 4;
  if (mode === 0) {
    return [{ expression: SPDX_EXPRS[idx % SPDX_EXPRS.length] }];
  }
  if (mode === 1) {
    return [{ license: { id: SPDX_IDS[idx % SPDX_IDS.length] } }];
  }
  if (mode === 2) {
    return [
      { license: { id: SPDX_IDS[idx % SPDX_IDS.length] } },
      { license: { id: SPDX_IDS[(idx + 1) % SPDX_IDS.length] } },
    ];
  }
  return [{ license: { name: NAMED_LICENSES[idx % NAMED_LICENSES.length] } }];
}

function makeComponent(idx, nested) {
  const group = GROUPS[idx % GROUPS.length];
  const stem = STEMS[idx % STEMS.length];
  const num = String(idx).padStart(3, '0');
  const name = nested ? `example-${stem}-sub-${num}` : `example-${stem}-${num}`;
  const major = 1 + (idx % 4);
  const minor = randInt(12);
  const patch = randInt(25);
  const version = `${major}.${minor}.${patch}`;
  const bomRef = `pkg:cargo/${name}@${version}`;
  const ctype = nested ? 'library' : COMP_TYPES[idx % COMP_TYPES.length];

  const comp = {
    type: ctype,
    'bom-ref': bomRef,
    group,
    name,
    version,
    description: `Production ${ctype} module for ${stem} subsystem revision ${num}`,
    scope: idx % 7 === 0 ? 'optional' : 'required',
    purl: bomRef,
    hashes: [
      { alg: 'SHA-256', content: randHex(64) },
      { alg: 'SHA-512', content: randHex(128) },
    ],
    licenses: makeLicenses(idx),
    externalReferences: [
      { type: 'vcs', url: `https://example.org/repos/${name}.git` },
      {
        type: EXT_SECONDARY[idx % EXT_SECONDARY.length],
        url: `https://docs.example.org/${name}/${version}`,
      },
    ],
    properties: [
      { name: 'cargo:edition', value: EDITIONS[idx % EDITIONS.length] },
      { name: 'build:tier', value: TIERS[idx % TIERS.length] },
    ],
  };
  return comp;
}

const ROOT_REF = 'pkg:cargo/example-gateway-service@2.4.0';

const metadata = {
  timestamp: '2026-04-15T12:00:00Z',
  tools: [
    {
      vendor: 'Example Security',
      name: 'example-sbom-builder',
      version: '1.5.2',
    },
  ],
  authors: [
    {
      name: 'Release Engineering',
      email: 'release@example.org',
    },
  ],
  component: {
    type: 'application',
    'bom-ref': ROOT_REF,
    group: 'org.example.platform',
    name: 'example-gateway-service',
    version: '2.4.0',
    description: 'Primary edge gateway service and dependency inventory root',
    purl: ROOT_REF,
    hashes: [
      { alg: 'SHA-256', content: randHex(64) },
      { alg: 'SHA-512', content: randHex(128) },
    ],
    licenses: [{ expression: 'Apache-2.0' }],
    externalReferences: [
      { type: 'vcs', url: 'https://example.org/repos/example-gateway-service.git' },
      { type: 'website', url: 'https://example.org/gateway' },
    ],
    properties: [
      { name: 'build:profile', value: 'release' },
      { name: 'build:target', value: 'x86_64-unknown-linux-gnu' },
    ],
  },
  supplier: {
    name: 'Example Platform Corp',
    url: ['https://example.org'],
  },
  properties: [
    { name: 'sbom:profile', value: 'production-release' },
  ],
};

const TOP_COUNT = 280;
const components = [];
const allRefs = [];
let nestedCount = 0;

for (let i = 0; i < TOP_COUNT; i++) {
  const c = makeComponent(i, false);
  allRefs.push(c['bom-ref']);
  if (i % 14 === 7) {
    const sub = makeComponent(TOP_COUNT + nestedCount, true);
    c.components = [sub];
    allRefs.push(sub['bom-ref']);
    nestedCount++;
  }
  components.push(c);
}

// Build realistic acyclic dependency graph over ROOT_REF + allRefs
const dependencies = [];
const rootDirect = [];
for (let i = 0; i < 12; i++) {
  rootDirect.push(allRefs[i]);
}
dependencies.push({ ref: ROOT_REF, dependsOn: rootDirect });

for (let i = 0; i < allRefs.length; i++) {
  const remaining = allRefs.length - 1 - i;
  const deg = remaining > 0 ? Math.min(remaining, 1 + (i % 4)) : 0;
  const picked = new Set();
  const edges = [];
  for (let d = 0; d < deg; d++) {
    const stride = 1 + randInt(Math.min(remaining, 24));
    const dst = i + stride;
    if (dst < allRefs.length && !picked.has(dst)) {
      picked.add(dst);
      edges.push(allRefs[dst]);
    }
  }
  dependencies.push({ ref: allRefs[i], dependsOn: edges });
}

const bom = {
  bomFormat: 'CycloneDX',
  specVersion: '1.5',
  serialNumber: 'urn:uuid:3e671687-395b-41f5-a30f-a58921a69b79',
  version: 1,
  metadata,
  components,
  dependencies,
};

const jsonText = JSON.stringify(bom);
const buf = Buffer.from(jsonText, 'utf8');
writeFileSync(OUT_PATH, buf);

const sha256 = createHash('sha256').update(buf).digest('hex');
console.log(
  `generated ${OUT_PATH}: ${buf.length} bytes (${(buf.length / 1024).toFixed(2)} KiB), ` +
  `top_components=${TOP_COUNT}, nested=${nestedCount}, total_components=${allRefs.length}, ` +
  `dep_nodes=${dependencies.length}, sha256=${sha256}`
);

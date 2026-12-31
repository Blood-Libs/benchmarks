#!/usr/bin/env node
// Deterministic AsciiDoc benchmark fixture generator for 95-asciidoc.
// Format: NUL-separated (0x00) UTF-8 AsciiDoc documents (no trailing NUL).
// Exercises document headers, attributes (:project:, :version:, :owner:, :status:) with
// {project}/{version} substitution, nested sections (== / ===) with auto-IDs, paragraphs with
// *bold*, _italic_, `mono`, and https://...[label] links, unordered (*) and ordered (.) lists,
// [source,<lang>] delimited listing blocks (----), admonitions (NOTE/TIP/IMPORTANT/WARNING/CAUTION),
// and [%header] pipe tables (|===).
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

const rng = mulberry32(0x95ad0c01);
const randInt = (lo, hi) => lo + Math.floor(rng() * (hi - lo + 1));
const pick = (arr) => arr[Math.floor(rng() * arr.length)];

const PROJECTS = [
  'Atlas Runtime',
  'Beacon Mesh',
  'Cobalt Storage',
  'Delta Scheduler',
  'Ember Gateway',
  'Falcon Broker',
  'Granite Index',
  'Helios Engine',
  'Ion Telemetry',
  'Kestrel Compiler',
];

const OWNERS = [
  'Platform Core',
  'Runtime Systems',
  'Edge Delivery',
  'Data Plane',
  'Security Engineering',
  'Storage Infrastructure',
];

const STATUSES = ['stable', 'active', 'release-candidate', 'lts', 'verified'];

const SECTION_TOPICS = [
  'Architecture Overview',
  'Memory Layout',
  'Wire Protocol',
  'Concurrency Model',
  'Query Execution',
  'Snapshot Recovery',
  'Transport Security',
  'Configuration Guide',
  'Observability Pipeline',
  'Deployment Topology',
  'Caching Strategy',
  'Failure Handling',
];

const SUB_TOPICS = [
  'Design Constraints',
  'Benchmark Profile',
  'Operational Checklist',
  'Rollout Procedure',
  'Schema Evolution',
  'Edge Case Matrix',
];

const ADMONITIONS = ['NOTE', 'TIP', 'IMPORTANT', 'WARNING', 'CAUTION'];

const LANGS = ['rust', 'sql', 'toml', 'json', 'bash'];

const CODE_SNIPPETS = {
  rust: [
    'pub fn compute_checksum(buf: [u8; 32], seed: u64) -> u64 {',
    '    let mut acc = seed ^ 0xcbf29ce484222325;',
    '    for byte in buf {',
    '        acc = (acc ^ (byte as u64)).wrapping_mul(0x100000001b3);',
    '    }',
    '    acc',
    '}',
  ],
  sql: [
    'SELECT tenant_id, count(*) AS total_events, avg(latency_ms) AS p50_ms',
    'FROM telemetry_spans',
    'WHERE region_code = 42 AND status_code = 200',
    'GROUP BY tenant_id',
    'ORDER BY total_events DESC;',
  ],
  toml: [
    '[runtime]',
    'workers = 8',
    'max_batch_bytes = 262144',
    'flush_interval_ms = 250',
    'strict_validation = true',
  ],
  json: [
    '{',
    '  "service": "edge-router",',
    '  "replicas": 6,',
    '  "timeout_ms": 1500,',
    '  "compression": "zstd"',
    '}',
  ],
  bash: [
    '#!/usr/bin/env bash',
    'set -euo pipefail',
    'export WORKER_THREADS=4',
    'echo "Verifying artifact digest and schema manifest"',
    'sha256sum release/package.tar.gz',
  ],
};

// Note: no `<`, `>`, `&`, `'`, `--`, `...`, `->`, `<-`, `=>`, `<=` in code or prose
// to avoid typographic/HTML-entity substitution differences across AsciiDoc implementations.
CODE_SNIPPETS.rust[0] = 'pub fn compute_checksum(buf: [u8; 32], seed: u64) {';
CODE_SNIPPETS.rust[5] = '    let _done = acc;';

const BOLD_TERMS = [
  'deterministic',
  'zero-copy',
  'idempotent',
  'lock-free',
  'stateless',
  'immutable',
  'bounded',
  'verifiable',
];

const ITALIC_TERMS = [
  'strict mode',
  'cold start',
  'tail latency',
  'backpressure',
  'write amplification',
  'wire framing',
  'hot path',
  'graceful drain',
];

const MONO_TERMS = [
  'max_batch_bytes',
  'flush_interval_ms',
  'checkpoint_id',
  'epoch_counter',
  'ring_buffer_len',
  'digest_fnv1a',
  'worker_pool_size',
  'frame_header_v2',
];

const LIST_PHRASES = [
  'Validate every frame header before allocating temporary buffers in',
  'Keep retry intervals bounded so downstream queues recover during',
  'Emit structured counters on every batch commit using',
  'Pin protocol versions across rolling upgrades when toggling',
  'Record exact byte offsets for deterministic replay through',
  'Enforce strict UTF-8 boundaries prior to indexing keys via',
  'Prefer pre-allocated arenas to eliminate heap fragmentation for',
  'Audit checksum parity across native and WebAssembly targets under',
];

const TABLE_METRICS = [
  ['Throughput', '185000 ops', 'Verified'],
  ['Memory Cap', '16 MiB', 'Enforced'],
  ['P99 Latency', '1.4 ms', 'Nominal'],
  ['Queue Depth', '4096 frames', 'Bounded'],
  ['Retry Budget', '3 attempts', 'Active'],
  ['Shard Count', '64 partitions', 'Balanced'],
];

const N_DOCS = 22;
const docs = [];
let totalSections = 0;

for (let d = 0; d < N_DOCS; d++) {
  const project = PROJECTS[d % PROJECTS.length];
  const version = `${1 + (d % 4)}.${(d * 3) % 10}.${(d * 7) % 12}`;
  const owner = pick(OWNERS);
  const status = pick(STATUSES);
  const slug = project.toLowerCase().replace(/\s+/g, '-');

  const lines = [];
  lines.push(`= ${project} Technical Specification ${d + 1}`);
  lines.push(`:project: ${project}`);
  lines.push(`:version: ${version}`);
  lines.push(`:owner: ${owner}`);
  lines.push(`:status: ${status}`);
  lines.push('');

  const b0 = pick(BOLD_TERMS);
  const i0 = pick(ITALIC_TERMS);
  const m0 = pick(MONO_TERMS);
  lines.push(
    `This guide documents {project} release {version} with *${b0}* execution, _${i0}_ guarantees, and \`${m0}\` tuning; see https://docs.example.org/${slug}/v${version}[Reference Manual] for details.`
  );
  lines.push('');

  const nSecs = randInt(3, 4);
  for (let s = 0; s < nSecs; s++) {
    const secTitle = `${SECTION_TOPICS[(d * 3 + s * 2) % SECTION_TOPICS.length]} ${s + 1}`;
    lines.push(`== ${secTitle}`);
    lines.push('');
    totalSections += 1;

    const b1 = pick(BOLD_TERMS);
    const i1 = pick(ITALIC_TERMS);
    const m1 = pick(MONO_TERMS);
    lines.push(
      `Subsystem {project} applies *${b1}* scheduling to minimize _${i1}_ while exposing \`${m1}\` telemetry at https://api.example.org/${slug}/sec-${s + 1}[API Spec].`
    );
    lines.push('');

    const ordered = (d + s) % 2 === 1;
    const marker = ordered ? '.' : '*';
    const nItems = randInt(3, 4);
    for (let li = 0; li < nItems; li++) {
      const phrase = pick(LIST_PHRASES);
      const mt = pick(MONO_TERMS);
      const bt = pick(BOLD_TERMS);
      lines.push(`${marker} ${phrase} \`${mt}\` under *${bt}* mode.`);
    }
    lines.push('');

    const lang = LANGS[(d + s) % LANGS.length];
    lines.push(`[source,${lang}]`);
    lines.push('----');
    for (const codeLine of CODE_SNIPPETS[lang]) {
      lines.push(codeLine);
    }
    lines.push('----');
    lines.push('');

    const subTitle = `${SUB_TOPICS[(d + s) % SUB_TOPICS.length]} ${s + 1}`;
    lines.push(`=== ${subTitle}`);
    lines.push('');
    totalSections += 1;

    const b2 = pick(BOLD_TERMS);
    const i2 = pick(ITALIC_TERMS);
    const m2 = pick(MONO_TERMS);
    lines.push(
      `Operators running {project} {version} should verify *${b2}* checkpoints, monitor _${i2}_, and inspect \`${m2}\` logs on https://status.example.org/${slug}/${d + 1}-${s + 1}[Status Board].`
    );
    lines.push('');

    const admon = ADMONITIONS[(d + s) % ADMONITIONS.length];
    lines.push(
      `${admon}: Keep \`${pick(MONO_TERMS)}\` aligned across all nodes during *${pick(BOLD_TERMS)}* failover in {project}.`
    );
    lines.push('');

    lines.push('[%header]');
    lines.push('|===');
    lines.push('| Metric | Target | State');
    lines.push('');
    for (let r = 0; r < 3; r++) {
      const row = TABLE_METRICS[(d + s + r) % TABLE_METRICS.length];
      lines.push(`| ${row[0]} | ${row[1]} | ${row[2]}`);
    }
    lines.push('|===');
    lines.push('');
  }

  docs.push(lines.join('\n'));
}

const out = Buffer.from(docs.join('\0'), 'utf8');
writeFileSync(OUT_PATH, out);
const sha = createHash('sha256').update(out).digest('hex');
console.log(
  `95-asciidoc fixture.bin: ${out.length} bytes (${docs.length} AsciiDoc docs, ${totalSections} sections), sha256=${sha}`
);

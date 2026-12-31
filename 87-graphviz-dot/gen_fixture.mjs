#!/usr/bin/env node
// Deterministic Graphviz DOT benchmark fixture generator for 87-graphviz-dot.
// Format: NUL-separated (0x00) UTF-8 Graphviz DOT directed graphs (no trailing NUL).
// Exercises C/C++ comments, strict/non-strict digraphs, graph/node/edge attribute statements,
// top-level graph attributes, node declarations with multi-attribute lists, edge chains with
// ports, and named (including nested) cluster subgraphs.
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

const rng = mulberry32(0x87d07401);
const randInt = (lo, hi) => lo + Math.floor(rng() * (hi - lo + 1));
const pick = (arr) => arr[Math.floor(rng() * arr.length)];

const RANKDIRS = ['LR', 'TB', 'RL', 'BT'];
const SHAPES = ['box', 'ellipse', 'diamond', 'record', 'component', 'cylinder', 'folder'];
const COLORS = ['#1e40af', '#0f766e', '#7c2d12', '#4c1d95', '#1f2937', '#047857', '#b91c1c'];
const FILLS = ['#dbeafe', '#ccfbf1', '#ffedd5', '#ede9fe', '#f3f4f6', '#d1fae5', '#fee2e2'];
const STYLES = ['solid', 'dashed', 'dotted', 'bold'];
const FONTS = ['Helvetica', 'Inter', 'JetBrains Mono', 'IBM Plex Sans'];
const ROLES = [
  'API Gateway',
  'Auth Proxy',
  'Order Router',
  'Ledger Core',
  'Cache Shard',
  'Event Broker',
  'Search Index',
  'Metrics Sink',
  'Billing Engine',
  'Worker Pool',
  'Edge CDN',
  'Audit Store',
  'Feature Flags',
  'Rate Limiter',
  'Config Vault',
  'Telemetry Hub',
];
const EDGE_LABELS = ['grpc', 'http2', 'async', 'sync', 'batch', 'stream', 'replica', 'webhook'];
const PORTS_OUT = ['out0', 'out1', 'emit', 'pub'];
const PORTS_IN = ['in0', 'in1', 'recv', 'sub'];
const WEIGHTS = ['1', '2', '3', '4', '0.5', '1.5', '2.5', '10'];

const N_GRAPHS = 26;
const docs = [];
let totalNodesDeclared = 0;
let totalEdgeStmts = 0;
let totalSubgraphs = 0;

for (let g = 0; g < N_GRAPHS; g++) {
  const lines = [];
  const isStrict = g % 3 === 0;
  const gName = `ServiceMesh${String(g).padStart(2, '0')}`;

  lines.push(`/* Auto-generated topology ${gName} for Graphviz DOT benchmark */`);
  lines.push(`${isStrict ? 'strict ' : ''}digraph ${gName} {`);
  lines.push(`  // Top-level layout directives`);
  lines.push(`  rankdir=${pick(RANKDIRS)};`);
  lines.push(`  label="${gName} Pipeline";`);
  lines.push(`  graph [bgcolor="white", fontname="${pick(FONTS)}", pad=0.5, ranksep=1.2];`);
  lines.push(`  node [shape=${pick(SHAPES)}, style=filled, fontname="${pick(FONTS)}", fontsize=11];`);
  lines.push(`  edge [color="${pick(COLORS)}", fontsize=9, penwidth=1.5];`);

  const nTopNodes = randInt(10, 15);
  const topIds = [];
  for (let i = 0; i < nTopNodes; i++) {
    const id = `n${g}_${i}`;
    topIds.push(id);
    if (i % 5 === 4) {
      lines.push(`  ${id};`);
    } else {
      const role = pick(ROLES);
      const shape = pick(SHAPES);
      const fill = pick(FILLS);
      const col = pick(COLORS);
      const pw = pick(['1', '1.5', '2', '2.5']);
      lines.push(`  ${id} [label="${role} ${i}", shape=${shape}, fillcolor="${fill}", color="${col}", penwidth=${pw}];`);
    }
    totalNodesDeclared++;
  }

  // Named cluster subgraphs (2 per graph, second has a nested inner cluster)
  const clusterNodes = [];
  for (let c = 0; c < 2; c++) {
    const cName = `cluster_tier${g}_${c}`;
    lines.push(`  subgraph ${cName} {`);
    lines.push(`    label="Tier ${c} Zone";`);
    lines.push(`    style=filled;`);
    lines.push(`    color="${pick(COLORS)}";`);
    lines.push(`    node [shape=${pick(SHAPES)}, fillcolor="${pick(FILLS)}"];`);
    totalSubgraphs++;

    const nSub = randInt(4, 6);
    const subIds = [];
    for (let s = 0; s < nSub; s++) {
      const sid = `s${g}_${c}_${s}`;
      subIds.push(sid);
      clusterNodes.push(sid);
      lines.push(`    ${sid} [label="${pick(ROLES)} S${s}", weight=${pick(WEIGHTS)}];`);
      totalNodesDeclared++;
    }

    // Internal chain inside subgraph
    lines.push(`    ${subIds[0]} -> ${subIds[1]} -> ${subIds[2]} [label="${pick(EDGE_LABELS)}", weight=${pick(WEIGHTS)}];`);
    totalEdgeStmts++;
    for (let s = 2; s + 1 < subIds.length; s++) {
      lines.push(`    ${subIds[s]}:${pick(PORTS_OUT)} -> ${subIds[s + 1]}:${pick(PORTS_IN)} [style=${pick(STYLES)}, weight=${pick(WEIGHTS)}];`);
      totalEdgeStmts++;
    }

    // Nested inner subgraph on cluster 1
    if (c === 1) {
      const innerName = `cluster_inner${g}`;
      lines.push(`    subgraph ${innerName} {`);
      lines.push(`      label="Inner Replica";`);
      const i0 = `r${g}_0`;
      const i1 = `r${g}_1`;
      const i2 = `r${g}_2`;
      clusterNodes.push(i0, i1, i2);
      lines.push(`      ${i0} [label="Primary DB", shape=cylinder];`);
      lines.push(`      ${i1} [label="Replica DB", shape=cylinder];`);
      lines.push(`      ${i2} [label="Backup Archive", shape=folder];`);
      lines.push(`      ${i0} -> ${i1} -> ${i2} [label="wal", style=bold, weight=4];`);
      lines.push(`    }`);
      totalSubgraphs++;
      totalNodesDeclared += 3;
      totalEdgeStmts++;
    }

    lines.push(`  }`);
  }

  // Top-level edge statements: chains + single edges + ported edges
  const allIds = topIds.concat(clusterNodes);
  const nEdges = randInt(12, 18);
  for (let e = 0; e < nEdges; e++) {
    const chainLen = e % 4 === 0 ? 4 : e % 3 === 0 ? 3 : 2;
    const hops = [];
    for (let k = 0; k < chainLen; k++) {
      const nid = allIds[(e * 3 + k * 5 + randInt(0, 3)) % allIds.length];
      if (chainLen === 2 && e % 2 === 1) {
        const port = k === 0 ? pick(PORTS_OUT) : pick(PORTS_IN);
        hops.push(`${nid}:${port}`);
      } else {
        hops.push(nid);
      }
    }
    if (e % 5 === 0) {
      lines.push(`  ${hops.join(' -> ')};`);
    } else {
      lines.push(
        `  ${hops.join(' -> ')} [label="${pick(EDGE_LABELS)} ${e}", style=${pick(STYLES)}, weight=${pick(WEIGHTS)}, color="${pick(COLORS)}"];`
      );
    }
    totalEdgeStmts++;
  }

  lines.push(`}`);
  docs.push(lines.join('\n') + '\n');
}

const out = Buffer.from(docs.join('\0'), 'utf8');
writeFileSync(OUT_PATH, out);
const sha = createHash('sha256').update(out).digest('hex');
console.log(
  `87-graphviz-dot fixture.bin: ${out.length} bytes (${docs.length} digraphs, ${totalNodesDeclared} node stmts, ${totalEdgeStmts} edge stmts, ${totalSubgraphs} subgraphs), sha256=${sha}`
);

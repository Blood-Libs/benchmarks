#!/usr/bin/env node
// Deterministic ECMA-376 OOXML WordprocessingML (`.docx`) fixture generator
// and independent FNV-1a 64-bit parity oracle for `231-docx-ooxml`.
//
// Produces `fixture.bin` — a complete OPC ZIP `.docx` package (Deflate method 8,
// CRC-32, fixed DOS timestamp 1980-01-01) containing all auxiliary parts required
// by both Blood `docx_ooxml` v0.1.0 and Rust `docx-rs` 0.4.22 (`bokuweb/docx-rs`).

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_PATH = path.join(__dirname, "fixture.bin");

// ---------------------------------------------------------------------------
// Deterministic XML Escaping
// ---------------------------------------------------------------------------
function xmlEsc(s) {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

// ---------------------------------------------------------------------------
// Deterministic OOXML Document Model Construction
// Target: ~60-120 KiB compressed .docx / ~450-700 KiB uncompressed document.xml
// ~190-220 top-level paragraphs, 12 specification tables (~180 rows, ~720+ cells)
// ---------------------------------------------------------------------------
const CHAPTERS = [
  {
    code: "CH-01",
    title: "Distributed Storage Engine & Segment Layout",
    subsystem: "Log-Structured Storage",
    owner: "Storage Core Group",
    url: "https://spec.example.org/architecture/storage-engine",
    color: "1F4E79",
    accent: "2E75B6",
    topics: [
      "Append-Only Write-Ahead Log & Group Commit",
      "Compaction Tiering, Bloom Filters & Fence Pointers",
      "Direct I/O Alignment & Checksum Verification",
    ],
  },
  {
    code: "CH-02",
    title: "Consensus Protocol & Replicated State Machines",
    subsystem: "Raft Quorum Layer",
    owner: "Distributed Systems Group",
    url: "https://spec.example.org/architecture/consensus-quorum",
    color: "1B5E20",
    accent: "2E7D32",
    topics: [
      "Leader Lease Renewal & Read-Index Linearizability",
      "Pre-Vote Election Safety & Joint Configuration Changes",
      "Snapshot Streaming & Bounded Catch-Up Throttling",
    ],
  },
  {
    code: "CH-03",
    title: "Zero-Copy Wire Framing & Transport Multiplexing",
    subsystem: "RPC & Stream Framing",
    owner: "Networking Group",
    ownerEmail: "net-arch@example.org",
    url: "https://spec.example.org/architecture/wire-framing",
    color: "4A148C",
    accent: "6A1B9A",
    topics: [
      "Length-Prefixed Frame Headers & Backpressure Credits",
      "Adaptive Batch Coalescing & Priority Queuing",
      "Mutual TLS Handshake & Session Resumption Policy",
    ],
  },
  {
    code: "CH-04",
    title: "Columnar Encoding, Compression & Vectorized Scans",
    subsystem: "Analytical Execution",
    owner: "Query Engine Group",
    url: "https://spec.example.org/architecture/columnar-scan",
    color: "880E4F",
    accent: "AD1457",
    topics: [
      "Dictionary, Delta-Bitpack & Run-Length Encodings",
      "SIMD Predicate Pushdown & Late Materialization",
      "Adaptive Compression Level Selection per Stripe",
    ],
  },
  {
    code: "CH-05",
    title: "Telemetry Ingestion & High-Cardinality Indexing",
    subsystem: "Metrics & Traces Pipeline",
    owner: "Observability Group",
    url: "https://spec.example.org/architecture/telemetry-index",
    color: "004D40",
    accent: "00695C",
    topics: [
      "Inverted Label Postings & Roaring Bitmap Intersections",
      "Time-Partitioned Ring Buffers & Out-of-Order Windows",
      "Exemplar Sampling & Trace Context Propagation",
    ],
  },
  {
    code: "CH-06",
    title: "Deterministic Simulation & Fault Injection Matrix",
    subsystem: "Verification Harness",
    owner: "Reliability Group",
    url: "https://spec.example.org/architecture/deterministic-sim",
    color: "BF360C",
    accent: "D84315",
    topics: [
      "Seeded Virtual Clock & Network Partition Schedules",
      "Torn-Write Disk Faults & Power-Loss Recovery Checks",
      "Invariant Oracles & Automated Counterexample Shrinking",
    ],
  },
  {
    code: "CH-07",
    title: "Memory Arenas, Slab Allocators & Bounded Latency",
    subsystem: "Runtime Memory",
    owner: "Systems Performance Group",
    url: "https://spec.example.org/architecture/memory-arenas",
    color: "263238",
    accent: "455A64",
    topics: [
      "Per-Core Arena Pools & NUMA-Aware Page Placement",
      "Tail-Latency Budgets & Zero-Allocation Hot Paths",
      "Explicit Backpressure & Admission Control Watermarks",
    ],
  },
  {
    code: "CH-08",
    title: "Schema Evolution, Compatibility & Migration Guards",
    subsystem: "Catalog & Metadata",
    owner: "Data Platform Group",
    url: "https://spec.example.org/architecture/schema-catalog",
    color: "3E2723",
    accent: "5D4037",
    topics: [
      "Forward & Backward Wire Compatibility Verification",
      "Online Dual-Write Backfills & Shadow Validation",
      "Immutable Versioned Snapshots & Instant Rollback",
    ],
  },
  {
    code: "CH-09",
    title: "Security Boundaries, Cryptography & Audit Trails",
    subsystem: "Security Architecture",
    owner: "Security Engineering",
    url: "https://spec.example.org/architecture/security-audit",
    color: "B71C1C",
    accent: "C62828",
    topics: [
      "Envelope Encryption, Key Rotation & Memory Zeroization",
      "Least-Privilege Capability Grants & Sandboxed Decoders",
      "Tamper-Evident Merkle Audit Logs & Verification Proofs",
    ],
  },
  {
    code: "CH-10",
    title: "Multi-Region Replication & Conflict Resolution",
    subsystem: "Geo-Distribution",
    owner: "Global Infrastructure",
    url: "https://spec.example.org/architecture/multi-region",
    color: "0D47A1",
    accent: "1565C0",
    topics: [
      "Hybrid Logical Clocks & Causal Dependency Tracking",
      "Active-Active Failover & Regional Read Replicas",
      "Cross-Region Bandwidth Shaping & Delta Sync",
    ],
  },
  {
    code: "CH-11",
    title: "WebAssembly Sandboxing & Portable Edge Execution",
    subsystem: "Freestanding WASM32",
    owner: "Edge Runtime Group",
    url: "https://spec.example.org/architecture/wasm32-edge",
    color: "1A237E",
    accent: "283593",
    topics: [
      "Zero-Import Freestanding Modules & Linear Memory Limits",
      "SIMD128 Vector Kernels & Deterministic Execution",
      "Code Size Optimization & Cold-Start Instantiation",
    ],
  },
  {
    code: "CH-12",
    title: "Capacity Planning, SLO Budgets & Incident Playbooks",
    subsystem: "Production Operations",
    owner: "Site Reliability Group",
    url: "https://spec.example.org/architecture/slo-operations",
    color: "33691E",
    accent: "558B2F",
    topics: [
      "Error Budget Burn-Rate Alerts & Canary Rollouts",
      "Load Shedding Tiers & Graceful Degradation Modes",
      "Post-Incident Root Cause Reviews & Chaos Drills",
    ],
  },
];

const METRIC_ROWS = [
  { metric: "Write Throughput", unit: "ops/s", base: 145000, step: 7250, status: "Verified", sla: "> 120,000 ops/s" },
  { metric: "Read Throughput", unit: "ops/s", base: 480000, step: 15500, status: "Verified", sla: "> 400,000 ops/s" },
  { metric: "p50 Request Latency", unit: "µs", base: 185, step: 9, status: "Nominal", sla: "< 250 µs" },
  { metric: "p95 Request Latency", unit: "µs", base: 640, step: 22, status: "Nominal", sla: "< 900 µs" },
  { metric: "p99 Request Latency", unit: "µs", base: 1420, step: 45, status: "Nominal", sla: "< 2,000 µs" },
  { metric: "p99.9 Tail Latency", unit: "µs", base: 3150, step: 95, status: "Watched", sla: "< 5,000 µs" },
  { metric: "CRC-32 Verification Rate", unit: "MB/s", base: 6800, step: 120, status: "Verified", sla: "> 5,000 MB/s" },
  { metric: "DEFLATE Compression Ratio", unit: "ratio", base: 425, step: 11, status: "Optimal", sla: ">= 3.5x" },
  { metric: "Peak Working Set RSS", unit: "MiB", base: 48, step: 4, status: "Nominal", sla: "< 128 MiB" },
  { metric: "Arena Fragmentation", unit: "bps", base: 120, step: 7, status: "Optimal", sla: "< 300 bps" },
  { metric: "Recovery Replay Rate", unit: "MB/s", base: 1920, step: 65, status: "Verified", sla: "> 1,200 MB/s" },
  { metric: "Failover Convergence", unit: "ms", base: 380, step: 14, status: "Nominal", sla: "< 1,000 ms" },
  { metric: "Checksum Parity Errors", unit: "count", base: 0, step: 0, status: "Zero", sla: "== 0" },
  { metric: "WASM32 Host Imports", unit: "count", base: 0, step: 0, status: "Zero", sla: "== 0" },
  { metric: "Hot-Path Heap Allocs", unit: "allocs", base: 0, step: 0, status: "Proven", sla: "== 0" },
];

// Deterministic pseudo-random (xorshift32) technical prose & data generator
// so compressed `.docx` entropy matches real-world technical specifications (~65-95 KiB
// compressed, ~500-650 KiB uncompressed word/document.xml) without repetitive templates.
let rngState = 0x51a7c3d9;
function nextU32() {
  let x = rngState >>> 0;
  x ^= (x << 13) >>> 0;
  x ^= x >>> 17;
  x ^= (x << 5) >>> 0;
  rngState = x >>> 0;
  return rngState;
}

const TECH_NOUNS = [
  "ring-buffer", "quorum-epoch", "segment-manifest", "bloom-filter", "fence-pointer",
  "checkpoint-barrier", "wal-record", "compaction-level", "slab-allocator", "arena-chunk",
  "wire-frame", "mux-stream", "flow-window", "credit-ledger", "tls-ticket", "cipher-suite",
  "merkle-root", "audit-digest", "column-stripe", "dictionary-page", "delta-run",
  "bitpack-block", "roaring-container", "posting-list", "exemplar-bucket", "trace-span",
  "virtual-clock", "fault-injector", "torn-sector", "recovery-journal", "schema-registry",
  "migration-cursor", "shadow-validator", "snapshot-handle", "key-envelope", "capability-grant",
  "sandbox-boundary", "wasm-memory", "simd-lane", "canary-cohort", "burn-rate", "shed-policy",
  "replica-lag", "causal-frontier", "logical-clock", "delta-sync", "index-shard", "hot-cache",
  "eviction-queue", "admission-gate", "backpressure-token", "latency-histogram", "crc-trailer",
];

const TECH_VERBS = [
  "validates", "reconciles", "streams", "compacts", "verifies", "enforces", "batches",
  "partitions", "serializes", "decompresses", "indexes", "bounds", "rotates", "isolates",
  "propagates", "samples", "replays", "audits", "coalesces", "throttles", "commits",
  "negotiates", "aligns", "quantizes", "sanitizes", "checkpoints", "projects", "aggregates",
];

const TECH_ADJS = [
  "deterministic", "zero-copy", "bounded", "linearizable", "monotonic", "cache-aligned",
  "idempotent", "cryptographic", "vectorized", "pre-allocated", "lock-free", "immutable",
  "reproducible", "strict", "incremental", "adaptive", "canonical", "streaming", "atomic",
  "portable", "freestanding", "versioned", "compact", "fault-tolerant", "checksummed",
];

const TECH_TARGETS = [
  "NVMe LBA boundaries", "L2 cache lines", "RFC-1951 DEFLATE windows", "IEEE CRC-32C lanes",
  "QUIC stream credits", "Raft log indices", "HLC timestamp bounds", "WASM32 linear pages",
  "SIMD128 vector registers", "ECMA-376 OPC parts", "NUMA socket domains", "SLO burn budgets",
  "PCIe DMA rings", "TLS 1.3 key schedules", "B-tree leaf nodes", "LSM L0 sstables",
  "Prometheus label sets", "OpenTelemetry span links", "Merkle inclusion proofs", "ISO-8601 windows",
];

function makeTechSentence(tag, clauseCount) {
  const parts = [];
  for (let i = 0; i < clauseCount; i++) {
    const a1 = TECH_ADJS[nextU32() % TECH_ADJS.length];
    const n1 = TECH_NOUNS[nextU32() % TECH_NOUNS.length];
    const v1 = TECH_VERBS[nextU32() % TECH_VERBS.length];
    const a2 = TECH_ADJS[nextU32() % TECH_ADJS.length];
    const n2 = TECH_NOUNS[nextU32() % TECH_NOUNS.length];
    const tgt = TECH_TARGETS[nextU32() % TECH_TARGETS.length];
    const num = 16 + (nextU32() % 4080);
    const ratio = ((100 + (nextU32() % 890)) / 100).toFixed(2);
    const hex = nextU32().toString(16).toUpperCase().padStart(8, "0");
    const connector = i === 0 ? `Spec ${tag}: The` : i % 2 === 1 ? "while the" : "and each";
    parts.push(`${connector} ${a1} ${n1} ${v1} ${a2} ${n2} across ${tgt} (limit=${num}, ratio=${ratio}x, digest=0x${hex})`);
  }
  return parts.join(", ") + ".";
}

function makeRun(text, opts = {}) {
  const children = [];
  if (text && text.length > 0) {
    children.push({ kind: "text", text });
  }
  if (opts.tab) {
    children.push({ kind: "tab" });
  }
  if (opts.afterTabText) {
    children.push({ kind: "text", text: opts.afterTabText });
  }
  if (opts.br) {
    children.push({ kind: "break", breakType: opts.br });
  }
  if (opts.afterBreakText) {
    children.push({ kind: "text", text: opts.afterBreakText });
  }
  return {
    bold: Boolean(opts.bold),
    italic: Boolean(opts.italic),
    strike: Boolean(opts.strike),
    size: opts.size ?? null,
    color: opts.color ?? null,
    underline: opts.underline ?? null,
    font: opts.font ?? null,
    highlight: opts.highlight ?? null,
    children,
  };
}

function buildDocumentModel() {
  const body = [];
  const hyperlinks = []; // { rId, url }
  let nextRelId = 10;

  function addLinkRel(url) {
    const rId = `rId${nextRelId++}`;
    hyperlinks.push({ rId, url });
    return rId;
  }

  // Cover title & metadata overview paragraphs
  body.push({
    kind: "paragraph",
    style: "Title",
    alignment: "center",
    spacingBefore: 480,
    spacingAfter: 240,
    children: [
      {
        kind: "run",
        run: makeRun("Distributed Storage & Telemetry Platform", {
          bold: true,
          size: 44,
          color: "1F4E79",
          font: "Calibri",
        }),
      },
    ],
  });

  body.push({
    kind: "paragraph",
    style: "Subtitle",
    alignment: "center",
    spacingBefore: 0,
    spacingAfter: 360,
    children: [
      {
        kind: "run",
        run: makeRun("Technical Architecture Specification & Verification Baseline — Edition 4.2", {
          italic: true,
          size: 26,
          color: "455A64",
          font: "Calibri",
        }),
      },
    ],
  });

  body.push({
    kind: "paragraph",
    style: "Normal",
    alignment: "both",
    spacingBefore: 120,
    spacingAfter: 180,
    children: [
      {
        kind: "run",
        run: makeRun("Document Control: ", { bold: true, size: 22, color: "1F4E79" }),
      },
      {
        kind: "run",
        run: makeRun(
          "This specification defines the normative wire protocols, storage invariants, safety bounds, and quantitative service-level targets across 12 platform subsystems. All compliance proofs use deterministic test vectors & reproducible builds with zero external runtime dependencies.",
          { size: 22, color: "222222" }
        ),
      },
    ],
  });

  body.push({
    kind: "paragraph",
    style: "Quote",
    alignment: "left",
    indentLeft: 720,
    indentRight: 720,
    spacingBefore: 120,
    spacingAfter: 200,
    children: [
      {
        kind: "run",
        run: makeRun(
          "Normative Rule — Every decoder boundary MUST validate archive bounds, reject <!DOCTYPE> entity expansion, verify IEEE CRC-32 checksums, and maintain throughput > 120 MB/s with p99 latency < 2.0 ms under sustained load.",
          { italic: true, size: 20, color: "37474F" }
        ),
      },
    ],
  });

  // 12 Chapters: each chapter adds ~16 paragraphs + 1 rich specification table (16 rows x 5 cols = 80 cells -> ~960 cells total!)
  for (let chIdx = 0; chIdx < CHAPTERS.length; chIdx++) {
    const ch = CHAPTERS[chIdx];
    const chNum = chIdx + 1;
    const linkRid = addLinkRel(ch.url);

    // Chapter Heading1
    body.push({
      kind: "paragraph",
      style: "Heading1",
      alignment: "left",
      spacingBefore: 320,
      spacingAfter: 140,
      children: [
        {
          kind: "run",
          run: makeRun(`${chNum}. ${ch.title}`, {
            bold: true,
            size: 32,
            color: ch.color,
            font: "Calibri",
          }),
        },
      ],
    });

    // Metadata line with tabs & hyperlink
    body.push({
      kind: "paragraph",
      style: "Normal",
      alignment: "left",
      spacingBefore: 40,
      spacingAfter: 120,
      children: [
        {
          kind: "run",
          run: makeRun(`Subsystem: `, { bold: true, size: 20, color: "263238" }),
        },
        {
          kind: "run",
          run: makeRun(`${ch.subsystem}`, {
            size: 20,
            color: ch.accent,
            tab: true,
            afterTabText: `Owner: ${ch.owner}`,
          }),
        },
        {
          kind: "run",
          run: makeRun("", { tab: true, afterTabText: "Reference: ", size: 20, color: "455A64" }),
        },
        {
          kind: "hyperlink",
          rId: linkRid,
          url: ch.url,
          runs: [
            makeRun(`${ch.code} Online Specification`, {
              underline: "single",
              size: 20,
              color: "0563C1",
            }),
          ],
        },
      ],
    });

    // Executive overview paragraph for chapter
    body.push({
      kind: "paragraph",
      style: "Normal",
      alignment: "both",
      indentFirstLine: 360,
      spacingBefore: 80,
      spacingAfter: 140,
      children: [
        {
          kind: "run",
          run: makeRun(
            `Section ${chNum} specifies the operational contract for "${ch.subsystem}" (${ch.code}). `,
            { bold: true, size: 22, color: "212121" }
          ),
        },
        {
          kind: "run",
          run: makeRun(
            `${makeTechSentence(`${ch.code}-OV1`, 5)} ${makeTechSentence(`${ch.code}-OV2`, 5)}`,
            { size: 22, color: "212121" }
          ),
        },
      ],
    });

    // 3 Topics per chapter, each with Heading2 + narrative paragraph + checklist paragraph + note paragraph
    for (let tIdx = 0; tIdx < ch.topics.length; tIdx++) {
      const topic = ch.topics[tIdx];
      const secId = `${chNum}.${tIdx + 1}`;

      body.push({
        kind: "paragraph",
        style: "Heading2",
        alignment: "left",
        spacingBefore: 200,
        spacingAfter: 80,
        children: [
          {
            kind: "run",
            run: makeRun(`${secId} ${topic}`, {
              bold: true,
              size: 26,
              color: ch.accent,
              font: "Calibri",
            }),
          },
        ],
      });

      body.push({
        kind: "paragraph",
        style: "Normal",
        alignment: "both",
        spacingBefore: 60,
        spacingAfter: 100,
        children: [
          {
            kind: "run",
            run: makeRun(`Design Contract (${ch.code}.${tIdx + 1}): `, {
              bold: true,
              size: 21,
              color: ch.color,
            }),
          },
          {
            kind: "run",
            run: makeRun(
              `In "${topic}", ${makeTechSentence(`${ch.code}-${tIdx + 1}A`, 5)} ${makeTechSentence(`${ch.code}-${tIdx + 1}B`, 5)}`,
              { size: 21, color: "263238" }
            ),
          },
          {
            kind: "run",
            run: makeRun(` Legacy v1.${chIdx}.${tIdx} framing deprecated`, {
              italic: true,
              strike: true,
              size: 20,
              color: "757575",
            }),
          },
          {
            kind: "run",
            run: makeRun(` — ${makeTechSentence(`${ch.code}-${tIdx + 1}C`, 2)}`, {
              size: 21,
              color: "263238",
            }),
          },
        ],
      });

      body.push({
        kind: "paragraph",
        style: "ListParagraph",
        alignment: "left",
        indentLeft: 720,
        indentHanging: 360,
        spacingBefore: 40,
        spacingAfter: 80,
        children: [
          {
            kind: "run",
            run: makeRun(`Invariant ${secId}.A`, {
              bold: true,
              underline: "single",
              size: 20,
              color: ch.color,
              tab: true,
              afterTabText: `Bounds 0 < payload_len <= ${(chNum + tIdx + 1) * 64} KiB & ${makeTechSentence(`${secId}.A`, 2)}`,
              br: "textWrapping",
              afterBreakText: `Invariant ${secId}.B — ${makeTechSentence(`${secId}.B`, 2)}`,
            }),
          },
        ],
      });

      body.push({
        kind: "paragraph",
        style: "Normal",
        alignment: "left",
        indentLeft: 360,
        spacingBefore: 20,
        spacingAfter: 100,
        children: [
          {
            kind: "run",
            run: makeRun(`Implementation Note (${ch.code}/${secId}): `, {
              bold: true,
              italic: true,
              size: 20,
              color: "455A64",
            }),
          },
          {
            kind: "run",
            run: makeRun(makeTechSentence(`${ch.code}/${secId}-IMPL`, 5), {
              size: 20,
              color: "37474F",
              font: "Consolas",
            }),
          },
        ],
      });
    }

    // Table caption paragraph
    body.push({
      kind: "paragraph",
      style: "Caption",
      alignment: "left",
      spacingBefore: 160,
      spacingAfter: 60,
      children: [
        {
          kind: "run",
          run: makeRun(`Table ${chNum}.1 — ${ch.subsystem} Quantitative Verification Matrix (${ch.code})`, {
            bold: true,
            italic: true,
            size: 20,
            color: ch.color,
          }),
        },
      ],
    });

    // Specification Table: 1 header row + 15 metric rows = 16 rows x 5 columns = 80 cells per table!
    // Across 12 tables: 192 rows, 960 cells!
    const rows = [];
    const colWidths = [2500, 1400, 1200, 1900, 2360];
    const headers = ["Verification Metric", "Measured", "Unit", "Target SLA", "Compliance Status"];
    rows.push({
      isHeader: true,
      cells: headers.map((label, ci) => ({
        widthDxa: colWidths[ci],
        paragraphs: [
          {
            style: "Normal",
            alignment: ci === 1 || ci === 2 ? "right" : "left",
            children: [
              {
                kind: "run",
                run: makeRun(label, {
                  bold: true,
                  size: 19,
                  color: "FFFFFF",
                  font: "Calibri",
                }),
              },
            ],
          },
        ],
      })),
    });

    for (let mi = 0; mi < METRIC_ROWS.length; mi++) {
      const m = METRIC_ROWS[mi];
      const measuredVal =
        m.step === 0
          ? "0"
          : m.unit === "ratio"
          ? `${((m.base + chIdx * m.step) / 100).toFixed(2)}x`
          : String(m.base + chIdx * m.step);
      const statusColor =
        m.status === "Zero" || m.status === "Proven" || m.status === "Verified"
          ? "1B5E20"
          : m.status === "Watched"
          ? "E65100"
          : "1565C0";

      rows.push({
        isHeader: false,
        cells: [
          {
            widthDxa: colWidths[0],
            paragraphs: [
              {
                style: "Normal",
                alignment: "left",
                children: [
                  {
                    kind: "run",
                    run: makeRun(`${ch.code}-${String(mi + 1).padStart(2, "0")} ${m.metric}`, {
                      bold: mi % 4 === 0,
                      size: 18,
                      color: "212121",
                    }),
                  },
                ],
              },
            ],
          },
          {
            widthDxa: colWidths[1],
            paragraphs: [
              {
                style: "Normal",
                alignment: "right",
                children: [
                  {
                    kind: "run",
                    run: makeRun(measuredVal, {
                      bold: true,
                      size: 18,
                      color: ch.color,
                      font: "Consolas",
                    }),
                  },
                ],
              },
            ],
          },
          {
            widthDxa: colWidths[2],
            paragraphs: [
              {
                style: "Normal",
                alignment: "right",
                children: [
                  {
                    kind: "run",
                    run: makeRun(m.unit, {
                      italic: true,
                      size: 18,
                      color: "546E7A",
                    }),
                  },
                ],
              },
            ],
          },
          {
            widthDxa: colWidths[3],
            paragraphs: [
              {
                style: "Normal",
                alignment: "left",
                children: [
                  {
                    kind: "run",
                    run: makeRun(m.sla, {
                      size: 18,
                      color: "37474F",
                      font: "Consolas",
                    }),
                  },
                ],
              },
            ],
          },
          {
            widthDxa: colWidths[4],
            paragraphs: [
              {
                style: "Normal",
                alignment: "left",
                children: [
                  {
                    kind: "run",
                    run: makeRun(`${m.status}`, {
                      bold: true,
                      size: 18,
                      color: statusColor,
                    }),
                  },
                  {
                    kind: "run",
                    run: makeRun(` [${ch.code}:${nextU32().toString(16).toUpperCase().padStart(8, "0")} ${TECH_ADJS[nextU32() % TECH_ADJS.length]}/${TECH_NOUNS[nextU32() % TECH_NOUNS.length]}]`, {
                      size: 18,
                      color: "607D8B",
                    }),
                  },
                ],
              },
            ],
          },
        ],
      });
    }

    body.push({
      kind: "table",
      style: "TableGrid",
      gridCols: colWidths,
      rows,
    });

    // Closing summary paragraph per chapter (+ page break between chapters except last)
    body.push({
      kind: "paragraph",
      style: "Normal",
      alignment: "both",
      spacingBefore: 120,
      spacingAfter: 200,
      children: [
        {
          kind: "run",
          run: makeRun(
            `Summary (${ch.code}): All 15 metrics for ${ch.subsystem} passed deterministic simulation & hardware CI gates — ${makeTechSentence(`${ch.code}-SUM`, 3)}`,
            {
              italic: true,
              size: 20,
              color: "37474F",
              br: chIdx < CHAPTERS.length - 1 ? "page" : null,
            }
          ),
        },
      ],
    });
  }

  // Closing appendix sign-off paragraph
  body.push({
    kind: "paragraph",
    style: "Heading1",
    alignment: "left",
    spacingBefore: 240,
    spacingAfter: 120,
    children: [
      {
        kind: "run",
        run: makeRun("Appendix A — Reproducibility & Interoperability Sign-Off", {
          bold: true,
          size: 30,
          color: "1F4E79",
        }),
      },
    ],
  });

  body.push({
    kind: "paragraph",
    style: "Normal",
    alignment: "left",
    spacingBefore: 60,
    spacingAfter: 120,
    children: [
      {
        kind: "run",
        run: makeRun(
          "This OOXML package conforms to ECMA-376 Part 1 (WordprocessingML) and Part 2 (OPC), verified for lossless parsing and bit-exact checksum parity across native and WebAssembly runtimes.",
          { size: 21, color: "212121" }
        ),
      },
    ],
  });

  return { body, hyperlinks };
}

// ---------------------------------------------------------------------------
// Serialize OOXML Parts
// ---------------------------------------------------------------------------
function serializeRunXml(run, out) {
  out.push("<w:r>");
  const hasRpr =
    run.bold ||
    run.italic ||
    run.strike ||
    run.size !== null ||
    run.color !== null ||
    run.underline !== null ||
    run.font !== null ||
    run.highlight !== null;
  if (hasRpr) {
    out.push("<w:rPr>");
    if (run.font !== null) {
      const f = xmlEsc(run.font);
      out.push(`<w:rFonts w:ascii="${f}" w:hAnsi="${f}"/>`);
    }
    if (run.bold) out.push("<w:b/>");
    if (run.italic) out.push("<w:i/>");
    if (run.strike) out.push("<w:strike/>");
    if (run.color !== null) out.push(`<w:color w:val="${xmlEsc(run.color)}"/>`);
    if (run.size !== null) out.push(`<w:sz w:val="${run.size}"/><w:szCs w:val="${run.size}"/>`);
    if (run.highlight !== null) out.push(`<w:highlight w:val="${xmlEsc(run.highlight)}"/>`);
    if (run.underline !== null) out.push(`<w:u w:val="${xmlEsc(run.underline)}"/>`);
    out.push("</w:rPr>");
  }
  for (const ch of run.children) {
    if (ch.kind === "text") {
      out.push(`<w:t xml:space="preserve">${xmlEsc(ch.text)}</w:t>`);
    } else if (ch.kind === "tab") {
      out.push("<w:tab/>");
    } else if (ch.kind === "break") {
      if (ch.breakType === "page") out.push(`<w:br w:type="page"/>`);
      else if (ch.breakType === "column") out.push(`<w:br w:type="column"/>`);
      else out.push("<w:br/>");
    }
  }
  out.push("</w:r>");
}

function serializeParagraphXml(p, out) {
  out.push("<w:p>");
  const hasInd =
    p.indentLeft !== undefined ||
    p.indentRight !== undefined ||
    p.indentFirstLine !== undefined ||
    p.indentHanging !== undefined;
  const hasSp = p.spacingBefore !== undefined || p.spacingAfter !== undefined;
  const hasPpr = Boolean(p.style) || Boolean(p.alignment) || hasInd || hasSp;
  if (hasPpr) {
    out.push("<w:pPr>");
    if (p.style) out.push(`<w:pStyle w:val="${xmlEsc(p.style)}"/>`);
    if (hasSp) {
      let s = "<w:spacing";
      if (p.spacingBefore !== undefined) s += ` w:before="${p.spacingBefore}"`;
      if (p.spacingAfter !== undefined) s += ` w:after="${p.spacingAfter}"`;
      s += "/>";
      out.push(s);
    }
    if (hasInd) {
      let s = "<w:ind";
      if (p.indentLeft !== undefined) s += ` w:left="${p.indentLeft}"`;
      if (p.indentRight !== undefined) s += ` w:right="${p.indentRight}"`;
      if (p.indentFirstLine !== undefined) s += ` w:firstLine="${p.indentFirstLine}"`;
      if (p.indentHanging !== undefined) s += ` w:hanging="${p.indentHanging}"`;
      s += "/>";
      out.push(s);
    }
    if (p.alignment) out.push(`<w:jc w:val="${xmlEsc(p.alignment)}"/>`);
    out.push("</w:pPr>");
  }
  for (const ch of p.children) {
    if (ch.kind === "run") {
      serializeRunXml(ch.run, out);
    } else if (ch.kind === "hyperlink") {
      out.push(`<w:hyperlink r:id="${xmlEsc(ch.rId)}">`);
      for (const r of ch.runs) serializeRunXml(r, out);
      out.push("</w:hyperlink>");
    }
  }
  out.push("</w:p>");
}

function serializeTableXml(t, out) {
  out.push("<w:tbl><w:tblPr>");
  if (t.style) out.push(`<w:tblStyle w:val="${xmlEsc(t.style)}"/>`);
  const totalW = t.gridCols.reduce((a, b) => a + b, 0);
  out.push(`<w:tblW w:w="${totalW}" w:type="dxa"/>`);
  out.push("</w:tblPr><w:tblGrid>");
  for (const w of t.gridCols) out.push(`<w:gridCol w:w="${w}"/>`);
  out.push("</w:tblGrid>");
  for (const row of t.rows) {
    out.push("<w:tr>");
    if (row.isHeader) out.push("<w:trPr><w:tblHeader/></w:trPr>");
    for (const cell of row.cells) {
      out.push("<w:tc>");
      if (cell.widthDxa !== undefined) {
        out.push(`<w:tcPr><w:tcW w:w="${cell.widthDxa}" w:type="dxa"/></w:tcPr>`);
      }
      for (const p of cell.paragraphs) serializeParagraphXml(p, out);
      out.push("</w:tc>");
    }
    out.push("</w:tr>");
  }
  out.push("</w:tbl>");
}

function serializeDocumentXml(model) {
  const out = [];
  out.push(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`);
  out.push(
    `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body>`
  );
  for (const el of model.body) {
    if (el.kind === "paragraph") serializeParagraphXml(el, out);
    else if (el.kind === "table") serializeTableXml(el, out);
  }
  out.push(
    `<w:sectPr><w:headerReference w:type="default" r:id="rId4"/><w:footerReference w:type="default" r:id="rId5"/><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr>`
  );
  out.push(`</w:body></w:document>`);
  return Buffer.from(out.join(""), "utf8");
}

// ---------------------------------------------------------------------------
// Deterministic ZIP Builder (DEFLATE level 6, IEEE CRC-32, fixed DOS date)
// ---------------------------------------------------------------------------
const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) {
    c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC_TABLE[i] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function buildZip(entries) {
  const localChunks = [];
  const cdChunks = [];
  let offset = 0;

  for (const e of entries) {
    const nameBuf = Buffer.from(e.name, "utf8");
    const plain = e.data;
    const crc = crc32(plain);
    const comp = zlib.deflateRawSync(plain, { level: 6 });
    const method = 8;

    const lfh = Buffer.alloc(30);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(20, 4);
    lfh.writeUInt16LE(0x0800, 6);
    lfh.writeUInt16LE(method, 8);
    lfh.writeUInt16LE(0, 10);
    lfh.writeUInt16LE(0x0021, 12);
    lfh.writeUInt32LE(crc, 14);
    lfh.writeUInt32LE(comp.length, 18);
    lfh.writeUInt32LE(plain.length, 22);
    lfh.writeUInt16LE(nameBuf.length, 26);
    lfh.writeUInt16LE(0, 28);

    localChunks.push(lfh, nameBuf, comp);

    const cdh = Buffer.alloc(46);
    cdh.writeUInt32LE(0x02014b50, 0);
    cdh.writeUInt16LE(20, 4);
    cdh.writeUInt16LE(20, 6);
    cdh.writeUInt16LE(0x0800, 8);
    cdh.writeUInt16LE(method, 10);
    cdh.writeUInt16LE(0, 12);
    cdh.writeUInt16LE(0x0021, 14);
    cdh.writeUInt32LE(crc, 16);
    cdh.writeUInt32LE(comp.length, 20);
    cdh.writeUInt32LE(plain.length, 24);
    cdh.writeUInt16LE(nameBuf.length, 28);
    cdh.writeUInt16LE(0, 30);
    cdh.writeUInt16LE(0, 32);
    cdh.writeUInt16LE(0, 34);
    cdh.writeUInt16LE(0, 36);
    cdh.writeUInt32LE(0, 38);
    cdh.writeUInt32LE(offset, 42);

    cdChunks.push(cdh, nameBuf);
    offset += lfh.length + nameBuf.length + comp.length;
  }

  const cdBuf = Buffer.concat(cdChunks);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localChunks, cdBuf, eocd]);
}

// ---------------------------------------------------------------------------
// Independent FNV-1a 64-bit Parity Oracle
// Matches both Blood (`docx_ooxml.read_docx_with_buffers`) and Rust (`docx_rs::read_docx`).
// ---------------------------------------------------------------------------
const MASK64 = 0xffffffffffffffffn;
const FNV_OFFSET = 0xcbf29ce484222325n;
const FNV_PRIME = 0x0100000001b3n;
const REJECTED = 0xdeadbeefdeadbeefn;

function mix(h, v) {
  return ((h ^ (BigInt(v) & MASK64)) * FNV_PRIME) & MASK64;
}

function foldBytes(h, buf) {
  for (let i = 0; i < buf.length; i++) {
    h = ((h ^ BigInt(buf[i])) * FNV_PRIME) & MASK64;
  }
  return h;
}

function foldStr(h, s) {
  const b = Buffer.from(s, "utf8");
  return foldBytes(mix(h, b.length), b);
}

function foldOptStr(h, opt) {
  if (opt === null || opt === undefined) return mix(h, 0);
  return foldStr(mix(h, 1), opt);
}

function foldOptU64(h, opt) {
  if (opt === null || opt === undefined) return mix(h, 0);
  return mix(mix(h, 1), opt);
}

function oracleChecksum(model) {
  let h = FNV_OFFSET;
  let totalParagraphs = 0;
  let totalTables = 0;
  let totalCells = 0;
  let totalRuns = 0;

  function foldRun(run) {
    totalRuns++;
    const flags = (run.bold ? 1 : 0) | (run.italic ? 2 : 0) | (run.strike ? 4 : 0);
    h = mix(h, flags);
    h = foldOptU64(h, run.size);
    h = foldOptStr(h, run.color);
    h = foldOptStr(h, run.underline);
    for (const ch of run.children) {
      if (ch.kind === "text") {
        h = foldStr(mix(h, 1), ch.text);
      } else if (ch.kind === "tab") {
        h = mix(h, 2);
      } else if (ch.kind === "break") {
        const code = ch.breakType === "page" ? 1 : ch.breakType === "column" ? 2 : 0;
        h = mix(mix(h, 3), code);
      }
    }
    h = mix(h, 0xffff0003);
  }

  function foldParagraph(p) {
    totalParagraphs++;
    h = foldOptStr(h, p.style ?? null);
    h = foldOptStr(h, p.alignment ?? null);
    for (const ch of p.children) {
      if (ch.kind === "run") {
        h = mix(h, 10);
        foldRun(ch.run);
      } else if (ch.kind === "hyperlink") {
        h = mix(h, 11);
        for (const r of ch.runs) {
          h = mix(h, 10);
          foldRun(r);
        }
      }
    }
    h = mix(h, 0xffff0001);
  }

  function foldTable(t) {
    totalTables++;
    h = mix(h, t.rows.length);
    for (const row of t.rows) {
      h = mix(h, row.cells.length);
      for (const cell of row.cells) {
        totalCells++;
        for (const p of cell.paragraphs) {
          h = mix(h, 20);
          foldParagraph(p);
        }
        h = mix(h, 0xffff0002);
      }
    }
  }

  for (const el of model.body) {
    if (el.kind === "paragraph") {
      h = mix(h, 100);
      foldParagraph(el);
    } else if (el.kind === "table") {
      h = mix(h, 200);
      foldTable(el);
    }
  }

  h = mix(h, totalParagraphs);
  h = mix(h, totalTables);
  h = mix(h, totalCells);
  h = mix(h, totalRuns);

  const checksum = h === REJECTED ? (h ^ 1n) : h;
  return { checksum, totalParagraphs, totalTables, totalCells, totalRuns };
}

// ---------------------------------------------------------------------------
// Generate Complete OPC `.docx` Package
// ---------------------------------------------------------------------------
const model = buildDocumentModel();

const contentTypesXml = Buffer.from(
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
    `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
    `<Default Extension="xml" ContentType="application/xml"/>` +
    `<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>` +
    `<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>` +
    `<Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/>` +
    `<Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/>` +
    `<Override PartName="/word/header1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/>` +
    `<Override PartName="/word/footer1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/>` +
    `<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>` +
    `</Types>`,
  "utf8"
);

const rootRelsXml = Buffer.from(
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>` +
    `<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>` +
    `</Relationships>`,
  "utf8"
);

const docRelsParts = [
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`,
  `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">`,
  `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>`,
  `<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings" Target="settings.xml"/>`,
  `<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/>`,
  `<Relationship Id="rId4" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header1.xml"/>`,
  `<Relationship Id="rId5" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer1.xml"/>`,
];
for (const hl of model.hyperlinks) {
  docRelsParts.push(
    `<Relationship Id="${xmlEsc(hl.rId)}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="${xmlEsc(hl.url)}" TargetMode="External"/>`
  );
}
docRelsParts.push(`</Relationships>`);
const docRelsXml = Buffer.from(docRelsParts.join(""), "utf8");

const corePropsXml = Buffer.from(
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" ` +
    `xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">` +
    `<dc:title>Distributed Storage &amp; Telemetry Platform — Technical Architecture Specification</dc:title>` +
    `<dc:subject>ECMA-376 OOXML WordprocessingML Benchmark Fixture</dc:subject>` +
    `<dc:creator>Platform Architecture Group</dc:creator>` +
    `<cp:keywords>ooxml, docx, storage, telemetry, wasm32</cp:keywords>` +
    `<dc:description>Deterministic multi-chapter technical specification with formatted runs, hyperlinks, headers, footers, and verification tables.</dc:description>` +
    `<cp:lastModifiedBy>Release Automation</cp:lastModifiedBy>` +
    `<dcterms:created xsi:type="dcterms:W3CDTF">2026-01-01T00:00:00Z</dcterms:created>` +
    `<dcterms:modified xsi:type="dcterms:W3CDTF">2026-01-01T00:00:00Z</dcterms:modified>` +
    `</cp:coreProperties>`,
  "utf8"
);

const stylesXml = Buffer.from(
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">` +
    `<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri"/><w:sz w:val="22"/><w:szCs w:val="22"/></w:rPr></w:rPrDefault></w:docDefaults>` +
    `<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>` +
    `<w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:basedOn w:val="Normal"/><w:rPr><w:b/><w:sz w:val="44"/><w:color w:val="1F4E79"/></w:rPr></w:style>` +
    `<w:style w:type="paragraph" w:styleId="Subtitle"><w:name w:val="Subtitle"/><w:basedOn w:val="Normal"/><w:rPr><w:i/><w:sz w:val="26"/><w:color w:val="455A64"/></w:rPr></w:style>` +
    `<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:rPr><w:b/><w:sz w:val="32"/><w:color w:val="1F4E79"/></w:rPr></w:style>` +
    `<w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/><w:basedOn w:val="Normal"/><w:rPr><w:b/><w:sz w:val="26"/><w:color w:val="2E75B6"/></w:rPr></w:style>` +
    `<w:style w:type="paragraph" w:styleId="Quote"><w:name w:val="Quote"/><w:basedOn w:val="Normal"/><w:rPr><w:i/><w:sz w:val="20"/><w:color w:val="37474F"/></w:rPr></w:style>` +
    `<w:style w:type="paragraph" w:styleId="ListParagraph"><w:name w:val="List Paragraph"/><w:basedOn w:val="Normal"/></w:style>` +
    `<w:style w:type="paragraph" w:styleId="Caption"><w:name w:val="caption"/><w:basedOn w:val="Normal"/><w:rPr><w:b/><w:i/><w:sz w:val="20"/></w:rPr></w:style>` +
    `<w:style w:type="table" w:default="1" w:styleId="TableGrid"><w:name w:val="Table Grid"/></w:style>` +
    `</w:styles>`,
  "utf8"
);

const settingsXml = Buffer.from(
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<w:settings xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">` +
    `<w:defaultTabStop w:val="720"/>` +
    `</w:settings>`,
  "utf8"
);

const numberingXml = Buffer.from(
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"/>`,
  "utf8"
);

const headerXml = Buffer.from(
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">` +
    `<w:p><w:pPr><w:jc w:val="right"/></w:pPr><w:r><w:rPr><w:i/><w:sz w:val="18"/><w:color w:val="607D8B"/></w:rPr>` +
    `<w:t xml:space="preserve">Platform Technical Architecture Specification — Edition 4.2</w:t></w:r></w:p>` +
    `</w:hdr>`,
  "utf8"
);

const footerXml = Buffer.from(
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<w:ftr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">` +
    `<w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:rPr><w:sz w:val="18"/><w:color w:val="607D8B"/></w:rPr>` +
    `<w:t xml:space="preserve">ECMA-376 OOXML WordprocessingML Deterministic Test Baseline</w:t></w:r></w:p>` +
    `</w:ftr>`,
  "utf8"
);

const documentXml = serializeDocumentXml(model);

const archive = buildZip([
  { name: "[Content_Types].xml", data: contentTypesXml },
  { name: "_rels/.rels", data: rootRelsXml },
  { name: "docProps/core.xml", data: corePropsXml },
  { name: "word/_rels/document.xml.rels", data: docRelsXml },
  { name: "word/styles.xml", data: stylesXml },
  { name: "word/settings.xml", data: settingsXml },
  { name: "word/numbering.xml", data: numberingXml },
  { name: "word/header1.xml", data: headerXml },
  { name: "word/footer1.xml", data: footerXml },
  { name: "word/document.xml", data: documentXml },
]);

fs.writeFileSync(OUT_PATH, archive);

const topParagraphs = model.body.filter((e) => e.kind === "paragraph").length;
const totalRows = model.body
  .filter((e) => e.kind === "table")
  .reduce((acc, t) => acc + t.rows.length, 0);
const sha256 = crypto.createHash("sha256").update(archive).digest("hex");
const { checksum, totalParagraphs, totalTables, totalCells, totalRuns } = oracleChecksum(model);

console.log(`Generated: ${OUT_PATH}`);
console.log(`Compressed .docx bytes: ${archive.length} (${(archive.length / 1024).toFixed(2)} KiB)`);
console.log(`Uncompressed word/document.xml bytes: ${documentXml.length} (${(documentXml.length / 1024).toFixed(2)} KiB)`);
console.log(
  `Structure: ${topParagraphs} top-level paragraphs, ${totalTables} tables (${totalRows} rows, ${totalCells} cells), ${totalParagraphs} total paragraphs, ${totalRuns} runs, ${model.hyperlinks.length} hyperlinks`
);
console.log(`SHA-256: ${sha256}`);
console.log(`Oracle FNV-1a (dec): ${checksum.toString(10)}`);
console.log(`Oracle FNV-1a (hex): 0x${checksum.toString(16).padStart(16, "0")}`);

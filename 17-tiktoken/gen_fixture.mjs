#!/usr/bin/env node
// Deterministic fixture generator for 17-tiktoken (Blood tiktoken vs Rust openai/tiktoken 0.14.0).
// Produces _bench/17-tiktoken/fixture.bin (~135 KiB):
//   <synthetic .tiktoken BPE vocabulary: 256 single bytes + 1,664 BPE merges in `<base64> <rank>\n` format>
//   \0
//   <80 realistic LLM prompts separated by 0x1e: first 64 ordinary, last 16 with <|endoftext|> & <|fim_prefix|>>

import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = dirname(fileURLToPath(import.meta.url));

function makeRng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s;
  };
}

const rng = makeRng(0x54494b54); // "TIKT"
const pick = (arr) => arr[rng() % arr.length];

// Seed snippets used both to train a genuine bottom-up BPE vocabulary and to assemble realistic prompts.
const proseBlocks = [
  "Modern compilers transform high-level expressions into compact machine code, but developers don't always see how memory layout, cache locality, and branch prediction interact under production load.",
  "When we benchmark tokenizers across native x86_64 and freestanding WebAssembly, we've found that pre-tokenization throughput and hash table probe speed dominate latency on realistic prompts.",
  "You're reading a technical note on deterministic systems engineering: it's essential that every test vector, checksum, and serialization boundary remains reproducible across platforms.",
  "Distributed databases won't magically guarantee linearizability unless consensus logs, leader leases, and monotonic clocks are audited end-to-end; DON'T ignore tail latency spikes.",
  "Engineers shouldn't rely on ad-hoc string slicing when parsing structured logs, because UTF-8 multi-byte boundaries, escaped quotes, and nested brackets require strict state machines.",
  "In practice, streaming inference pipelines batch hundreds of chat completions per second, where prompt caching, prefix sharing, and sub-millisecond BPE encoding cut p99 latency in half.",
  "They'll often ask whether zero-copy slices matter for short inputs; once payloads reach tens of kilobytes, avoiding redundant heap allocations saves both RSS and allocator contention.",
  "Security audits verify capability isolation, bounded recursion depths, and deterministic hashing so untrusted inputs can't trigger quadratic blowups or denial-of-service conditions.",
];

const codeBlocks = [
  `pub fn process_batch(items: &[Record], limit: usize) -> Result<Summary, Error> {
    let mut total: u64 = 0;
    let mut accepted: usize = 0;
    for item in items.iter().take(limit) {
        if item.active && item.score >= 75 {
            total = total.saturating_add(item.weight as u64 * 100);
            accepted += 1;
        }
    }
    Ok(Summary { total, accepted, ratio_bps: (accepted * 10000) / items.len().max(1) })
}`,
  `async function fetchPaginatedOrders(endpoint, token, maxPages = 12) {
  const results = [];
  for (let page = 1; page <= maxPages; page += 1) {
    const res = await fetch(\`\${endpoint}?page=\${page}&limit=50\`, {
      headers: { Authorization: \`Bearer \${token}\`, Accept: 'application/json' },
    });
    if (!res.ok) throw new Error(\`HTTP \${res.status} on page \${page}\`);
    const body = await res.json();
    results.push(...body.orders);
    if (!body.has_more) break;
  }
  return results;
}`,
  `def evaluate_pipeline(documents, config):
    metrics = {"processed": 0, "skipped": 0, "tokens": 0}
    for doc in documents:
        if not doc.get("enabled", True):
            metrics["skipped"] += 1
            continue
        chunks = [doc["text"][i:i + 256] for i in range(0, len(doc["text"]), 256)]
        metrics["processed"] += 1
        metrics["tokens"] += sum(len(c.split()) for c in chunks)
    return metrics`,
  `SELECT o.region, COUNT(*) AS order_count, SUM(o.total_cents) AS gross_cents
FROM analytics.orders AS o
INNER JOIN analytics.customers AS c ON c.id = o.customer_id
WHERE o.status IN ('paid', 'shipped') AND o.created_at >= '2026-01-01'
GROUP BY o.region
ORDER BY gross_cents DESC
LIMIT 25;`,
  `pub struct RingBuffer<T> {
    priv slots: Vec<Option<T>>,
    priv head: u64,
    priv tail: u64,
    priv count: u64,
}
pub fn RingBuffer.push<T>(mut rb: RingBuffer<T>, move val: T) -> bool {
    if rb.count == rb.slots.len() { return false }
    rb.slots[rb.tail] = .Some(move val)
    rb.tail = (rb.tail + 1u64) % rb.slots.len()
    rb.count += 1u64
    true
}`,
];

const jsonBlocks = [
  `{"event":"checkout.completed","version":2,"timestamp":"2026-12-30T07:15:42Z","request_id":"req_9823410","metrics":{"latency_ms":14,"db_rows":42,"cache_hit":true},"items":[{"sku":"SKU-4021","qty":2,"price_cents":12990},{"sku":"SKU-8810","qty":1,"price_cents":4990}]}`,
  `{"service":"tokenizer-edge","region":"sa-east-1","status":"healthy","nodes":[{"id":"edge-01","cpu_pct":37,"rss_mb":48,"uptime_sec":864120},{"id":"edge-02","cpu_pct":41,"rss_mb":52,"uptime_sec":864095}],"limits":{"max_tokens":128000,"rate_rpm":6000}}`,
  `{"model":"gpt-4-turbo","usage":{"prompt_tokens":1536,"completion_tokens":384,"total_tokens":1920},"finish_reason":"stop","metadata":{"tenant":"acme-corp","tier":"enterprise","trace":"tr-2026-88421"}}`,
];

const unicodeBlocks = [
  "Relatório de operação em São Paulo: análise de café, ação imediata, preço médio R$ 1.249,90 e confirmação de entrega rápida.",
  "Notes techniques à Paris: résumé d'architecture, approche naïve vs algorithme déterministe, évaluation des performances en production.",
  "Systembericht München: Straße 42, Übersicht der Messwerte, maximale Größe 160 KiB, vollständige Prüfung ohne Abweichungen.",
  "Multilingual telemetry check: Ελληνικά δεδομένα 2026, Привет мир 987654, 日本語テスト文字列, 中文自然语言处理 🚀 ⚡ ✅.",
];

const numericBlocks = [
  "Benchmarks recorded 1, 12, 123, 1234, 12345, 123456, 1234567, 9876543210 across runs #101..#250 with p50=2.45ms, p95=4.80ms, p99=7.12ms, and budget=1000000.",
  "Ports: 80, 443, 3000, 5432, 6379, 8080, 9090; IPv4 192.168.10.42 and 10.240.0.15; hex masks 0x0100000001b3 and 0xcbf29ce484222325.",
  "Invoice #2026-00491 | Subtotal: 48290 | Discount: 4829 | Tax: 3585 | Grand Total: 47046 | Ref: 774109823411.",
];

const markdownBlocks = [
  "### Deployment Checklist\n- Verify SHA-256 digest of `fixture.bin`\n- Confirm 0 host imports in `wasm32-unknown-unknown`\n- Compare Native x86_64 vs WASM32 throughput and peak RSS\n- Archive benchmark JSON under `_bench/out/`",
  "| Stage | Input KiB | Tokens | Throughput MB/s | Status |\n| --- | ---: | ---: | ---: | --- |\n| Pre-tokenize | 138.4 | 34210 | 42.8 | PASS |\n| BPE Merge | 138.4 | 34210 | 31.5 | PASS |",
];

// Build training corpus for genuine bottom-up BPE merges.
const trainingText = [
  ...proseBlocks,
  ...proseBlocks,
  ...codeBlocks,
  ...codeBlocks,
  ...jsonBlocks,
  ...jsonBlocks,
  ...unicodeBlocks,
  ...unicodeBlocks,
  ...numericBlocks,
  ...numericBlocks,
  ...markdownBlocks,
  ...markdownBlocks,
  // Add common English/code/JSON vocabulary glue so frequent subwords get clean ranks
  " the of and to in a is that for it as was with be by on not he i this are or his from at which but have an had they you were their one all we can her has there been if more when will would who so no out up into do about what which time could than only new some very just like over such our even most made after also did many before must through back years where much your way well down should because each people those take state good make",
  " function return const let var class struct enum impl match while for if else true false null undefined async await import export from pub fn mut self Self Result Option Vec String HashMap Ok Err Some None",
  " http https www com org net io dev api v1 v2 json utf8 html css sql xml yaml toml sha256 base64 token tokens prompt prompts model system user assistant",
].join('\n');

// Split training text into cl100k-like pieces so learned merges align with cl100k pre-tokenization.
const pieceRe =
  /'(?:[sdmtSDMT]|[lL]{2}|[vV][eE]|[rR][eE])|[^\r\n\p{L}\p{N}]?\p{L}+|\p{N}{1,3}| ?[^\s\p{L}\p{N}]+[\r\n]*|\s+/gu;

const pieceFreqs = new Map();
for (const m of trainingText.matchAll(pieceRe)) {
  const s = m[0];
  pieceFreqs.set(s, (pieceFreqs.get(s) || 0) + 1);
}

// Initialize vocab with all 256 single bytes at ranks 0..255.
const vocab = [];
const seenB64 = new Set();
for (let b = 0; b < 256; b++) {
  const buf = Buffer.from([b]);
  vocab.push(buf);
  seenB64.add(buf.toString('base64'));
}

// Convert unique pieces to arrays of token IDs + weights.
const words = [];
for (const [pieceStr, freq] of pieceFreqs.entries()) {
  const bytes = Buffer.from(pieceStr, 'utf8');
  if (bytes.length < 2) continue;
  const ids = Array.from(bytes);
  words.push({ ids, freq });
}

const TARGET_MERGES = 1664; // Total vocab = 256 + 1664 = 1920 tokens

for (let step = 0; step < TARGET_MERGES; step++) {
  const pairCounts = new Map();
  for (let wi = 0; wi < words.length; wi++) {
    const { ids, freq } = words[wi];
    for (let j = 0; j + 1 < ids.length; j++) {
      const key = ids[j] * 65536 + ids[j + 1];
      pairCounts.set(key, (pairCounts.get(key) || 0) + freq);
    }
  }

  let bestKey = -1;
  let bestCount = 0;
  for (const [key, count] of pairCounts.entries()) {
    if (count > bestCount || (count === bestCount && key < bestKey)) {
      bestCount = count;
      bestKey = key;
    }
  }
  if (bestKey < 0 || bestCount < 1) {
    break;
  }

  const left = Math.floor(bestKey / 65536);
  const right = bestKey % 65536;
  const mergedBuf = Buffer.concat([vocab[left], vocab[right]]);
  const b64 = mergedBuf.toString('base64');
  if (seenB64.has(b64)) {
    throw new Error(`Duplicate merged token at step ${step}`);
  }
  const newId = vocab.length;
  vocab.push(mergedBuf);
  seenB64.add(b64);

  // Apply merge left-to-right across all words.
  for (let wi = 0; wi < words.length; wi++) {
    const ids = words[wi].ids;
    if (ids.length < 2) continue;
    let changed = false;
    for (let j = 0; j + 1 < ids.length; j++) {
      if (ids[j] === left && ids[j + 1] === right) {
        changed = true;
        break;
      }
    }
    if (!changed) continue;
    const next = [];
    for (let j = 0; j < ids.length; j++) {
      if (j + 1 < ids.length && ids[j] === left && ids[j + 1] === right) {
        next.push(newId);
        j += 1;
      } else {
        next.push(ids[j]);
      }
    }
    words[wi].ids = next;
  }
}

if (vocab.length < 1500) {
  throw new Error(`Expected >= 1500 tokens in synthetic vocab, got ${vocab.length}`);
}

const vocabLines = [];
for (let rank = 0; rank < vocab.length; rank++) {
  vocabLines.push(`${vocab[rank].toString('base64')} ${rank}`);
}
const vocabText = vocabLines.join('\n') + '\n';

// Generate 80 realistic prompts (~1,350 bytes each => ~108 KiB prompts + ~28 KiB vocab => ~136 KiB fixture).
const prompts = [];

for (let i = 0; i < 64; i++) {
  const parts = [];
  parts.push(`Prompt #${String(i + 1).padStart(2, '0')} [session-${1000 + i * 17}]:`);
  parts.push(pick(proseBlocks));
  parts.push(pick(proseBlocks));
  parts.push(pick(proseBlocks));
  if (i % 2 === 0) {
    parts.push('```code\n' + pick(codeBlocks) + '\n```');
  } else {
    parts.push(pick(markdownBlocks));
  }
  parts.push('Payload: ' + pick(jsonBlocks));
  parts.push(pick(numericBlocks));
  if (i % 2 === 1) {
    parts.push(pick(unicodeBlocks));
  }
  // Exercise large-piece (>= 100 bytes) O(n log n) BPE merge path on 2 prompts
  if (i === 17 || i === 49) {
    parts.push(
      'LongToken=' +
        'deterministic_tokenizer_benchmark_identifier_'.repeat(3) +
        `case_${i}`
    );
  }
  // Exercise contractions, trailing whitespace, and newline clusters
  parts.push(
    `Summary: it's verified, they'll confirm, DON'T skip edge #${i + 100}.\n  \nEnd of case ${i + 1}.`
  );
  prompts.push(parts.join('\n\n'));
}

// Last 16 prompts (indices 64..79): include <|endoftext|> and <|fim_prefix|> for encode_with_special_tokens.
for (let i = 0; i < 16; i++) {
  const idx = 64 + i;
  const parts = [];
  parts.push(`<|fim_prefix|>// Task ${idx + 1}: complete handler for request_${2000 + i * 13}`);
  parts.push(pick(codeBlocks));
  parts.push(`<|endoftext|>`);
  parts.push(`User context #${idx + 1}: ${pick(proseBlocks)}`);
  parts.push(`Telemetry: ${pick(jsonBlocks)}`);
  parts.push(pick(unicodeBlocks));
  parts.push(`<|fim_prefix|>${pick(numericBlocks)}<|endoftext|>`);
  prompts.push(parts.join('\n'));
}

// Validate no prompt contains 0x00 or 0x1e
for (let i = 0; i < prompts.length; i++) {
  if (prompts[i].includes('\0') || prompts[i].includes('\x1e')) {
    throw new Error(`Prompt ${i} contains forbidden delimiter byte`);
  }
}

const vocabBytes = Buffer.from(vocabText, 'utf8');
const promptsBytes = Buffer.from(prompts.join('\x1e'), 'utf8');
const payload = Buffer.concat([vocabBytes, Buffer.from([0]), promptsBytes]);

const outPath = join(DIR, 'fixture.bin');
writeFileSync(outPath, payload);
console.log(
  `wrote ${outPath}: ${payload.length} bytes (vocab=${vocabBytes.length} bytes / ${vocab.length} tokens, prompts=${promptsBytes.length} bytes / ${prompts.length} prompts)`
);

#!/usr/bin/env node
// Deterministic generator + independent reference oracle for 300-aho-corasick
// benchmark fixture ("AHC1").
//
// Produces 3 realistic multi-pattern scenarios (~258 KiB total):
//   Scenario 0 (mode=0): 32-pattern security/log IOC scan over 128 KiB HTTP/server log
//                        haystack (LeftmostFirst: find_iter + replace_all_bytes)
//   Scenario 1 (mode=1): 120-pattern keyword dictionary over 64 KiB mixed prose/code
//                        haystack (Standard: find_iter + find_overlapping_iter;
//                        LeftmostLongest: find_iter)
//   Scenario 2 (mode=2): 24-pattern case-insensitive PII/SQLi scan over 64 KiB mixed-case
//                        API payload (ascii_case_insensitive=true, LeftmostFirst:
//                        find_iter + replace_all_bytes)
//
// No Math.random(), no wall-clock timestamps — 100% deterministic.
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(__dirname, 'fixture.bin');

// Mulberry32 deterministic PRNG.
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return (t ^ (t >>> 14)) >>> 0;
  };
}

// ---------------------------------------------------------------------------
// Scenario 0: 32 Security / Log IOC Patterns + 32 Replacements + 128 KiB Log
// ---------------------------------------------------------------------------
const SCENARIO_0_PAIRS = [
  ['eval(base64_decode', '[IOC:PHP_EVAL]'],
  ['/etc/passwd', '[IOC:PASSWD]'],
  ['/etc/shadow', '[IOC:SHADOW]'],
  ['../../etc/', '[IOC:TRAVERSAL]'],
  ['<script>alert', '[IOC:XSS]'],
  ['cmd.exe /c', '[IOC:CMD]'],
  ['powershell -enc', '[IOC:PS_ENC]'],
  ['wget http://', '[IOC:WGET]'],
  ['curl -sSL', '[IOC:CURL]'],
  ['xmrig-miner', '[IOC:MINER]'],
  ['jndi:ldap://', '[IOC:LOG4J]'],
  ['jndi:rmi://', '[IOC:LOG4J_RMI]'],
  ['wp-login.php', '[IOC:WP_LOGIN]'],
  ['xmlrpc.php', '[IOC:XMLRPC]'],
  ['phpMyAdmin', '[IOC:PMA]'],
  ['/.git/config', '[IOC:GIT_CFG]'],
  ['/.env.production', '[IOC:ENV_PROD]'],
  ['/.env', '[IOC:ENV]'],
  ['sqlmap/1.', '[IOC:SQLMAP]'],
  ['nikto/2.', '[IOC:NIKTO]'],
  ['masscan/1.', '[IOC:MASSCAN]'],
  ['zgrab/0.', '[IOC:ZGRAB]'],
  ['nmap scripting', '[IOC:NMAP]'],
  ['hydra-ssh', '[IOC:HYDRA]'],
  ['cobaltstrike', '[IOC:CS]'],
  ['meterpreter', '[IOC:MSF]'],
  ['reverse_tcp', '[IOC:REVTCP]'],
  ['chmod +x /tmp/', '[IOC:CHMOD]'],
  ['nc -e /bin/sh', '[IOC:NETCAT]'],
  ['python3 -c import', '[IOC:PY_EXEC]'],
  ['aws_secret_access', '[IOC:AWS_KEY]'],
  ['BEGIN RSA PRIVATE', '[IOC:RSA_KEY]'],
];

function buildScenario0Haystack(targetLen) {
  const rng = mulberry32(0x300a_10c1);
  const methods = ['GET', 'POST', 'PUT', 'HEAD', 'OPTIONS', 'DELETE'];
  const paths = [
    '/api/v2/catalog/items?page=1&limit=40',
    '/api/v2/orders/status?region=sa-east-1',
    '/assets/app.bundle.491a0f.js',
    '/assets/styles.main.82c31d.css',
    '/healthz/ready',
    '/metrics/prometheus',
    '/docs/reference/search-engine',
    '/account/profile/preferences',
    '/checkout/shipping/estimate?zip=01310',
    '/search?q=mechanical+keyboard&sort=price',
    '/images/banner-holiday-2026.webp',
    '/webhooks/stripe/events',
  ];
  const nearMisses = [
    '/etc/hosts',
    '/.env_public_hint',
    'jndi:http://docs.example.org',
    'wget https://mirror.example.org/pkg.tar.gz',
    'curl -fsS https://status.example.org',
    'python3 -m http.server',
    '<script src="/assets/app.js">',
    '/.git/HEAD',
    'wp-content/themes/default',
    'BEGIN CERTIFICATE',
  ];
  const uas = [
    'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36',
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_7) AppleWebKit/605.1.15 Safari/605.1.15',
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0',
    'okhttp/4.12.0',
    'Go-http-client/2.0',
    'Prometheus/2.54.1',
  ];
  const statuses = [200, 200, 200, 200, 201, 204, 304, 400, 403, 404, 429, 502];

  const chunks = [];
  let len = 0;
  let seq = 0;
  while (len < targetLen) {
    const ip2 = 16 + (rng() % 220);
    const ip3 = rng() % 255;
    const ip4 = 1 + (rng() % 253);
    const hh = String(rng() % 24).padStart(2, '0');
    const mm = String(rng() % 60).padStart(2, '0');
    const ss = String(rng() % 60).padStart(2, '0');
    const method = methods[rng() % methods.length];
    let path = paths[rng() % paths.length];
    let ua = uas[rng() % uas.length];
    const status = statuses[rng() % statuses.length];
    const bytes = 128 + (rng() % 32768);
    const ms = 1 + (rng() % 450);

    const roll = rng() % 1000;
    if (roll < 36) {
      // Inject an IOC into either path or user-agent (~3.6% of log lines)
      const ioc = SCENARIO_0_PAIRS[rng() % SCENARIO_0_PAIRS.length][0];
      if ((rng() & 1) === 0) {
        path = `/edge/proxy?next=${ioc}&rid=${seq}`;
      } else {
        ua = `${ua} (${ioc})`;
      }
    } else if (roll < 110) {
      // Inject near-miss partial prefix to stress prefilter/DFA rejection
      const nm = nearMisses[rng() % nearMisses.length];
      path = `/inspect?ref=${nm}&seq=${seq}`;
    }

    const line = `10.${ip2}.${ip3}.${ip4} - svc_${seq & 63} [31/Dec/2026:${hh}:${mm}:${ss} +0000] "${method} ${path} HTTP/1.1" ${status} ${bytes} rt=${ms}ms "${ua}"\n`;
    chunks.push(line);
    len += Buffer.byteLength(line, 'utf8');
    seq++;
  }
  return Buffer.from(chunks.join(''), 'utf8').subarray(0, targetLen);
}

// ---------------------------------------------------------------------------
// Scenario 1: 120-Pattern Keyword Dictionary + 64 KiB Mixed Prose / Code
// ---------------------------------------------------------------------------
const SCENARIO_1_PATTERNS = [
  'port', 'transport', 'export', 'import', 'report',
  'parse', 'parser', 'stream', 'bitstream', 'downstream',
  'upstream', 'hash', 'hashmap', 'cache', 'buffer',
  'ringbuffer', 'thread', 'multithread', 'lock', 'deadlock',
  'spinlock', 'socket', 'websocket', 'token', 'tokenizer',
  'byte', 'bytecode', 'frame', 'dataframe', 'wireframe',
  'kernel', 'microkernel', 'table', 'hashtable', 'index',
  'reindex', 'graph', 'subgraph', 'node', 'tree',
  'btree', 'trie', 'automaton', 'state', 'stateless',
  'stateful', 'vector', 'simd', 'memory', 'allocator',
  'arena', 'stack', 'heap', 'slice', 'string',
  'substring', 'pattern', 'match', 'matcher', 'prefix',
  'suffix', 'infix', 'compiler', 'compile', 'runtime',
  'native', 'wasm', 'module', 'package', 'function',
  'struct', 'enum', 'trait', 'generic', 'iterator',
  'closure', 'async', 'await', 'future', 'channel',
  'select', 'poll', 'event', 'loop', 'timer',
  'clock', 'metric', 'trace', 'span', 'logger',
  'audit', 'policy', 'guard', 'check', 'verify',
  'proof', 'budget', 'limit', 'quota', 'burst',
  'rate', 'latency', 'throughput', 'bandwidth', 'packet',
  'header', 'payload', 'checksum', 'digest', 'cipher',
  'encrypt', 'decrypt', 'encode', 'decode', 'compress',
  'decompress', 'archive', 'bundle', 'manifest', 'schema',
];

function buildScenario1Haystack(targetLen) {
  const rng = mulberry32(0x300d_1c72);
  const proseSnippets = [
    'The high-throughput transport layer writes each dataframe into a lock-free ringbuffer before the downstream parser begins decoding the bitstream payload. ',
    'When the multithread runtime detects a potential deadlock around a spinlock, the audit logger emits a trace span with exact latency and bandwidth metrics. ',
    'A compact bytecode compiler lowers generic trait functions into native or wasm modules while preserving stateless iterator semantics across every slice boundary. ',
    'During archive verification, the manifest schema check compares the digest checksum against the encrypted bundle header before decompressing the subgraphs. ',
    'Every microkernel channel multiplexes websocket packet streams with bounded arena memory budgets, avoiding heap fragmentation under sustained burst rates. ',
    'In this trie automaton, overlapping prefix and suffix patterns share a pre-multiplied dense hashtable state graph for fast multi-substring matching. ',
    'Clear documentation, deterministic benchmarks, and reproducible fixtures keep engineering teams aligned across releases and hardware generations. ',
    'Regional transit schedules, coastal weather observations, and archival catalogs illustrate ordinary prose with low keyword density between technical blocks. ',
    'Farmers along the valley harvested winter citrus early this season while coastal vessels awaited calmer tides outside the southern harbor. ',
    'Acoustic instruments built from seasoned spruce and maple retain stable resonance across seasonal humidity shifts in concert halls. ',
  ];
  const codeSnippets = [
    'fn dispatch_frame(buf: &[u8], tok: &mut Tokenizer) -> Option<Span> {\n    let hdr = parse_header(buf)?;\n    verify_checksum(hdr.digest, buf)?;\n    Some(tok.next_span())\n}\n',
    'struct CacheEntry { key_hash: u64, state_id: u32, payload_len: u32, quota_guard: bool }\n// reindex hashtable after arena compaction\n',
    'async fn forward_packet(ch: Channel, pkt: Packet) {\n    let res = select_poll(ch.await_ready(), timer_clock(50));\n    if res.is_ok() { metric_trace(pkt.header.len()); }\n}\n',
    'let mut work = Vec::with_capacity(64);\nfor item in items.iter() {\n    if item.weight > 12 { work.push(item.label); }\n}\n',
  ];

  const chunks = [];
  let len = 0;
  let block = 0;
  while (len < targetLen) {
    const roll = rng() % 10;
    let piece;
    if (roll < 6) {
      piece = proseSnippets[rng() % proseSnippets.length];
    } else if (roll < 9) {
      piece = codeSnippets[rng() % codeSnippets.length];
    } else {
      // Synthesize a dense compound overlap sentence from 4 random keywords
      const w0 = SCENARIO_1_PATTERNS[rng() % SCENARIO_1_PATTERNS.length];
      const w1 = SCENARIO_1_PATTERNS[rng() % SCENARIO_1_PATTERNS.length];
      const w2 = SCENARIO_1_PATTERNS[rng() % SCENARIO_1_PATTERNS.length];
      const w3 = SCENARIO_1_PATTERNS[rng() % SCENARIO_1_PATTERNS.length];
      piece = `[sec#${block}] ${w0}_${w1} -> ${w2}${w3} (ok)\n`;
    }
    chunks.push(piece);
    len += Buffer.byteLength(piece, 'utf8');
    block++;
  }
  return Buffer.from(chunks.join(''), 'utf8').subarray(0, targetLen);
}

// ---------------------------------------------------------------------------
// Scenario 2: 24 Case-Insensitive PII / SQLi Patterns + 64 KiB Mixed-Case JSON
// ---------------------------------------------------------------------------
const SCENARIO_2_PAIRS = [
  ['union all select', '[REDACTED:SQLI]'],
  ['union select', '[REDACTED:SQLI]'],
  ['drop table', '[REDACTED:DDL]'],
  ['delete from', '[REDACTED:DML]'],
  ['insert into', '[REDACTED:DML]'],
  ['or 1=1--', '[REDACTED:TAUT]'],
  ['waitfor delay', '[REDACTED:TIME]'],
  ['benchmark(', '[REDACTED:TIME]'],
  ['information_schema', '[REDACTED:META]'],
  ['pg_catalog', '[REDACTED:META]'],
  ['authorization: bearer', '[REDACTED:AUTH]'],
  ['x-api-key:', '[REDACTED:KEY]'],
  ['credit_card', '[REDACTED:CC]'],
  ['card_number', '[REDACTED:CC]'],
  ['social_security', '[REDACTED:SSN]'],
  ['ssn_number', '[REDACTED:SSN]'],
  ['password_hash', '[REDACTED:PWD]'],
  ['secret_token', '[REDACTED:TOK]'],
  ['private_key', '[REDACTED:PRIV]'],
  ['client_secret', '[REDACTED:CLI]'],
  ['access_token', '[REDACTED:ACC]'],
  ['refresh_token', '[REDACTED:REF]'],
  ['session_cookie', '[REDACTED:SESS]'],
  ['account_iban', '[REDACTED:IBAN]'],
];

function randomizeAsciiCase(str, rng) {
  const mode = rng() % 4;
  if (mode === 0) return str.toUpperCase();
  if (mode === 1) return str.toLowerCase();
  if (mode === 2) {
    // Title-ish / Camel
    return str.replace(/(^|[_:\s-])([a-z])/g, (_, p, c) => p + c.toUpperCase());
  }
  // Alternating deterministic case
  let out = '';
  for (let i = 0; i < str.length; i++) {
    const ch = str[i];
    out += ((rng() & 1) === 0) ? ch.toUpperCase() : ch.toLowerCase();
  }
  return out;
}

function buildScenario2Haystack(targetLen) {
  const rng = mulberry32(0x300c_a5e3);
  const events = [
    'order.created', 'order.shipped', 'invoice.paid', 'cart.updated',
    'catalog.synced', 'search.queried', 'webhook.delivered', 'job.completed',
  ];
  const regions = ['us-east-1', 'eu-west-1', 'sa-east-1', 'ap-northeast-1'];
  const nearMisses = [
    'UNION ALL MERGE', 'Drop Shadow', 'DELETE_FLAG', 'Card_Holder',
    'Access_Level', 'Client_Name', 'Session_State', 'Benchmark_Suite',
    'Information_Page', 'Private_Label', 'Password_Hint',
  ];

  const chunks = [];
  let len = 0;
  let id = 1000;
  while (len < targetLen) {
    const ev = events[rng() % events.length];
    const reg = regions[rng() % regions.length];
    const dur = 2 + (rng() % 300);
    const roll = rng() % 1000;
    let payloadField;
    if (roll < 65) {
      const pat = SCENARIO_2_PAIRS[rng() % SCENARIO_2_PAIRS.length][0];
      const varied = randomizeAsciiCase(pat, rng);
      payloadField = `"raw":"req_${id} ${varied} val_${rng() % 9999}"`;
    } else if (roll < 150) {
      const nm = nearMisses[rng() % nearMisses.length];
      payloadField = `"note":"${nm} ok_${id}"`;
    } else {
      payloadField = `"items":${1 + (rng() % 12)},"total_cents":${500 + (rng() % 50000)}`;
    }
    const line = `{"id":${id},"event":"${ev}","region":"${reg}","ms":${dur},${payloadField},"ok":true}\n`;
    chunks.push(line);
    len += Buffer.byteLength(line, 'utf8');
    id++;
  }
  return Buffer.from(chunks.join(''), 'utf8').subarray(0, targetLen);
}

// ---------------------------------------------------------------------------
// Binary Encoder ("AHC1")
// ---------------------------------------------------------------------------
function encodeScenario(mode, caseInsensitive, patterns, replacements, haystackBuf) {
  const parts = [];
  const hdr = Buffer.alloc(12);
  hdr.writeUInt8(mode, 0);
  hdr.writeUInt8(caseInsensitive ? 1 : 0, 1);
  hdr.writeUInt8(replacements ? 1 : 0, 2);
  hdr.writeUInt8(0, 3);
  hdr.writeUInt32LE(patterns.length, 4);
  hdr.writeUInt32LE(haystackBuf.length, 8);
  parts.push(hdr);

  for (const p of patterns) {
    const b = Buffer.from(p, 'utf8');
    const lb = Buffer.alloc(2);
    lb.writeUInt16LE(b.length, 0);
    parts.push(lb, b);
  }
  if (replacements) {
    if (replacements.length !== patterns.length) {
      throw new Error('replacement count mismatch');
    }
    for (const r of replacements) {
      const b = Buffer.from(r, 'utf8');
      const lb = Buffer.alloc(2);
      lb.writeUInt16LE(b.length, 0);
      parts.push(lb, b);
    }
  }
  parts.push(haystackBuf);
  return Buffer.concat(parts);
}

function buildFixture() {
  // Validate uniqueness & non-emptiness of all pattern sets
  if (SCENARIO_0_PAIRS.length !== 32) throw new Error('expected 32 patterns in scenario 0');
  if (SCENARIO_1_PATTERNS.length !== 120) throw new Error('expected 120 patterns in scenario 1');
  if (SCENARIO_2_PAIRS.length !== 24) throw new Error('expected 24 patterns in scenario 2');

  const s0Pats = SCENARIO_0_PAIRS.map((p) => p[0]);
  const s0Reps = SCENARIO_0_PAIRS.map((p) => p[1]);
  const s2Pats = SCENARIO_2_PAIRS.map((p) => p[0]);
  const s2Reps = SCENARIO_2_PAIRS.map((p) => p[1]);

  if (new Set(s0Pats).size !== s0Pats.length) throw new Error('duplicate in scenario 0');
  if (new Set(SCENARIO_1_PATTERNS).size !== SCENARIO_1_PATTERNS.length) throw new Error('duplicate in scenario 1');
  if (new Set(s2Pats.map((s) => s.toLowerCase())).size !== s2Pats.length) throw new Error('duplicate in scenario 2');

  const h0 = buildScenario0Haystack(131072); // 128 KiB
  const h1 = buildScenario1Haystack(65536);  // 64 KiB
  const h2 = buildScenario2Haystack(65536);  // 64 KiB

  const header = Buffer.alloc(16);
  header.write('AHC1', 0, 'ascii');
  header.writeUInt32LE(3, 4); // num_scenarios
  header.writeUInt32LE(0, 8); // flags
  header.writeUInt32LE(0, 12); // reserved

  return Buffer.concat([
    header,
    encodeScenario(0, false, s0Pats, s0Reps, h0),
    encodeScenario(1, false, SCENARIO_1_PATTERNS, null, h1),
    encodeScenario(2, true, s2Pats, s2Reps, h2),
  ]);
}

// ---------------------------------------------------------------------------
// Independent Reference Oracle (Exact Aho-Corasick 1.1.5 Semantics in JS)
// ---------------------------------------------------------------------------
const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const MASK64 = 0xffffffffffffffffn;
const REJECTED = 0xdeadbeefdeadbeefn;

function mix(h, v) {
  return ((h ^ BigInt(v)) * FNV_PRIME) & MASK64;
}

function foldBytes(h, buf) {
  let acc = h;
  for (let i = 0; i < buf.length; i++) {
    acc = ((acc ^ BigInt(buf[i])) * FNV_PRIME) & MASK64;
  }
  return acc;
}

function lowerAsciiByte(b) {
  return (b >= 65 && b <= 90) ? (b + 32) : b;
}

// Builds an exact Aho-Corasick automaton following BurntSushi aho-corasick 1.1.5
// noncontiguous NFA construction (trie + BFS failure links + match copying).
function buildAcOracle(patterns, matchKind, asciiCaseInsensitive) {
  const isLeftmost = matchKind === 'LeftmostFirst' || matchKind === 'LeftmostLongest';
  const DEAD = 0;
  const START = 1;
  // Each state: { trans: Map<byte, sid>, fail: sid, matches: number[], depth: number }
  const states = [
    { trans: new Map(), fail: DEAD, matches: [], depth: 0 }, // 0 = DEAD
    { trans: new Map(), fail: START, matches: [], depth: 0 }, // 1 = START
  ];

  // Build trie (for case-insensitive, normalize all bytes to lowercase in lookup)
  for (let pid = 0; pid < patterns.length; pid++) {
    const pat = patterns[pid];
    let cur = START;
    let aborted = false;
    for (let i = 0; i < pat.length; i++) {
      if (matchKind === 'LeftmostFirst' && states[cur].matches.length > 0) {
        aborted = true;
        break;
      }
      const b = asciiCaseInsensitive ? lowerAsciiByte(pat[i]) : pat[i];
      let nxt = states[cur].trans.get(b);
      if (nxt === undefined) {
        nxt = states.length;
        states.push({ trans: new Map(), fail: START, matches: [], depth: i + 1 });
        states[cur].trans.set(b, nxt);
      }
      cur = nxt;
    }
    if (!aborted) {
      if (matchKind === 'LeftmostFirst' && states[cur].matches.length > 0) {
        // Keep earliest pattern at this state
      } else {
        states[cur].matches.push(pid);
      }
    }
  }

  // BFS failure links matching src/nfa/noncontiguous.rs exactly
  const queue = [];
  for (const [, nxt] of states[START].trans) {
    queue.push(nxt);
    if (isLeftmost && states[nxt].matches.length > 0) {
      states[nxt].fail = DEAD;
    } else {
      states[nxt].fail = START;
    }
  }

  let head = 0;
  while (head < queue.length) {
    const id = queue[head++];
    for (const [b, nxt] of states[id].trans) {
      queue.push(nxt);
      if (isLeftmost && states[nxt].matches.length > 0) {
        states[nxt].fail = DEAD;
        continue;
      }
      let f = states[id].fail;
      while (f !== DEAD && f !== START && !states[f].trans.has(b)) {
        f = states[f].fail;
      }
      if (f === DEAD) {
        states[nxt].fail = DEAD;
      } else if (states[f].trans.has(b)) {
        const target = states[f].trans.get(b);
        states[nxt].fail = target;
        // copy_matches(target, nxt)
        for (const m of states[target].matches) {
          states[nxt].matches.push(m);
        }
      } else {
        states[nxt].fail = START;
      }
    }
  }

  function step(sid, rawByte) {
    const b = asciiCaseInsensitive ? lowerAsciiByte(rawByte) : rawByte;
    let cur = sid;
    while (cur !== DEAD && cur !== START && !states[cur].trans.has(b)) {
      cur = states[cur].fail;
    }
    if (cur === DEAD) return DEAD;
    return states[cur].trans.get(b) ?? START;
  }

  function findNext(hay, from) {
    let sid = START;
    let best = null;
    if (states[sid].matches.length > 0) {
      const pid = states[sid].matches[0];
      best = { pid, start: from - patterns[pid].length, end: from };
      if (!isLeftmost) return best;
    }
    for (let at = from; at < hay.length; at++) {
      sid = step(sid, hay[at]);
      if (sid === DEAD) return best;
      if (states[sid].matches.length > 0) {
        const pid = states[sid].matches[0];
        best = { pid, start: at + 1 - patterns[pid].length, end: at + 1 };
        if (!isLeftmost) return best;
      }
    }
    return best;
  }

  function findIter(hay) {
    const out = [];
    let pos = 0;
    while (pos <= hay.length) {
      const m = findNext(hay, pos);
      if (!m) break;
      out.push(m);
      pos = m.end === m.start ? m.end + 1 : m.end;
    }
    return out;
  }

  function findOverlappingIter(hay) {
    if (isLeftmost) throw new Error('overlapping requires Standard');
    const out = [];
    let sid = START;
    for (const pid of states[sid].matches) {
      out.push({ pid, start: 0, end: 0 });
    }
    for (let at = 0; at < hay.length; at++) {
      sid = step(sid, hay[at]);
      const ms = states[sid].matches;
      for (let k = 0; k < ms.length; k++) {
        const pid = ms[k];
        out.push({ pid, start: at + 1 - patterns[pid].length, end: at + 1 });
      }
    }
    return out;
  }

  function replaceAllBytes(hay, reps) {
    const matches = findIter(hay);
    const parts = [];
    let last = 0;
    for (const m of matches) {
      if (m.start > last) parts.push(hay.subarray(last, m.start));
      parts.push(reps[m.pid]);
      last = m.end;
    }
    if (last < hay.length) parts.push(hay.subarray(last));
    return Buffer.concat(parts);
  }

  return { findIter, findOverlappingIter, replaceAllBytes };
}

function oracleOneCall(data) {
  if (data.length < 16 || data.subarray(0, 4).toString('ascii') !== 'AHC1') {
    return { checksum: REJECTED, stats: null };
  }
  const numScenarios = data.readUInt32LE(4);
  let pos = 16;
  let h = FNV_OFFSET;
  const stats = [];

  for (let s = 0; s < numScenarios; s++) {
    const mode = data.readUInt8(pos);
    const ci = data.readUInt8(pos + 1) !== 0;
    const hasReps = data.readUInt8(pos + 2) !== 0;
    const numPats = data.readUInt32LE(pos + 4);
    const hayLen = data.readUInt32LE(pos + 8);
    pos += 12;

    const pats = [];
    for (let i = 0; i < numPats; i++) {
      const plen = data.readUInt16LE(pos);
      pos += 2;
      pats.push(data.subarray(pos, pos + plen));
      pos += plen;
    }
    let reps = null;
    if (hasReps) {
      reps = [];
      for (let i = 0; i < numPats; i++) {
        const rlen = data.readUInt16LE(pos);
        pos += 2;
        reps.push(data.subarray(pos, pos + rlen));
        pos += rlen;
      }
    }
    const hay = data.subarray(pos, pos + hayLen);
    pos += hayLen;

    h = mix(h, mode);
    h = mix(h, numPats);
    h = mix(h, hayLen);

    if (mode === 0 || mode === 2) {
      const ac = buildAcOracle(pats, 'LeftmostFirst', ci);
      const matches = ac.findIter(hay);
      for (const m of matches) {
        h = mix(h, m.pid);
        h = mix(h, m.start);
        h = mix(h, m.end);
      }
      h = mix(h, matches.length);
      const replaced = ac.replaceAllBytes(hay, reps);
      h = mix(h, replaced.length);
      h = foldBytes(h, replaced);
      stats.push({ mode, ci, numPats, hayLen, matches: matches.length, replacedLen: replaced.length });
    } else if (mode === 1) {
      const acStd = buildAcOracle(pats, 'Standard', ci);
      const stdMatches = acStd.findIter(hay);
      for (const m of stdMatches) {
        h = mix(h, m.pid);
        h = mix(h, m.start);
        h = mix(h, m.end);
      }
      h = mix(h, stdMatches.length);

      const ovMatches = acStd.findOverlappingIter(hay);
      for (const m of ovMatches) {
        h = mix(h, m.pid);
        h = mix(h, m.start);
        h = mix(h, m.end);
      }
      h = mix(h, ovMatches.length);

      const acLL = buildAcOracle(pats, 'LeftmostLongest', ci);
      const llMatches = acLL.findIter(hay);
      for (const m of llMatches) {
        h = mix(h, m.pid);
        h = mix(h, m.start);
        h = mix(h, m.end);
      }
      h = mix(h, llMatches.length);
      stats.push({
        mode, ci, numPats, hayLen,
        stdMatches: stdMatches.length,
        ovMatches: ovMatches.length,
        llMatches: llMatches.length,
      });
    } else {
      return { checksum: REJECTED, stats: null };
    }
  }

  if (pos !== data.length) {
    return { checksum: REJECTED, stats: null };
  }
  const finalH = h === REJECTED ? (h ^ 1n) : h;
  return { checksum: finalH, stats };
}

const fixture = buildFixture();
writeFileSync(OUT_PATH, fixture);
const sha256 = createHash('sha256').update(fixture).digest('hex');
const { checksum, stats } = oracleOneCall(fixture);

console.log(`Wrote ${OUT_PATH}`);
console.log(`Size:   ${fixture.length} bytes (${(fixture.length / 1024).toFixed(2)} KiB)`);
console.log(`SHA256: ${sha256}`);
console.log(`Oracle: 0x${checksum.toString(16).padStart(16, '0')} (${checksum.toString(10)})`);
for (const st of stats) {
  console.log('  Scenario:', JSON.stringify(st));
}

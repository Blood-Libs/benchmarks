#!/usr/bin/env node
// Deterministic fixture generator for 22-fst (Blood fst vs Rust BurntSushi/fst 0.4.7).
// Produces _bench/22-fst/fixture.bin (~115-135 KiB):
//   Section 1 (\0-terminated): 5,000 sorted unique lowercase ASCII keys (`key\tvalue\n`) for FST #1
//   Section 2 (\0-terminated): 2,000 exact point-lookup probes (`key\n`, 1,000 hits / 1,000 misses)
//   Section 3 (\0-terminated): 3 sub-sections separated by 0x1e:
//     3a: 20 range queries (`lo\thi\n`, inclusive [lo, hi])
//     3b: 20 subsequence queries (`subseq\n`)
//     3c: 15 Levenshtein queries (`term\tdist\n`, 9 with dist=1, 6 with dist=2)
//   Section 4 (EOF-terminated): 1,500 sorted unique lowercase ASCII keys (`key\tvalue\n`) for FST #2
//     (~750 overlapping with FST #1 with varied values, ~750 exclusive to FST #2)

import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = dirname(fileURLToPath(import.meta.url));

function makeRng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0);
  };
}

const rng = makeRng(0x46535432); // "FST2"

function cmpAscii(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function makeValue(idx, salt) {
  const r = rng();
  const bucket = (idx + salt) % 5;
  if (bucket === 0) return (r % 997) + 1;                        // 1..997
  if (bucket === 1) return (r % 89999) + 1000;                   // 1_000..90_998
  if (bucket === 2) return (r % 900000) + 100000;                // 100_000..999_999
  if (bucket === 3) return (r % 90000000) + 1000000;             // 1M..91M
  return (idx * 7919 + (r % 500000) + salt * 131) >>> 0;         // varied 32-bit
}

// 1. Curated base lexicon + close spelling neighbors (gives rich Levenshtein d=1/d=2 clusters)
const curatedWords = [
  // Spelling neighborhoods for fuzzy queries
  'cache', 'cached', 'cacher', 'caches', 'cachet', 'caches_v1', 'cache_hit', 'cache_key', 'cache_layer', 'cache_miss',
  'shard', 'sharda', 'sharde', 'shards', 'shared', 'sharer', 'shares', 'sharp', 'shart', 'shard_key', 'shard_map',
  'parser', 'parsed', 'parses', 'passer', 'parsec', 'parted', 'parter', 'parse', 'parse_ok', 'parser_v1',
  'router', 'routed', 'routes', 'routh', 'outer', 'pouter', 'touter', 'route', 'route_id', 'router_v1',
  'metric', 'metrics', 'matrix', 'metrik', 'metris', 'citric', 'metric_id', 'metrics_v1',
  'server', 'served', 'serves', 'severe', 'serger', 'sever', 'serve', 'server_id', 'server_v2',
  'stream', 'steams', 'scream', 'street', 'streak', 'strew', 'steam', 'stream_id', 'stream_rx', 'stream_tx',
  'filter', 'filled', 'filler', 'filters', 'fillet', 'tilter', 'falter', 'filter_id', 'filter_fn',
  'socket', 'sockets', 'pocket', 'rocket', 'locket', 'socker', 'socked', 'socket_fd', 'socket_rx',
  'worker', 'worked', 'workers', 'worlds', 'border', 'forker', 'woker', 'work', 'worker_id', 'worker_pool',
  'ledger', 'lodger', 'logger', 'edger', 'hedger', 'ledges', 'ledge', 'ledger_id', 'ledger_tx',
  'kernel', 'kennel', 'fennel', 'kermel', 'kernels', 'kern', 'kernel_id', 'kernel_io',
  'buffer', 'buffers', 'duffer', 'puffer', 'suffer', 'biffer', 'buffed', 'buffer_id', 'buffer_sz',
  'beacon', 'deacon', 'reason', 'season', 'beacons', 'becon', 'bacon', 'beacon_id', 'beacon_tx',
  'cipher', 'ciphers', 'siphon', 'gopher', 'ciphre', 'cipher_id', 'cipher_iv',
  'engine', 'engines', 'ensign', 'ending', 'engine_id', 'engine_v1',
  'alpha', 'alpha_001', 'alpha_002', 'alpha_003', 'analytics', 'analytics_engine', 'database_shard',
  // General systems / dictionary vocabulary
  'adapter', 'adopter', 'archive', 'auth', 'auth_key', 'auth_tok', 'balance', 'batch', 'binary', 'bitmap',
  'block', 'bloom', 'branch', 'bridge', 'broker', 'bucket', 'build', 'bundle', 'bytes', 'caller',
  'cancel', 'catalog', 'channel', 'check', 'chunk', 'circuit', 'claim', 'cleanup', 'client', 'clock',
  'clone', 'close', 'cluster', 'codec', 'column', 'command', 'commit', 'compact', 'compile', 'compute',
  'config', 'connect', 'console', 'context', 'control', 'cookie', 'counter', 'create', 'credit', 'cursor',
  'daemon', 'data', 'decode', 'default', 'delete', 'deliver', 'delta', 'deploy', 'deposit', 'derive',
  'device', 'digest', 'direct', 'dispatch', 'display', 'domain', 'drain', 'driver', 'durable', 'edge',
  'element', 'emit', 'enable', 'encode', 'encoder', 'encrypt', 'endpoint', 'entity', 'entry', 'epoch',
  'error', 'escape', 'eval', 'event', 'evict', 'exact', 'exec', 'execute', 'expire', 'export',
  'fabric', 'factor', 'factory', 'fail', 'fallback', 'feature', 'fetch', 'field', 'file', 'final',
  'finder', 'finish', 'flag', 'flash', 'flatten', 'float', 'flush', 'folder', 'footer', 'format',
  'forward', 'frame', 'freeze', 'front', 'frozen', 'funnel', 'future', 'gateway', 'gauge', 'global',
  'grant', 'graph', 'group', 'guard', 'handle', 'handler', 'hash', 'header', 'health', 'heap',
  'heart', 'height', 'helper', 'history', 'holder', 'hook', 'host', 'hybrid', 'ident', 'image',
  'import', 'index', 'indexer', 'ingest', 'init', 'inline', 'input', 'insert', 'inspect', 'install',
  'intent', 'intern', 'invite', 'invoice', 'isolate', 'issuer', 'item', 'iter', 'join', 'journal',
  'jump', 'key', 'keygen', 'keyset', 'kind', 'label', 'lambda', 'lane', 'latency', 'layer',
  'layout', 'leader', 'leaf', 'lease', 'length', 'level', 'lexer', 'limit', 'limiter', 'line',
  'linear', 'link', 'linker', 'list', 'listen', 'load', 'loader', 'local', 'lock', 'log',
  'login', 'logout', 'lookup', 'loop', 'macro', 'magic', 'mail', 'main', 'maker', 'manage',
  'manager', 'manifest', 'map', 'mapper', 'margin', 'mark', 'marker', 'market', 'mask', 'master',
  'match', 'matcher', 'max', 'media', 'member', 'memo', 'memory', 'merge', 'merger', 'mesh',
  'message', 'meta', 'method', 'micro', 'migrate', 'min', 'mirror', 'mode', 'model', 'modern',
  'module', 'monitor', 'mount', 'move', 'multi', 'mutex', 'name', 'native', 'negate', 'nested',
  'net', 'network', 'next', 'node', 'noise', 'nonce', 'norm', 'normal', 'note', 'notify',
  'null', 'number', 'object', 'offset', 'open', 'option', 'oracle', 'order', 'origin', 'output',
  'owner', 'pack', 'package', 'packet', 'page', 'pager', 'pair', 'panel', 'panic', 'param',
  'parent', 'part', 'patch', 'path', 'pathway', 'pattern', 'pause', 'payload', 'peer', 'pending',
  'perf', 'period', 'permit', 'persist', 'phase', 'ping', 'pipe', 'pipeline', 'pivot', 'pixel',
  'place', 'plain', 'plan', 'planner', 'plate', 'plugin', 'point', 'pointer', 'policy', 'poll',
  'pool', 'port', 'portal', 'post', 'power', 'prefix', 'prepare', 'preset', 'press', 'prev',
  'price', 'primary', 'prime', 'print', 'prior', 'probe', 'proc', 'process', 'prod', 'product',
  'profile', 'program', 'project', 'promise', 'promo', 'prompt', 'proof', 'proto', 'proxy', 'prune',
  'public', 'publish', 'pubsub', 'pull', 'pulse', 'purge', 'push', 'put', 'query', 'queue',
  'quick', 'quota', 'quote', 'radix', 'rail', 'raise', 'rand', 'random', 'range', 'rank',
  'rate', 'ratio', 'raw', 'reach', 'read', 'reader', 'ready', 'real', 'realm', 'reap',
  'rebuild', 'receipt', 'receive', 'recent', 'record', 'recover', 'reduce', 'ref', 'refine', 'refresh',
  'region', 'register', 'reject', 'relay', 'release', 'reload', 'remap', 'remote', 'remove', 'rename',
  'render', 'renew', 'repair', 'repeat', 'replace', 'replay', 'reply', 'report', 'repo', 'request',
  'require', 'reset', 'resize', 'resolve', 'result', 'resume', 'retain', 'retire', 'retry', 'return',
  'reuse', 'reveal', 'reverse', 'revert', 'review', 'revise', 'revoke', 'rewrite', 'ring', 'risk',
  'role', 'roll', 'rollup', 'root', 'rotate', 'round', 'row', 'rpc', 'rule', 'run',
  'runner', 'runtime', 'safe', 'salt', 'sample', 'sandbox', 'save', 'scale', 'scaler', 'scan',
  'scanner', 'scene', 'sched', 'schema', 'scheme', 'scope', 'score', 'scorer', 'script', 'scroll',
  'seal', 'search', 'secret', 'section', 'sector', 'secure', 'seed', 'seek', 'segment', 'select',
  'self', 'send', 'sender', 'sensor', 'seq', 'serial', 'series', 'service', 'session', 'set',
  'setter', 'setup', 'shadow', 'shape', 'share', 'sheet', 'shell', 'shield', 'shift', 'ship',
  'short', 'show', 'shrink', 'shuffle', 'side', 'sign', 'signal', 'signer', 'silent', 'simple',
  'single', 'sink', 'site', 'size', 'skip', 'slab', 'slice', 'slide', 'slot', 'slow',
  'small', 'smart', 'snap', 'snappy', 'solid', 'solve', 'solver', 'sort', 'sorted', 'sound',
  'source', 'space', 'span', 'spare', 'sparse', 'spawn', 'spec', 'speed', 'spider', 'spill',
  'spin', 'split', 'spool', 'spot', 'spread', 'spring', 'sprint', 'sql', 'stack', 'stage',
  'stale', 'stamp', 'stand', 'star', 'start', 'stat', 'state', 'static', 'stats', 'status',
  'step', 'sticky', 'stop', 'store', 'stride', 'string', 'strip', 'stripe', 'strong', 'struct',
  'stub', 'style', 'sub', 'submit', 'subnet', 'subset', 'suffix', 'suite', 'sum', 'summary',
  'super', 'supply', 'surface', 'surge', 'swap', 'sweep', 'swift', 'switch', 'symbol', 'symlink',
  'sync', 'syncer', 'syntax', 'sys', 'system', 'tab', 'table', 'tablet', 'tag', 'tail',
  'take', 'tape', 'target', 'task', 'team', 'temp', 'tenant', 'tensor', 'term', 'test',
  'text', 'theme', 'thread', 'thrift', 'throw', 'tick', 'ticker', 'ticket', 'tier', 'tile',
  'time', 'timer', 'title', 'toggle', 'token', 'tool', 'top', 'topic', 'total', 'touch',
  'trace', 'tracer', 'track', 'tracker', 'trade', 'traffic', 'trail', 'train', 'trait', 'trans',
  'transit', 'trap', 'tree', 'trend', 'trial', 'trie', 'trigger', 'trim', 'triple', 'true',
  'trunc', 'trust', 'try', 'ttl', 'tube', 'tune', 'tunnel', 'tuple', 'turn', 'type',
  'uid', 'unary', 'unbind', 'undo', 'union', 'unique', 'unit', 'unix', 'unlink', 'unlock',
  'unpack', 'unpin', 'unroll', 'unset', 'untag', 'until', 'unwind', 'unwrap', 'up', 'update',
  'upgrade', 'upload', 'upper', 'uptime', 'uri', 'url', 'usage', 'use', 'user', 'utf8',
  'util', 'uuid', 'val', 'valid', 'value', 'var', 'vault', 'vec', 'vector', 'vendor',
  'verb', 'verify', 'version', 'vertex', 'view', 'viewer', 'virtual', 'visit', 'void', 'volume',
  'vote', 'wait', 'wake', 'walk', 'wallet', 'warm', 'warn', 'wasm', 'watch', 'watcher',
  'wave', 'weak', 'web', 'webhook', 'weight', 'wide', 'width', 'wild', 'win', 'window',
  'wire', 'with', 'word', 'wrap', 'write', 'writer', 'xml', 'xor', 'yaml', 'yield',
  'zero', 'zip', 'zone', 'zoom',
];

const domains = [
  'alpha', 'api', 'app', 'auth', 'billing', 'bravo', 'cache', 'cdn', 'charlie', 'cli',
  'cloud', 'core', 'cron', 'data', 'db', 'delta', 'dns', 'edge', 'echo', 'email',
  'event', 'feed', 'file', 'geo', 'graph', 'grpc', 'http', 'iam', 'idx', 'img',
  'ingest', 'io', 'job', 'json', 'kv', 'ledger', 'log', 'mail', 'media', 'mem',
  'mesh', 'meta', 'metric', 'ml', 'msg', 'net', 'node', 'notify', 'ops', 'order',
  'pay', 'pipe', 'pkg', 'plan', 'pod', 'pool', 'port', 'price', 'priv', 'prod',
  'promo', 'proto', 'proxy', 'pub', 'query', 'queue', 'quota', 'rate', 'read', 'redis',
  'reg', 'relay', 'repo', 'req', 'retry', 'risk', 'role', 'route', 'rpc', 'rule',
  'run', 's3', 'scan', 'sched', 'schema', 'score', 'search', 'sec', 'seed', 'seg',
  'send', 'seq', 'serv', 'sess', 'shard', 'ship', 'sign', 'sink', 'site', 'slab',
  'slot', 'snap', 'sock', 'sort', 'span', 'spec', 'sql', 'src', 'ssl', 'stage',
  'stat', 'state', 'store', 'str', 'stream', 'sub', 'svc', 'sync', 'sys', 'tab',
  'tag', 'task', 'tcp', 'team', 'tel', 'temp', 'tenant', 'test', 'text', 'tier',
  'time', 'tls', 'tmp', 'tok', 'topic', 'trace', 'track', 'tree', 'trie', 'trig',
  'ttl', 'tun', 'tx', 'type', 'udp', 'uid', 'unit', 'up', 'uri', 'url',
  'user', 'util', 'uuid', 'val', 'vault', 'vec', 'ver', 'view', 'vm', 'vol',
  'vote', 'wal', 'warn', 'wasm', 'watch', 'web', 'wh', 'win', 'wire', 'work',
  'wrap', 'write', 'xml', 'yaml', 'zero', 'zip', 'zone',
];

const components = [
  'ack', 'add', 'alloc', 'api', 'app', 'arg', 'avg', 'bak', 'bin', 'bit',
  'blk', 'buf', 'bus', 'cap', 'cfg', 'chk', 'cli', 'cmp', 'cnt', 'col',
  'con', 'cpu', 'crc', 'ctx', 'cur', 'dag', 'db', 'dec', 'del', 'dev',
  'dir', 'doc', 'dst', 'enc', 'end', 'eng', 'env', 'err', 'ev', 'exp',
  'ext', 'fd', 'fix', 'flg', 'flt', 'fmt', 'fn', 'fst', 'gc', 'gen',
  'get', 'gid', 'grp', 'gtw', 'hnd', 'hdr', 'hit', 'hub', 'id', 'idx',
  'img', 'imp', 'in', 'inc', 'inf', 'ini', 'ins', 'io', 'ip', 'itr',
  'job', 'key', 'kv', 'lat', 'len', 'lev', 'lim', 'lnk', 'loc', 'log',
  'lru', 'lyr', 'map', 'max', 'mem', 'mid', 'min', 'mix', 'mod', 'mon',
  'mrg', 'msg', 'ms', 'mux', 'nd', 'net', 'new', 'nxt', 'obj', 'off',
  'ok', 'op', 'ops', 'opt', 'out', 'pad', 'pag', 'par', 'pat', 'pct',
  'pid', 'pin', 'pkg', 'pkt', 'pln', 'plg', 'pol', 'pop', 'pos', 'pre',
  'pro', 'prv', 'ptr', 'pub', 'put', 'pxy', 'qps', 'qry', 'que', 'raw',
  'rd', 'rec', 'ref', 'reg', 'rel', 'rem', 'rep', 'req', 'res', 'ret',
  'rev', 'rng', 'rot', 'row', 'rpc', 'rpl', 'rsp', 'rst', 'rt', 'rtr',
  'run', 'rx', 'sec', 'seg', 'sel', 'seq', 'ser', 'set', 'sha', 'shd',
  'sig', 'sim', 'sk', 'slb', 'slc', 'slt', 'smp', 'snd', 'snp', 'snt',
  'src', 'srv', 'ssl', 'sst', 'st', 'sta', 'std', 'stg', 'stk', 'stm',
  'str', 'sub', 'sum', 'svc', 'swp', 'sym', 'syn', 'sys', 'tag', 'tbl',
  'tcp', 'tgt', 'thd', 'tik', 'tim', 'tkt', 'tls', 'tm', 'tmp', 'tok',
  'top', 'tot', 'trc', 'tri', 'trk', 'trn', 'tsk', 'ttl', 'tx', 'typ',
  'udp', 'uid', 'upd', 'uri', 'url', 'usr', 'utl', 'val', 'var', 'vec',
  'ver', 'vlt', 'vol', 'vw', 'wal', 'web', 'win', 'wkr', 'wr', 'wrt',
  'xid', 'xml', 'zip', 'zn',
];

const tags = ['00', '01', '02', '03', '04', '05', '07', '09', '10', '12', '16', '24', '32', '64', 'v1', 'v2', 'v3', 'rx', 'tx', 'ok', 'hi', 'lo'];

// Build deterministic pool of 5,000 unique keys for FST #1
const keySet1 = new Set();
for (const w of curatedWords) {
  keySet1.add(w);
}
// Add numbered prefix families like alpha_001..alpha_040, cache_001..cache_040, shard_001..shard_040, etc.
const numBases = ['alpha', 'bravo', 'cache', 'delta', 'event', 'index', 'metric', 'node', 'queue', 'route', 'shard', 'store', 'token', 'worker'];
for (const base of numBases) {
  for (let i = 1; i <= 35; i++) {
    keySet1.add(`${base}_${String(i).padStart(3, '0')}`);
  }
}
// Add deterministic domain_component pairs until 4,200
while (keySet1.size < 4200) {
  const d = domains[rng() % domains.length];
  const c = components[rng() % components.length];
  if (d !== c) {
    keySet1.add(`${d}_${c}`);
  }
}
// Add deterministic domain_component_tag triples until 5,000
while (keySet1.size < 5000) {
  const d = domains[rng() % domains.length];
  const c = components[rng() % components.length];
  const t = tags[rng() % tags.length];
  if (d !== c) {
    keySet1.add(`${d}_${c}_${t}`);
  }
}

const keys1 = Array.from(keySet1).sort(cmpAscii);
if (keys1.length !== 5000) {
  throw new Error(`Expected 5000 keys1, got ${keys1.length}`);
}

const map1Entries = keys1.map((k, idx) => [k, makeValue(idx, 1)]);
const map1Obj = new Map(map1Entries);

// 2. Build 2,000 exact point-lookup probes: 1,000 hits + 1,000 misses
const hitIndices = [];
for (let i = 0; i < 1000; i++) {
  // Stratified + pseudo-random coverage across all 5,000 keys
  const idx = (i * 5 + (rng() % 5)) % 5000;
  hitIndices.push(idx);
}
const hitProbes = hitIndices.map((idx) => keys1[idx]);

const missSet = new Set();
const missMutations = ['x', 'z', '9', '_m', '_nil', '_no'];
let missAttempt = 0;
while (missSet.size < 1000) {
  const base = keys1[(missAttempt * 7 + (rng() % 5000)) % 5000];
  let cand;
  const kind = missAttempt % 4;
  if (kind === 0) {
    // Flip last char
    const last = base.charCodeAt(base.length - 1);
    const nextCh = last === 122 ? 'a' : String.fromCharCode(last + 1);
    cand = base.slice(0, -1) + nextCh;
  } else if (kind === 1) {
    // Append suffix
    cand = base + missMutations[rng() % missMutations.length];
  } else if (kind === 2) {
    // Prefix-shared missing key
    cand = `${domains[rng() % domains.length]}_miss_${String(missAttempt % 997).padStart(3, '0')}`;
  } else {
    // Truncate or insert char
    cand = base.length > 4 ? base.slice(0, -1) + 'q' : base + '_q';
  }
  if (!map1Obj.has(cand) && /^[a-z0-9_]+$/.test(cand)) {
    missSet.add(cand);
  }
  missAttempt += 1;
}
const missProbes = Array.from(missSet);

// Deterministically interleave 1,000 hits and 1,000 misses
const probes = [];
for (let i = 0; i < 1000; i++) {
  if ((rng() & 1) === 0) {
    probes.push(hitProbes[i]);
    probes.push(missProbes[i]);
  } else {
    probes.push(missProbes[i]);
    probes.push(hitProbes[i]);
  }
}

// 3a. 20 Range queries [lo, hi] (inclusive)
const rangeQueries = [
  ['alpha', 'alpha_025'],             // exact prefix block
  ['analytics', 'app_z'],             // mixed exact + non-exact upper
  ['beacon', 'buffer_sz'],            // mid-size cluster
  ['cache', 'cache_z'],               // exact lower + suffix cluster
  ['cluster', 'core_z'],              // medium window
  ['data', 'db_z'],                   // medium window
  ['edge', 'engine_z'],               // medium window
  ['filter', 'frame'],                // exact to exact
  ['gateway', 'grpc_z'],              // medium window
  ['idx_a', 'index_030'],             // non-exact lower to exact upper
  ['kernel', 'kv_z'],                 // medium window
  ['ledger', 'log_z'],                // medium window
  ['metric', 'metrics_z'],            // tight cluster
  ['net_a', 'node_020'],              // medium window
  ['parser', 'pipe_z'],               // medium window
  ['queue_001', 'queue_035'],         // numbered range exact..exact
  ['route_005', 'router_z'],          // overlapping prefix
  ['shard', 'shard_z'],               // tight cluster
  ['stream', 'sync_z'],               // wider window
  ['zzz_empty_lo', 'zzz_empty_hi'],   // empty range (0 matches)
];

// 3b. 20 Subsequence queries (lowercase ASCII, length 4..6)
const subseqQueries = [
  'aneng',  // analytics_engine etc.
  'chlyr',  // cache_layer etc.
  'dbshd',  // database_shard, db_shd etc.
  'wrkp',   // worker_pool etc.
  'mtrc',   // metric*
  'prsr',   // parser*
  'rtrv',   // router_v1 etc.
  'stmr',   // stream*
  'fltr',   // filter*
  'sckt',   // socket*
  'ldgr',   // ledger*
  'krnl',   // kernel*
  'bffr',   // buffer*
  'cphr',   // cipher*
  'gtwy',   // gateway*
  'a_01',   // *_01*
  's_v2',   // *_v2*
  'p_rx',   // *_rx*
  't_tx',   // *_tx*
  'qxzj',   // 0-match subsequence
];

// 3c. 15 Levenshtein queries: 9 with dist=1, 6 with dist=2 (lengths 5..7 -> small BurntSushi DFA!)
const levQueries = [
  ['cache', 1],
  ['shard', 1],
  ['parser', 1],
  ['router', 1],
  ['metric', 1],
  ['server', 1],
  ['stream', 1],
  ['filter', 1],
  ['socket', 1],
  ['worker', 2],
  ['ledger', 2],
  ['kernel', 2],
  ['buffer', 2],
  ['beacon', 2],
  ['cipher', 2],
];

// Verify BurntSushi/fst DfaBuilder state count stays far below DEFAULT_STATE_LIMIT (10,000)
function verifyBurntSushiDfaStates(query, dist) {
  const chars = [...query];
  const m = chars.length;
  const start = Array.from({ length: m + 1 }, (_, i) => i);
  const canMatch = (st) => Math.min(...st) <= dist;
  const accept = (st, ch) => {
    const next = [st[0] + 1];
    for (let i = 0; i < m; i++) {
      const cost = ch !== null && chars[i] === ch ? 0 : 1;
      const v = Math.min(next[i] + 1, st[i + 1] + 1, st[i] + cost);
      next.push(Math.min(v, dist + 1));
    }
    return next;
  };
  const cache = new Map();
  let dfaStates = 0;
  const getState = (st) => {
    if (!canMatch(st)) return null;
    const k = st.join(',');
    if (cache.has(k)) return cache.get(k);
    const id = dfaStates++;
    cache.set(k, id);
    return id;
  };
  const stack = [start];
  const seen = new Set();
  while (stack.length > 0) {
    const st = stack.pop();
    getState(st);
    const mis = accept(st, null);
    const misId = getState(mis);
    if (misId !== null) {
      dfaStates += 18; // Utf8Sequences('\0'..='\u{10FFFF}') intermediate states
      if (!seen.has(misId)) {
        seen.add(misId);
        stack.push(mis);
      }
    }
    for (let i = 0; i < m; i++) {
      if (st[i] > dist) continue;
      const nxt = accept(st, chars[i]);
      const nxtId = getState(nxt);
      if (nxtId !== null && !seen.has(nxtId)) {
        seen.add(nxtId);
        stack.push(nxt);
      }
    }
  }
  if (dfaStates >= 2500) {
    throw new Error(`Levenshtein("${query}", ${dist}) has ${dfaStates} DFA states (>= 2500)`);
  }
  return dfaStates;
}

let maxDfaStates = 0;
for (const [term, dist] of levQueries) {
  const st = verifyBurntSushiDfaStates(term, dist);
  if (st > maxDfaStates) maxDfaStates = st;
}

// 4. Build Section 4: 1,500 sorted unique keys for FST #2 (~750 overlap with FST #1, ~750 fresh)
const keySet2 = new Set();
// 750 overlapping keys picked deterministically across FST #1
for (let i = 0; i < 750; i++) {
  const idx = (i * 6 + (rng() % 6)) % 5000;
  keySet2.add(keys1[idx]);
}
// Fill any collision gap so overlap is exactly 750
let fillOverlap = 0;
while (keySet2.size < 750) {
  keySet2.add(keys1[fillOverlap]);
  fillOverlap += 1;
}
// Add 750 fresh keys NOT in FST #1
let freshAttempt = 0;
while (keySet2.size < 1500) {
  const d = domains[rng() % domains.length];
  const c = components[rng() % components.length];
  const suffix = freshAttempt % 3 === 0
    ? `_v${(rng() % 9) + 4}`
    : freshAttempt % 3 === 1
      ? `_s${String(freshAttempt % 99).padStart(2, '0')}`
      : `_alt`;
  const cand = `${d}_${c}${suffix}`;
  if (!map1Obj.has(cand) && /^[a-z0-9_]+$/.test(cand)) {
    keySet2.add(cand);
  }
  freshAttempt += 1;
}

const keys2 = Array.from(keySet2).sort(cmpAscii);
if (keys2.length !== 1500) {
  throw new Error(`Expected 1500 keys2, got ${keys2.length}`);
}

// Vary overlapping values so v2 < v1, v2 == v1, and v2 > v1 all occur!
const map2Entries = keys2.map((k, idx) => {
  if (map1Obj.has(k)) {
    const v1 = map1Obj.get(k);
    const mod = idx % 3;
    if (mod === 0) return [k, Math.max(0, v1 - ((rng() % 500) + 1))]; // v2 < v1
    if (mod === 1) return [k, v1];                                     // v2 == v1
    return [k, v1 + (rng() % 5000) + 1];                               // v2 > v1
  }
  return [k, makeValue(idx, 2)];
});

// Strict sort & format validation
function verifySortedUnique(entries, label) {
  for (let i = 0; i < entries.length; i++) {
    const [k, v] = entries[i];
    if (!/^[a-z0-9_]+$/.test(k)) throw new Error(`${label}[${i}] invalid key: ${k}`);
    if (!Number.isSafeInteger(v) || v < 0) throw new Error(`${label}[${i}] invalid val: ${v}`);
    if (i > 0 && cmpAscii(entries[i - 1][0], k) >= 0) {
      throw new Error(`${label} not strictly sorted at ${i}: ${entries[i - 1][0]} >= ${k}`);
    }
  }
}
verifySortedUnique(map1Entries, 'sec1');
verifySortedUnique(map2Entries, 'sec4');

const sec1Text = map1Entries.map(([k, v]) => `${k}\t${v}\n`).join('');
const sec2Text = probes.map((k) => `${k}\n`).join('');
const sec3aText = rangeQueries.map(([lo, hi]) => `${lo}\t${hi}\n`).join('');
const sec3bText = subseqQueries.map((s) => `${s}\n`).join('');
const sec3cText = levQueries.map(([t, d]) => `${t}\t${d}\n`).join('');
const sec3Text = `${sec3aText}\x1e${sec3bText}\x1e${sec3cText}`;
const sec4Text = map2Entries.map(([k, v]) => `${k}\t${v}\n`).join('');

const sec1Bytes = Buffer.from(sec1Text, 'ascii');
const sec2Bytes = Buffer.from(sec2Text, 'ascii');
const sec3Bytes = Buffer.from(sec3Text, 'ascii');
const sec4Bytes = Buffer.from(sec4Text, 'ascii');

for (const [name, buf] of [['sec1', sec1Bytes], ['sec2', sec2Bytes], ['sec3', sec3Bytes], ['sec4', sec4Bytes]]) {
  if (buf.includes(0)) throw new Error(`${name} contains NUL byte`);
}

const payload = Buffer.concat([
  sec1Bytes,
  Buffer.from([0]),
  sec2Bytes,
  Buffer.from([0]),
  sec3Bytes,
  Buffer.from([0]),
  sec4Bytes,
]);

const outPath = join(DIR, 'fixture.bin');
writeFileSync(outPath, payload);

const overlapCount = keys2.filter((k) => map1Obj.has(k)).length;
console.log(
  `wrote ${outPath}: ${payload.length} bytes (` +
    `sec1=${sec1Bytes.length}B/${keys1.length} keys, ` +
    `sec2=${sec2Bytes.length}B/${probes.length} probes, ` +
    `sec3=${sec3Bytes.length}B/${rangeQueries.length}R+${subseqQueries.length}S+${levQueries.length}L maxDfa=${maxDfaStates}, ` +
    `sec4=${sec4Bytes.length}B/${keys2.length} keys overlap=${overlapCount})`
);

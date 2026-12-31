#!/usr/bin/env node
// Deterministic fixture generator & independent JS oracle for 219-ssh-config benchmark.
// Framing: [config_len: u32 LE][config_bytes][num_queries: u32 LE]([host_len: u16 LE][host_bytes])...
// Generates ~180 realistic corporate/cloud OpenSSH `Host` blocks + 1,000 query hostnames (~180 KiB).

import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(__dirname, 'fixture.bin');

// Deterministic Mulberry32 PRNG (no Math.random, no wall-clock time)
function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0);
  };
}

const rng = mulberry32(0x2195_5401);
const pick = (arr) => arr[rng() % arr.length];
const chance = (num, den) => (rng() % den) < num;

// OpenSSH V_10_6_P2 default algorithms (exact parity with veeso/ssh2-config 0.10.0)
const OPENSSH_DEFAULTS = {
  ciphers: [
    'chacha20-poly1305@openssh.com',
    'aes128-gcm@openssh.com',
    'aes256-gcm@openssh.com',
    'aes128-ctr',
    'aes192-ctr',
    'aes256-ctr',
  ],
  mac: [
    'umac-64-etm@openssh.com',
    'umac-128-etm@openssh.com',
    'hmac-sha2-256-etm@openssh.com',
    'hmac-sha2-512-etm@openssh.com',
    'hmac-sha1-etm@openssh.com',
    'umac-64@openssh.com',
    'umac-128@openssh.com',
    'hmac-sha2-256',
    'hmac-sha2-512',
    'hmac-sha1',
  ],
  kex_algorithms: [
    'mlkem768x25519-sha256',
    'sntrup761x25519-sha512',
    'sntrup761x25519-sha512@openssh.com',
    'curve25519-sha256',
    'curve25519-sha256@libssh.org',
    'ecdh-sha2-nistp256',
    'ecdh-sha2-nistp384',
    'ecdh-sha2-nistp521',
    'diffie-hellman-group-exchange-sha256',
    'diffie-hellman-group16-sha512',
    'diffie-hellman-group18-sha512',
    'diffie-hellman-group14-sha256',
  ],
  host_key_algorithms: [
    'ssh-ed25519-cert-v01@openssh.com',
    'ecdsa-sha2-nistp256-cert-v01@openssh.com',
    'ecdsa-sha2-nistp384-cert-v01@openssh.com',
    'ecdsa-sha2-nistp521-cert-v01@openssh.com',
    'sk-ssh-ed25519-cert-v01@openssh.com',
    'sk-ecdsa-sha2-nistp256-cert-v01@openssh.com',
    'rsa-sha2-512-cert-v01@openssh.com',
    'rsa-sha2-256-cert-v01@openssh.com',
    'ssh-mldsa44-ed25519-cert',
    'ssh-ed25519',
    'ecdsa-sha2-nistp256',
    'ecdsa-sha2-nistp384',
    'ecdsa-sha2-nistp521',
    'sk-ssh-ed25519@openssh.com',
    'sk-ecdsa-sha2-nistp256@openssh.com',
    'rsa-sha2-512',
    'rsa-sha2-256',
    'ssh-mldsa44-ed25519',
  ],
};

// ---------------------------------------------------------------------------
// 1. Build Realistic Corporate/Cloud ~/.ssh/config (~180 Host blocks)
// ---------------------------------------------------------------------------

const USERS = ['deploy', 'sre', 'dba', 'ops', 'ci-bot', 'platform', 'ubuntu', 'ec2-user', 'admin'];
const PORTS = [22, 2200, 2222, 2244, 2022, 2299];
const TIMEOUTS = ['5', '10', '15', '20', '30', '45', '1m', '2m'];
const ALIVES = ['15', '30', '45', '60', '2m'];
const BIND_ADDRS = ['10.0.0.1', '10.42.0.10', '10.43.0.11', '172.16.1.1', '192.168.10.1'];
const FORWARD_AGENTS = ['yes', 'no', '/run/ssh-agent/corp.sock', '$SSH_AUTH_SOCK'];
const TCP_KEEPALIVES = ['yes', 'no', 'all'];
const STRICT_HKC = ['yes', 'no', 'ask', 'accept-new'];
const JUMP_HOSTS = [
  'bastion.prod.internal',
  'jump-eu.prod.internal',
  'bastion1.corp.internal,bastion2.corp.internal',
  'gw.staging.internal',
];
const KEYS = [
  '/opt/ssh/keys/id_ed25519_prod',
  '/opt/ssh/keys/id_ed25519_staging',
  '/opt/ssh/keys/id_ed25519_db',
  '/opt/ssh/keys/id_ed25519_k8s',
  '/opt/ssh/keys/id_ed25519_ci',
  '/opt/ssh/keys/id_rsa_legacy',
  '"/opt/ssh/keys/corp fleet key.pem"',
  '/opt/ssh/keys/id_ed25519_edge',
];
const CIPHER_RULES = [
  'chacha20-poly1305@openssh.com,aes256-gcm@openssh.com',
  'aes256-gcm@openssh.com,aes128-gcm@openssh.com,aes256-ctr',
  '+aes256-cbc',
  '-aes128-ctr,aes192-ctr',
  '^aes256-gcm@openssh.com',
];
const MAC_RULES = [
  'hmac-sha2-512-etm@openssh.com,hmac-sha2-256-etm@openssh.com',
  'umac-128-etm@openssh.com,hmac-sha2-512-etm@openssh.com',
  '+hmac-sha2-512',
  '-hmac-sha1,hmac-sha1-etm@openssh.com',
  '^hmac-sha2-512-etm@openssh.com',
];
const KEX_RULES = [
  'curve25519-sha256,diffie-hellman-group16-sha512',
  'mlkem768x25519-sha256,curve25519-sha256',
  '+diffie-hellman-group14-sha1',
  '-diffie-hellman-group14-sha256,ecdh-sha2-nistp521',
  '^curve25519-sha256',
];
const HKA_RULES = [
  'ssh-ed25519,rsa-sha2-512',
  'ssh-ed25519-cert-v01@openssh.com,ssh-ed25519,rsa-sha2-512',
  '+ssh-rsa',
  '-rsa-sha2-256,ecdsa-sha2-nistp521',
  '^ssh-ed25519',
];

function fmtOpt(key, val, styleIdx) {
  const s = styleIdx % 4;
  if (s === 0) return `    ${key} ${val}`;
  if (s === 1) return `    ${key}=${val}`;
  if (s === 2) return `    ${key} = ${val}`;
  return `    ${key.toLowerCase()} ${val}`;
}

const lines = [];
lines.push('# =============================================================================');
lines.push('# Enterprise Cloud Fleet OpenSSH Client Configuration (~180 Host clauses)');
lines.push('# Deterministic benchmark fixture for 219-ssh-config (Blood vs Rust ssh2-config)');
lines.push('# =============================================================================');
lines.push('');
lines.push('# Global defaults preceding the first Host clause (OpenSSH first-match-wins)');
lines.push('ServerAliveCountMax 4');
lines.push('HashKnownHosts yes');
lines.push('');

let hostBlockCount = 0;

function emitBlock(headerComment, hostPattern, opts) {
  hostBlockCount += 1;
  lines.push(`# ---------------------------------------------------------------------------`);
  lines.push(`# [block ${String(hostBlockCount).padStart(3, '0')}] ${headerComment}`);
  lines.push(`Host ${hostPattern}`);
  for (let i = 0; i < opts.length; i++) {
    const [k, v, cmt] = opts[i];
    const base = fmtOpt(k, v, hostBlockCount + i);
    lines.push(cmt ? `${base} # ${cmt}` : base);
  }
  lines.push('');
}

const EXTRA_DIRECTIVES = [
  ['ConnectionAttempts', '3'],
  ['ControlMaster', 'auto'],
  ['ControlPath', '/tmp/ssh-mux-%r@%h:%p'],
  ['ControlPersist', '10m'],
  ['PubkeyAuthentication', 'yes'],
  ['PasswordAuthentication', 'no'],
  ['KbdInteractiveAuthentication', 'no'],
  ['PreferredAuthentications', 'publickey'],
  ['UserKnownHostsFile', '/etc/ssh/known_hosts_corp'],
  ['AddressFamily', 'inet'],
  ['LogLevel', 'INFO'],
  ['SendEnv', 'LANG LC_*'],
  ['AddKeysToAgent', 'confirm 5m'],
];

function appendCommonDirectives(opts, seedIdx) {
  // Add realistic enterprise hardening & multiplexing directives to reach ~180-200 KiB
  opts.push(['ConnectionAttempts', String(2 + (seedIdx % 4))]);
  opts.push(['ControlMaster', seedIdx % 2 === 0 ? 'auto' : 'no']);
  opts.push(['ControlPath', `/tmp/ssh-cm-${seedIdx % 16}-%r@%h:%p`]);
  opts.push(['ControlPersist', seedIdx % 3 === 0 ? '10m' : '5m']);
  opts.push(['PubkeyAuthentication', 'yes']);
  opts.push(['PasswordAuthentication', 'no']);
  opts.push(['PreferredAuthentications', 'publickey,keyboard-interactive']);
  opts.push(['UserKnownHostsFile', '/etc/ssh/known_hosts_corp /etc/ssh/known_hosts_extra']);
  opts.push(['SendEnv', 'LANG LC_* COLORTERM']);
  opts.push(['AddressFamily', seedIdx % 5 === 0 ? 'any' : 'inet']);
  opts.push(['LogLevel', seedIdx % 4 === 0 ? 'VERBOSE' : 'INFO']);
  if (seedIdx % 3 === 0) {
    opts.push(['LocalForward', `${15000 + (seedIdx % 500)} 127.0.0.1:${5432 + (seedIdx % 10)}`]);
  }
  if (seedIdx % 4 === 0) {
    opts.push(['RemoteForward', `${18000 + (seedIdx % 500)} localhost:${8080 + (seedIdx % 10)}`]);
  }
}

// Group A: 40 specific production service hosts (exact & single-char '?' patterns)
const REGIONS = ['us-east-1', 'us-west-2', 'eu-west-1', 'eu-central-1', 'ap-south-1'];
const SERVICES = ['api', 'auth', 'billing', 'search', 'ingest', 'worker', 'ledger', 'gateway'];

for (let i = 0; i < 40; i++) {
  const svc = SERVICES[i % SERVICES.length];
  const reg = REGIONS[i % REGIONS.length];
  const num = String(i + 1).padStart(2, '0');
  const pat = (i % 3 === 0)
    ? `${svc}-${num}.prod.internal`
    : (i % 3 === 1)
      ? `${svc}-0?.${reg}.prod.internal !${svc}-00.${reg}.prod.internal`
      : `${svc}-${num}.${reg}.prod.internal ${svc}-${num}.prod.corp`;
  const opts = [
    ['HostName', `10.42.${10 + (i % 200)}.${1 + ((i * 7) % 250)}`, 'prod private IP'],
    ['User', pick(USERS)],
    ['Port', String(pick(PORTS))],
    ['IdentityFile', pick(KEYS)],
    ['ForwardAgent', pick(FORWARD_AGENTS)],
    ['Compression', chance(1, 2) ? 'yes' : 'no'],
    ['ConnectTimeout', pick(TIMEOUTS)],
    ['ServerAliveInterval', pick(ALIVES)],
    ['TCPKeepAlive', pick(TCP_KEEPALIVES)],
    ['StrictHostKeyChecking', pick(STRICT_HKC)],
    ['ProxyJump', pick(JUMP_HOSTS)],
  ];
  if (chance(2, 3)) opts.push(['BindAddress', pick(BIND_ADDRS)]);
  if (chance(1, 2)) opts.push(['IdentitiesOnly', 'yes']);
  if (chance(2, 3)) opts.push(['Ciphers', pick(CIPHER_RULES)]);
  if (chance(1, 2)) opts.push(['MACs', pick(MAC_RULES)]);
  if (chance(1, 2)) opts.push(['KexAlgorithms', pick(KEX_RULES)]);
  if (chance(1, 2)) opts.push(['HostKeyAlgorithms', pick(HKA_RULES)]);
  if (chance(1, 3)) opts.push(['IdentityFile', pick(KEYS)]);
  appendCommonDirectives(opts, i);
  emitBlock(`Production service ${svc}-${num} (${reg})`, pat, opts);
}

// Group B: 30 database cluster blocks (`db-??.us-east-*`, replicas, negations)
for (let i = 0; i < 30; i++) {
  const regPrefix = ['us-east', 'us-west', 'eu-west', 'ap-south', 'sa-east'][i % 5];
  const shard = String(i).padStart(2, '0');
  const pat = (i % 2 === 0)
    ? `db-??.${regPrefix}-* !db-00.${regPrefix}-a`
    : `db-${shard}.* !db-${shard}.sandbox.*`;
  const opts = [
    ['HostName', `10.88.${i}.${10 + (i % 200)}`, 'database VIP'],
    ['User', 'dba'],
    ['Port', String(2200 + (i % 5))],
    ['IdentityFile', '/opt/ssh/keys/id_ed25519_db'],
    ['IdentityFile', pick(KEYS)],
    ['ForwardAgent', 'no'],
    ['Compression', 'no'],
    ['ConnectTimeout', pick(TIMEOUTS)],
    ['ServerAliveInterval', pick(ALIVES)],
    ['ServerAliveCountMax', '3'],
    ['TCPKeepAlive', 'yes'],
    ['BindAddress', pick(BIND_ADDRS)],
    ['StrictHostKeyChecking', 'yes'],
    ['Ciphers', pick(CIPHER_RULES)],
    ['MACs', pick(MAC_RULES)],
    ['KexAlgorithms', pick(KEX_RULES)],
    ['HostKeyAlgorithms', pick(HKA_RULES)],
  ];
  appendCommonDirectives(opts, 40 + i);
  emitBlock(`Database cluster shard ${shard} in ${regPrefix}`, pat, opts);
}

// Group C: 30 staging application blocks (`app-*.staging.*`)
for (let i = 0; i < 30; i++) {
  const svc = SERVICES[i % SERVICES.length];
  const tier = ['canary', 'blue', 'green', 'qa', 'perf', 'int'][i % 6];
  const pat = (i % 2 === 0)
    ? `app-${svc}-*.staging.${tier} !app-${svc}-broken.staging.${tier}`
    : `app-*.staging.${tier} web-*.staging.${tier}`;
  const opts = [
    ['HostName', `10.120.${i}.${20 + (i % 200)}`],
    ['User', pick(USERS)],
    ['Port', String(pick(PORTS))],
    ['IdentityFile', '/opt/ssh/keys/id_ed25519_staging'],
    ['ForwardAgent', pick(FORWARD_AGENTS)],
    ['Compression', 'yes'],
    ['ConnectTimeout', pick(TIMEOUTS)],
    ['ServerAliveInterval', pick(ALIVES)],
    ['TCPKeepAlive', pick(TCP_KEEPALIVES)],
    ['ProxyJump', 'gw.staging.internal'],
    ['StrictHostKeyChecking', 'accept-new'],
  ];
  if (chance(1, 2)) opts.push(['BindAddress', pick(BIND_ADDRS)]);
  if (chance(1, 2)) opts.push(['Ciphers', pick(CIPHER_RULES)]);
  if (chance(1, 2)) opts.push(['MACs', pick(MAC_RULES)]);
  if (chance(1, 2)) opts.push(['KexAlgorithms', pick(KEX_RULES)]);
  if (chance(1, 2)) opts.push(['HostKeyAlgorithms', pick(HKA_RULES)]);
  appendCommonDirectives(opts, 70 + i);
  emitBlock(`Staging tier ${tier} (${svc})`, pat, opts);
}

// Group D: 30 Kubernetes & ML compute node blocks (`k8s-node-??.*`, `ml-gpu-??.*`)
for (let i = 0; i < 30; i++) {
  const reg = REGIONS[i % REGIONS.length];
  const pool = ['core', 'spot', 'gpu', 'arm', 'edge', 'batch'][i % 6];
  const pat = (i % 2 === 0)
    ? `k8s-node-??.${pool}.${reg} !k8s-node-99.${pool}.${reg}`
    : `ml-gpu-??.${pool}.* compute-${String(i).padStart(2, '0')}.*`;
  const opts = [
    ['HostName', `172.20.${i}.${50 + (i % 180)}`],
    ['User', 'sre'],
    ['Port', String(pick(PORTS))],
    ['IdentityFile', '/opt/ssh/keys/id_ed25519_k8s'],
    ['ForwardAgent', pick(FORWARD_AGENTS)],
    ['Compression', chance(1, 2) ? 'yes' : 'no'],
    ['ConnectTimeout', pick(TIMEOUTS)],
    ['ServerAliveInterval', pick(ALIVES)],
    ['TCPKeepAlive', pick(TCP_KEEPALIVES)],
    ['BindAddress', pick(BIND_ADDRS)],
    ['StrictHostKeyChecking', pick(STRICT_HKC)],
    ['IdentitiesOnly', 'yes'],
  ];
  if (chance(2, 3)) opts.push(['Ciphers', pick(CIPHER_RULES)]);
  if (chance(2, 3)) opts.push(['MACs', pick(MAC_RULES)]);
  if (chance(1, 2)) opts.push(['KexAlgorithms', pick(KEX_RULES)]);
  if (chance(1, 2)) opts.push(['HostKeyAlgorithms', pick(HKA_RULES)]);
  appendCommonDirectives(opts, 100 + i);
  emitBlock(`Compute pool ${pool} in ${reg}`, pat, opts);
}

// Group E: 25 network / CDN / IP CIDR wildcard blocks (`10.42.*.*`, `edge-*.cdn.net`)
for (let i = 0; i < 25; i++) {
  const pop = ['gru', 'iad', 'lhr', 'fra', 'nrt', 'sin', 'syd', 'ord'][i % 8];
  const pat = (i % 3 === 0)
    ? `edge-${pop}-*.cdn.net !edge-${pop}-canary.cdn.net`
    : (i % 3 === 1)
      ? `10.${42 + (i % 10)}.*.* 10.${60 + (i % 10)}.*.* !10.${42 + (i % 10)}.0.1`
      : `ci-runner-??.${pop}.ci.internal`;
  const opts = [
    ['HostName', `198.51.${100 + (i % 100)}.${10 + i}`],
    ['User', pick(USERS)],
    ['Port', String(pick(PORTS))],
    ['IdentityFile', '/opt/ssh/keys/id_ed25519_edge'],
    ['ForwardAgent', pick(FORWARD_AGENTS)],
    ['Compression', 'yes'],
    ['ConnectTimeout', pick(TIMEOUTS)],
    ['ServerAliveInterval', pick(ALIVES)],
    ['TCPKeepAlive', pick(TCP_KEEPALIVES)],
    ['BindAddress', pick(BIND_ADDRS)],
    ['StrictHostKeyChecking', pick(STRICT_HKC)],
    ['Ciphers', pick(CIPHER_RULES)],
    ['MACs', pick(MAC_RULES)],
    ['KexAlgorithms', pick(KEX_RULES)],
    ['HostKeyAlgorithms', pick(HKA_RULES)],
  ];
  appendCommonDirectives(opts, 130 + i);
  emitBlock(`Edge / Network / CI group ${i} (${pop})`, pat, opts);
}

// Group F: 24 broad environment overlay blocks (testing first-match-wins + IdentityFile accumulation)
const BROAD_PATTERNS = [
  'bastion.prod.internal bastion-*.prod.internal',
  '*.prod.internal !bastion.prod.internal',
  '*.us-east-1.prod.internal',
  '*.us-west-2.prod.internal',
  '*.eu-west-1.prod.internal',
  '*.eu-central-1.prod.internal',
  '*.ap-south-1.prod.internal',
  '*.staging.*',
  '*.staging.canary',
  '*.staging.blue',
  '*.staging.green',
  '*.cdn.net !edge-canary.cdn.net',
  '*.ci.internal',
  '*.corp.internal !legacy.corp.internal',
  'db-*',
  'app-*',
  'k8s-*',
  'ml-*',
  'edge-*',
  'ci-*',
  '10.*.*.* !10.0.0.1',
  '172.20.*.*',
  '*.internal',
  '*.net',
];

for (let i = 0; i < BROAD_PATTERNS.length; i++) {
  const pat = BROAD_PATTERNS[i];
  const opts = [
    ['User', pick(USERS)],
    ['Port', String(pick(PORTS))],
    ['IdentityFile', pick(KEYS)],
    ['ForwardAgent', pick(FORWARD_AGENTS)],
    ['Compression', chance(1, 2) ? 'yes' : 'no'],
    ['ConnectTimeout', pick(TIMEOUTS)],
    ['ServerAliveInterval', pick(ALIVES)],
    ['TCPKeepAlive', pick(TCP_KEEPALIVES)],
    ['BindAddress', pick(BIND_ADDRS)],
    ['ProxyJump', pick(JUMP_HOSTS)],
    ['StrictHostKeyChecking', pick(STRICT_HKC)],
    ['Ciphers', pick(CIPHER_RULES)],
    ['MACs', pick(MAC_RULES)],
    ['KexAlgorithms', pick(KEX_RULES)],
    ['HostKeyAlgorithms', pick(HKA_RULES)],
  ];
  appendCommonDirectives(opts, 155 + i);
  emitBlock(`Broad tier overlay #${i + 1}`, pat, opts);
}

// Block 180: Global fallback catch-all `Host *`
emitBlock('Global catch-all fallback defaults', '*', [
  ['User', 'ops'],
  ['Port', '22'],
  ['IdentityFile', '/opt/ssh/keys/id_ed25519_default'],
  ['ForwardAgent', 'no'],
  ['Compression', 'no'],
  ['ConnectTimeout', '30'],
  ['ServerAliveInterval', '60'],
  ['ServerAliveCountMax', '3'],
  ['TCPKeepAlive', 'yes'],
  ['BindAddress', '0.0.0.0'],
  ['StrictHostKeyChecking', 'ask'],
  ['IdentitiesOnly', 'no'],
  ['Ciphers', 'chacha20-poly1305@openssh.com,aes256-gcm@openssh.com,aes128-gcm@openssh.com'],
  ['MACs', 'hmac-sha2-512-etm@openssh.com,hmac-sha2-256-etm@openssh.com'],
  ['KexAlgorithms', 'mlkem768x25519-sha256,curve25519-sha256'],
  ['HostKeyAlgorithms', 'ssh-ed25519,rsa-sha2-512'],
]);

const configText = lines.join('\n') + '\n';
const configBytes = Buffer.from(configText, 'utf8');

// ---------------------------------------------------------------------------
// 2. Build 1,000 Realistic Hostname Queries Covering All Tiers & Edge Cases
// ---------------------------------------------------------------------------

const queries = [];
const NUM_QUERIES = 1000;
const POPS = ['gru', 'iad', 'lhr', 'fra', 'nrt', 'sin', 'syd', 'ord'];
const TIERS = ['canary', 'blue', 'green', 'qa', 'perf', 'int'];
const POOLS = ['core', 'spot', 'gpu', 'arm', 'edge', 'batch'];

for (let q = 0; q < NUM_QUERIES; q++) {
  const bucket = q % 10;
  let host;
  if (bucket === 0) {
    // Specific prod service host
    const i = q % 40;
    const svc = SERVICES[i % SERVICES.length];
    const reg = REGIONS[i % REGIONS.length];
    const num = String((q % 12) + 1).padStart(2, '0');
    host = (q % 2 === 0) ? `${svc}-${num}.prod.internal` : `${svc}-${num}.${reg}.prod.internal`;
  } else if (bucket === 1) {
    // Negated bastion vs regular prod host
    host = (q % 3 === 0) ? 'bastion.prod.internal' : `bastion-${q % 5}.prod.internal`;
  } else if (bucket === 2) {
    // Database cluster host (hits db-??.region-* and negation db-00.region-a)
    const regPrefix = ['us-east', 'us-west', 'eu-west', 'ap-south', 'sa-east'][q % 5];
    const id = (q % 7 === 0) ? '00' : String((q % 28) + 1).padStart(2, '0');
    const az = (q % 7 === 0) ? 'a' : ['a', 'b', 'c'][q % 3];
    host = `db-${id}.${regPrefix}-${az}`;
  } else if (bucket === 3) {
    // Staging app host (hits app-*.staging.* and negated broken host)
    const svc = SERVICES[q % SERVICES.length];
    const tier = TIERS[q % TIERS.length];
    host = (q % 6 === 0)
      ? `app-${svc}-broken.staging.${tier}`
      : `app-${svc}-${(q % 9) + 1}.staging.${tier}`;
  } else if (bucket === 4) {
    // K8s & ML compute nodes (hits k8s-node-?? and negated 99)
    const reg = REGIONS[q % REGIONS.length];
    const pool = POOLS[q % POOLS.length];
    const id = (q % 8 === 0) ? '99' : String((q % 40) + 1).padStart(2, '0');
    host = (q % 2 === 0)
      ? `k8s-node-${id}.${pool}.${reg}`
      : `ml-gpu-${id}.${pool}.${reg}`;
  } else if (bucket === 5) {
    // Edge CDN nodes (hits negation edge-*-canary)
    const pop = POPS[q % POPS.length];
    host = (q % 5 === 0)
      ? `edge-${pop}-canary.cdn.net`
      : `edge-${pop}-${String((q % 20) + 1).padStart(2, '0')}.cdn.net`;
  } else if (bucket === 6) {
    // Private IPv4 hosts (hits 10.42.*.* and negated 10.42.0.1)
    const oct2 = 42 + (q % 10);
    host = (q % 5 === 0)
      ? `10.${oct2}.0.1`
      : `10.${oct2}.${(q % 200) + 1}.${(q % 250) + 1}`;
  } else if (bucket === 7) {
    // CI runners
    const pop = POPS[q % POPS.length];
    host = `ci-runner-${String((q % 30) + 1).padStart(2, '0')}.${pop}.ci.internal`;
  } else if (bucket === 8) {
    // Corp / legacy / sandbox hosts
    host = (q % 3 === 0)
      ? 'legacy.corp.internal'
      : `analytics-${q % 25}.corp.internal`;
  } else {
    // Fallback Host * only hosts
    host = `external-${q}.partner-${q % 7}.example.org`;
  }
  queries.push(host);
}

// ---------------------------------------------------------------------------
// 3. Serialize Binary Framing to fixture.bin
// [config_len: u32 LE][config_bytes][num_queries: u32 LE]([host_len: u16 LE][host_bytes])...
// ---------------------------------------------------------------------------

const queryBufs = queries.map((q) => Buffer.from(q, 'utf8'));
let totalSize = 4 + configBytes.length + 4;
for (const qb of queryBufs) {
  totalSize += 2 + qb.length;
}

const out = Buffer.alloc(totalSize);
let off = 0;
out.writeUInt32LE(configBytes.length, off); off += 4;
configBytes.copy(out, off); off += configBytes.length;
out.writeUInt32LE(queryBufs.length, off); off += 4;
for (const qb of queryBufs) {
  out.writeUInt16LE(qb.length, off); off += 2;
  qb.copy(out, off); off += qb.length;
}

writeFileSync(OUT_PATH, out);
const sha256 = createHash('sha256').update(out).digest('hex');

// ---------------------------------------------------------------------------
// 4. Independent JS Oracle (exact ssh2-config 0.10.0 semantics + FNV-1a 64)
// ---------------------------------------------------------------------------

const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const REJECTED = 0xdeadbeefdeadbeefn;
const MASK64 = (1n << 64n) - 1n;

function mix(h, v) {
  return ((h ^ BigInt(v)) * FNV_PRIME) & MASK64;
}

function foldBytes(h, buf) {
  for (let i = 0; i < buf.length; i++) {
    h = ((h ^ BigInt(buf[i])) * FNV_PRIME) & MASK64;
  }
  return h;
}

function foldOptStr(h, s) {
  if (s === null || s === undefined) return mix(h, 0n);
  const b = Buffer.from(s, 'utf8');
  h = mix(h, 1n);
  h = mix(h, BigInt(b.length));
  return foldBytes(h, b);
}

function foldOptU64(h, v) {
  if (v === null || v === undefined) return mix(h, 0n);
  h = mix(h, 1n);
  return mix(h, BigInt(v));
}

function foldStrList(h, arr) {
  h = mix(h, BigInt(arr.length));
  for (const s of arr) {
    const b = Buffer.from(s, 'utf8');
    h = mix(h, BigInt(b.length));
    h = foldBytes(h, b);
  }
  return h;
}

function wildMatch(pat, text) {
  let pi = 0, ti = 0, starPi = -1, starTi = 0;
  while (ti < text.length) {
    if (pi < pat.length && pat[pi] === '*') {
      while (pi < pat.length && pat[pi] === '*') pi++;
      if (pi === pat.length) return true;
      starPi = pi;
      starTi = ti;
    } else if (pi < pat.length && (pat[pi] === '?' || pat[pi] === text[ti])) {
      pi++;
      ti++;
    } else if (starPi !== -1) {
      starTi++;
      ti = starTi;
      pi = starPi;
    } else {
      return false;
    }
  }
  while (pi < pat.length && pat[pi] === '*') pi++;
  return pi === pat.length;
}

function convTime(s) {
  let rest = s;
  let total = 0;
  while (rest.length > 0) {
    const m = /^(\d+)([smhdwSMHDW]?)/.exec(rest);
    if (!m) throw new Error(`bad time: ${s}`);
    const val = Number(m[1]);
    const u = m[2].toLowerCase();
    const mult = u === '' || u === 's' ? 1 : u === 'm' ? 60 : u === 'h' ? 3600 : u === 'd' ? 86400 : 604800;
    total += val * mult;
    rest = rest.slice(m[0].length);
  }
  return total;
}

function applyAlgoRule(defaults, raw) {
  let op = 'set';
  let body = raw;
  if (raw.startsWith('+')) { op = '+'; body = raw.slice(1); }
  else if (raw.startsWith('^')) { op = '^'; body = raw.slice(1); }
  else if (raw.startsWith('-')) { op = '-'; body = raw.slice(1); }
  const items = body.split(',').map((x) => x.trim());
  if (op === 'set') return items;
  if (op === '+') {
    const out = [...defaults];
    for (const x of items) if (!out.includes(x)) out.push(x);
    return out;
  }
  if (op === '^') return [...items, ...defaults];
  if (op === '-') return defaults.filter((x) => !items.includes(x));
  throw new Error(`bad algo op ${op}`);
}

function stripComments(s) {
  let inQ = false;
  let res = '';
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '"') { inQ = !inQ; res += c; }
    else if (c === '#' && !inQ) break;
    else res += c;
  }
  return res.trimEnd();
}

function splitArgs(s) {
  const out = [];
  let cur = '', has = false, inQ = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (inQ) {
      cur += c;
      if (c === '\\' && i + 1 < s.length) { cur += s[++i]; }
      else if (c === '"') { inQ = false; }
    } else if (/\s/.test(c)) {
      if (has) { out.push(cur); cur = ''; has = false; }
    } else if (c === '"') {
      cur += c; inQ = true; has = true;
    } else {
      cur += c; has = true;
    }
  }
  if (has) out.push(cur);
  return out.map((a) => (a.startsWith('"') && a.endsWith('"') && a.length >= 2) ? a.slice(1, -1) : a);
}

function oracleRun(buf) {
  let pos = 0;
  const cfgLen = buf.readUInt32LE(pos); pos += 4;
  const cfgStr = buf.subarray(pos, pos + cfgLen).toString('utf8'); pos += cfgLen;
  const numQ = buf.readUInt32LE(pos); pos += 4;
  const qList = [];
  for (let i = 0; i < numQ; i++) {
    const hl = buf.readUInt16LE(pos); pos += 2;
    qList.push(buf.subarray(pos, pos + hl).toString('utf8')); pos += hl;
  }
  if (pos !== buf.length) throw new Error('trailing bytes');

  const newParams = () => ({
    host_name: null,
    user: null,
    port: null,
    forward_agent: null, // null | { kind: 1|2|3, sock?: string }
    compression: null,
    connect_timeout: null,
    server_alive_interval: null,
    tcp_keep_alive: null, // null | 1(No) | 2(Yes) | 3(All)
    bind_address: null,
    identity_file: [],
    ciphers: null,
    mac: null,
    kex_algorithms: null,
    host_key_algorithms: null,
  });

  const blocks = [{ patterns: [{ pat: '*', neg: false }], params: newParams() }];
  for (const rawLine of cfgStr.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const m = /^([^\s=]+)(.*)$/.exec(trimmed);
    const key = m[1].toLowerCase();
    const rest = stripComments(m[2].trim().replace(/^=+/, '').trim());
    const args = splitArgs(rest);
    if (key === 'host') {
      const patterns = args.map((a) => a.startsWith('!') ? { pat: a.slice(1), neg: true } : { pat: a, neg: false });
      blocks.push({ patterns, params: newParams() });
      continue;
    }
    const p = blocks[blocks.length - 1].params;
    if (key === 'hostname' && p.host_name === null) p.host_name = args[0];
    else if (key === 'user' && p.user === null) p.user = args[0];
    else if (key === 'port' && p.port === null) p.port = Number(args[0]);
    else if (key === 'forwardagent' && p.forward_agent === null) {
      const lv = args[0].toLowerCase();
      if (lv === 'no' || lv === 'false') p.forward_agent = { kind: 1 };
      else if (lv === 'yes' || lv === 'true') p.forward_agent = { kind: 2 };
      else p.forward_agent = { kind: 3, sock: args[0] };
    } else if (key === 'compression' && p.compression === null) {
      p.compression = args[0].toLowerCase() === 'yes' || args[0].toLowerCase() === 'true';
    } else if (key === 'connecttimeout' && p.connect_timeout === null) {
      if (args[0] !== 'none') p.connect_timeout = convTime(args[0]);
    } else if (key === 'serveraliveinterval' && p.server_alive_interval === null) {
      if (args[0] !== 'none') p.server_alive_interval = convTime(args[0]);
    } else if ((key === 'tcpkeepalive' || key === 'keepalive') && p.tcp_keep_alive === null) {
      const lv = args[0].toLowerCase();
      p.tcp_keep_alive = (lv === 'no' || lv === 'false') ? 1 : (lv === 'all') ? 3 : 2;
    } else if (key === 'bindaddress' && p.bind_address === null) p.bind_address = args[0];
    else if (key === 'identityfile') p.identity_file.push(...args);
    else if (key === 'ciphers' && p.ciphers === null) p.ciphers = applyAlgoRule(OPENSSH_DEFAULTS.ciphers, args[0]);
    else if (key === 'macs' && p.mac === null) p.mac = applyAlgoRule(OPENSSH_DEFAULTS.mac, args[0]);
    else if (key === 'kexalgorithms' && p.kex_algorithms === null) p.kex_algorithms = applyAlgoRule(OPENSSH_DEFAULTS.kex_algorithms, args[0]);
    else if (key === 'hostkeyalgorithms' && p.host_key_algorithms === null) p.host_key_algorithms = applyAlgoRule(OPENSSH_DEFAULTS.host_key_algorithms, args[0]);
  }

  let h = FNV_OFFSET;
  for (const host of qList) {
    const res = newParams();
    for (const blk of blocks) {
      let matched = false;
      for (const cl of blk.patterns) {
        if (wildMatch(cl.pat, host)) {
          if (cl.neg) { matched = false; break; }
          matched = true;
        }
      }
      if (!matched) continue;
      const p = blk.params;
      if (res.host_name === null && p.host_name !== null) res.host_name = p.host_name;
      if (res.user === null && p.user !== null) res.user = p.user;
      if (res.port === null && p.port !== null) res.port = p.port;
      if (res.forward_agent === null && p.forward_agent !== null) res.forward_agent = p.forward_agent;
      if (res.compression === null && p.compression !== null) res.compression = p.compression;
      if (res.connect_timeout === null && p.connect_timeout !== null) res.connect_timeout = p.connect_timeout;
      if (res.server_alive_interval === null && p.server_alive_interval !== null) res.server_alive_interval = p.server_alive_interval;
      if (res.tcp_keep_alive === null && p.tcp_keep_alive !== null) res.tcp_keep_alive = p.tcp_keep_alive;
      if (res.bind_address === null && p.bind_address !== null) res.bind_address = p.bind_address;
      if (p.identity_file.length > 0) res.identity_file.push(...p.identity_file);
      if (res.ciphers === null && p.ciphers !== null) res.ciphers = p.ciphers;
      if (res.mac === null && p.mac !== null) res.mac = p.mac;
      if (res.kex_algorithms === null && p.kex_algorithms !== null) res.kex_algorithms = p.kex_algorithms;
      if (res.host_key_algorithms === null && p.host_key_algorithms !== null) res.host_key_algorithms = p.host_key_algorithms;
    }

    const hb = Buffer.from(host, 'utf8');
    h = mix(h, 0x51n);
    h = mix(h, BigInt(hb.length));
    h = foldBytes(h, hb);
    h = foldOptStr(h, res.host_name);
    h = foldOptStr(h, res.user);
    h = foldOptU64(h, res.port);
    if (res.forward_agent === null) {
      h = mix(h, 0n);
    } else if (res.forward_agent.kind === 1) {
      h = mix(h, 1n);
    } else if (res.forward_agent.kind === 2) {
      h = mix(h, 2n);
    } else {
      const sb = Buffer.from(res.forward_agent.sock, 'utf8');
      h = mix(h, 3n);
      h = mix(h, BigInt(sb.length));
      h = foldBytes(h, sb);
    }
    h = mix(h, res.compression === null ? 0n : (res.compression ? 2n : 1n));
    h = foldOptU64(h, res.connect_timeout);
    h = foldOptU64(h, res.server_alive_interval);
    h = mix(h, res.tcp_keep_alive === null ? 0n : BigInt(res.tcp_keep_alive));
    h = foldOptStr(h, res.bind_address);
    h = foldStrList(h, res.identity_file);
    h = foldStrList(h, res.ciphers ?? OPENSSH_DEFAULTS.ciphers);
    h = foldStrList(h, res.mac ?? OPENSSH_DEFAULTS.mac);
    h = foldStrList(h, res.kex_algorithms ?? OPENSSH_DEFAULTS.kex_algorithms);
    h = foldStrList(h, res.host_key_algorithms ?? OPENSSH_DEFAULTS.host_key_algorithms);
  }

  h = mix(h, BigInt(cfgLen));
  h = mix(h, BigInt(numQ));
  return h === REJECTED ? (h ^ 1n) : h;
}

const checksum = oracleRun(out);
console.log(JSON.stringify({
  path: OUT_PATH,
  bytes: out.length,
  kib: Number((out.length / 1024).toFixed(2)),
  config_bytes: configBytes.length,
  host_blocks: hostBlockCount,
  num_queries: queries.length,
  sha256,
  checksum_hex: '0x' + checksum.toString(16).padStart(16, '0'),
  checksum_dec: checksum.toString(10),
}, null, 2));

#!/usr/bin/env node
// Deterministic generator for 292-git-url-parse benchmark fixture ("GUP1")
// + independent JS parity oracle matching `git-url-parse 0.6.0` (`spec.rs`,
// `mod.rs`, `provider/{generic,gitlab,azure_devops}.rs`, and WHATWG `url 2.5`).
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(__dirname, 'fixture.bin');

const TOTAL_COUNT = 800;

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

const ERR = {
  UrlParseError: 0n,
  NomParseError: 1n,
  InvalidPathEmpty: 2n,
  InvalidPortNumber: 3n,
  InvalidPasswordUnsupported: 4n,
  InvalidFilePattern: 5n,
  ProviderUnsupported: 6n,
  FoundNullBytes: 7n,
  ProviderParseFail: 8n,
  UnexpectedError: 9n,
};

// ---------------------------------------------------------------------------
// Independent JS Oracle matching `git-url-parse 0.6.0`
// ---------------------------------------------------------------------------
const RE_ALNUM = /^[\p{Alphabetic}\p{Number}]$/u;

function isAsciiAlpha(ch) {
  const c = ch.charCodeAt(0);
  return (c >= 0x41 && c <= 0x5a) || (c >= 0x61 && c <= 0x7a);
}

function isAsciiDigit(ch) {
  const c = ch.charCodeAt(0);
  return c >= 0x30 && c <= 0x39;
}

function isSchemeCont(ch) {
  return isAsciiAlpha(ch) || isAsciiDigit(ch) || ch === '+' || ch === '-' || ch === '.';
}

function isAlnum(ch) {
  const c = ch.codePointAt(0);
  if (c < 0x80) return isAsciiAlpha(ch) || isAsciiDigit(ch);
  return RE_ALNUM.test(ch);
}

function isUnreserved(ch) {
  return isAlnum(ch) || ch === '-' || ch === '.' || ch === '_' || ch === '~';
}

function isSubdelim(ch) {
  return "!$&'()*+,;=\\".includes(ch);
}

function isRegName(ch) {
  return isUnreserved(ch) || isSubdelim(ch);
}

function isPchar(ch) {
  return isRegName(ch) || ch === ':' || ch === '@';
}

function takeWhile(s, pred) {
  let i = 0;
  for (const ch of s) {
    if (!pred(ch)) break;
    i += ch.length;
  }
  return [s.slice(i), s.slice(0, i)];
}

function parseSchemeOracle(input) {
  if (input.startsWith('git:')) {
    return [input.slice(4), 'git'];
  }
  if (input.length >= 4 && isAsciiAlpha(input[0])) {
    let i = 1;
    while (i < input.length && isSchemeCont(input[i])) i++;
    if (input.slice(i, i + 3) === '://') {
      return [input.slice(i + 3), input.slice(0, i)];
    }
  }
  return [input, null];
}

function parseUserinfoOracle(input) {
  const [after, span] = takeWhile(input, (c) => isRegName(c) || c === ':');
  if (!after.startsWith('@') || span.length === 0) {
    return { ok: true, rest: input, user: null, token: null };
  }
  const rest = after.slice(1);
  const colon = span.indexOf(':');
  if (colon === -1) {
    return { ok: true, rest, user: span, token: null };
  }
  const user = span.slice(0, colon);
  const afterColon = span.slice(colon + 1);
  const [, token] = takeWhile(afterColon, isRegName);
  if (user.length === 0 || token.length === 0) {
    return { ok: false, rest: input, user: null, token: null };
  }
  return { ok: true, rest, user, token };
}

function parseU16Rust(s) {
  if (!/^\+?[0-9]+$/.test(s)) return null;
  const v = Number(s);
  if (!Number.isInteger(v) || v < 0 || v > 65535) return null;
  return v;
}

function parseHierPartOracle(input) {
  const ui = parseUserinfoOracle(input);
  if (!ui.ok) return null;
  let rest = ui.rest;
  let user = ui.user;
  let token = ui.token;
  let host = null;
  let port = null;

  const [afterWin] = takeWhile(rest, (c) => isRegName(c) && c !== '\\');
  if (afterWin.startsWith(':\\')) {
    user = null;
    token = null;
  } else {
    const [afterHost, hostCand] = takeWhile(rest, isRegName);
    if (hostCand.length > 0) {
      const firstCh = [...hostCand][0];
      if (isAlnum(firstCh)) {
        host = hostCand;
        rest = afterHost;
      }
    }
    if (rest.startsWith(':')) {
      const [afterPort, pStr] = takeWhile(rest.slice(1), isRegName);
      const pVal = parseU16Rust(pStr);
      if (pVal !== null) {
        port = pVal;
        rest = afterPort;
      }
    }
  }

  const [, path] = takeWhile(rest, (c) => c === '/' || isPchar(c));
  if (path.length === 0) return null;
  return { user, token, host, port, path };
}

function buildUrlCompat(u) {
  const scheme = u.scheme !== null ? `${u.scheme}://` : '';
  let auth = '';
  if (u.user !== null && u.password !== null) auth = `${u.user}:${u.password}@`;
  else if (u.user !== null) auth = `${u.user}@`;
  else if (u.password !== null) auth = `${u.password}@`;
  const host = u.host !== null ? u.host : '';
  let port = '';
  let path = '';
  if (u.hint === 'Httplike') {
    if (u.port !== null) {
      port = `:${u.port}`;
      path = `/${u.path}`;
    } else {
      path = u.path;
    }
  } else if (u.hint === 'Sshlike') {
    if (u.port !== null) {
      port = `:${u.port}`;
      path = `/${u.path}`;
    } else {
      path = `/${u.path}`;
    }
  } else if (u.hint === 'Filelike' && u.port === null) {
    path = u.path;
  }
  return `${scheme}${auth}${host}${port}${path}`;
}

function parseGitUrlOracle(input) {
  if (input.includes('\0')) return { err: ERR.FoundNullBytes };
  const [afterScheme, rawScheme] = parseSchemeOracle(input);
  const hp = parseHierPartOracle(afterScheme) ?? {
    user: null,
    token: null,
    host: null,
    port: null,
    path: '',
  };

  let scheme = rawScheme;
  const user = hp.user;
  const password = hp.token;
  const host = hp.host;
  const port = hp.port;
  let path = hp.path;
  const print_scheme = rawScheme !== null;

  let hint;
  if (rawScheme !== null) {
    if (rawScheme.includes('ssh')) hint = 'Sshlike';
    else if (rawScheme.toLowerCase() === 'file') hint = 'Filelike';
    else hint = 'Httplike';
  } else if (user === null && password === null && host === null && port === null && path.length > 0) {
    hint = 'Filelike';
  } else if (user !== null && password !== null) {
    hint = 'Httplike';
  } else if (path.startsWith(':')) {
    hint = 'Sshlike';
  } else {
    hint = 'Unknown';
  }

  if (hint === 'Sshlike') {
    scheme = 'ssh';
    path = path.slice(1);
  }
  if (hint === 'Filelike') {
    scheme = 'file';
  }

  const u = { scheme, user, password, host, port, path, print_scheme, hint };
  if (u.path.length === 0) return { err: ERR.InvalidPathEmpty };
  if (u.hint !== 'Sshlike' && u.path.startsWith(':')) return { err: ERR.InvalidPortNumber };
  if (u.hint !== 'Httplike' && u.password !== null) return { err: ERR.InvalidPasswordUnsupported };
  if (
    u.hint === 'Filelike' &&
    (u.user !== null || u.password !== null || u.host !== null || u.port !== null || u.path.length === 0)
  ) {
    return { err: ERR.InvalidFilePattern };
  }

  // Final WHATWG URL check (matching Rust `url::Url::parse(&u.url_compat_display())`)
  const compat = buildUrlCompat(u);
  try {
    // Node's WHATWG URL parser validates scheme, host, IPv4, and forbidden host code points.
    new URL(compat);
  } catch {
    return { err: ERR.UrlParseError };
  }
  return { ok: u };
}

function genericProviderOracle(u) {
  if (u.hint === 'Filelike') return { err: ERR.ProviderUnsupported };
  let p = u.path.startsWith('/') ? u.path.slice(1) : u.path;
  const slash = p.indexOf('/');
  if (slash <= 0) return { err: ERR.NomParseError };
  const owner = p.slice(0, slash);
  const rest = p.slice(slash + 1);
  if (p.endsWith('.git')) {
    const idx = rest.indexOf('.git');
    if (idx === -1) return { err: ERR.NomParseError };
    return { ok: { owner, repo: rest.slice(0, idx) } };
  }
  const end = rest.indexOf('/');
  const repo = end === -1 ? rest : rest.slice(0, end);
  if (repo.length === 0) return { err: ERR.NomParseError };
  return { ok: { owner, repo } };
}

function gitlabProviderOracle(u) {
  let p = u.path.startsWith('/') ? u.path.slice(1) : u.path;
  while (p.endsWith('.git')) p = p.slice(0, -4);
  const parts = p.split('/').filter((s) => s.length > 0);
  if (parts.length < 2) return { err: ERR.ProviderParseFail };
  const owner = parts[0];
  const repo = parts[parts.length - 1];
  const subgroups = parts.length > 2 ? parts.slice(1, parts.length - 1) : [];
  return { ok: { owner, subgroups, repo } };
}

function azureProviderOracle(u) {
  let p = u.path;
  if (u.hint === 'Httplike') {
    if (p.startsWith('/')) p = p.slice(1);
    const s1 = p.indexOf('/');
    if (s1 <= 0) return { err: ERR.NomParseError };
    const org = p.slice(0, s1);
    p = p.slice(s1 + 1);
    const s2 = p.indexOf('/');
    if (s2 <= 0) return { err: ERR.NomParseError };
    const project = p.slice(0, s2);
    p = p.slice(s2 + 1);
    if (p.startsWith('_git/')) p = p.slice(5);
    if (p.length === 0) return { err: ERR.NomParseError };
    return { ok: { org, project, repo: p } };
  }
  if (p.startsWith('/v3/')) {
    p = p.slice(4);
  } else {
    const fs = p.indexOf('/');
    if (fs !== -1) p = p.slice(fs);
  }
  if (p.startsWith('/')) p = p.slice(1);
  const s1 = p.indexOf('/');
  if (s1 <= 0) return { err: ERR.NomParseError };
  const org = p.slice(0, s1);
  p = p.slice(s1 + 1);
  const s2 = p.indexOf('/');
  if (s2 <= 0) return { err: ERR.NomParseError };
  const project = p.slice(0, s2);
  p = p.slice(s2 + 1);
  const dot = p.indexOf('.');
  const repo = dot === -1 ? p : p.slice(0, dot);
  if (repo.length === 0) return { err: ERR.NomParseError };
  return { ok: { org, project, repo } };
}

// ---------------------------------------------------------------------------
// FNV-1a 64-bit Fold (exact mirror of kernel.blood & kernel.rs)
// ---------------------------------------------------------------------------
const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const REJECTED = 0xdeadbeefdeadbeefn;
const MASK64 = 0xffffffffffffffffn;

function mix(h, v) {
  return ((h ^ v) * FNV_PRIME) & MASK64;
}

function foldBytes(h, buf) {
  h = mix(h, BigInt(buf.length));
  for (let i = 0; i < buf.length; i++) {
    h = ((h ^ BigInt(buf[i])) * FNV_PRIME) & MASK64;
  }
  return h;
}

function foldStr(h, s) {
  return foldBytes(h, Buffer.from(s, 'utf8'));
}

function foldOptStr(h, s) {
  if (s !== null) {
    return foldStr(mix(h, 1n), s);
  }
  return mix(h, 0n);
}

// ---------------------------------------------------------------------------
// Corpus Generation (800 deterministic diverse Git URLs)
// ---------------------------------------------------------------------------
const rng = mulberry32(0x29200600);
const pick = (arr) => arr[rng() % arr.length];

const OWNERS = [
  'tjtelan', 'rust-lang', 'blood-libs', 'torvalds', 'kubernetes', 'cloudflare',
  'vercel', 'openai', 'acme-corp', 'platform-eng', 'dev_ops', 'team42',
  'cloud-native', 'infra-core', 'security-ops', 'data-labs', 'mobile-sdk', 'web3-org',
];
const SUBGROUPS = [
  'sbom', 'systems', 'core', 'services', 'internal', 'payments', 'edge',
  'telemetry', 'runtime', 'sdk', 'tooling', 'frontend', 'backend', 'ml-ops',
];
const REPOS = [
  'git-url-parse-rs', 'compiler', 'runtime-v2', 'api-gateway', 'auth-service',
  'billing_worker', 'search-index', 'telemetry-agent', 'infra-tf', 'web-console',
  'cli-tool', 'kv-store', 'media-pipeline', 'scheduler', 'docs-site', 'sdk-core',
];
const PROJECTS = [
  'ProjectAlpha', 'CorePlatform', 'PaymentsV2', 'DataMesh', 'MobileApps',
  'CloudInfra', 'EdgeWorkers', 'SecurityHub', 'DevTools', 'Analytics',
];
const USERS = [
  'git', 'deploy', 'ci-bot', 'x-token-auth', 'x-password-auth', 'build_agent',
  'service-acct', 'release-user', 'org-sync', 'automation',
];
const TOKENS = [
  'ghp_a1b2c3d4e5f6', 'x-oauth-basic', 'glpat-9876543210', 'bb_secret_tok',
  'pat_live_9f8e7d', 'tok_0123456789', 'ci_key_abcd', 'deploy_token_99',
];
const SELF_HOSTS = [
  'git.example.com', 'codeberg.org', 'gitea.internal.dev', 'forge.acme.io',
  'src.corp.net', 'git.eu-west.cloud', 'repos.dev.local', '10.0.42.8',
];
const PORTS = [22, 80, 443, 2222, 3000, 7999, 8080, 8443, 9418, 9999, 22022, 30080];

const records = [];
const push = (ptag, url) => records.push({ ptag, url });

// 1. Curated upstream `git-url-parse 0.6.0` test vectors
const curated = [
  [1, 'ssh://git@host.tld:9999/user/project-name.git'],
  [1, 'host.tld:user/project-name.git'],
  [1, 'https://user@bitbucket.org/user/repo.git'],
  [1, 'git@bitbucket.org:user/repo.git'],
  [1, 'https://x-password-auth:token@bitbucket.org/owner/name.git'],
  [1, 'https://user@github.com/user/repo.git'],
  [1, 'git@github.com:user/repo.git'],
  [1, 'https://password:x-oauth-basic@github.com/owner/name.git'],
  [3, 'git@ssh.dev.azure.com:v3/CompanyName/ProjectName/RepoName'],
  [3, 'git@ssh.dev.azure.com:v3/CompanyName/ProjectName/RepoName.git'],
  [3, 'https://organization@dev.azure.com/organization/project/_git/repo'],
  [3, 'https://CompanyName@dev.azure.com/CompanyName/ProjectName/_git/RepoName'],
  [1, 'ftp://git@host.tld/user/project-name.git'],
  [1, 'ftps://git@host.tld/user/project-name.git'],
  [0, '../project-name.git'],
  [0, '/path/to/project-name.git'],
  [0, '..\\project-name.git'],
  [0, 'c:\\project-name.git'],
  [1, 'git:github.com/owner/name.git'],
  [1, 'git+ssh://git@some-host.com/and-the-path/name'],
  [1, 'ssh+git://git@some-host.com/and-the-path/name'],
  [0, 'git://some-host.com/and-the-path/name'],
  [1, 'http://git.example.com:3000/user/repo.git'],
  [1, 'http://git.example.com:3000/user/repo'],
  [2, 'https://gitlab.com/gitlab-org/gitlab.git'],
  [2, 'git@gitlab.com:gitlab-org/gitlab.git'],
  [2, 'https://gitlab.com/gitlab-org/sbom/systems/gitlab-core.git'],
  [2, 'git@gitlab.com:gitlab-org/sbom/systems/gitlab-core.git'],
  [1, 'file:///home/user/Documents/'],
  [0, '~/path/to/repo.git/'],
  [0, './path/to/repo.git'],
  [1, 'https://github.com:crypto-browserify/browserify-rsa.git'],
  [1, 'https://example.org:7z'],
  [1, 'https://example.org:70000'],
  [1, 'https://:443'],
  [1, 'https://user:pass@'],
  [1, 'foo://exa[mple.org/owner/repo.git'],
  [1, 'ssh://user:secret@github.com/owner/repo.git'],
  [1, 'file://localhost/path/to/repo.git'],
  [1, 'https://github.com/owner/\0repo.git'],
];
for (const [t, u] of curated) push(t, u);

// 2. Synthetic GenericProvider URLs (GitHub, Bitbucket, Codeberg, Gitea, SSH, SCP, short git:, FTP)
for (let i = 0; i < 200; i++) {
  const o = `${pick(OWNERS)}-${i % 19}`;
  const r = `${pick(REPOS)}-${i % 23}`;
  const u = pick(USERS);
  const tok = pick(TOKENS);
  const host = pick(SELF_HOSTS);
  const port = pick(PORTS);
  const suf = (i % 3 === 0) ? '' : '.git';
  const kind = i % 10;
  if (kind === 0) push(1, `https://github.com/${o}/${r}${suf}`);
  else if (kind === 1) push(1, `git@github.com:${o}/${r}${suf}`);
  else if (kind === 2) push(1, `https://${u}:${tok}@github.com/${o}/${r}.git`);
  else if (kind === 3) push(1, `ssh://git@github.com:${port}/${o}/${r}.git`);
  else if (kind === 4) push(1, `https://${u}@bitbucket.org/${o}/${r}${suf}`);
  else if (kind === 5) push(1, `git@bitbucket.org:${o}/${r}.git`);
  else if (kind === 6) push(1, `http://${host}:${port}/${o}/${r}${suf}`);
  else if (kind === 7) push(1, `git+ssh://git@${host}/${o}/${r}${suf}`);
  else if (kind === 8) push(1, `git:${host}/${o}/${r}.git`);
  else push(1, `${host}:${o}/${r}.git`);
}

// 3. Synthetic GitLabProvider URLs (0..=4 nested subgroups)
for (let i = 0; i < 160; i++) {
  const o = `${pick(OWNERS)}-${i % 17}`;
  const r = `${pick(REPOS)}-${i % 29}`;
  const depth = i % 5; // 0, 1, 2, 3, 4 subgroups
  const segs = [o];
  for (let d = 0; d < depth; d++) segs.push(`${pick(SUBGROUPS)}${d}`);
  segs.push(r);
  const path = segs.join('/');
  const suf = (i % 4 === 0) ? '' : '.git';
  const kind = i % 5;
  if (kind === 0) push(2, `https://gitlab.com/${path}${suf}`);
  else if (kind === 1) push(2, `git@gitlab.com:${path}${suf}`);
  else if (kind === 2) push(2, `ssh://git@gitlab.internal.org:${pick(PORTS)}/${path}.git`);
  else if (kind === 3) push(2, `https://${pick(USERS)}:${pick(TOKENS)}@gitlab.com/${path}.git`);
  else push(2, `git+ssh://git@gitlab.com/${path}${suf}`);
}

// 4. Synthetic AzureDevOpsProvider URLs (HTTPS _git and SSH v3)
for (let i = 0; i < 140; i++) {
  const org = `${pick(OWNERS)}Org${i % 13}`;
  const proj = `${pick(PROJECTS)}${i % 11}`;
  const repo = `${pick(REPOS).replace(/\./g, '-')}-${i % 17}`;
  const kind = i % 6;
  if (kind === 0) push(3, `https://${org}@dev.azure.com/${org}/${proj}/_git/${repo}`);
  else if (kind === 1) push(3, `https://dev.azure.com/${org}/${proj}/_git/${repo}`);
  else if (kind === 2) push(3, `https://${pick(USERS)}:${pick(TOKENS)}@dev.azure.com/${org}/${proj}/_git/${repo}`);
  else if (kind === 3) push(3, `git@ssh.dev.azure.com:v3/${org}/${proj}/${repo}`);
  else if (kind === 4) push(3, `git@ssh.dev.azure.com:v3/${org}/${proj}/${repo}.git`);
  else push(3, `ssh://git@ssh.dev.azure.com:22/v3/${org}/${proj}/${repo}.git`);
}

// 5. Local file paths + `git://` (tag=0)
for (let i = 0; i < 80; i++) {
  const r = `${pick(REPOS)}-${i % 31}`;
  const dir = pick(SUBGROUPS);
  const kind = i % 7;
  if (kind === 0) push(0, `file:///srv/git/${dir}/${r}.git`);
  else if (kind === 1) push(0, `../${dir}/${r}.git`);
  else if (kind === 2) push(0, `./${dir}/${r}.git`);
  else if (kind === 3) push(0, `/var/lib/git/${dir}/${r}.git`);
  else if (kind === 4) push(0, `~/${dir}/${r}.git`);
  else if (kind === 5) push(0, `c:\\repos\\${dir}\\${r}.git`);
  else push(0, `git://mirror.example.org/${dir}/${r}.git`);
}

// 6. Valid URLs with failing provider extraction (exercising ProviderUnsupported / NomParseError / ProviderParseFail)
for (let i = 0; i < 50; i++) {
  const r = `${pick(REPOS)}-${i % 13}`;
  const kind = i % 4;
  if (kind === 0) push(1, `file:///home/dev/${r}.git`); // ProviderUnsupported
  else if (kind === 1) push(1, `https://github.com/${r}`); // NomParseError (1 segment)
  else if (kind === 2) push(2, `https://gitlab.com/${r}.git`); // ProviderParseFail (<2 segments)
  else push(3, `https://dev.azure.com/${pick(OWNERS)}/${r}`); // NomParseError (<3 segments)
}

// 7. Invalid URLs covering all error variants (up to TOTAL_COUNT = 800)
let invIdx = 0;
while (records.length < TOTAL_COUNT) {
  const host = pick(SELF_HOSTS);
  const o = pick(OWNERS);
  const r = pick(REPOS);
  const kind = invIdx % 10;
  if (kind === 0) push(1, `https://${host}:99999/${o}/${r}.git`); // InvalidPortNumber
  else if (kind === 1) push(1, `http://${host}:badport/${o}/${r}.git`); // InvalidPortNumber
  else if (kind === 2) push(1, `https://${host}:7z`); // InvalidPortNumber
  else if (kind === 3) push(1, `https://${host}`); // InvalidPathEmpty
  else if (kind === 4) push(1, `https://:pass@${host}/${o}/${r}.git`); // InvalidPathEmpty
  else if (kind === 5) push(1, `ssh://user:secret@${host}/${o}/${r}.git`); // InvalidPasswordUnsupported
  else if (kind === 6) push(0, `file://localhost/${o}/${r}.git`); // InvalidFilePattern
  else if (kind === 7) push(1, `https://${host}/${o}/${r}\0.git`); // FoundNullBytes
  else if (kind === 8) push(1, `${host}/${o}/${r}.git`); // UrlParseError (Unknown hint)
  else push(1, `https://127.0.0.999/${o}/${r}.git`); // UrlParseError (bad IPv4)
  invIdx++;
}

// Deterministic Fisher-Yates shuffle
for (let i = records.length - 1; i > 0; i--) {
  const j = rng() % (i + 1);
  const tmp = records[i];
  records[i] = records[j];
  records[j] = tmp;
}

// Evaluate independent JS oracle to compute expected counts & 64-bit FNV-1a checksum
let h = FNV_OFFSET;
let okCount = 0;
let errCount = 0;
let provOk = 0;
const errHist = {};

for (const rec of records) {
  const parsed = parseGitUrlOracle(rec.url);
  if (parsed.ok) {
    const u = parsed.ok;
    okCount++;
    h = mix(h, 1n);
    h = foldOptStr(h, u.scheme);
    h = foldOptStr(h, u.user);
    h = foldOptStr(h, u.password);
    h = foldOptStr(h, u.host);
    if (u.port !== null) {
      h = mix(h, 1n);
      h = mix(h, BigInt(u.port));
    } else {
      h = mix(h, 0n);
    }
    h = foldStr(h, u.path);
    h = mix(h, u.print_scheme ? 1n : 0n);
    h = mix(h, u.path.endsWith('.git') ? 1n : 0n);

    if (rec.ptag === 1) {
      const gp = genericProviderOracle(u);
      if (gp.ok) {
        provOk++;
        h = mix(h, 11n);
        h = foldStr(h, gp.ok.owner);
        h = foldStr(h, gp.ok.repo);
      } else {
        h = mix(h, 10n);
        h = mix(h, gp.err);
      }
    } else if (rec.ptag === 2) {
      const gl = gitlabProviderOracle(u);
      if (gl.ok) {
        provOk++;
        h = mix(h, 21n);
        h = foldStr(h, gl.ok.owner);
        h = mix(h, BigInt(gl.ok.subgroups.length));
        for (const sg of gl.ok.subgroups) {
          h = foldStr(h, sg);
        }
        h = foldStr(h, gl.ok.repo);
      } else {
        h = mix(h, 20n);
        h = mix(h, gl.err);
      }
    } else if (rec.ptag === 3) {
      const az = azureProviderOracle(u);
      if (az.ok) {
        provOk++;
        h = mix(h, 31n);
        h = foldStr(h, az.ok.org);
        h = foldStr(h, az.ok.project);
        h = foldStr(h, az.ok.repo);
      } else {
        h = mix(h, 30n);
        h = mix(h, az.err);
      }
    } else {
      h = mix(h, 40n);
    }
  } else {
    errCount++;
    const code = parsed.err;
    errHist[code.toString()] = (errHist[code.toString()] || 0) + 1;
    h = mix(h, 0n);
    h = mix(h, code);
  }
}

h = mix(h, BigInt(okCount));
h = mix(h, BigInt(errCount));
h = mix(h, BigInt(provOk));
if (h === REJECTED) h = h ^ 1n;

// Serialize binary bundle ("GUP1")
const chunks = [];
const hdr = Buffer.alloc(16);
hdr.write('GUP1', 0, 4, 'ascii');
hdr.writeUInt32LE(records.length, 4);
hdr.writeUInt32LE(okCount, 8);
hdr.writeUInt32LE(provOk, 12);
chunks.push(hdr);

for (const rec of records) {
  const bytes = Buffer.from(rec.url, 'utf8');
  const recHdr = Buffer.alloc(3);
  recHdr.writeUInt8(rec.ptag, 0);
  recHdr.writeUInt16LE(bytes.length, 1);
  chunks.push(recHdr, bytes);
}

const out = Buffer.concat(chunks);
writeFileSync(OUT_PATH, out);

const sha256 = createHash('sha256').update(out).digest('hex');
console.log(
  JSON.stringify(
    {
      path: OUT_PATH,
      size_bytes: out.length,
      sha256,
      count: records.length,
      ok_count: okCount,
      err_count: errCount,
      prov_ok: provOk,
      err_hist: errHist,
      oracle_checksum_hex: '0x' + h.toString(16).padStart(16, '0'),
      oracle_checksum_dec: h.toString(10),
    },
    null,
    2,
  ),
);

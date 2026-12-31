#!/usr/bin/env node
// Deterministic generator + independent JS reference oracle for the
// 232-git-conventional benchmark fixture (`fixture.bin`).
// Zero external dependencies; produces identical SHA-256 on every run.
//
// Binary stream format: repeated `[len: u32 LE][utf8_bytes: len]` records.

import { writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(HERE, "fixture.bin");

// Mulberry32 deterministic PRNG
function makeRng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pick(rng, arr) {
  return arr[Math.floor(rng() * arr.length)];
}

function randInt(rng, lo, hi) {
  return lo + Math.floor(rng() * (hi - lo + 1));
}

function weightedPick(rng, items) {
  let total = 0;
  for (const [, w] of items) total += w;
  let r = rng() * total;
  for (const [val, w] of items) {
    r -= w;
    if (r <= 0) return val;
  }
  return items[items.length - 1][0];
}

// ---------------------------------------------------------------------------
// Corpus Vocabularies (generic open-source systems / compiler / web history)
// ---------------------------------------------------------------------------

const TYPE_WEIGHTS = [
  ["feat", 22],
  ["fix", 24],
  ["perf", 10],
  ["refactor", 12],
  ["docs", 10],
  ["ci", 6],
  ["chore", 6],
  ["build", 5],
  ["test", 5],
  ["style", 2],
  ["revert", 2],
  ["FEAT", 1],
  ["Fix", 1],
];

const SCOPES = [
  "parser", "lexer", "ast", "ir", "codegen", "runtime", "vm", "wasm",
  "http", "http/2", "net/tls", "dns", "quic", "grpc", "router", "codec",
  "storage", "storage/wal", "btree", "index", "cache", "pool", "queue",
  "cli", "config", "logging", "metrics", "tracing", "auth", "crypto",
  "semver", "diff", "git", "pkg", "lockfile", "workspace", "ci-runner",
  "api v2", "x86_64", "arm64", "i18n/pt-BR", "docs/guide", "sql/planner",
];

const VERBS = [
  "add", "implement", "support", "fix", "avoid", "prevent", "optimize",
  "reduce", "simplify", "refactor", "extract", "validate", "enforce",
  "stabilize", "harden", "streamline", "eliminate", "cache", "handle",
  "preserve", "normalize", "document", "update", "tighten", "deprecate",
];

const OBJECTS = [
  "zero-copy frame header decoding",
  "incremental checksum aggregation",
  "CRLF line ending normalization",
  "bounded retry backoff schedule",
  "connection pool idle eviction",
  "streaming multipart boundary scan",
  "strict UTF-8 validation on trailer values",
  "lock-free ring buffer wraparound",
  "deterministic topological sort ordering",
  "TLS 1.3 session ticket rotation",
  "SIMD whitespace skipping fast path",
  "structured diagnostics with byte spans",
  "multi-paragraph changelog rendering",
  "query planner predicate pushdown",
  "batch record framing error recovery",
  "canonical serialization round-trip invariants",
  "memory arena reset between requests",
  "graceful shutdown drain timeout",
  "snapshot compaction watermark tracking",
  "parallel dependency graph resolution",
  "case-insensitive header token lookup",
  "folded multi-line trailer continuation",
  "range coalescing in bitmap index",
  "fallback path for freestanding wasm32",
];

const BODY_PARAGRAPHS = [
  (n) =>
    `Previously the hot path allocated an intermediate buffer on every record\n` +
    `even when the input contained pure ASCII bytes. Profiling trace #${n}\n` +
    `showed roughly 38% of wall time spent inside allocator bookkeeping.`,
  (n) =>
    `This change keeps all borrowed slices pointing into the caller buffer\n` +
    `and validates delimiters in a single forward pass. Existing callers\n` +
    `require no API changes unless they opt into the strict mode flag #${n}.`,
  (n) =>
    `Benchmarked across 10k synthetic payloads on both x86-64 and wasm32.\n` +
    `NOTE: inline markers without a preceding blank line stay part of the body.\n` +
    `Peak resident set dropped by ${(n % 41) + 12}% with zero regressions.`,
  (n) =>
    `    // Example usage after patch #${n}\n` +
    `    let view = parse_commit_view(raw)?\n` +
    `    assert view.footer_count() <= 8`,
  (n) =>
    `Also cleans up edge cases observed during fuzz campaign #${n}:\n` +
    `- trailing blank lines after header-only commits\n` +
    `- mixed CRLF and LF sequences across paragraphs\n` +
    `- multi-byte UTF-8 characters (café, naïve, 日本語, 🚀)`,
  (n) =>
    `The rollback path remains deterministic if an upstream stream truncates\n` +
    `mid-frame. IMPORTANT: do not strip leading indentation inside code blocks\n` +
    `since downstream renderers preserve Markdown preformatted spans (#${n}).`,
];

const REVIEWERS = [
  "Ada Lovelace <ada@example.org>",
  "Grace Hopper <grace@example.org>",
  "Barbara Liskov <barbara@example.org>",
  "Donald Knuth <don@example.org>",
  "Ken Thompson <ken@example.org>",
  "Leslie Lamport <leslie@example.org>",
  "Margaret Hamilton <margaret@example.org>",
  "Radia Perlman <radia@example.org>",
  "Linus Torvalds <linus@example.org>",
  "José Silva <jose@example.org>",
];

const BREAKING_REASONS = [
  (n) =>
    `The v${(n % 4) + 1} wire header drops the legacy 16-bit flags field in favor\n` +
    `  of a packed 32-bit descriptor. Regenerate persisted snapshots or pass\n` +
    `  \`--compat-v1\` during rolling upgrades.`,
  (n) =>
    `Removed deprecated \`parse_legacy_${n % 9}\` entry point; migrate callers\n` +
    `  to \`parse_commit_view\` which returns a zero-copy borrowed view.`,
  (n) =>
    `Minimum supported protocol revision raised to 2.${n % 7}. Older clients\n` +
    `  receive an explicit version mismatch error during handshake.`,
  (n) =>
    `Changed default timeout units from seconds to milliseconds across all\n` +
    `  configuration structs and environment overrides.`,
];

function buildMessages() {
  const rng = makeRng(0x2320c0de);
  const messages = [];

  // 1. Explicit curated edge-case block (valid + invalid) mirroring upstream git-conventional 1.1.0
  const curatedValid = [
    "docs(example)!: add tested usage example\n\nThis example is tested using automated checks. Having this\nexample helps people understand how to use the parser.\n\nBREAKING CHANGE: Going from nothing to something, meaning anyone doing\nnothing before suddenly has something to do. That sounds like a change\nin your break.\n\nCo-Authored-By: Lisa Simpson <lisa@example.org>\nCloses #12\n",
    "type(my scope): hello world",
    "type(my scope): hello world\n\n\n",
    "type: hello world\n",
    "type: hello world\n\n",
    "type: hello world (#1)",
    "chore: add .hello.txt (#1)\n\n",
    "refactor: use fewer lines (#3)\n\n",
    "feat!: this is a breaking change",
    "feat: message\n\nBREAKING CHANGE: breaking change",
    "fix: message\n\nBREAKING-CHANGE: it's broken",
    "fix(example): fix keepachangelog config example\n\nFixes: #123, #124, #125",
    "feat: thing\r\n\r\nbody\r\n\r\ncloses #1234\r\n\r\n\r\nBREAKING CHANGE: something broke\r\n\r\n",
    "feat: thing\n\n\n\n\nbody\n\n\n\n\ncloses #1234\n\n\n\n\n\nBREAKING CHANGE: something broke\n\n\n\n",
    "fix: something something\n\nFirst line of the body\nIMPORTANT: Please see something else for details.\nAnother line here.\n",
    "chore: improve changelog readability\n\nChange date notation from YYYY-MM-DD to YYYY.MM.DD to make it a tiny bit\neasier to parse while reading.\n\nBREAKING CHANGE: Just kidding!\n",
    "feat: code\n\n    code block",
    "feat: dance\n\n💃🏽",
    "feat: compact-colon:no-space",
    "feat(bar):     extra spaces before description",
    "feat(i18n/日本語):\u00A0suporte a acentuação e emoji 🚀\n\nCorpo com café.\u00A0\n\nAcked-by:\u00A0José <jose@example.org>\u3000\n",
    "feat: non-breaking lowercase trailer\n\nbreaking-change: lowercase stays non-breaking in commit.breaking()",
    "feat(api)!: drop v1 endpoints\n\nBREAKING CHANGE: first breaking footer wins\nBREAKING-CHANGE: second breaking footer",
    "fix(parser): whitespace-only blank separator line\n\nBody paragraph before spaces.\n   \t  \nSigned-off-by: Ada Lovelace <ada@example.org>\n",
  ];
  const curatedInvalid = [
    "",
    " ",
    "Hello World",
    "fix Improved error messages\n",
    "chore: Automate fastlane when a file in the fastlane directory is\nchanged (hopefully)",
    "foo(: bar",
    "foo): bar",
    "foo(): bar",
    "foo(bar)",
    "foo(bar):",
    "foo(bar): ",
    "foo(bar) : baz",
    "foo (bar): baz",
    "feat: ok\n\nReviewed-by: ",
    "feat: ok\n\nCloses #",
    "feat: bare cr at end\r",
  ];
  for (const m of curatedValid) messages.push(m);
  for (const m of curatedInvalid) messages.push(m);

  // 2. Main realistic corpus (~1,320 commits -> 1,360 total, ~325 KiB)
  const MAIN_COUNT = 1320;
  for (let i = 0; i < MAIN_COUNT; i++) {
    // ~9.5% invalid / non-conventional commits (~10% overall with curatedInvalid)
    if (rng() < 0.095) {
      const invKind = randInt(rng, 0, 9);
      const pr = 100 + i;
      if (invKind === 0) {
        messages.push(`Merge pull request #${pr} from release/v2.${i % 15}\n\nSync release branch changes.`);
      } else if (invKind === 1) {
        messages.push(`Merge branch 'main' into feature/stream-${i % 30}`);
      } else if (invKind === 2) {
        messages.push(`Revert "Update snapshot schema for build #${pr}"\n\nThis reverts commit 9a8b7c6d5e4f.`);
      } else if (invKind === 3) {
        messages.push(`Update README.md and contributing notes`);
      } else if (invKind === 4) {
        messages.push(`fix broken benchmark harness without colon`);
      } else if (invKind === 5) {
        messages.push(`feat(): empty scope should fail validation`);
      } else if (invKind === 6) {
        messages.push(`chore(deps: unclosed scope delimiter`);
      } else if (invKind === 7) {
        messages.push(`refactor(core): multiline summary without blank line\ncontinued immediately on next line`);
      } else if (invKind === 8) {
        messages.push(`feat(net):   `);
      } else {
        messages.push(`fix(io): missing footer value\n\nReviewed-by: `);
      }
      continue;
    }

    // Valid Conventional Commit
    const eol = rng() < 0.22 ? "\r\n" : "\n";
    const ty = weightedPick(rng, TYPE_WEIGHTS);
    const hasScope = rng() < 0.70;
    const scope = hasScope ? `(${pick(rng, SCOPES)})` : "";
    const hasBang = rng() < 0.12;
    const bang = hasBang ? "!" : "";
    const prSuffix = rng() < 0.35 ? ` (#${1000 + i})` : "";
    const desc = `${pick(rng, VERBS)} ${pick(rng, OBJECTS)}${prSuffix}`;

    let msg = `${ty}${scope}${bang}: ${desc}`;

    const hasBody = rng() < 0.45;
    if (hasBody) {
      const nParas = weightedPick(rng, [
        [1, 45],
        [2, 38],
        [3, 17],
      ]);
      msg += eol + eol;
      for (let p = 0; p < nParas; p++) {
        if (p > 0) msg += eol + eol;
        const rawPara = pick(rng, BODY_PARAGRAPHS)(i + p * 7);
        msg += eol === "\r\n" ? rawPara.replace(/\n/g, "\r\n") : rawPara;
      }
    }

    const hasFooters = rng() < 0.40;
    if (hasFooters) {
      const nFooters = randInt(rng, 1, 4);
      msg += eol + eol;
      const footerLines = [];
      let addedBreakingFooter = false;
      for (let f = 0; f < nFooters; f++) {
        const fkind = randInt(rng, 0, 7);
        if (fkind === 0) {
          footerLines.push(`Reviewed-by: ${pick(rng, REVIEWERS)}`);
        } else if (fkind === 1) {
          footerLines.push(`Signed-off-by: ${pick(rng, REVIEWERS)}`);
        } else if (fkind === 2) {
          footerLines.push(`Co-authored-by: ${pick(rng, REVIEWERS)}`);
        } else if (fkind === 3) {
          footerLines.push(`Refs #${2000 + ((i * 3 + f) % 7500)}`);
        } else if (fkind === 4) {
          footerLines.push(`Closes #${500 + ((i * 5 + f) % 4000)}`);
        } else if (fkind === 5) {
          footerLines.push(`Fixes: #${100 + (i % 900)}, #${101 + (i % 900)}`);
        } else if (fkind === 6 && !addedBreakingFooter) {
          addedBreakingFooter = true;
          const rawBreak = pick(rng, BREAKING_REASONS)(i);
          const breakBody = eol === "\r\n" ? rawBreak.replace(/\n/g, "\r\n") : rawBreak;
          const tok = rng() < 0.72 ? "BREAKING CHANGE" : "BREAKING-CHANGE";
          footerLines.push(`${tok}: ${breakBody}`);
        } else {
          footerLines.push(`Acked-by: ${pick(rng, REVIEWERS)}`);
        }
      }
      const sepBetween = rng() < 0.18 ? eol + eol : eol;
      msg += footerLines.join(sepBetween);
    }

    // Trailing newline variation
    const trail = rng();
    if (trail < 0.55) {
      msg += eol;
    } else if (trail < 0.70) {
      msg += eol + eol;
    }
    messages.push(msg);
  }

  return messages;
}

// ---------------------------------------------------------------------------
// Independent JS Oracle Implementing `git-conventional 1.1.0` Verbatim
// ---------------------------------------------------------------------------

// Exact Rust `char::is_whitespace` (Unicode White_Space property)
const UNICODE_WS_RE = /[\t\n\v\f\r \u0085\u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000]/u;

function isRustWhitespace(ch) {
  return UNICODE_WS_RE.test(ch);
}

function isLineEndingChar(ch) {
  return ch === "\n" || ch === "\r";
}

function isParensChar(ch) {
  return ch === "(" || ch === ")";
}

function trimEndRust(s) {
  const chars = Array.from(s);
  let end = chars.length;
  while (end > 0 && isRustWhitespace(chars[end - 1])) {
    end -= 1;
  }
  return chars.slice(0, end).join("");
}

function isBlankRust(s) {
  for (const ch of s) {
    if (!isRustWhitespace(ch)) return false;
  }
  return true;
}

function takeType(s) {
  let idx = 0;
  for (const ch of s) {
    if (isLineEndingChar(ch) || isParensChar(ch) || ch === ":" || ch === "!" || isRustWhitespace(ch)) {
      break;
    }
    idx += ch.length;
  }
  if (idx === 0) return null;
  return [s.slice(0, idx), s.slice(idx)];
}

function takeScope(s) {
  let idx = 0;
  for (const ch of s) {
    if (isLineEndingChar(ch) || isParensChar(ch)) break;
    idx += ch.length;
  }
  if (idx === 0) return null;
  return [s.slice(0, idx), s.slice(idx)];
}

function takeWhitespace(s) {
  let idx = 0;
  for (const ch of s) {
    if (!isRustWhitespace(ch)) break;
    idx += ch.length;
  }
  return [s.slice(0, idx), s.slice(idx)];
}

function takeLineEnding(s) {
  if (s.startsWith("\r\n")) return ["\r\n", s.slice(2)];
  if (s.startsWith("\n")) return ["\n", s.slice(1)];
  return null;
}

function takeToken(s) {
  if (s.startsWith("BREAKING CHANGE")) {
    return ["BREAKING CHANGE", s.slice(15)];
  }
  return takeType(s);
}

function takeSeparator(s) {
  if (s.startsWith(":")) return [":", s.slice(1)];
  if (s.startsWith(" #")) return [" #", s.slice(2)];
  return null;
}

function peekTokenSep(line) {
  const trimmed = trimEndRust(line);
  const t = takeToken(trimmed);
  if (!t) return false;
  const sep = takeSeparator(t[1]);
  return sep !== null;
}

function* linesWithTerminator(s) {
  let rest = s;
  while (rest.length > 0) {
    const nl = rest.indexOf("\n");
    if (nl === -1) {
      yield rest;
      return;
    }
    yield rest.slice(0, nl + 1);
    rest = rest.slice(nl + 1);
  }
}

function parseGitConventional110Oracle(input) {
  let rest = input;

  // summary
  const t = takeType(rest);
  if (!t) return null;
  const type = t[0];
  rest = t[1];

  let scope = null;
  if (rest.startsWith("(")) {
    const afterOpen = rest.slice(1);
    const sc = takeScope(afterOpen);
    if (!sc) return null; // cut_err(scope)
    if (sc[1].startsWith(")")) {
      scope = sc[0];
      rest = sc[1].slice(1);
    }
    // else opt backtracks, rest still starts with '(' -> fails ':' below
  }

  let bang = false;
  if (rest.startsWith("!")) {
    bang = true;
    rest = rest.slice(1);
  }

  if (!rest.startsWith(":")) return null;
  rest = rest.slice(1);

  rest = takeWhitespace(rest)[1];

  // text: take_till(1.., is_line_ending)
  let dIdx = 0;
  for (const ch of rest) {
    if (isLineEndingChar(ch)) break;
    dIdx += ch.length;
  }
  if (dIdx === 0) return null;
  const description = rest.slice(0, dIdx);
  rest = rest.slice(dIdx);

  // terminated(summary, alt((line_ending, eof)))
  if (rest.length > 0) {
    const le = takeLineEnding(rest);
    if (!le) return null;
    rest = le[1];
  }

  // Blank line or EOF
  if (rest.length > 0) {
    const le = takeLineEnding(rest);
    if (!le) return null;
    rest = le[1];
  }

  // Extra blank lines
  while (rest.length > 0) {
    const le = takeLineEnding(rest);
    if (!le) break;
    rest = le[1];
  }

  // Body
  let body = null;
  if (rest.length > 0) {
    let offset = 0;
    let priorIsEmpty = true;
    for (const line of linesWithTerminator(rest)) {
      if (priorIsEmpty && peekTokenSep(line)) {
        break;
      }
      priorIsEmpty = isBlankRust(line);
      offset += line.length;
    }
    if (offset > 0) {
      body = trimEndRust(rest.slice(0, offset));
      rest = rest.slice(offset);
    }
  }

  // Footers
  const footers = [];
  while (rest.length > 0) {
    const ft = takeToken(rest);
    if (!ft) break;
    const sep = takeSeparator(ft[1]);
    if (!sep) break;
    let afterWs = takeWhitespace(sep[1])[1];
    if (afterWs.length === 0) return null; // ErrMode::Cut("value")

    let offset = 0;
    let idx = 0;
    for (const line of linesWithTerminator(afterWs)) {
      if (idx > 0 && peekTokenSep(line)) {
        break;
      }
      offset += line.length;
      idx += 1;
    }
    const val = trimEndRust(afterWs.slice(0, offset));
    rest = afterWs.slice(offset);
    footers.push({ token: ft[0], separator: sep[0], value: val });
  }

  // Trailing line endings
  while (rest.length > 0) {
    const le = takeLineEnding(rest);
    if (!le) break;
    rest = le[1];
  }

  // Must reach EOF
  if (rest.length > 0) return null;

  // breaking_description & breaking (exact match for commit.rs lines 43-47)
  let breakingDescription = null;
  for (const f of footers) {
    if (f.token === "BREAKING CHANGE" || f.token === "BREAKING-CHANGE") {
      breakingDescription = f.value;
      break;
    }
  }
  if (breakingDescription === null && bang) {
    breakingDescription = description;
  }
  const breaking = breakingDescription !== null;

  return { type, scope, breaking, description, body, footers, breakingDescription };
}

// ---------------------------------------------------------------------------
// FNV-1a 64-bit Checksum (must match Blood and Rust kernels bit-for-bit)
// ---------------------------------------------------------------------------

const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const REJECTED = 0xdeadbeefdeadbeefn;
const MASK64 = 0xffffffffffffffffn;

function mix(h, v) {
  return ((h ^ BigInt(v)) * FNV_PRIME) & MASK64;
}

function foldBytes(h, buf) {
  for (let i = 0; i < buf.length; i++) {
    h = ((h ^ BigInt(buf[i])) * FNV_PRIME) & MASK64;
  }
  return h;
}

function foldSlice(h, buf) {
  h = mix(h, buf.length);
  return foldBytes(h, buf);
}

function foldOptStr(h, s) {
  if (s === null) {
    return mix(h, 0);
  }
  h = mix(h, 1);
  return foldSlice(h, Buffer.from(s, "utf8"));
}

function runOracle(fixtureBuf) {
  if (fixtureBuf.length === 0) return { checksum: REJECTED };
  let pos = 0;
  let h = FNV_OFFSET;
  let validCount = 0;
  let invalidCount = 0;
  let breakingCount = 0;
  let footerCount = 0;
  let scopeCount = 0;
  let bodyCount = 0;
  let hasFooterCommits = 0;
  let crlfCommits = 0;

  while (pos < fixtureBuf.length) {
    if (fixtureBuf.length - pos < 4) return { checksum: REJECTED };
    const len = fixtureBuf.readUInt32LE(pos);
    pos += 4;
    if (fixtureBuf.length - pos < len) return { checksum: REJECTED };
    const slice = fixtureBuf.subarray(pos, pos + len);
    pos += len;

    const str = slice.toString("utf8");
    const parsed = parseGitConventional110Oracle(str);
    if (parsed !== null) {
      validCount += 1;
      if (parsed.scope !== null) scopeCount += 1;
      if (parsed.body !== null) bodyCount += 1;
      if (parsed.footers.length > 0) hasFooterCommits += 1;
      if (str.includes("\r\n")) crlfCommits += 1;

      h = mix(h, 1);
      h = foldSlice(h, Buffer.from(parsed.type, "utf8"));
      h = foldOptStr(h, parsed.scope);
      h = mix(h, parsed.breaking ? 1 : 0);
      if (parsed.breaking) breakingCount += 1;
      h = foldSlice(h, Buffer.from(parsed.description, "utf8"));
      h = foldOptStr(h, parsed.body);
      h = mix(h, parsed.footers.length);
      for (const f of parsed.footers) {
        footerCount += 1;
        h = foldSlice(h, Buffer.from(f.token, "utf8"));
        const sepTag = f.separator === ":" ? 1 : f.separator === " #" ? 2 : 3;
        h = mix(h, sepTag);
        h = foldSlice(h, Buffer.from(f.value, "utf8"));
      }
      h = foldOptStr(h, parsed.breakingDescription);
    } else {
      invalidCount += 1;
      h = mix(h, 0);
      h = mix(h, slice.length);
    }
  }

  h = mix(h, validCount);
  h = mix(h, invalidCount);
  h = mix(h, breakingCount);
  h = mix(h, footerCount);
  if (h === REJECTED) h ^= 1n;

  return {
    checksum: h,
    validCount,
    invalidCount,
    breakingCount,
    footerCount,
    scopeCount,
    bodyCount,
    hasFooterCommits,
    crlfCommits,
  };
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

const messages = buildMessages();
const parts = [];
for (const m of messages) {
  const utf8 = Buffer.from(m, "utf8");
  const hdr = Buffer.alloc(4);
  hdr.writeUInt32LE(utf8.length, 0);
  parts.push(hdr, utf8);
}
const fixture = Buffer.concat(parts);
writeFileSync(OUT_PATH, fixture);

const sha256 = createHash("sha256").update(fixture).digest("hex");
const stats = runOracle(fixture);

console.log(JSON.stringify({
  path: OUT_PATH,
  bytes: fixture.length,
  kib: Number((fixture.length / 1024).toFixed(2)),
  sha256,
  total_messages: messages.length,
  valid_count: stats.validCount,
  invalid_count: stats.invalidCount,
  breaking_count: stats.breakingCount,
  footer_count: stats.footerCount,
  scope_pct: Number(((stats.scopeCount * 100) / stats.validCount).toFixed(1)),
  body_pct: Number(((stats.bodyCount * 100) / stats.validCount).toFixed(1)),
  footer_commits_pct: Number(((stats.hasFooterCommits * 100) / stats.validCount).toFixed(1)),
  crlf_pct: Number(((stats.crlfCommits * 100) / stats.validCount).toFixed(1)),
  fnv1a_hex: "0x" + stats.checksum.toString(16).padStart(16, "0"),
  fnv1a_dec: stats.checksum.toString(10),
}, null, 2));

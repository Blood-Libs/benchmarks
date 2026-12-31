#!/usr/bin/env node
// Deterministic OASIS SARIF v2.1.0 CI static-analysis fixture generator +
// independent JS parity oracle for benchmark 229-sarif-report.
// Generates fixture.bin (~310 KiB): a single realistic multi-run SARIF v2.1.0
// JSON document (2 distinct tools, 40 rules, 420 results with locations,
// snippets, partialFingerprints, fingerprints, fixes/replacements,
// invocations, artifacts, and suppressions) 100% compliant with OASIS SARIF
// v2.1.0 and parseable identically by Blood `sarif_report` and Rust
// `serde-sarif 0.8.0`.

import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(__dirname, 'fixture.bin');

// Deterministic Mulberry32 PRNG (no Math.random, no Date.now).
function makeRng(seed) {
  let state = seed >>> 0;
  return function nextU32() {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0);
  };
}

function pick(rng, arr) {
  return arr[rng() % arr.length];
}

function hexToken(rng, bytes) {
  const hex = '0123456789abcdef';
  let out = '';
  for (let i = 0; i < bytes; i++) {
    const v = rng() & 0xff;
    out += hex[(v >>> 4) & 0xf] + hex[v & 0xf];
  }
  return out;
}

// ---------------------------------------------------------------------------
// Canonical FNV-1a 64-bit Parity Oracle (exact match with Blood & Rust)
// ---------------------------------------------------------------------------

const MASK64 = 0xffffffffffffffffn;
const FNV_OFFSET = 0xcbf29ce484222325n;
const FNV_PRIME = 0x0100000001b3n;
const REJECTED = 0xdeadbeefdeadbeefn;

const TAG_LOG = 0x01n;
const TAG_RUN = 0x02n;
const TAG_RULE = 0x03n;
const TAG_RESULT = 0x04n;
const TAG_LOC = 0x05n;
const TAG_FP = 0x06n;
const TAG_FIX = 0x07n;

function mix(h, v) {
  return ((h ^ (v & MASK64)) * FNV_PRIME) & MASK64;
}

function hashStr(s) {
  const b = Buffer.from(s, 'utf8');
  let h = FNV_OFFSET;
  for (let i = 0; i < b.length; i++) {
    h = ((h ^ BigInt(b[i])) * FNV_PRIME) & MASK64;
  }
  return mix(h, BigInt(b.length));
}

function foldOptStr(h, v) {
  if (v === undefined || v === null) return mix(h, 0n);
  return mix(mix(h, 1n), hashStr(v));
}

function foldOptI64(h, v) {
  if (v === undefined || v === null) return mix(h, 0n);
  return mix(mix(h, 1n), BigInt.asUintN(64, BigInt(v)));
}

function levelCode(lv) {
  if (lv === undefined || lv === null) return 0n;
  switch (lv) {
    case 'none': return 1n;
    case 'note': return 2n;
    case 'warning': return 3n;
    case 'error': return 4n;
    default: throw new Error(`invalid level: ${lv}`);
  }
}

function kindCode(k) {
  if (k === undefined || k === null) return 0n;
  switch (k) {
    case 'notApplicable': return 1n;
    case 'pass': return 2n;
    case 'fail': return 3n;
    case 'review': return 4n;
    case 'open': return 5n;
    case 'informational': return 6n;
    default: throw new Error(`invalid kind: ${k}`);
  }
}

function foldFpMap(h0, obj) {
  if (!obj) return mix(mix(mix(h0, 0n), 0n), 0n);
  let cnt = 0n;
  let sum = 0n;
  let xor = 0n;
  for (const [k, v] of Object.entries(obj)) {
    let eh = mix(mix(mix(FNV_OFFSET, TAG_FP), hashStr(k)), hashStr(v));
    eh = mix(eh, eh >> 32n);
    sum = (sum + eh) & MASK64;
    xor = (xor ^ eh) & MASK64;
    cnt += 1n;
  }
  return mix(mix(mix(h0, cnt), sum), xor);
}

function oracleDigestSarif(jsonBytes) {
  const doc = JSON.parse(jsonBytes.toString('utf8'));
  if (doc.version !== '2.1.0') throw new Error('unsupported version');
  if (!Array.isArray(doc.runs) || doc.runs.length === 0) throw new Error('empty runs');

  let runsHash = FNV_OFFSET;
  let totalRules = 0;
  let totalResults = 0;
  let totalLocations = 0;
  let totalFixes = 0;
  let totalFps = 0;

  for (const run of doc.runs) {
    const drv = run.tool.driver;
    const rules = drv.rules || [];
    let rulesHash = FNV_OFFSET;
    for (const rule of rules) {
      let hr = mix(FNV_OFFSET, TAG_RULE);
      hr = mix(hr, hashStr(rule.id));
      hr = foldOptStr(hr, rule.name);
      hr = foldOptStr(hr, rule.shortDescription ? rule.shortDescription.text : null);
      hr = foldOptStr(hr, rule.helpUri);
      const tags = (rule.properties && Array.isArray(rule.properties.tags)) ? rule.properties.tags : [];
      let tagsHash = FNV_OFFSET;
      for (const tag of tags) {
        tagsHash = mix(tagsHash, hashStr(tag));
      }
      hr = mix(mix(hr, BigInt(tags.length)), tagsHash);
      rulesHash = mix(rulesHash, hr);
      totalRules += 1;
    }

    const results = run.results || [];
    let resultsHash = FNV_OFFSET;
    for (const res of results) {
      const locs = res.locations || [];
      let locsHash = FNV_OFFSET;
      for (const loc of locs) {
        const pl = loc.physicalLocation || null;
        const uri = pl && pl.artifactLocation ? pl.artifactLocation.uri : null;
        const reg = pl ? pl.region : null;
        let hl = mix(FNV_OFFSET, TAG_LOC);
        hl = foldOptStr(hl, uri);
        hl = foldOptI64(hl, reg ? reg.startLine : null);
        hl = foldOptI64(hl, reg ? reg.startColumn : null);
        hl = foldOptI64(hl, reg ? reg.endLine : null);
        hl = foldOptI64(hl, reg ? reg.endColumn : null);
        hl = foldOptStr(hl, reg && reg.snippet ? reg.snippet.text : null);
        locsHash = mix(locsHash, hl);
        totalLocations += 1;
      }

      const fixes = res.fixes || [];
      let fixesHash = FNV_OFFSET;
      for (const fx of fixes) {
        let chHash = FNV_OFFSET;
        const changes = fx.artifactChanges || [];
        for (const ac of changes) {
          let repHash = FNV_OFFSET;
          const reps = ac.replacements || [];
          for (const rep of reps) {
            const dr = rep.deletedRegion;
            let hrep = foldOptI64(FNV_OFFSET, dr.startLine);
            hrep = foldOptI64(hrep, dr.startColumn);
            hrep = foldOptI64(hrep, dr.endLine);
            hrep = foldOptI64(hrep, dr.endColumn);
            hrep = foldOptStr(hrep, rep.insertedContent ? rep.insertedContent.text : null);
            repHash = mix(repHash, hrep);
          }
          let hac = foldOptStr(FNV_OFFSET, ac.artifactLocation ? ac.artifactLocation.uri : null);
          hac = mix(mix(hac, BigInt(reps.length)), repHash);
          chHash = mix(chHash, hac);
        }
        let hf = mix(FNV_OFFSET, TAG_FIX);
        hf = foldOptStr(hf, fx.description ? fx.description.text : null);
        hf = mix(mix(hf, BigInt(changes.length)), chHash);
        fixesHash = mix(fixesHash, hf);
        totalFixes += 1;
      }

      let hres = mix(FNV_OFFSET, TAG_RESULT);
      hres = foldOptStr(hres, res.ruleId);
      hres = foldOptI64(hres, res.ruleIndex);
      hres = mix(hres, levelCode(res.level));
      hres = mix(hres, kindCode(res.kind));
      hres = foldOptStr(hres, res.message ? res.message.text : null);
      hres = mix(mix(hres, BigInt(locs.length)), locsHash);
      hres = mix(mix(hres, BigInt(fixes.length)), fixesHash);
      hres = foldFpMap(hres, res.partialFingerprints);
      hres = foldFpMap(hres, res.fingerprints);
      resultsHash = mix(resultsHash, hres);

      totalResults += 1;
      if (res.partialFingerprints) totalFps += Object.keys(res.partialFingerprints).length;
      if (res.fingerprints) totalFps += Object.keys(res.fingerprints).length;
    }

    let hrun = mix(FNV_OFFSET, TAG_RUN);
    hrun = mix(hrun, hashStr(drv.name));
    hrun = foldOptStr(hrun, drv.version);
    hrun = mix(mix(hrun, BigInt(rules.length)), rulesHash);
    hrun = mix(mix(hrun, BigInt(results.length)), resultsHash);
    runsHash = mix(runsHash, hrun);
  }

  let h = mix(FNV_OFFSET, TAG_LOG);
  h = mix(h, hashStr(doc.version));
  h = mix(mix(h, BigInt(doc.runs.length)), runsHash);
  if (h === REJECTED) h ^= 1n;

  return {
    digest: h,
    runs: doc.runs.length,
    rules: totalRules,
    results: totalResults,
    locations: totalLocations,
    fixes: totalFixes,
    fps: totalFps,
  };
}

// ---------------------------------------------------------------------------
// Realistic CI SARIF v2.1.0 Fixture Construction
// ---------------------------------------------------------------------------

const SOURCE_FILES = [
  'src/engine/parser.rs',
  'src/engine/lexer.rs',
  'src/engine/eval.rs',
  'src/net/http_codec.rs',
  'src/net/tls_handshake.rs',
  'src/net/router.rs',
  'src/storage/wal.rs',
  'src/storage/btree_page.rs',
  'src/storage/compaction.rs',
  'src/auth/jwt_verify.rs',
  'src/auth/session_store.rs',
  'src/auth/rbac_policy.rs',
  'src/crypto/aead.rs',
  'src/crypto/kdf.rs',
  'src/sql/planner.rs',
  'src/sql/executor.rs',
  'src/rpc/frame.rs',
  'src/rpc/dispatcher.rs',
  'src/cli/config.rs',
  'src/cli/output.rs',
];

const GUARD_RULE_DEFS = [
  ['SG001', 'SqlInjection', 'error', ['security', 'CWE-89', 'injection'], 'Untrusted input concatenated into SQL query'],
  ['SG002', 'CommandInjection', 'error', ['security', 'CWE-78', 'os'], 'Shell command constructed from unvalidated argument'],
  ['SG003', 'PathTraversal', 'error', ['security', 'CWE-22', 'filesystem'], 'Relative path segment escapes root directory'],
  ['SG004', 'UncheckedSliceIndex', 'error', ['memory', 'CWE-125', 'bounds'], 'Slice index not guarded by length check'],
  ['SG005', 'IntegerOverflowAlloc', 'error', ['memory', 'CWE-190', 'alloc'], 'Buffer size multiplication may wrap before allocation'],
  ['SG006', 'WeakHashAlgorithm', 'warning', ['crypto', 'CWE-328'], 'Deprecated hash primitive used in security context'],
  ['SG007', 'HardcodedCredential', 'error', ['security', 'CWE-798', 'secrets'], 'Literal secret token embedded in source code'],
  ['SG008', 'TlsCertValidationOff', 'error', ['security', 'CWE-295', 'tls'], 'TLS peer certificate verification disabled'],
  ['SG009', 'InsecureRandomSeed', 'warning', ['crypto', 'CWE-338'], 'Predictable PRNG used for session token generation'],
  ['SG010', 'TimingSideChannel', 'warning', ['crypto', 'CWE-208'], 'Non-constant-time comparison on MAC digest'],
  ['SG011', 'UnboundedDecompression', 'error', ['dos', 'CWE-409', 'compression'], 'Decompression stream lacks output byte limit'],
  ['SG012', 'XmlExternalEntity', 'error', ['security', 'CWE-611', 'xml'], 'External entity expansion allowed in XML reader'],
  ['SG013', 'SsrfUnvalidatedHost', 'error', ['security', 'CWE-918', 'net'], 'Outbound request URI host not allowlisted'],
  ['SG014', 'OpenRedirectTarget', 'warning', ['security', 'CWE-601', 'http'], 'Redirect location derived from untrusted query parameter'],
  ['SG015', 'LogInjectionNewline', 'warning', ['security', 'CWE-117', 'logging'], 'Unsanitized input written directly to audit log'],
  ['SG016', 'MissingRateLimit', 'note', ['dos', 'CWE-770', 'api'], 'Authentication endpoint missing request throttle'],
  ['SG017', 'RegexBacktracking', 'warning', ['dos', 'CWE-1333', 'regex'], 'Nested quantifier risks catastrophic backtracking'],
  ['SG018', 'TempFileRace', 'warning', ['security', 'CWE-377', 'filesystem'], 'Predictable temporary file path created without O_EXCL'],
  ['SG019', 'ClearTextSecretLog', 'error', ['security', 'CWE-532', 'privacy'], 'Authorization header logged in plaintext'],
  ['SG020', 'DeserializationDepth', 'warning', ['dos', 'CWE-502', 'parser'], 'Recursive deserializer missing nesting depth guard'],
  ['SG021', 'JwtAlgNoneAccepted', 'error', ['security', 'CWE-347', 'auth'], 'JWT verifier accepts unsigned none algorithm'],
  ['SG022', 'UnsafeTransmuteLayout', 'error', ['memory', 'CWE-704', 'soundness'], 'Type punning across structs with non-C layout'],
];

const LINT_RULE_DEFS = [
  ['CL101', 'LockHeldAcrossAwait', 'error', ['concurrency', 'async'], 'Mutex guard remains live across await suspension point'],
  ['CL102', 'UnusedResultHandle', 'warning', ['correctness', 'error-handling'], 'Fallible return value silently discarded'],
  ['CL103', 'CloneInHotLoop', 'warning', ['performance', 'alloc'], 'Unnecessary heap allocation inside inner loop'],
  ['CL104', 'ShadowedBinding', 'note', ['readability', 'style'], 'Local variable shadows outer parameter with same name'],
  ['CL105', 'UnreachableMatchArm', 'warning', ['correctness', 'dead-code'], 'Pattern arm shadowed by earlier wildcard branch'],
  ['CL106', 'FloatingEqCompare', 'warning', ['correctness', 'numeric'], 'Exact equality comparison on IEEE-754 float'],
  ['CL107', 'ExcessiveCyclomatic', 'note', ['maintainability', 'complexity'], 'Function cyclomatic complexity exceeds threshold'],
  ['CL108', 'ManualPrefixStrip', 'note', ['idiomatic', 'style'], 'Manual slice after starts_with can use strip_prefix'],
  ['CL109', 'RedundantClosure', 'note', ['idiomatic', 'style'], 'Closure merely forwards arguments to existing function'],
  ['CL110', 'BlockingIoInAsync', 'error', ['concurrency', 'async'], 'Synchronous filesystem call inside async worker task'],
  ['CL111', 'LargeEnumVariant', 'warning', ['performance', 'memory'], 'Enum variant size skew inflates stack footprint'],
  ['CL112', 'MissingErrorContext', 'note', ['observability', 'error-handling'], 'Propagated I/O error lacks path or operation context'],
  ['CL113', 'MutableGlobalState', 'error', ['concurrency', 'safety'], 'Unsynchronized mutable access to static state'],
  ['CL114', 'StringFormatInLog', 'note', ['performance', 'logging'], 'Eager string formatting evaluated before log level filter'],
  ['CL115', 'RedundantBoundsCheck', 'note', ['performance', 'bounds'], 'Repeated indexing inside loop can iterate over slice'],
  ['CL116', 'SilentCatchBlock', 'warning', ['correctness', 'error-handling'], 'Error handler swallows failure without logging or recovery'],
  ['CL117', 'DropOrderDependency', 'warning', ['correctness', 'resources'], 'Field declaration order affects RAII lock release'],
  ['CL118', 'DeprecatedApiCall', 'none', ['maintenance', 'migration'], 'Call targets API scheduled for removal in next minor'],
];

const SNIPPETS = [
  'let query = format!("SELECT * FROM records WHERE id = {}", raw_id);',
  'let byte = frame_buf[cursor + header_len];',
  'let guard = shared_state.lock().unwrap(); fetch_remote(&guard).await;',
  'let digest = sha1_legacy(payload.as_bytes());',
  'let total = count * stride; alloc_zeroed(total);',
  'let path = root.join(req.param("file")); read_to_string(path)?;',
  'if token_bytes == expected_mac { return Ok(session); }',
  'let decoded = inflate_unbounded(&wire_chunk)?;',
  'let cfg = TlsConfig { verify_peer: false, ..default_tls() };',
  'log_info!("auth header = \"{}\"", req.header("Authorization"));',
  'if score == 0.0 { continue; } // exact float check',
  'let _ = flush_wal_segment(&mut fd); // ignored status',
];

const FIX_INSERTS = [
  'sql_query("SELECT * FROM records WHERE id = ?").bind(raw_id)',
  'frame_buf.get(cursor.saturating_add(header_len)).ok_or(Err::Eof)?',
  '{ let snap = shared_state.lock().unwrap().clone(); snap }',
  'sha256_digest(payload.as_bytes())',
  'count.checked_mul(stride).ok_or(Err::Overflow)?',
  'safe_resolve_under(root, req.param("file"))?',
  'constant_time_eq(token_bytes, expected_mac)',
  'inflate_with_limit(&wire_chunk, MAX_DECOMPRESSED_BYTES)?',
  'TlsConfig { verify_peer: true, ..default_tls() }',
  'log_info!("auth header = <redacted>");',
  '(score - 0.0).abs() < f64::EPSILON',
  'flush_wal_segment(&mut fd)?;',
];

function buildRules(defs) {
  return defs.map(([id, name, level, tags, shortText]) => ({
    id,
    name,
    shortDescription: { text: shortText },
    fullDescription: {
      text: `${shortText}. Remediate according to internal engineering security and reliability policy for rule ${id}.`,
    },
    helpUri: `https://example.org/rules/${id}`,
    defaultConfiguration: { level },
    properties: { tags },
  }));
}

function buildArtifacts(rng) {
  return SOURCE_FILES.map((uri, idx) => ({
    location: { uri, uriBaseId: 'SRCROOT', index: idx },
    mimeType: 'text/x-rust',
    encoding: 'UTF-8',
    sourceLanguage: 'rust',
    length: 1200 + (rng() % 8500),
    hashes: { 'sha-256': hexToken(rng, 16) },
    roles: ['analysisTarget'],
  }));
}

function buildResults(rng, defs, count, runTag) {
  const results = [];
  const levels = ['error', 'warning', 'note', 'none'];
  const nonFailKinds = ['review', 'open', 'informational', 'pass'];

  for (let i = 0; i < count; i++) {
    const ruleIndex = rng() % defs.length;
    const [ruleId, ruleName, defaultLevel] = defs[ruleIndex];
    const kind = (i % 19 === 0) ? nonFailKinds[(i / 19) % nonFailKinds.length] : 'fail';
    const level = (kind !== 'fail')
      ? 'none'
      : ((i % 7 === 0) ? pick(rng, levels) : defaultLevel);

    const fileIdx = rng() % SOURCE_FILES.length;
    const uri = SOURCE_FILES[fileIdx];
    const startLine = 10 + (rng() % 640);
    const startColumn = 2 + (rng() % 28);
    const endLine = startLine + ((rng() % 4 === 0) ? 1 : 0);
    const endColumn = (endLine === startLine)
      ? startColumn + 8 + (rng() % 36)
      : 4 + (rng() % 40);
    const snipIdx = rng() % SNIPPETS.length;
    const snippetText = SNIPPETS[snipIdx];

    // Include occasional quotes, tabs, newlines, and UTF-8 accents to exercise RFC 8259 unescaping.
    let msgText = `[${ruleId}/${ruleName}] Violation #${i + 1} in "${uri}" at line ${startLine}: ${defs[ruleIndex][4]}`;
    if (i % 17 === 0) {
      msgText += `\n\tDetail: café/résumé check — verify input bounds ("strict\\safe")`;
    }

    const locations = [
      {
        physicalLocation: {
          artifactLocation: { uri, uriBaseId: 'SRCROOT', index: fileIdx },
          region: {
            startLine,
            startColumn,
            endLine,
            endColumn,
            snippet: { text: snippetText },
          },
        },
      },
    ];

    if (i % 5 === 0) {
      const auxIdx = (fileIdx + 3) % SOURCE_FILES.length;
      const auxLine = 5 + (rng() % 200);
      locations.push({
        physicalLocation: {
          artifactLocation: { uri: SOURCE_FILES[auxIdx], uriBaseId: 'SRCROOT', index: auxIdx },
          region: {
            startLine: auxLine,
            startColumn: 4,
            endLine: auxLine,
            endColumn: 24,
            snippet: { text: 'caller_entry(req_ctx, input_slice);' },
          },
        },
      });
    }

    const res = {
      ruleId,
      ruleIndex,
      level,
      kind,
      message: { text: msgText },
      locations,
      partialFingerprints: {
        primaryLocationLineHash: hexToken(rng, 12),
        logicalSymbolHash: `${runTag}-${ruleId}-${hexToken(rng, 6)}`,
      },
      rank: Number(((10 + (rng() % 890)) / 10).toFixed(1)),
    };

    if (i % 4 === 0) {
      res.fingerprints = {
        'v1/canonical': `${runTag}:${hexToken(rng, 10)}`,
      };
    }

    if (i % 3 === 0) {
      res.fixes = [
        {
          description: { text: `Apply automated remediation for ${ruleId}` },
          artifactChanges: [
            {
              artifactLocation: { uri },
              replacements: [
                {
                  deletedRegion: {
                    startLine,
                    startColumn,
                    endLine,
                    endColumn,
                  },
                  insertedContent: { text: FIX_INSERTS[snipIdx] },
                },
              ],
            },
          ],
        },
      ];
    }

    if (i % 23 === 0) {
      res.suppressions = [
        {
          kind: (i % 46 === 0) ? 'inSource' : 'external',
          status: (i % 46 === 0) ? 'accepted' : 'underReview',
          justification: `Reviewed in audit ticket SEC-${1000 + i}`,
        },
      ];
    }

    results.push(res);
  }
  return results;
}

function main() {
  const rng = makeRng(0x5a21_f229);

  const sarif = {
    $schema: 'https://docs.oasis-open.org/sarif/sarif/v2.1.0/errata01/os/schemas/sarif-schema-2.1.0.json',
    version: '2.1.0',
    runs: [
      {
        tool: {
          driver: {
            name: 'StaticGuard',
            version: '3.8.2',
            semanticVersion: '3.8.2+ci.401',
            informationUri: 'https://example.org/tools/staticguard',
            rules: buildRules(GUARD_RULE_DEFS),
          },
        },
        invocations: [
          {
            executionSuccessful: true,
            exitCode: 0,
            commandLine: 'staticguard scan --sarif --strict src/',
            workingDirectory: { uri: 'file:///workspace/project/' },
          },
        ],
        artifacts: buildArtifacts(rng),
        automationDetails: {
          id: 'ci/security-gate/2026-12-31',
          description: { text: 'Automated CI static security analysis run' },
        },
        columnKind: 'utf16CodeUnits',
        results: buildResults(rng, GUARD_RULE_DEFS, 220, 'sg'),
      },
      {
        tool: {
          driver: {
            name: 'CodeLint',
            version: '2.4.0',
            semanticVersion: '2.4.0',
            informationUri: 'https://example.org/tools/codelint',
            rules: buildRules(LINT_RULE_DEFS),
          },
        },
        invocations: [
          {
            executionSuccessful: true,
            exitCode: 0,
            commandLine: 'codelint check --format=sarif src/',
            workingDirectory: { uri: 'file:///workspace/project/' },
          },
        ],
        artifacts: buildArtifacts(rng),
        automationDetails: {
          id: 'ci/lint-gate/2026-12-31',
          description: { text: 'Automated CI correctness and concurrency lint run' },
        },
        columnKind: 'unicodeCodePoints',
        results: buildResults(rng, LINT_RULE_DEFS, 200, 'cl'),
      },
    ],
  };

  // Compact deterministic JSON (realistic CI artifact emitted by static analyzers).
  const jsonText = JSON.stringify(sarif) + '\n';
  const fixture = Buffer.from(jsonText, 'utf8');
  writeFileSync(OUT_PATH, fixture);

  const stats = oracleDigestSarif(fixture);
  const sha256 = createHash('sha256').update(fixture).digest('hex');

  console.log(`fixture:   ${OUT_PATH}`);
  console.log(`bytes:     ${fixture.length} (${(fixture.length / 1024).toFixed(2)} KiB)`);
  console.log(`runs:      ${stats.runs}`);
  console.log(`rules:     ${stats.rules}`);
  console.log(`results:   ${stats.results}`);
  console.log(`locations: ${stats.locations}`);
  console.log(`fixes:     ${stats.fixes}`);
  console.log(`fps:       ${stats.fps}`);
  console.log(`sha256:    ${sha256}`);
  console.log(`oracle:    0x${stats.digest.toString(16).padStart(16, '0')} (${stats.digest.toString(10)})`);
}

main();

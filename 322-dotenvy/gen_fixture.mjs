#!/usr/bin/env node
// Deterministic fixture generator for `_bench/322-dotenvy/fixture.bin`.
// Zero `Math.random()`, zero timestamps — Mulberry32 PRNG with fixed seed.
//
// Binary layout:
//   Header (16 bytes):
//     magic[4]              = "ENV1" (0x45 0x4E 0x56 0x31)
//     doc_count: u32 LE     = 120
//     expected_ok: u32 LE   = exact Ok((key, value)) count across all docs
//     expected_err: u32 LE  = exact Err(...) count across all docs
//   Records (doc_count records):
//     flags: u8             = 0 (valid doc) | 1 (mixed valid + malformed doc)
//     dlen: u32 LE          = byte length of payload
//     payload[dlen]         = raw `.env` bytes (UTF-8, or intentional invalid UTF-8 on kind 1)

import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(__dirname, "fixture.bin");

// Deterministic Mulberry32 PRNG
function makeRng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const rng = makeRng(0x3220d07e);
const pick = (arr) => arr[Math.floor(rng() * arr.length)];
const randInt = (lo, hi) => lo + Math.floor(rng() * (hi - lo + 1));

const SERVICES = [
  "billing-api", "checkout-worker", "search-indexer", "auth-gateway",
  "media-transcoder", "notify-mailer", "ledger-sync", "metrics-ingest",
];
const REGIONS = ["us-east-1", "eu-central-1", "sa-east-1", "ap-northeast-1"];
const ENVIRONMENTS = ["production", "staging", "canary", "sandbox"];
const LOG_LEVELS = ["info", "warn", "debug", "error"];
const DISPLAY_NAMES = [
  "Café & Co. — São Paulo",
  "東京ゲートウェイ #1",
  "Müller GmbH (Zürich)",
  "Nerd Ofertas Core",
  "Plataforma Afiliados v2",
];

// All substitution variable names use the `DOTENVY_BENCH_` / `DOTENVYBENCH`
// prefix so they NEVER collide with any OS host environment variable on Linux,
// macOS, Windows, or wasm32-unknown-unknown.

function buildMicroserviceDoc(i) {
  const svc = SERVICES[i % SERVICES.length];
  const reg = REGIONS[i % REGIONS.length];
  const env = ENVIRONMENTS[i % ENVIRONMENTS.length];
  const lvl = LOG_LEVELS[i % LOG_LEVELS.length];
  const port = 8000 + ((i * 37) % 1000);
  const pool = randInt(8, 128);
  const disp = DISPLAY_NAMES[i % DISPLAY_NAMES.length];
  const lines = [
    `# Production microservice configuration #${i}`,
    `  # Indented comment with 'single' and "double" quotes`,
    ``,
    `DOTENVY_BENCH_SERVICE=${svc} # active service slug`,
    `DOTENVY_BENCH_REGION=${reg}`,
    `export DOTENVY_BENCH_ENV=${env}`,
    `export   DOTENVY_BENCH_PORT=${port} # listen port`,
    `DOTENVY_BENCH_HOST=svc-${i}.${reg}.internal`,
    `DOTENVY_BENCH_DB_USER=app_user_${i}`,
    `DOTENVY_BENCH_DB_PASS='s3cr3t$pass\\raw#${i}'`,
    `DOTENVY_BENCH_DB_NAME=db_${svc.replace(/-/g, "_")}_${env}`,
    `DOTENVY_BENCH_DSN="postgres://\${DOTENVY_BENCH_DB_USER}:\${DOTENVY_BENCH_DB_PASS}@\${DOTENVY_BENCH_HOST}:5432/\${DOTENVY_BENCH_DB_NAME}?sslmode=require"`,
    `DOTENVY_BENCH_REDIS_URL=redis://cache-${i % 7}.${reg}.internal:6379/${i % 16}`,
    `DOTENVY_BENCH_POOL_MAX  =  ${pool}`,
    `DOTENVY_BENCH_LOG_LEVEL=${lvl}  # two spaces before comment`,
    `DOTENVY_BENCH_COLOR=#ff5500_not_comment # inline comment after hash`,
    `DOTENVY_BENCH_EMPTY=`,
    `DOTENVY_BENCH_EMPTY_SPACES=     `,
    `DOTENVY_BENCH_EMPTY_HASH=   # intentionally blank`,
    `DOTENVY_BENCH_DISPLAY="${disp}"`,
    `DOTENVY_BENCH_ESCAPED=path\\ with\\ spaces\\ and\\ \\$literal`,
    `DOTENVY_BENCH_BANNER="Welcome to \\"${svc}\\"\\nRegion: ${reg}\\nEnv: \${DOTENVY_BENCH_ENV}"`,
    `DOTENVY_BENCH_TAG.V1=release-${i}.0.1`,
    `DOTENVY_BENCH_TAG.V2="\${DOTENVY_BENCH_TAG.V1}-build${randInt(100, 999)}"`,
    `DOTENVY_BENCH_SHARED_URL="https://\${DOTENVY_BENCH_HOST}:\${DOTENVY_BENCH_PORT}/v2/health"`,
    `DOTENVY_BENCH_WEBHOOK="\${DOTENVY_BENCH_SHARED_URL}?token=tok_${i}_abc#frag" # trailing comment`,
    `export="literal-export-key-${i}"`,
    `DOTENVY_BENCH_OVERRIDE=first_val_${i}`,
    `DOTENVY_BENCH_OVERRIDE=second_val_${i}`,
    `DOTENVY_BENCH_AFTER_OVERRIDE="\${DOTENVY_BENCH_OVERRIDE}-confirmed"`,
    `DOTENVY_BENCH_LITERAL_DOLLAR="price=\\$99.00 and \\$\${DOTENVY_BENCH_SERVICE}"`,
    `DOTENVY_BENCH_SINGLE_LITERAL='raw \${DOTENVY_BENCH_SERVICE} and $DOTENVYBENCH1'`,
    `DOTENVY_BENCH_MIXED_QUOTES='part1 '\\''part2'" part3\\npart4"`,
    ``,
  ];
  // 30 valid entries per microservice doc
  return { flags: 0, buf: Buffer.from(lines.join("\n"), "utf8"), ok: 30, err: 0 };
}

function buildMultilineCrlfDoc(i) {
  const reg = REGIONS[i % REGIONS.length];
  const schema = `tenant_${i % 12}`;
  const certBody = [
    `-----BEGIN CERTIFICATE-----`,
    `MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA${String(i).padStart(4, "0")}x9z2kLmN`,
    `# embedded comment line inside PEM block`,
    `Q2VydGlmaWNhdGVCb2R5TGluZVR3b0ZvckRvdGVudnlCZW5jaG1hcms=${i}`,
    `-----END CERTIFICATE-----`,
  ].join("\r\n");

  const sqlQuery = [
    `SELECT id, email, status`,
    `FROM \${DOTENVY_BENCH_SCHEMA}.accounts`,
    `WHERE region = '\${DOTENVY_BENCH_REG}'`,
    `  AND active = true`,
    `ORDER BY created_at DESC;`,
  ].join("\n");

  const jsonCfg = [
    `{`,
    `  \\"service\\": \\"worker-${i}\\",`,
    `  \\"retries\\": ${randInt(2, 8)},`,
    `  \\"endpoint\\": \\"https://api-${i}.\${DOTENVY_BENCH_REG}.local/v1\\"`,
    `}`,
  ].join("\n");

  const lines = [
    `# Docker Compose / Kubernetes multiline & CRLF config #${i}`,
    `DOTENVY_BENCH_REG=${reg}`,
    `DOTENVY_BENCH_SCHEMA=${schema}`,
    `export DOTENVY_BENCH_CERT="${certBody}" # PEM comment with 'quote`,
    `DOTENVY_BENCH_SQL="${sqlQuery}"`,
    `DOTENVY_BENCH_JSON="${jsonCfg}"`,
    `DOTENVY_BENCH_PRIVATE_NOTES='Line one of strong quote`,
    `# Line two with # hash and $UNEXPANDED`,
    `Line three with \\n literal backslash-n'`,
    `DOTENVY_BENCH_ADJACENT='hello '\\''world'"`,
    `good ' \\'morning #${i}"`,
    `DOTENVY_BENCH_LONG_UNQUOTED=${"abcdefghij0123456789".repeat(4)}_${i}`,
    `DOTENVY_BENCH_LONG_QUOTED="${"ABCDEFGHIJ9876543210".repeat(4)}\\nTAIL_${i}"`,
    `DOTENVY_BENCH_TRAIL_HASH=value_with_#_inside # real comment`,
    `DOTENVY_BENCH_FINAL="done-\${DOTENVY_BENCH_SCHEMA}-\${DOTENVY_BENCH_REG}"`,
    ``,
  ];
  // 11 valid entries per multiline doc
  return { flags: 0, buf: Buffer.from(lines.join("\r\n"), "utf8"), ok: 11, err: 0 };
}

function buildSubstitutionHeavyDoc(i) {
  const lines = [`# Substitution-heavy config #${i}`];
  const baseCount = 24;
  for (let k = 0; k < baseCount; k++) {
    lines.push(`DOTENVYBENCH${k}=seg_${i}_${k}`);
  }
  // Chained bare `$VAR`, braced `${VAR}`, adjacent `$A$B`, separator boundary `$A_tail`, undefined
  lines.push(`DOTENVY_BENCH_CHAIN_1=$DOTENVYBENCH0/$DOTENVYBENCH1/$DOTENVYBENCH2`);
  lines.push(`DOTENVY_BENCH_CHAIN_2=$DOTENVYBENCH3$DOTENVYBENCH4$DOTENVYBENCH5`);
  lines.push(`DOTENVY_BENCH_CHAIN_3="$DOTENVYBENCH6_suffix-\${DOTENVYBENCH7}-\${DOTENVY_BENCH_CHAIN_1}"`);
  lines.push(`DOTENVY_BENCH_CHAIN_4="\${DOTENVY_BENCH_CHAIN_2}::\${DOTENVY_BENCH_CHAIN_3}::\${DOTENVYBENCH23}"`);
  lines.push(`DOTENVY_BENCH_UNDEF=">\${DOTENVY_BENCH_NO_SUCH_VAR_1}<>$DOTENVYBENCHMISSING<"`);
  lines.push(`DOTENVY_BENCH_ESCAPED_SUB=">\\$DOTENVYBENCH0<>\\$\${DOTENVYBENCH1}<"`);
  lines.push(`DOTENVY_BENCH_SELF_CHAIN=\${DOTENVY_BENCH_LATE}+head`);
  lines.push(`DOTENVY_BENCH_LATE=\${DOTENVY_BENCH_SELF_CHAIN}+tail`);
  lines.push(`DOTENVY_BENCH_DOUBLE_DOLLAR=$$DOTENVYBENCH8`);
  lines.push(`DOTENVY_BENCH_BARE_DOLLAR=$+literal_${i}`);
  // Update an existing variable after promotion (> 8 entries) and re-read it
  lines.push(`DOTENVYBENCH12=updated_${i}_12`);
  lines.push(`DOTENVY_BENCH_UPDATED="\${DOTENVYBENCH12}-\${DOTENVYBENCH15}-\${DOTENVYBENCH20}"`);
  lines.push(``);
  // 24 + 12 = 36 valid entries
  return { flags: 0, buf: Buffer.from(lines.join("\n"), "utf8"), ok: 36, err: 0 };
}

function buildMalformedEdgeDoc(i) {
  const variant = i % 4;
  if (variant === 0) {
    // Recoverable line-parse errors interspersed with valid entries (exact line & pos parity)
    const text = [
      `DOTENVY_BENCH_OK_BEFORE=val_${i}`,
      `.BAD_DOT_KEY=1`,
      `  1BAD_DIGIT=2`,
      `BAD-HYPHEN=3`,
      `=NO_KEY`,
      `  invalid_no_eq   `,
      `DOTENVY_BENCH_MID="ok_\${DOTENVY_BENCH_OK_BEFORE}"`,
      `DOTENVY_BENCH_BAD_ESC=café\\f`,
      `DOTENVY_BENCH_BAD_CR="a\\rb"`,
      `DOTENVY_BENCH_BAD_TAB="a\\tb"`,
      `DOTENVY_BENCH_BAD_NUM=h\\8u`,
      `DOTENVY_BENCH_BAD_SPACE=hello world`,
      `DOTENVY_BENCH_UNFINISHED=>\${DOTENVY_BENCH_KEY{<`,
      `DOTENVY_BENCH_OK_AFTER="recovered_\${DOTENVY_BENCH_MID}"`,
      ``,
    ].join("\n");
    // 3 ok, 11 err
    return { flags: 1, buf: Buffer.from(text, "utf8"), ok: 3, err: 11 };
  } else if (variant === 1) {
    // Unclosed double quote at EOF swallows subsequent lines (exact `QuotedLines` EOF error)
    const text = [
      `DOTENVY_BENCH_A=first_${i}`,
      `DOTENVY_BENCH_B="\${DOTENVY_BENCH_A}_ok"`,
      `DOTENVY_BENCH_UNCLOSED="never closes`,
      `DOTENVY_BENCH_SWALLOWED=123`,
      ``,
    ].join("\n");
    // 2 ok, 1 err
    return { flags: 1, buf: Buffer.from(text, "utf8"), ok: 2, err: 1 };
  } else if (variant === 2) {
    // Raw UTF-8 BOM in `from_read_iter` (`strip_bom: false` fails on line 1, succeeds on line 2+)
    // plus unclosed bare `$VAR` before `"` quirk!
    const text = [
      `DOTENVY_BENCH_BOM_LINE=boom`,
      `DOTENVY_BENCH_BASE=ok_${i}`,
      `DOTENVY_BENCH_QUIRK="$DOTENVYBENCHBASE"`,
      `DOTENVY_BENCH_AFTER="\${DOTENVY_BENCH_BASE}_after"`,
      ``,
    ].join("\n");
    const bom = Buffer.from([0xef, 0xbb, 0xbf]);
    const buf = Buffer.concat([bom, Buffer.from(text, "utf8")]);
    // Line 1 (BOM) -> Err, Line 2 -> Ok, Line 3 (bare $ before ") -> Err, Line 4 -> Ok => 2 ok, 2 err
    return { flags: 1, buf, ok: 2, err: 2 };
  } else {
    // Invalid UTF-8 line in the middle -> Err(Io/InvalidUtf8), iterator recovers cleanly on next line!
    const parts = [
      Buffer.from(`DOTENVY_BENCH_PRE=before_${i}\n`, "utf8"),
      Buffer.from(`DOTENVY_BENCH_BAD_UTF8=`, "utf8"),
      Buffer.from([0xff, 0xfe, 0x80, 0x0a]),
      Buffer.from(`DOTENVY_BENCH_POST="after_\${DOTENVY_BENCH_PRE}"\n`, "utf8"),
      Buffer.from(`DOTENVY_BENCH_WS_EOF=trailing_space `, "utf8"), // single space at EOF -> Err(LineParse)
    ];
    // Line 1 -> Ok, Line 2 -> Err(InvalidUtf8), Line 3 -> Ok, Line 4 (WS at EOF) -> Err(LineParse) => 2 ok, 2 err
    return { flags: 1, buf: Buffer.concat(parts), ok: 2, err: 2 };
  }
}

const docs = [];
for (let i = 0; i < 40; i++) docs.push(buildMicroserviceDoc(i));
for (let i = 0; i < 35; i++) docs.push(buildMultilineCrlfDoc(i));
for (let i = 0; i < 25; i++) docs.push(buildSubstitutionHeavyDoc(i));
for (let i = 0; i < 20; i++) docs.push(buildMalformedEdgeDoc(i));

let totalOk = 0;
let totalErr = 0;
let totalPayloadBytes = 0;
for (const d of docs) {
  totalOk += d.ok;
  totalErr += d.err;
  totalPayloadBytes += d.buf.length;
}

const out = Buffer.alloc(16 + docs.length * 5 + totalPayloadBytes);
out.write("ENV1", 0, "ascii");
out.writeUInt32LE(docs.length, 4);
out.writeUInt32LE(totalOk, 8);
out.writeUInt32LE(totalErr, 12);

let off = 16;
for (const d of docs) {
  out.writeUInt8(d.flags, off);
  out.writeUInt32LE(d.buf.length, off + 1);
  off += 5;
  d.buf.copy(out, off);
  off += d.buf.length;
}

if (off !== out.length) {
  throw new Error(`size mismatch: ${off} != ${out.length}`);
}

writeFileSync(OUT_PATH, out);
console.log(
  `wrote ${OUT_PATH}: ${out.length} bytes, docs=${docs.length}, ok_entries=${totalOk}, err_entries=${totalErr}`,
);

#!/usr/bin/env node
// Deterministic fixture generator + independent wire oracle for 189-shell-words.
// Produces _bench/189-shell-words/fixture.bin (~225 KiB) containing 1,200 realistic
// POSIX shell command lines framed as (mode: u8 [0=shell-words, 1=shlex], len: u32_be, bytes[len]):
//
//   - 600x mode 0 (shell-words 1.1.1 split + quote parity)
//   - 600x mode 1 (shlex 2.0.1 split + try_quote parity)
//
// Categories across the 1,200 command lines:
//   0: gcc/clang builds (-D defines, escaped quotes, $ORIGIN, line continuations, comments)
//   1: rustc/cargo invocations (--cfg, spaces in paths, Unicode filenames, empty '' args)
//   2: ffmpeg filter_complex pipelines (nested '\'' single quotes, Unicode metadata, empty args)
//   3: docker/podman runs (env vars with #, @, ?, &, mounts with spaces, quoted labels, \<LF>)
//   4: ssh remote command lines (nested quotes, \$VARS, \`cmd\`, backslashes, # comments)
//   5: curl HTTP/JSON requests (headers with +, /, =, JSON payloads with \" and emoji/Unicode, ^ and !)
//   6: git commands (pretty formats with %, commit messages with mixed quotes, glob patterns, '')
//   7: mixed POSIX edge cases (adjacent a'b'"c", escaped spaces, \<LF> inside "" and unquoted, {a,b}, ^, !)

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

// ---------------------------------------------------------------------------
// Realistic POSIX Command Line Generators (1,200 deterministic lines)
// ---------------------------------------------------------------------------

const COMPILERS = ['gcc', 'clang', 'x86_64-linux-gnu-gcc', 'clang-18'];
const OPT_FLAGS = ['-O2', '-O3', '-Os', '-Og', '-O3 -march=native'];
const PATHS_SPACES = [
  '/opt/my sdk/inc',
  '/srv/build root/inc',
  '/home/dev/My Lib/src',
  '/var/ci runner/usr',
];
const UNICODE_NAMES = [
  'módulo_α',
  'café_26',
  '日本語_t',
  'são_paulo',
  'owl_🦉',
  'naïve',
];
const HOSTS = [
  'prod-eu-01.internal',
  'arm64.example.org',
  'edge-sa-03.local',
  'ops@10.42.8.19',
];
const IMAGES = [
  'ghcr.io/acme/worker:v2.4',
  'reg.local:5000/app:9f31c',
  'postgres:16.4-alpine',
  'ecr.aws/media:2026.12',
];
const BRANCHES = ['main', 'rel/v2.4', 'feat/simd', 'fix/quote'];

function genCommandLine(idx, rng) {
  const cat = idx % 8;
  const ver = `${1 + (rng() % 5)}.${rng() % 12}.${rng() % 20}`;
  const u = pick(rng, UNICODE_NAMES);
  const sp = pick(rng, PATHS_SPACES);
  const id = (rng() % 9000) + 1000;

  if (cat === 0) {
    const cc = pick(rng, COMPILERS);
    const opt = pick(rng, OPT_FLAGS);
    return (
      `${cc} ${opt} -I"${sp}" ` +
      `-DVER="\\"${ver}\\"" -DMSG="hi \\"w\\" \\$HOME \\\\ \\\`ok\\\`" ` +
      `-Wl,-rpath,'$ORIGIN/lib' \\\n` +
      ` -c "src/e_${id}.c" -o "out ${idx}.o" '' # cc ${idx}\n`
    );
  }
  if (cat === 1) {
    return (
      `rustc --edition 2024 --crate-name mod_${id} --cfg 'feature="simd"' ` +
      `-C opt-level=3 -C "link-arg=-Wl,--as-needed" ` +
      `-L "${sp}/deps" "src/${u}_${idx}.rs" '' # rs ${idx}`
    );
  }
  if (cat === 2) {
    const fps = 24 + (rng() % 37);
    return (
      `ffmpeg -y -i "${sp}/c_${id}.mp4" ` +
      `-filter_complex 'scale=1920:1080,fps=${fps},drawtext=text='\''Live ${ver}: 100%!'\''' ` +
      `-metadata title="Set '${idx % 99} — ${u}" -metadata note='' "out_${idx}.mkv"`
    );
  }
  if (cat === 3) {
    const img = pick(rng, IMAGES);
    return (
      `docker run --rm --name "j_${id}_${idx}" ` +
      `-e 'DB=postgres://u:p@ss#1!@db/app?ssl=1&p=8' ` +
      `--mount "type=bind,src=${sp},dst=/data" ` +
      `--label "note=v\\"${ver}\\" (${u})" \\\n` +
      ` ${img} sh -c 'echo "$HOST" && ./w --id=${id}'`
    );
  }
  if (cat === 4) {
    const host = pick(rng, HOSTS);
    return (
      `ssh -i "/home/ops/.ssh/id ed25519" -o 'BatchMode=yes' ${host} ` +
      `"cd '${sp}' && env K=v\\$${id} ./run --tag \\"r-${ver}\\" \\\`uname\\\` \\\\ok" ` +
      `# ssh ${idx}\n`
    );
  }
  if (cat === 5) {
    const tok = `t_${id}+a/${ver}==`;
    return (
      `curl -fsSL -X POST 'https://api.example.org/v2?n=50&q=${u}%20${idx}' ` +
      `-H 'Auth: Bearer ${tok}' -H "Content-Type: application/json" ` +
      `--data-raw '{"m":"hi \\"ok\\"","u":"${u}","t":["a,b","c^d","e!f"]}' ''`
    );
  }
  if (cat === 6) {
    const br = pick(rng, BRANCHES);
    return (
      `git -C "${sp}" commit -m "fix(${br}): '\\"edge\\"' \\\\ & \\$v (${u} #${id})" ` +
      `--author='Leo <dev@example.org>' -- 'src/*.blood' '' # git ${idx}`
    );
  }
  // cat === 7: rich POSIX quoting edge cases (adjacent segments, line continuations, special chars)
  return (
    `env LC_ALL=C pre'mid'"post_${idx}" my\\ f_${id}.txt ` +
    `"join\\\n${ver}" p1\\\np2 '{a,b}' 'a,b' '^up' 'bang!' ` +
    `"keep\\x" 'lit\\n' "${u}" '' "" # e ${idx}\n`
  );
}

// ---------------------------------------------------------------------------
// Independent JS Wire Oracles (1:1 port of shell-words 1.1.1 & shlex 2.0.1)
// ---------------------------------------------------------------------------

const FNV_OFFSET = 0xcbf29ce484222325n;
const FNV_PRIME = 0x0100000001b3n;
const MASK64 = 0xffffffffffffffffn;
const REJECTED = 0xdeadbeefdeadbeefn;

function mix(h, v) {
  return ((h ^ BigInt(v)) * FNV_PRIME) & MASK64;
}

function foldBytes(h, buf) {
  for (let i = 0; i < buf.length; i++) {
    h = ((h ^ BigInt(buf[i])) * FNV_PRIME) & MASK64;
  }
  return h;
}

// Exact port of tmiasko/shell-words 1.1.1::split
function oracleShellWordsSplit(buf) {
  const DELIM = 0, BS = 1, UNQ = 2, UNQ_BS = 3, SQ = 4, DQ = 5, DQ_BS = 6, CMT = 7;
  let state = DELIM;
  const words = [];
  let cur = [];
  for (let i = 0; i <= buf.length; i++) {
    const c = i < buf.length ? buf[i] : -1;
    if (state === DELIM) {
      if (c === -1) break;
      else if (c === 0x27) state = SQ;
      else if (c === 0x22) state = DQ;
      else if (c === 0x5c) state = BS;
      else if (c === 0x09 || c === 0x20 || c === 0x0a) state = DELIM;
      else if (c === 0x23) state = CMT;
      else { cur.push(c); state = UNQ; }
    } else if (state === BS) {
      if (c === -1) { cur.push(0x5c); words.push(Buffer.from(cur)); cur = []; break; }
      else if (c === 0x0a) state = DELIM;
      else { cur.push(c); state = UNQ; }
    } else if (state === UNQ) {
      if (c === -1) { words.push(Buffer.from(cur)); cur = []; break; }
      else if (c === 0x27) state = SQ;
      else if (c === 0x22) state = DQ;
      else if (c === 0x5c) state = UNQ_BS;
      else if (c === 0x09 || c === 0x20 || c === 0x0a) { words.push(Buffer.from(cur)); cur = []; state = DELIM; }
      else { cur.push(c); state = UNQ; }
    } else if (state === UNQ_BS) {
      if (c === -1) { cur.push(0x5c); words.push(Buffer.from(cur)); cur = []; break; }
      else if (c === 0x0a) state = UNQ;
      else { cur.push(c); state = UNQ; }
    } else if (state === SQ) {
      if (c === -1) return null;
      else if (c === 0x27) state = UNQ;
      else cur.push(c);
    } else if (state === DQ) {
      if (c === -1) return null;
      else if (c === 0x22) state = UNQ;
      else if (c === 0x5c) state = DQ_BS;
      else cur.push(c);
    } else if (state === DQ_BS) {
      if (c === -1) return null;
      else if (c === 0x0a) state = DQ;
      else if (c === 0x24 || c === 0x60 || c === 0x22 || c === 0x5c) { cur.push(c); state = DQ; }
      else { cur.push(0x5c, c); state = DQ; }
    } else if (state === CMT) {
      if (c === -1) break;
      else if (c === 0x0a) state = DELIM;
    }
  }
  return words;
}

const SW_SPECIAL = new Set([
  0x0a, 0x27, 0x7c, 0x26, 0x3b, 0x3c, 0x3e, 0x28, 0x29, 0x24, 0x60,
  0x5c, 0x22, 0x20, 0x09, 0x2a, 0x3f, 0x5b, 0x23, 0x7e, 0x3d, 0x25,
]);

// Exact port of tmiasko/shell-words 1.1.1::quote
function oracleShellWordsQuote(buf) {
  if (buf.length === 0) return Buffer.from("''");
  let special = false;
  for (let i = 0; i < buf.length; i++) {
    if (SW_SPECIAL.has(buf[i])) {
      special = true;
      break;
    }
  }
  if (!special) return buf;
  const out = [0x27];
  for (let i = 0; i < buf.length; i++) {
    if (buf[i] === 0x27) out.push(0x27, 0x5c, 0x27, 0x27);
    else out.push(buf[i]);
  }
  out.push(0x27);
  return Buffer.from(out);
}

// Exact port of comex/rust-shlex 2.0.1::bytes::split
function oracleShlexSplit(buf) {
  let pos = 0;
  const nextChar = () => (pos < buf.length ? buf[pos++] : -1);
  const words = [];
  while (true) {
    let ch = nextChar();
    if (ch === -1) break;
    while (true) {
      if (ch === 0x20 || ch === 0x09 || ch === 0x0a) {
        // skip
      } else if (ch === 0x23) {
        while (true) {
          const c2 = nextChar();
          if (c2 === -1 || c2 === 0x0a) break;
        }
      } else {
        break;
      }
      ch = nextChar();
      if (ch === -1) return words;
    }
    const cur = [];
    while (true) {
      if (ch === 0x22) {
        while (true) {
          const c2 = nextChar();
          if (c2 === -1) return null;
          if (c2 === 0x5c) {
            const c3 = nextChar();
            if (c3 === -1) return null;
            if (c3 === 0x24 || c3 === 0x60 || c3 === 0x22 || c3 === 0x5c) cur.push(c3);
            else if (c3 === 0x0a) { /* line continuation */ }
            else cur.push(0x5c, c3);
          } else if (c2 === 0x22) {
            break;
          } else {
            cur.push(c2);
          }
        }
      } else if (ch === 0x27) {
        while (true) {
          const c2 = nextChar();
          if (c2 === -1) return null;
          if (c2 === 0x27) break;
          cur.push(c2);
        }
      } else if (ch === 0x5c) {
        const c2 = nextChar();
        if (c2 === -1) return null;
        if (c2 !== 0x0a) cur.push(c2);
      } else if (ch === 0x20 || ch === 0x09 || ch === 0x0a) {
        break;
      } else {
        cur.push(ch);
      }
      ch = nextChar();
      if (ch === -1) break;
    }
    words.push(Buffer.from(cur));
  }
  return words;
}

function shlexUnquotedOk(c) {
  if (c >= 0x30 && c <= 0x39) return true;
  if (c >= 0x41 && c <= 0x5a) return true;
  if (c >= 0x61 && c <= 0x7a) return true;
  return (
    c === 0x2b || c === 0x2d || c === 0x2e || c === 0x2f ||
    c === 0x3a || c === 0x40 || c === 0x5d || c === 0x5f
  );
}

// Exact port of comex/rust-shlex 2.0.1::bytes::try_quote
function oracleShlexQuote(buf) {
  if (buf.length === 0) return Buffer.from("''");
  for (let i = 0; i < buf.length; i++) {
    if (buf[i] === 0) return null;
  }
  const out = [];
  let pos = 0;
  while (pos < buf.length) {
    let prevOk = 7;
    let i = 0;
    if (buf[pos] === 0x5e) {
      prevOk = 2;
      i = 1;
    }
    while (pos + i < buf.length) {
      const c = buf[pos + i];
      let curOk = prevOk;
      if (c >= 0x80) {
        curOk &= ~1;
      } else {
        if (!shlexUnquotedOk(c)) curOk &= ~1;
        if (c === 0x27 || c === 0x5e || c === 0x5c) curOk &= ~2;
        if (c === 0x60 || c === 0x24 || c === 0x21 || c === 0x5e) curOk &= ~4;
      }
      if (curOk === 0) break;
      prevOk = curOk;
      i++;
    }
    const chunk = buf.subarray(pos, pos + i);
    pos += i;
    if (prevOk & 1) {
      for (const b of chunk) out.push(b);
    } else if (prevOk & 2) {
      out.push(0x27);
      for (const b of chunk) out.push(b);
      out.push(0x27);
    } else {
      out.push(0x22);
      for (const b of chunk) {
        if (b === 0x24 || b === 0x60 || b === 0x22 || b === 0x5c) out.push(0x5c);
        out.push(b);
      }
      out.push(0x22);
    }
  }
  return Buffer.from(out);
}

function oracleOneCall(stream) {
  let h = FNV_OFFSET;
  let pos = 0;
  let swLines = 0;
  let shlexLines = 0;
  let totalWords = 0;
  while (pos < stream.length) {
    if (stream.length - pos < 5) return REJECTED;
    const mode = stream[pos];
    const len = stream.readUInt32BE(pos + 1);
    pos += 5;
    if (len === 0 || len > stream.length - pos) return REJECTED;
    const line = stream.subarray(pos, pos + len);
    pos += len;

    h = mix(h, mode);
    h = mix(h, len);

    let words;
    if (mode === 0) {
      words = oracleShellWordsSplit(line);
      if (words === null) return REJECTED;
      for (const w of words) {
        h = mix(h, w.length);
        h = foldBytes(h, w);
        const q = oracleShellWordsQuote(w);
        h = mix(h, q.length);
        h = foldBytes(h, q);
      }
      h = mix(h, words.length);
      swLines++;
    } else if (mode === 1) {
      words = oracleShlexSplit(line);
      if (words === null) return REJECTED;
      for (const w of words) {
        h = mix(h, w.length);
        h = foldBytes(h, w);
        const q = oracleShlexQuote(w);
        if (q === null) return REJECTED;
        h = mix(h, q.length);
        h = foldBytes(h, q);
      }
      h = mix(h, words.length);
      shlexLines++;
    } else {
      return REJECTED;
    }
    totalWords += words.length;
  }
  const totalLines = swLines + shlexLines;
  if (totalLines === 0) return REJECTED;
  h = mix(h, swLines);
  h = mix(h, shlexLines);
  h = mix(h, totalLines);
  h = mix(h, totalWords);
  return h === REJECTED ? (h ^ 1n) : h;
}

// ---------------------------------------------------------------------------
// Generate 1,200 lines & emit fixture.bin
// ---------------------------------------------------------------------------

const rng = makeRng(0x1895_4e11);
const TOTAL_LINES = 1200;
const parts = [];
let swCount = 0;
let shlexCount = 0;
let maxWordLen = 0;
let maxQuotedLen = 0;
let totalWords = 0;

for (let i = 0; i < TOTAL_LINES; i++) {
  const mode = i % 2; // 600 mode=0 (shell-words), 600 mode=1 (shlex)
  const lineStr = genCommandLine(i, rng);
  const lineBuf = Buffer.from(lineStr, 'utf8');

  const words = mode === 0 ? oracleShellWordsSplit(lineBuf) : oracleShlexSplit(lineBuf);
  if (words === null || words.length === 0) {
    throw new Error(`generated invalid or empty line at idx=${i}`);
  }
  for (const w of words) {
    if (w.length > maxWordLen) maxWordLen = w.length;
    const q = mode === 0 ? oracleShellWordsQuote(w) : oracleShlexQuote(w);
    if (q === null) throw new Error(`quote failed at idx=${i}`);
    if (q.length > maxQuotedLen) maxQuotedLen = q.length;
  }
  totalWords += words.length;
  if (mode === 0) swCount++; else shlexCount++;

  const hdr = Buffer.allocUnsafe(5);
  hdr[0] = mode;
  hdr.writeUInt32BE(lineBuf.length, 1);
  parts.push(hdr, lineBuf);
}

const stream = Buffer.concat(parts);
writeFileSync(OUT_PATH, stream);

const sha256 = createHash('sha256').update(stream).digest('hex');
const cs = oracleOneCall(stream);

console.log(`fixture: ${OUT_PATH}`);
console.log(`size: ${stream.length} bytes (${(stream.length / 1024).toFixed(2)} KiB)`);
console.log(`lines: ${TOTAL_LINES} (shell-words=${swCount}, shlex=${shlexCount}), total_words=${totalWords}`);
console.log(`max_word_len: ${maxWordLen}, max_quoted_len: ${maxQuotedLen}`);
console.log(`sha256: ${sha256}`);
console.log(`oracle_checksum_hex: 0x${cs.toString(16).padStart(16, '0')}`);
console.log(`oracle_checksum_dec: ${cs.toString(10)}`);

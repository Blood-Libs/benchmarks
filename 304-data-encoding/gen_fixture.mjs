#!/usr/bin/env node
// Deterministic generator for 304-data-encoding benchmark fixture (~256 KiB total binary
// payloads across sizes 0..=16384B covering BASE64, BASE64URL_NOPAD, BASE32, BASE32HEX_NOPAD,
// HEXLOWER, HEXUPPER_PERMISSIVE, BASE64_MIME + 120 invalid decode cases covering all 4
// DecodeKind variants) + independent JS BigInt oracle mirroring `data-encoding 2.12.0`.
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(__dirname, 'fixture.bin');

// Deterministic Mulberry32 PRNG (no Math.random, no clock).
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return (t ^ (t >>> 14)) >>> 0;
  };
}

const rng = mulberry32(0x3040_4648);

// ---------------------------------------------------------------------------
// Independent Reference Implementation of `data-encoding 2.12.0` (`src/lib.rs`)
// ---------------------------------------------------------------------------

const INVALID = 128;
const IGNORE = 129;
const PADDING = 130;

const KIND_LENGTH = 1n;
const KIND_SYMBOL = 2n;
const KIND_TRAILING = 3n;
const KIND_PADDING = 4n;

function encBlk(bit) {
  if (bit === 1 || bit === 2 || bit === 4) return 1;
  if (bit === 3 || bit === 6) return 3;
  if (bit === 5) return 5;
  throw new Error(`bad bit ${bit}`);
}
function decBlk(bit) {
  return (encBlk(bit) * 8) / bit;
}
function divCeil(x, m) {
  return Math.floor((x + m - 1) / m);
}
function floorMult(x, m) {
  return Math.floor(x / m) * m;
}

function makeCodec({ name, symbols, pad = null, wrap = null, translateFrom = '', translateTo = '', ctb = true }) {
  const syms = Buffer.from(symbols, 'ascii');
  const bit = Math.round(Math.log2(syms.length));
  const values = new Uint8Array(256).fill(INVALID);
  for (let i = 0; i < syms.length; i++) values[syms[i]] = i;
  if (pad !== null) values[pad.charCodeAt(0)] = PADDING;
  if (wrap !== null) {
    for (const b of Buffer.from(wrap.sep, 'ascii')) values[b] = IGNORE;
  }
  const tf = Buffer.from(translateFrom, 'ascii');
  const tt = Buffer.from(translateTo, 'ascii');
  for (let i = 0; i < tf.length; i++) values[tf[i]] = values[tt[i]];
  let hasIgnore = false;
  for (let i = 0; i < 128; i++) if (values[i] === IGNORE) hasIgnore = true;
  return {
    name,
    bit,
    syms,
    values,
    pad: pad === null ? null : pad.charCodeAt(0),
    wrap: wrap === null ? null : { width: wrap.width, sep: Buffer.from(wrap.sep, 'ascii') },
    ctb: ctb || (8 % bit === 0),
    hasIgnore,
  };
}

const CODECS = [
  // 0: BASE64
  makeCodec({
    name: 'BASE64',
    symbols: 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/',
    pad: '=',
  }),
  // 1: BASE64URL_NOPAD
  makeCodec({
    name: 'BASE64URL_NOPAD',
    symbols: 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_',
  }),
  // 2: BASE32
  makeCodec({
    name: 'BASE32',
    symbols: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567',
    pad: '=',
  }),
  // 3: BASE32HEX_NOPAD
  makeCodec({
    name: 'BASE32HEX_NOPAD',
    symbols: '0123456789ABCDEFGHIJKLMNOPQRSTUV',
  }),
  // 4: HEXLOWER
  makeCodec({
    name: 'HEXLOWER',
    symbols: '0123456789abcdef',
  }),
  // 5: HEXUPPER_PERMISSIVE
  makeCodec({
    name: 'HEXUPPER_PERMISSIVE',
    symbols: '0123456789ABCDEF',
    translateFrom: 'abcdef',
    translateTo: 'ABCDEF',
  }),
  // 6: BASE64_MIME
  makeCodec({
    name: 'BASE64_MIME',
    symbols: 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/',
    pad: '=',
    wrap: { width: 76, sep: '\r\n' },
  }),
];

function encodeBase(codec, input) {
  const bit = codec.bit;
  const eb = encBlk(bit);
  const db = decBlk(bit);
  const mask = (1n << BigInt(bit)) - 1n;
  const olen = divCeil(8 * input.length, bit);
  const out = Buffer.alloc(olen);
  const n = Math.floor(input.length / eb);
  for (let blk = 0; blk <= n; blk++) {
    const si = blk * eb;
    const di = blk * db;
    const inSlice = input.subarray(si, Math.min(si + eb, input.length));
    const outSliceLen = Math.min(db, olen - di);
    if (inSlice.length === 0) break;
    let x = 0n;
    for (let i = 0; i < inSlice.length; i++) {
      x |= BigInt(inSlice[i]) << BigInt(8 * (eb - 1 - i));
    }
    for (let j = 0; j < outSliceLen; j++) {
      const y = Number((x >> BigInt(bit * (db - 1 - j))) & mask);
      out[di + j] = codec.syms[y];
    }
  }
  return out;
}

function encodePad(codec, input) {
  const base = encodeBase(codec, input);
  if (codec.pad === null) return base;
  const padLen = divCeil(input.length, encBlk(codec.bit)) * decBlk(codec.bit);
  const out = Buffer.alloc(padLen, codec.pad);
  base.copy(out, 0);
  return out;
}

function oracleEncode(codec, input) {
  if (codec.wrap === null) return encodePad(codec, input);
  if (input.length === 0) return Buffer.alloc(0);
  const col = codec.wrap.width;
  const sep = codec.wrap.sep;
  const eb = encBlk(codec.bit);
  const db = decBlk(codec.bit);
  const lineIn = (col / db) * eb;
  const chunks = [];
  for (let i = 0; i < input.length; i += lineIn) {
    const slice = input.subarray(i, Math.min(i + lineIn, input.length));
    chunks.push(encodePad(codec, slice));
    chunks.push(sep);
  }
  return Buffer.concat(chunks);
}

function decodeWrapLen(codec, len) {
  const bit = codec.bit;
  if (codec.pad !== null) {
    const db = decBlk(bit);
    const eb = encBlk(bit);
    return [floorMult(len, db), Math.floor(len / db) * eb];
  }
  const trail = (bit * len) % 8;
  return [len - Math.floor(trail / bit), Math.floor((bit * len) / 8)];
}

function oracleDecodeLen(codec, len) {
  const [ilen, olen] = decodeWrapLen(codec, len);
  if (!codec.hasIgnore && len !== ilen) {
    return { ok: false, error: { position: ilen, kind: KIND_LENGTH } };
  }
  return { ok: true, len: olen };
}

function decodeBlock(codec, input, out, outOff, outLen) {
  const bit = codec.bit;
  const eb = encBlk(bit);
  const db = decBlk(bit);
  const limit = 1 << bit;
  let x = 0n;
  for (let j = 0; j < input.length; j++) {
    const y = codec.values[input[j]];
    if (y >= limit) return j;
    x |= BigInt(y) << BigInt(bit * (db - 1 - j));
  }
  for (let k = 0; k < outLen; k++) {
    out[outOff + k] = Number((x >> BigInt(8 * (eb - 1 - k))) & 0xffn);
  }
  return input.length;
}

function decodeBaseMut(codec, input, out, outOff, outLen) {
  const bit = codec.bit;
  const eb = encBlk(bit);
  const db = decBlk(bit);
  const n = Math.floor(input.length / db);
  for (let i = 0; i < n; i++) {
    const bad = decodeBlock(codec, input.subarray(i * db, (i + 1) * db), out, outOff + i * eb, eb);
    if (bad < db) {
      const pos = i * db + bad;
      return {
        ok: false,
        read: Math.floor(pos / db) * db,
        written: Math.floor(pos / db) * eb,
        error: { position: pos, kind: KIND_SYMBOL },
      };
    }
  }
  if (n * db < input.length) {
    const rem = input.subarray(n * db);
    const bad = decodeBlock(codec, rem, out, outOff + n * eb, outLen - n * eb);
    if (bad < rem.length) {
      const pos = n * db + bad;
      return {
        ok: false,
        read: Math.floor(pos / db) * db,
        written: Math.floor(pos / db) * eb,
        error: { position: pos, kind: KIND_SYMBOL },
      };
    }
  }
  if (8 % bit !== 0 && codec.ctb) {
    const trail = (bit * input.length) % 8;
    if (trail !== 0) {
      const mask = (1 << trail) - 1;
      if ((codec.values[input[input.length - 1]] & mask) !== 0) {
        const pos = input.length - 1;
        return {
          ok: false,
          read: Math.floor(pos / db) * db,
          written: Math.floor(pos / db) * eb,
          error: { position: pos, kind: KIND_TRAILING },
        };
      }
    }
  }
  return { ok: true, written: outLen };
}

function decodePadMut(codec, input, out, outOff, outLen) {
  if (codec.pad === null) return decodeBaseMut(codec, input, out, outOff, outLen);
  const bit = codec.bit;
  const eb = encBlk(bit);
  const db = decBlk(bit);
  let inpos = 0;
  let outpos = 0;
  let outend = outLen;
  while (inpos < input.length) {
    const r = decodeBaseMut(codec, input.subarray(inpos), out, outOff + outpos, outend - outpos);
    if (r.ok) {
      outpos += r.written;
      break;
    }
    inpos += r.read;
    outpos += r.written;

    let count = 0;
    while (count < db && codec.values[input[inpos + db - 1 - count]] === PADDING) count++;
    const blkIn = db - count;
    if (blkIn === 0 || (bit * blkIn) % 8 >= bit) {
      return {
        ok: false,
        read: inpos,
        written: outpos,
        error: { position: inpos + blkIn, kind: KIND_PADDING },
      };
    }
    const blkOut = Math.floor((bit * blkIn) / 8);
    const br = decodeBaseMut(codec, input.subarray(inpos, inpos + blkIn), out, outOff + outpos, blkOut);
    if (!br.ok) {
      return {
        ok: false,
        read: inpos,
        written: outpos,
        error: { position: inpos + br.error.position, kind: br.error.kind },
      };
    }
    inpos += db;
    outpos += blkOut;
    outend -= eb - blkOut;
  }
  return { ok: true, written: outend };
}

function skipIgnore(codec, input, pos) {
  while (pos < input.length && codec.values[input[pos]] === IGNORE) pos++;
  return pos;
}

function decodeWrapBlock(codec, input, out, outOff) {
  const db = decBlk(codec.bit);
  const buf = Buffer.alloc(8);
  const shift = new Array(8).fill(0);
  let bufpos = 0;
  let inpos = 0;
  while (bufpos < db) {
    inpos = skipIgnore(codec, input, inpos);
    if (inpos === input.length) break;
    shift[bufpos] = inpos;
    buf[bufpos] = input[inpos];
    bufpos++;
    inpos++;
  }
  const [validLen, olen] = decodeWrapLen(codec, bufpos);
  if (validLen !== bufpos) {
    return { ok: false, error: { position: shift[validLen], kind: KIND_LENGTH } };
  }
  const r = decodePadMut(codec, buf.subarray(0, bufpos), out, outOff, olen);
  if (!r.ok) {
    return { ok: false, error: { position: shift[r.error.position], kind: r.error.kind } };
  }
  return { ok: true, ipos: inpos, opos: r.written };
}

function oracleDecodeMut(codec, input, out, outLen) {
  if (!codec.hasIgnore) return decodePadMut(codec, input, out, 0, outLen);
  let inpos = 0;
  let outpos = 0;
  while (inpos < input.length) {
    const [inlen, olen] = decodeWrapLen(codec, input.length - inpos);
    const r = decodePadMut(codec, input.subarray(inpos, inpos + inlen), out, outpos, olen);
    if (r.ok) {
      inpos += inlen;
      outpos += r.written;
      break;
    }
    inpos += r.read;
    outpos += r.written;
    const br = decodeWrapBlock(codec, input.subarray(inpos), out, outpos);
    if (!br.ok) {
      return {
        ok: false,
        read: inpos,
        written: outpos,
        error: { position: inpos + br.error.position, kind: br.error.kind },
      };
    }
    inpos += br.ipos;
    outpos += br.opos;
  }
  inpos = skipIgnore(codec, input, inpos);
  if (inpos === input.length) return { ok: true, written: outpos };
  return {
    ok: false,
    read: inpos,
    written: outpos,
    error: { position: inpos, kind: KIND_LENGTH },
  };
}

// ---------------------------------------------------------------------------
// Generate ~256 KiB Deterministic Binary Payloads across 0..=16384B + 120 Invalid Inputs
// ---------------------------------------------------------------------------

function genBytes(len) {
  const b = Buffer.allocUnsafe(len);
  for (let i = 0; i < len; i++) b[i] = rng() & 0xff;
  return b;
}

// Carefully calibrated size schedule spanning tiny SIMD edge sizes (0..=129),
// medium blocks (192..=4096), and large blocks (8192, 16384), totaling ~256 KiB!
const SIZE_SCHEDULE = [
  // Edge & small sizes (every alignment mod 1,2,3,4,5,16,32,57)
  0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 15, 16, 17, 19, 20, 23, 24, 25,
  31, 32, 33, 47, 48, 49, 56, 57, 58, 63, 64, 65, 95, 96, 97, 114, 127, 128, 129,
  // Medium payloads (typical tokens, keys, certificates, hashes, packets)
  192, 255, 256, 257, 320, 384, 511, 512, 513, 640, 768, 900, 1023, 1024, 1025,
  1280, 1536, 1792, 2047, 2048, 2049, 2500, 3072, 3584, 4095, 4096, 4097,
  // Large payloads (bulk SIMD sweet spot up to 16384B)
  6144, 8191, 8192, 8193, 10240, 12288, 14336, 16384,
  // Second round across all 7 codecs so every codec gets tiny + medium + large!
  16384, 12288, 8192, 8192, 6144, 6144, 4096, 4096, 4096, 4096,
  3072, 3072, 3072, 2048, 2048, 2048, 2048, 1536, 1536, 1024, 1024, 1024, 1024,
  768, 768, 512, 512, 512, 512, 256, 256, 256, 256, 114, 114, 114, 57, 57, 32, 32, 16, 16, 5, 3, 1, 0,
];

const validRecords = [];
let totalRawPayloadBytes = 0;
for (let i = 0; i < SIZE_SCHEDULE.length; i++) {
  const codecId = i % CODECS.length;
  const len = SIZE_SCHEDULE[i];
  const payload = genBytes(len);
  validRecords.push({ codecId, payload });
  totalRawPayloadBytes += len;
}

// 120 deterministic invalid inputs exercising ALL 7 codecs and ALL 4 DecodeKind variants
// (Length, Symbol, Trailing, Padding), including deep SIMD-buffer errors & MIME wrap errors.
const invalidRecords = [];

function addInvalid(codecId, buf) {
  const codec = CODECS[codecId];
  const dl = oracleDecodeLen(codec, buf.length);
  if (dl.ok) {
    const tmp = Buffer.alloc(dl.len);
    const r = oracleDecodeMut(codec, buf, tmp, dl.len);
    if (r.ok) {
      throw new Error(`Invalid test case unexpectedly succeeded for ${codec.name}: ${buf.toString('latin1')}`);
    }
  }
  invalidRecords.push({ codecId, input: buf });
}

// Fixed iconic error cases across all 7 codecs & all 4 kinds (30 cases)
addInvalid(0, Buffer.from('AAB=', 'ascii'));            // BASE64 Trailing
addInvalid(0, Buffer.from('AA\nB=', 'ascii'));          // BASE64 Length
addInvalid(0, Buffer.from('AAB', 'ascii'));             // BASE64 Length
addInvalid(0, Buffer.from('A\rA\nB=', 'ascii'));        // BASE64 Length
addInvalid(0, Buffer.from('-_\r\n', 'ascii'));          // BASE64 Symbol
addInvalid(0, Buffer.from('====', 'ascii'));            // BASE64 Padding
addInvalid(0, Buffer.from('A===', 'ascii'));            // BASE64 Padding
addInvalid(0, Buffer.from('!===', 'ascii'));            // BASE64 Padding (precedence!)
addInvalid(0, Buffer.from('A=A=', 'ascii'));            // BASE64 Symbol
addInvalid(0, Buffer.from('Zm9vAB==', 'ascii'));        // BASE64 Trailing with partial read/written
addInvalid(1, Buffer.from('Zm9vA', 'ascii'));           // BASE64URL_NOPAD Length
addInvalid(1, Buffer.from('Zm9v+/', 'ascii'));          // BASE64URL_NOPAD Symbol ('+' invalid in URL)
addInvalid(1, Buffer.from('Zm9vAAB', 'ascii'));         // BASE64URL_NOPAD Trailing
addInvalid(1, Buffer.from('AA==', 'ascii'));            // BASE64URL_NOPAD Symbol ('=' invalid in NOPAD)
addInvalid(2, Buffer.from('========', 'ascii'));        // BASE32 Padding
addInvalid(2, Buffer.from('A=======', 'ascii'));        // BASE32 Padding
addInvalid(2, Buffer.from('AAA=====', 'ascii'));        // BASE32 Padding
addInvalid(2, Buffer.from('AAAAAA==', 'ascii'));        // BASE32 Padding
addInvalid(2, Buffer.from('AB======', 'ascii'));        // BASE32 Trailing
addInvalid(2, Buffer.from('MY===', 'ascii'));           // BASE32 Length
addInvalid(2, Buffer.from('MZXW6YT!', 'ascii'));        // BASE32 Symbol
addInvalid(3, Buffer.from('CPNMUOJ1A', 'ascii'));       // BASE32HEX_NOPAD Length (mod 8 == 1)
addInvalid(3, Buffer.from('CPN', 'ascii'));             // BASE32HEX_NOPAD Length (mod 8 == 3)
addInvalid(3, Buffer.from('CPNMUO', 'ascii'));          // BASE32HEX_NOPAD Length (mod 8 == 6)
addInvalid(3, Buffer.from('01', 'ascii'));              // BASE32HEX_NOPAD Trailing
addInvalid(4, Buffer.from('abc', 'ascii'));             // HEXLOWER Length
addInvalid(4, Buffer.from('deadBeef', 'ascii'));        // HEXLOWER Symbol (uppercase rejected)
addInvalid(5, Buffer.from('DEADBEE', 'ascii'));         // HEXUPPER_PERMISSIVE Length
addInvalid(5, Buffer.from('DeadBeeZ', 'ascii'));        // HEXUPPER_PERMISSIVE Symbol
addInvalid(6, Buffer.from('AAAA\r\n!', 'ascii'));       // BASE64_MIME Length (after ignore!)

// Generate remaining 90 deterministic corrupted/truncated SIMD-sized invalid inputs (total = 120)
const badBytes = [0x21, 0x3d, 0x0a, 0x20, 0x7a, 0xff, 0x00, 0x2b];
while (invalidRecords.length < 120) {
  const idx = invalidRecords.length;
  const codecId = idx % CODECS.length;
  const codec = CODECS[codecId];
  const srcLen = 24 + (rng() % 110);
  const enc = Buffer.from(oracleEncode(codec, genBytes(srcLen)));
  const mode = idx % 4;
  let candidate;
  if (mode === 0) {
    // Inject an invalid symbol at a varied offset (hitting SIMD bulk & tail paths)
    const pos = rng() % enc.length;
    enc[pos] = 0x21; // '!' is invalid in all 7 codecs
    candidate = enc;
  } else if (mode === 1) {
    // Truncate to invalid length
    let cut = enc.length - 1;
    while (cut > 0) {
      const dl = oracleDecodeLen(codec, cut);
      if (!dl.ok) break;
      const tmp = Buffer.alloc(dl.len);
      if (!oracleDecodeMut(codec, enc.subarray(0, cut), tmp, dl.len).ok) break;
      cut--;
    }
    candidate = enc.subarray(0, Math.max(1, cut));
  } else if (mode === 2) {
    // Mutate into bad padding or bad byte near end
    if (codec.pad !== null && enc.length >= 8) {
      const base = enc.length - (codec.wrap ? 6 : 4);
      if (base >= 0) {
        enc[base] = 0x3d;
        enc[base + 1] = 0x3d;
        enc[base + 2] = 0x3d;
        enc[base + 3] = 0x3d;
      }
      candidate = enc;
    } else {
      enc[enc.length - 1] = badBytes[idx % badBytes.length];
      candidate = enc;
    }
  } else {
    // Non-ASCII byte mid-stream
    enc[Math.floor(enc.length / 2)] = 0xc3;
    candidate = enc;
  }

  // Ensure it actually fails decode (guaranteed invalid test)
  const dl = oracleDecodeLen(codec, candidate.length);
  let fails = !dl.ok;
  if (dl.ok) {
    const tmp = Buffer.alloc(dl.len);
    fails = !oracleDecodeMut(codec, candidate, tmp, dl.len).ok;
  }
  if (!fails) {
    candidate = Buffer.concat([candidate, Buffer.from('!', 'ascii')]);
  }
  addInvalid(codecId, candidate);
}

// ---------------------------------------------------------------------------
// Serialize fixture.bin
// ---------------------------------------------------------------------------

const chunks = [];
const hdr = Buffer.alloc(8);
hdr.write('DE34', 0, 'ascii');
hdr.writeUInt16LE(validRecords.length, 4);
hdr.writeUInt16LE(invalidRecords.length, 6);
chunks.push(hdr);

for (const rec of validRecords) {
  const rh = Buffer.alloc(3);
  rh[0] = rec.codecId;
  rh.writeUInt16LE(rec.payload.length, 1);
  chunks.push(rh, rec.payload);
}
for (const rec of invalidRecords) {
  const rh = Buffer.alloc(3);
  rh[0] = rec.codecId;
  rh.writeUInt16LE(rec.input.length, 1);
  chunks.push(rh, rec.input);
}

const fixtureBytes = Buffer.concat(chunks);

// ---------------------------------------------------------------------------
// Independent FNV-1a 64-bit Oracle over fixtureBytes
// ---------------------------------------------------------------------------

const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const REJECTED = 0xdeadbeefdeadbeefn;
const MASK64 = (1n << 64n) - 1n;

const mix = (h, v) => ((h ^ v) * FNV_PRIME) & MASK64;
const foldBytes = (h, buf) => {
  for (let i = 0; i < buf.length; i++) {
    h = ((h ^ BigInt(buf[i])) * FNV_PRIME) & MASK64;
  }
  return h;
};

function oracleOneCall(data) {
  if (data.length < 8) return REJECTED;
  if (data[0] !== 0x44 || data[1] !== 0x45 || data[2] !== 0x33 || data[3] !== 0x34) return REJECTED;
  const vCount = data.readUInt16LE(4);
  const iCount = data.readUInt16LE(6);
  let pos = 8;
  let h = FNV_OFFSET;
  let totalEnc = 0n;
  let totalDec = 0n;
  const decBuf = Buffer.alloc(17408);
  const errKindCounts = { Length: 0, Symbol: 0, Trailing: 0, Padding: 0 };

  for (let i = 0; i < vCount; i++) {
    if (pos + 3 > data.length) return REJECTED;
    const codecId = data[pos];
    const len = data.readUInt16LE(pos + 1);
    pos += 3;
    if (codecId >= CODECS.length || pos + len > data.length) return REJECTED;
    const payload = data.subarray(pos, pos + len);
    pos += len;

    const codec = CODECS[codecId];
    const enc = oracleEncode(codec, payload);
    if (enc.length > 32768) return REJECTED;
    h = mix(h, BigInt(codecId));
    h = mix(h, BigInt(enc.length));
    h = foldBytes(h, enc);
    totalEnc += BigInt(enc.length);

    const dl = oracleDecodeLen(codec, enc.length);
    if (!dl.ok || dl.len > decBuf.length) return REJECTED;
    const dr = oracleDecodeMut(codec, enc, decBuf, dl.len);
    if (!dr.ok || dr.written !== payload.length) return REJECTED;
    if (!decBuf.subarray(0, dr.written).equals(payload)) return REJECTED;
    h = mix(h, BigInt(dr.written));
    h = foldBytes(h, decBuf.subarray(0, dr.written));
    totalDec += BigInt(dr.written);
  }

  for (let i = 0; i < iCount; i++) {
    if (pos + 3 > data.length) return REJECTED;
    const codecId = data[pos];
    const len = data.readUInt16LE(pos + 1);
    pos += 3;
    if (codecId >= CODECS.length || pos + len > data.length) return REJECTED;
    const bad = data.subarray(pos, pos + len);
    pos += len;

    const codec = CODECS[codecId];
    const dl = oracleDecodeLen(codec, bad.length);
    let kind;
    let errPos;
    let read;
    let written;
    if (!dl.ok) {
      kind = dl.error.kind;
      errPos = dl.error.position;
      read = 0;
      written = 0;
    } else {
      if (dl.len > decBuf.length) return REJECTED;
      const dr = oracleDecodeMut(codec, bad, decBuf, dl.len);
      if (dr.ok) return REJECTED;
      kind = dr.error.kind;
      errPos = dr.error.position;
      read = dr.read;
      written = dr.written;
    }
    if (kind === KIND_LENGTH) errKindCounts.Length++;
    else if (kind === KIND_SYMBOL) errKindCounts.Symbol++;
    else if (kind === KIND_TRAILING) errKindCounts.Trailing++;
    else if (kind === KIND_PADDING) errKindCounts.Padding++;

    h = mix(h, BigInt(codecId));
    h = mix(h, kind);
    h = mix(h, BigInt(errPos));
    h = mix(h, BigInt(read));
    h = mix(h, BigInt(written));
  }

  if (pos !== data.length) return REJECTED;
  h = mix(h, BigInt(vCount));
  h = mix(h, BigInt(iCount));
  h = mix(h, totalEnc);
  h = mix(h, totalDec);
  if (h === REJECTED) h ^= 1n;
  return { h, totalEnc: Number(totalEnc), totalDec: Number(totalDec), errKindCounts };
}

const oracle = oracleOneCall(fixtureBytes);
if (oracle === REJECTED) {
  throw new Error('Oracle returned REJECTED!');
}

// Also compute mini-fixture checksum for embedded smoke test in kernel.blood!
const miniValid = [
  { codecId: 0, payload: Buffer.from('Hello world!', 'ascii') },
  { codecId: 1, payload: Buffer.from([0xfb, 0xef, 0xff, 0x00, 0x42]) },
  { codecId: 2, payload: Buffer.from('foobar', 'ascii') },
  { codecId: 3, payload: Buffer.from('Base32Hex', 'ascii') },
  { codecId: 4, payload: Buffer.from([0xde, 0xad, 0xbe, 0xef]) },
  { codecId: 5, payload: Buffer.from([0xca, 0xfe, 0xba, 0xbe]) },
  { codecId: 6, payload: Buffer.from('0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789', 'ascii') },
];
const miniInvalid = [
  { codecId: 0, input: Buffer.from('AAB=', 'ascii') },
  { codecId: 0, input: Buffer.from('====', 'ascii') },
  { codecId: 4, input: Buffer.from('abc', 'ascii') },
  { codecId: 6, input: Buffer.from('AAAA\r\n!', 'ascii') },
];
const mChunks = [];
const mHdr = Buffer.alloc(8);
mHdr.write('DE34', 0, 'ascii');
mHdr.writeUInt16LE(miniValid.length, 4);
mHdr.writeUInt16LE(miniInvalid.length, 6);
mChunks.push(mHdr);
for (const r of miniValid) {
  const rh = Buffer.alloc(3);
  rh[0] = r.codecId;
  rh.writeUInt16LE(r.payload.length, 1);
  mChunks.push(rh, r.payload);
}
for (const r of miniInvalid) {
  const rh = Buffer.alloc(3);
  rh[0] = r.codecId;
  rh.writeUInt16LE(r.input.length, 1);
  mChunks.push(rh, r.input);
}
const miniBuf = Buffer.concat(mChunks);
const miniOracle = oracleOneCall(miniBuf);

writeFileSync(OUT_PATH, fixtureBytes);
const sha256 = createHash('sha256').update(fixtureBytes).digest('hex');

console.log(
  JSON.stringify(
    {
      fixture: OUT_PATH,
      bytes: fixtureBytes.length,
      kib: Number((fixtureBytes.length / 1024).toFixed(2)),
      sha256,
      valid_records: validRecords.length,
      invalid_records: invalidRecords.length,
      total_raw_payload_bytes: totalRawPayloadBytes,
      total_encoded_bytes: oracle.totalEnc,
      total_decoded_bytes: oracle.totalDec,
      invalid_kind_distribution: oracle.errKindCounts,
      checksum_hex: '0x' + oracle.h.toString(16).padStart(16, '0'),
      checksum_dec: oracle.h.toString(10),
      mini_smoke_len: miniBuf.length,
      mini_smoke_checksum_hex: '0x' + miniOracle.h.toString(16).padStart(16, '0'),
    },
    null,
    2,
  ),
);

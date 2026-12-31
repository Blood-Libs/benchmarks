#!/usr/bin/env node
// Deterministic generator for 284-osc-wire benchmark fixture ("OSC1")
// + independent JS BigInt/DataView OSC 1.0/1.1 parity oracle matching `rosc 0.11.4`.
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(__dirname, 'fixture.bin');

const TOTAL_COUNT = 1_500;
const VALID_TARGET = 1_425;
const INVALID_TARGET = 75;
const MAX_PACKET_BYTES = 2048;

// Mulberry32 deterministic PRNG (no Math.random, no wall clock).
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return (t ^ (t >>> 14)) >>> 0;
  };
}

const rng = mulberry32(0x2840_5c01);
const pick = (arr) => arr[rng() % arr.length];
const randInt = (lo, hi) => lo + (rng() % (hi - lo + 1));

// ---------------------------------------------------------------------------
// Canonical OSC 1.0 / 1.1 Wire Encoder (matching `rosc 0.11.4`)
// ---------------------------------------------------------------------------

function padStringLen(n) {
  return (n + 4) & ~3;
}

function padBlobLen(n) {
  return (n + 3) & ~3;
}

function encodeOscString(s) {
  const raw = Buffer.from(s, 'utf8');
  const padded = padStringLen(raw.length);
  const out = Buffer.alloc(padded);
  raw.copy(out, 0);
  return out;
}

function collectArgTags(args, parts) {
  for (const a of args) {
    switch (a.kind) {
      case 'i': parts.push('i'); break;
      case 'f': parts.push('f'); break;
      case 's': parts.push('s'); break;
      case 'b': parts.push('b'); break;
      case 'h': parts.push('h'); break;
      case 't': parts.push('t'); break;
      case 'd': parts.push('d'); break;
      case 'c': parts.push('c'); break;
      case 'r': parts.push('r'); break;
      case 'm': parts.push('m'); break;
      case 'T': parts.push('T'); break;
      case 'F': parts.push('F'); break;
      case 'N': parts.push('N'); break;
      case 'I': parts.push('I'); break;
      case 'arr':
        parts.push('[');
        collectArgTags(a.items, parts);
        parts.push(']');
        break;
      default:
        throw new Error(`Unknown arg kind: ${a.kind}`);
    }
  }
}

function collectArgData(args, chunks) {
  for (const a of args) {
    switch (a.kind) {
      case 'i': {
        const b = Buffer.alloc(4);
        b.writeInt32BE(a.v, 0);
        chunks.push(b);
        break;
      }
      case 'f': {
        const b = Buffer.alloc(4);
        b.writeFloatBE(a.v, 0);
        chunks.push(b);
        break;
      }
      case 's': {
        chunks.push(encodeOscString(a.v));
        break;
      }
      case 'b': {
        const padded = padBlobLen(a.v.length);
        const b = Buffer.alloc(4 + padded);
        b.writeUInt32BE(a.v.length, 0);
        a.v.copy(b, 4);
        chunks.push(b);
        break;
      }
      case 'h': {
        const b = Buffer.alloc(8);
        b.writeBigInt64BE(a.v, 0);
        chunks.push(b);
        break;
      }
      case 't': {
        const b = Buffer.alloc(8);
        b.writeUInt32BE(a.sec >>> 0, 0);
        b.writeUInt32BE(a.frac >>> 0, 4);
        chunks.push(b);
        break;
      }
      case 'd': {
        const b = Buffer.alloc(8);
        b.writeDoubleBE(a.v, 0);
        chunks.push(b);
        break;
      }
      case 'c': {
        const b = Buffer.alloc(4);
        b.writeUInt32BE(a.v >>> 0, 0);
        chunks.push(b);
        break;
      }
      case 'r': {
        chunks.push(Buffer.from([a.r & 0xff, a.g & 0xff, a.b & 0xff, a.a & 0xff]));
        break;
      }
      case 'm': {
        chunks.push(Buffer.from([a.port & 0xff, a.status & 0xff, a.d1 & 0xff, a.d2 & 0xff]));
        break;
      }
      case 'T':
      case 'F':
      case 'N':
      case 'I':
        break;
      case 'arr':
        collectArgData(a.items, chunks);
        break;
      default:
        throw new Error(`Unknown arg kind: ${a.kind}`);
    }
  }
}

function encodeMessage(addr, args) {
  const chunks = [encodeOscString(addr)];
  const tagChars = [','];
  collectArgTags(args, tagChars);
  chunks.push(encodeOscString(tagChars.join('')));
  collectArgData(args, chunks);
  return Buffer.concat(chunks);
}

function encodeBundle(sec, frac, elements) {
  const header = Buffer.alloc(16);
  header.write('#bundle\0', 0, 8, 'ascii');
  header.writeUInt32BE(sec >>> 0, 8);
  header.writeUInt32BE(frac >>> 0, 12);
  const chunks = [header];
  for (const elem of elements) {
    const lenBuf = Buffer.alloc(4);
    lenBuf.writeUInt32BE(elem.length >>> 0, 0);
    chunks.push(lenBuf, elem);
  }
  return Buffer.concat(chunks);
}

// ---------------------------------------------------------------------------
// Independent Strict Decoder + FNV-1a Oracle (matches `rosc 0.11.4` & `osc_wire`)
// ---------------------------------------------------------------------------

const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const REJECTED = 0xdeadbeefdeadbeefn;
const MASK64 = (1n << 64n) - 1n;

const mix = (h, v) => ((h ^ v) * FNV_PRIME) & MASK64;
const foldBytes = (h, buf, start = 0, end = buf.length) => {
  for (let i = start; i < end; i++) {
    h = ((h ^ BigInt(buf[i])) * FNV_PRIME) & MASK64;
  }
  return h;
};

const UTF8_STRICT = new TextDecoder('utf-8', { fatal: true });

function readOscString(buf, pos, end) {
  if (pos >= end) return null;
  let nul = pos;
  while (nul < end && buf[nul] !== 0) nul++;
  if (nul >= end) return null;
  const slen = nul - pos;
  const padded = padStringLen(slen);
  if (end - pos < padded) return null;
  for (let p = nul + 1; p < pos + padded; p++) {
    if (buf[p] !== 0) return null;
  }
  const slice = buf.subarray(pos, nul);
  try {
    UTF8_STRICT.decode(slice);
  } catch {
    return null;
  }
  return { slice, nextPos: pos + padded };
}

function oracleVisitPacket(buf, h0, depth) {
  if (depth > 32) return null;
  const end = buf.length;
  if (end === 0) return null;

  if (buf[0] === 0x2f) {
    // Message
    const addr = readOscString(buf, 0, end);
    if (!addr) return null;
    const tags = readOscString(buf, addr.nextPos, end);
    if (!tags || tags.slice.length === 0 || tags.slice[0] !== 0x2c) return null;

    let h = mix(h0, 0x4dn); // 'M'
    h = mix(h, BigInt(addr.slice.length));
    h = foldBytes(h, addr.slice);

    let pos = tags.nextPos;
    let arrDepth = 0;
    for (let ti = 1; ti < tags.slice.length; ti++) {
      const tag = tags.slice[ti];
      if (tag === 0x5b) {
        arrDepth++;
        if (arrDepth > 32) return null;
        h = mix(h, 0x5bn);
        continue;
      }
      if (tag === 0x5d) {
        if (arrDepth === 0) return null;
        arrDepth--;
        h = mix(h, 0x5dn);
        continue;
      }
      switch (tag) {
        case 0x69: { // 'i'
          if (end - pos < 4) return null;
          const u = buf.readUInt32BE(pos);
          pos += 4;
          h = mix(mix(h, 0x69n), BigInt(u));
          break;
        }
        case 0x66: { // 'f'
          if (end - pos < 4) return null;
          const bits = buf.readUInt32BE(pos);
          pos += 4;
          h = mix(mix(h, 0x66n), BigInt(bits));
          break;
        }
        case 0x73: { // 's'
          const s = readOscString(buf, pos, end);
          if (!s) return null;
          pos = s.nextPos;
          h = mix(mix(h, 0x73n), BigInt(s.slice.length));
          h = foldBytes(h, s.slice);
          break;
        }
        case 0x62: { // 'b'
          if (end - pos < 4) return null;
          const blen = buf.readUInt32BE(pos);
          if (blen > 0x7fffffff) return null;
          const padded = padBlobLen(blen);
          if (end - (pos + 4) < padded) return null;
          for (let p = pos + 4 + blen; p < pos + 4 + padded; p++) {
            if (buf[p] !== 0) return null;
          }
          const bslice = buf.subarray(pos + 4, pos + 4 + blen);
          pos += 4 + padded;
          h = mix(mix(h, 0x62n), BigInt(blen));
          h = foldBytes(h, bslice);
          break;
        }
        case 0x68: { // 'h'
          if (end - pos < 8) return null;
          const u = buf.readBigUInt64BE(pos);
          pos += 8;
          h = mix(mix(h, 0x68n), u);
          break;
        }
        case 0x64: { // 'd'
          if (end - pos < 8) return null;
          const bits = buf.readBigUInt64BE(pos);
          pos += 8;
          h = mix(mix(h, 0x64n), bits);
          break;
        }
        case 0x74: { // 't'
          if (end - pos < 8) return null;
          const sec = buf.readUInt32BE(pos);
          const frac = buf.readUInt32BE(pos + 4);
          pos += 8;
          h = mix(mix(mix(h, 0x74n), BigInt(sec)), BigInt(frac));
          break;
        }
        case 0x63: { // 'c'
          if (end - pos < 4) return null;
          const cp = buf.readUInt32BE(pos);
          if (cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) return null;
          pos += 4;
          h = mix(mix(h, 0x63n), BigInt(cp));
          break;
        }
        case 0x72: { // 'r'
          if (end - pos < 4) return null;
          const u = buf.readUInt32BE(pos);
          pos += 4;
          h = mix(mix(h, 0x72n), BigInt(u));
          break;
        }
        case 0x6d: { // 'm'
          if (end - pos < 4) return null;
          const u = buf.readUInt32BE(pos);
          pos += 4;
          h = mix(mix(h, 0x6dn), BigInt(u));
          break;
        }
        case 0x54: h = mix(h, 0x54n); break; // 'T'
        case 0x46: h = mix(h, 0x46n); break; // 'F'
        case 0x4e: h = mix(h, 0x4en); break; // 'N'
        case 0x49: h = mix(h, 0x49n); break; // 'I'
        default:
          return null;
      }
    }
    if (arrDepth !== 0 || pos !== end) return null;
    return h;
  }

  if (buf[0] === 0x23) {
    // Bundle
    if (end < 16) return null;
    if (buf.subarray(0, 8).toString('ascii') !== '#bundle\0') return null;
    const sec = buf.readUInt32BE(8);
    const frac = buf.readUInt32BE(12);
    let h = mix(mix(mix(h0, 0x42n), BigInt(sec)), BigInt(frac));
    let pos = 16;
    while (pos < end) {
      if (end - pos < 4) return null;
      const elen = buf.readUInt32BE(pos);
      if (elen === 0 || elen > 0x7fffffff || elen > end - (pos + 4)) return null;
      const child = buf.subarray(pos + 4, pos + 4 + elen);
      pos += 4 + elen;
      const nextH = oracleVisitPacket(child, h, depth + 1);
      if (nextH === null) return null;
      h = nextH;
    }
    return mix(h, 0x45n); // 'E'
  }

  return null;
}

// ---------------------------------------------------------------------------
// Realistic DAW / Synth / MIDI / Lighting / Spatial Audio OSC Generator
// ---------------------------------------------------------------------------

const ADDRESSES = [
  '/mixer/channel/1/fader',
  '/mixer/channel/2/pan',
  '/mixer/channel/3/mute',
  '/mixer/master/bus/eq',
  '/synth/osc/1/freq',
  '/synth/osc/2/detune',
  '/synth/filter/cutoff',
  '/synth/env/adsr',
  '/daw/transport/play',
  '/daw/transport/tempo',
  '/daw/track/12/clip/launch',
  '/midi/port/0/note_on',
  '/midi/port/1/cc',
  '/dmx/universe/1/fixture/4/rgbw',
  '/dmx/scene/recall',
  '/spatial/source/7/xyz',
  '/spatial/listener/pose',
  '/fx/reverb/params',
  '/fx/delay/sync',
  '/telemetry/audio/dsp_load',
  '/view/1',
  '/a',
  '/osc/1/phase',
  '/sampler/pad/16/trigger',
];

const LABELS = [
  '',
  'a',
  'ok',
  'saw',
  'sine',
  'pulse',
  'Kick01',
  'Lead-A4',
  'WarmPad',
  'HallReverb',
  'SubBass_808',
  'StageLeft_DMX',
  'Channel-Strip-04',
  'MasterLimiter_v2',
  'AmbisonicsOrder3',
  'Synth-日本語-01',
];

const VALID_CHARS = [0x41, 0x63, 0x7a, 0x30, 0x2b, 0x00e9, 0x03b1, 0x1f3b5];

function genScalarArg() {
  const k = rng() % 14;
  switch (k) {
    case 0: return { kind: 'i', v: (rng() | 0) };
    case 1: {
      const steps = randInt(-4096, 4096);
      return { kind: 'f', v: Math.fround(steps / 64.0) };
    }
    case 2: return { kind: 's', v: pick(LABELS) };
    case 3: {
      const blen = randInt(0, 28);
      const b = Buffer.alloc(blen);
      for (let i = 0; i < blen; i++) b[i] = rng() & 0xff;
      return { kind: 'b', v: b };
    }
    case 4: {
      const hi = BigInt(rng() | 0);
      const lo = BigInt(rng() >>> 0);
      return { kind: 'h', v: (hi << 32n) | lo };
    }
    case 5: return { kind: 't', sec: (2_208_988_800 + randInt(0, 1_800_000_000)) >>> 0, frac: rng() >>> 0 };
    case 6: {
      const steps = randInt(-100_000, 100_000);
      return { kind: 'd', v: steps / 1024.0 };
    }
    case 7: return { kind: 'c', v: pick(VALID_CHARS) };
    case 8: return { kind: 'r', r: rng() & 0xff, g: rng() & 0xff, b: rng() & 0xff, a: rng() & 0xff };
    case 9: return { kind: 'm', port: rng() & 0x0f, status: 0x80 | ((rng() % 7) << 4) | (rng() & 0x0f), d1: rng() & 0x7f, d2: rng() & 0x7f };
    case 10: return { kind: 'T' };
    case 11: return { kind: 'F' };
    case 12: return { kind: 'N' };
    default: return { kind: 'I' };
  }
}

function genMessage(maxArgs = 8, allowArrays = true) {
  const addr = pick(ADDRESSES);
  const argc = randInt(0, maxArgs);
  const args = [];
  for (let i = 0; i < argc; i++) {
    if (allowArrays && rng() % 7 === 0) {
      const alen = randInt(0, 4);
      const items = [];
      for (let j = 0; j < alen; j++) {
        if (rng() % 5 === 0) {
          const inner = [genScalarArg(), genScalarArg()];
          items.push({ kind: 'arr', items: inner });
        } else {
          items.push(genScalarArg());
        }
      }
      args.push({ kind: 'arr', items });
    } else {
      args.push(genScalarArg());
    }
  }
  return encodeMessage(addr, args);
}

const validPackets = [];

// 1. Curated golden packets from `rosc 0.11.4`
validPackets.push(Buffer.from('2f736f6d652f6164647200002c000000', 'hex'));
validPackets.push(Buffer.from(
  '2f616e6f746865722f616464726573732f3100002c69686664737362746346544e496d725b695b64645d735d0000000000000004000000000000002a40490fda400921fb54442eea54686973206973206120737472696e672e00000054686973206973206120737472696e6720746f6f2e00000000000003010203000000007b000001c80000006304292a81ffc02a0d0000002a3ff3ae147ae147ae4009ae147ae147ae59617900',
  'hex',
));
validPackets.push(Buffer.from('2362756e646c65000000000400000002', 'hex'));
validPackets.push(Buffer.from(
  '2362756e646c6500000004d2000010e10000000c2f766965772f31002c000000000000202f6d697865722f6368616e6e656c2f312f616d70000000002c6600003f666666000000442362756e646c65000000162e0000223d000000142f6f73632f312f66726571002c690000000001b8000000182f6f73632f312f7068617365000000002c660000becccccd',
  'hex',
));
validPackets.push(Buffer.from([
  35, 98, 117, 110, 100, 108, 101, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 52,
  47, 79, 83, 67, 73, 76, 76, 65, 84, 79, 82, 83, 47, 79, 83, 67, 50, 47,
  65, 68, 83, 82, 47, 122, 0, 0, 0, 0, 44, 102, 102, 102, 102, 0, 0, 0,
  0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
]));

// 2. Diverse generated DAW / synth / MIDI / lighting messages & nested bundles
while (validPackets.length < VALID_TARGET) {
  const mode = rng() % 10;
  let pkt;
  if (mode <= 3) {
    // Rich mixed-type message (6..12 args, with occasional nested arrays)
    pkt = genMessage(randInt(6, 12), true);
  } else if (mode === 4) {
    // High-density synth/spatial float + MIDI + RGBA telemetry message
    pkt = encodeMessage(pick(ADDRESSES), [
      { kind: 'i', v: randInt(0, 127) },
      { kind: 'f', v: Math.fround(randInt(-1000, 1000) / 100.0) },
      { kind: 'f', v: Math.fround(randInt(-1000, 1000) / 100.0) },
      { kind: 'd', v: randInt(-50000, 50000) / 1024.0 },
      { kind: 'm', port: rng() & 7, status: 0x90 | (rng() & 15), d1: rng() & 127, d2: rng() & 127 },
      { kind: 'r', r: rng() & 255, g: rng() & 255, b: rng() & 255, a: 255 },
      { kind: 't', sec: (3_800_000_000 + randInt(0, 50_000_000)) >>> 0, frac: rng() >>> 0 },
      { kind: 's', v: pick(LABELS) },
      { kind: 'T' },
    ]);
  } else if (mode === 5) {
    // Blob + string heavy audio/SysEx/preset payload
    const blen = randInt(24, 144);
    const b = Buffer.alloc(blen);
    for (let i = 0; i < blen; i++) b[i] = rng() & 0xff;
    pkt = encodeMessage('/sampler/preset/upload', [
      { kind: 's', v: pick(LABELS) },
      { kind: 'b', v: b },
      { kind: 'h', v: BigInt(rng()) * 1_000_000n },
      { kind: 'c', v: pick(VALID_CHARS) },
    ]);
  } else if (mode <= 7) {
    // 1-level #bundle with 3..5 messages
    const nElem = randInt(3, 5);
    const elems = [];
    for (let e = 0; e < nElem; e++) elems.push(genMessage(6, true));
    const imm = (rng() & 3) === 0;
    pkt = encodeBundle(imm ? 0 : (3_900_000_000 + randInt(0, 999_999)) >>> 0, imm ? 1 : rng() >>> 0, elems);
  } else {
    // 2-level nested #bundle (top bundle contains messages + 1 nested sub-bundle)
    const subElems = [genMessage(5, false), genMessage(5, true), genMessage(4, false)];
    const subBundle = encodeBundle((3_900_000_000 + randInt(0, 999_999)) >>> 0, rng() >>> 0, subElems);
    const topElems = [genMessage(5, true), subBundle, genMessage(4, true)];
    pkt = encodeBundle(0, 1, topElems);
  }

  if (pkt.length <= MAX_PACKET_BYTES && oracleVisitPacket(pkt, FNV_OFFSET, 0) !== null) {
    validPackets.push(pkt);
  }
}

// 3. Malformed / truncated packets (5% = 70 packets, ALL rejected by BOTH `rosc 0.11.4` and `osc_wire`)
const invalidPackets = [];
const curatedInvalid = [
  Buffer.alloc(0), // empty packet
  Buffer.from([0x61, 0x62, 0x00, 0x00, 0x2c, 0x00, 0x00, 0x00]), // bad addr (no leading '/')
  Buffer.from([0x23, 0x62, 0x6f, 0x67, 0x75, 0x73, 0x00, 0x00, 0, 0, 0, 0, 0, 0, 0, 1]), // bad #bundle tag
  Buffer.from([0x2f, 0x61, 0x00, 0x00, 0x2c, 0x78, 0x00, 0x00]), // unknown tag 'x'
  Buffer.from([0x2f, 0x61, 0x00, 0x00, 0x2c, 0x5d, 0x00, 0x00]), // unmatched ']'
  Buffer.from([0x2f, 0xff, 0x00, 0x00, 0x2c, 0x00, 0x00, 0x00]), // invalid UTF-8 address
  Buffer.from([0x2f, 0x61, 0x00, 0x00, 0x2c, 0x63, 0x00, 0x00, 0x00, 0x00, 0xd8, 0x00]), // surrogate char
  Buffer.from([0x2f, 0x61, 0x00, 0x00, 0x2c, 0x63, 0x00, 0x00, 0x00, 0x11, 0x00, 0x00]), // char > 0x10FFFF
  Buffer.from([0x2f, 0x61, 0x00, 0x00, 0x2c, 0x62, 0x00, 0x00, 0x80, 0x00, 0x00, 0x05]), // negative blob len
  Buffer.from([0x23, 0x62, 0x75, 0x6e, 0x64, 0x6c, 0x65, 0x00, 0, 0, 0, 1]), // truncated bundle timetag
  Buffer.from([0x23, 0x62, 0x75, 0x6e, 0x64, 0x6c, 0x65, 0x00, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 80, 0x2f, 0x61, 0, 0]), // truncated bundle element
  Buffer.from([0x2f, 0x61, 0x00, 0x00, 0x2c, 0x00, 0x00, 0x00, 0xde, 0xad, 0xbe, 0xef]), // trailing garbage
];
for (const b of curatedInvalid) invalidPackets.push(b);

while (invalidPackets.length < INVALID_TARGET) {
  const kind = rng() % 6;
  let bad;
  if (kind === 0) {
    // Truncate a valid message mid-payload
    const base = genMessage(randInt(3, 6), false);
    const cut = randInt(1, Math.max(1, base.length - 1));
    bad = base.subarray(0, cut);
  } else if (kind === 1) {
    // Truncate a valid bundle mid-element
    const base = encodeBundle(0, 1, [genMessage(3, false), genMessage(3, false)]);
    const cut = randInt(17, base.length - 1);
    bad = base.subarray(0, cut);
  } else if (kind === 2) {
    // Unknown type tag inside otherwise valid message
    const badTag = pick([0x78, 0x79, 0x7a, 0x51, 0x57, 0x3f]);
    bad = Buffer.from([0x2f, 0x62, 0x61, 0x64, 0x00, 0x00, 0x00, 0x00, 0x2c, 0x69, badTag, 0x00, 0, 0, 0, 42]);
  } else if (kind === 3) {
    // Trailing garbage appended to valid message
    const base = genMessage(2, false);
    bad = Buffer.concat([base, Buffer.from([0xaa, 0xbb, 0xcc, 0xdd])]);
  } else if (kind === 4) {
    // Invalid UTF-8 inside string argument
    bad = Buffer.from([
      0x2f, 0x75, 0x74, 0x66, 0x00, 0x00, 0x00, 0x00,
      0x2c, 0x73, 0x00, 0x00,
      0xc0, 0xaf, 0xfe, 0x00,
    ]);
  } else {
    // Declared blob size larger than remaining bytes
    bad = Buffer.from([
      0x2f, 0x62, 0x6c, 0x6f, 0x62, 0x00, 0x00, 0x00,
      0x2c, 0x62, 0x00, 0x00,
      0x00, 0x00, 0x00, 0x40,
      0x01, 0x02, 0x03, 0x04,
    ]);
  }
  if (oracleVisitPacket(bad, FNV_OFFSET, 0) === null) {
    invalidPackets.push(Buffer.from(bad));
  }
}

// Combine and deterministically Fisher-Yates shuffle all records
const allPackets = [...validPackets, ...invalidPackets];
if (allPackets.length !== TOTAL_COUNT) {
  throw new Error(`Expected ${TOTAL_COUNT} packets, got ${allPackets.length}`);
}
for (let i = allPackets.length - 1; i > 0; i--) {
  const j = rng() % (i + 1);
  const tmp = allPackets[i];
  allPackets[i] = allPackets[j];
  allPackets[j] = tmp;
}

// Encode binary fixture "OSC1"
const header = Buffer.alloc(16);
header.write('OSC1', 0, 4, 'ascii');
header.writeUInt32LE(TOTAL_COUNT, 4);
header.writeUInt32LE(VALID_TARGET, 8);
header.writeUInt32LE(0, 12);

const chunks = [header];
for (const pkt of allPackets) {
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32LE(pkt.length >>> 0, 0);
  chunks.push(lenBuf, pkt);
}
const fixture = Buffer.concat(chunks);
writeFileSync(OUT_PATH, fixture);

// Compute independent FNV-1a 64-bit checksum matching kernel.blood & kernel.rs
let h = FNV_OFFSET;
let okCount = 0n;
let errCount = 0n;

for (const pkt of allPackets) {
  const nextH = oracleVisitPacket(pkt, mix(h, 1n), 0);
  if (nextH !== null) {
    okCount += 1n;
    // Valid canonical packets re-encode byte-for-byte identically
    h = foldBytes(mix(nextH, BigInt(pkt.length)), pkt);
  } else {
    errCount += 1n;
    h = mix(h, 0n);
  }
}

if (okCount !== BigInt(VALID_TARGET) || errCount !== BigInt(INVALID_TARGET)) {
  throw new Error(`Counts mismatch: ok=${okCount}, err=${errCount}`);
}
h = mix(mix(h, okCount), errCount);
if (h === REJECTED) h ^= 1n;

const sha256 = createHash('sha256').update(fixture).digest('hex');
console.log(
  JSON.stringify(
    {
      fixture: OUT_PATH,
      bytes: fixture.length,
      kib: Number((fixture.length / 1024).toFixed(2)),
      sha256,
      entries: TOTAL_COUNT,
      valid: Number(okCount),
      invalid: Number(errCount),
      checksum_hex: '0x' + h.toString(16).padStart(16, '0'),
      checksum_dec: h.toString(10),
    },
    null,
    2,
  ),
);

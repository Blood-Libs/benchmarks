#!/usr/bin/env node
// Deterministic generator for _bench/80-midly/fixture.bin
// Generates 32 realistic SMF Format 1 multi-track .mid files with Running Status,
// VLQ deltas (1..3 bytes), all Channel Voice events, SysEx/Escape, and SMF Meta-Events,
// framed as [len: u32 LE][smf_bytes: len] (~130 KB total), plus an independent SMF parser oracle (--oracle).

import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(__dirname, 'fixture.bin');

function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pushU16BE(arr, v) {
  arr.push((v >>> 8) & 0xff, v & 0xff);
}
function pushU32BE(arr, v) {
  arr.push((v >>> 24) & 0xff, (v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff);
}
function pushVLQ(arr, val) {
  let v = val >>> 0;
  const bytes = [v & 0x7f];
  v >>>= 7;
  while (v > 0) {
    bytes.push((v & 0x7f) | 0x80);
    v >>>= 7;
  }
  for (let i = bytes.length - 1; i >= 0; i--) arr.push(bytes[i]);
}
function pushStrBytes(arr, s) {
  const b = Buffer.from(s, 'utf8');
  pushVLQ(arr, b.length);
  for (let i = 0; i < b.length; i++) arr.push(b[i]);
}

function encodeTrack(events, useRunningStatus) {
  const body = [];
  let rs = -1;
  for (const ev of events) {
    pushVLQ(body, ev.delta);
    if (ev.type === 'midi') {
      const status = (ev.statusHi << 4) | (ev.ch & 0x0f);
      if (!useRunningStatus || rs !== status) {
        body.push(status);
        rs = status;
      }
      for (const d of ev.data) body.push(d & 0x7f);
    } else if (ev.type === 'sysex') {
      rs = -1;
      body.push(0xf0);
      pushVLQ(body, ev.bytes.length);
      for (const b of ev.bytes) body.push(b & 0xff);
    } else if (ev.type === 'escape') {
      rs = -1;
      body.push(0xf7);
      pushVLQ(body, ev.bytes.length);
      for (const b of ev.bytes) body.push(b & 0xff);
    } else if (ev.type === 'meta') {
      rs = -1;
      body.push(0xff, ev.kind & 0xff);
      pushVLQ(body, ev.bytes.length);
      for (const b of ev.bytes) body.push(b & 0xff);
    }
  }
  const chunk = [0x4d, 0x54, 0x72, 0x6b]; // MTrk
  pushU32BE(chunk, body.length);
  for (let i = 0; i < body.length; i++) chunk.push(body[i]);
  return chunk;
}

const PPQNS = [96, 192, 240, 384, 480, 960];
const INSTRUMENTS = ['Acoustic Piano', 'Electric Bass', 'Synth Lead', 'String Ensemble', 'Brass Section', 'Percussion'];
const SCALES = [
  [0, 2, 4, 5, 7, 9, 11],
  [0, 2, 3, 5, 7, 8, 10],
  [0, 2, 4, 7, 9, 12, 14],
];

function buildSmf(songIdx, rng) {
  const rint = (lo, hi) => lo + Math.floor(rng() * (hi - lo + 1));
  const ppqn = PPQNS[songIdx % PPQNS.length];
  const nMusTracks = 4 + (songIdx % 3); // 4..6 musical tracks + 1 conductor = 5..7 tracks
  const tracks = [];

  // Track 0: Conductor track (TrackName, Copyright, Tempo changes, TimeSignature, KeySignature, Marker, SysEx, EndOfTrack)
  const cond = [];
  cond.push({ type: 'meta', delta: 0, kind: 0x03, bytes: [...Buffer.from(`Conductor #${songIdx + 1}`)] });
  cond.push({ type: 'meta', delta: 0, kind: 0x02, bytes: [...Buffer.from('Deterministic MIDI Corpus')] });
  const initTempo = 350000 + rint(0, 250000); // ~100..171 BPM
  cond.push({
    type: 'meta',
    delta: 0,
    kind: 0x51,
    bytes: [(initTempo >>> 16) & 0xff, (initTempo >>> 8) & 0xff, initTempo & 0xff],
  });
  const tsNum = [3, 4, 5, 6, 7][songIdx % 5];
  const tsDen = [2, 2, 3][songIdx % 3];
  cond.push({ type: 'meta', delta: 0, kind: 0x58, bytes: [tsNum, tsDen, 24, 8] });
  const sharpsFlats = (songIdx % 11) - 5; // -5..+5 (signed i8!)
  const isMinor = (songIdx & 1) === 1 ? 1 : 0;
  cond.push({ type: 'meta', delta: 0, kind: 0x59, bytes: [sharpsFlats & 0xff, isMinor] });
  // GM System On SysEx (ends with 0xF7)
  cond.push({ type: 'sysex', delta: 12, bytes: [0x7e, 0x7f, 0x09, 0x01, 0xf7] });
  // Escape continuation packet
  cond.push({ type: 'escape', delta: 24, bytes: [0x41, 0x10, 0x42, 0x12, 0xf7] });
  // Mid-song tempo & marker changes with multi-byte VLQ deltas
  for (let m = 1; m <= 4; m++) {
    const tempo = 380000 + rint(0, 220000);
    cond.push({
      type: 'meta',
      delta: 1920 * m + rint(0, 300),
      kind: 0x51,
      bytes: [(tempo >>> 16) & 0xff, (tempo >>> 8) & 0xff, tempo & 0xff],
    });
    cond.push({ type: 'meta', delta: 0, kind: 0x06, bytes: [...Buffer.from(`Section ${m}`)] });
  }
  cond.push({ type: 'meta', delta: 480, kind: 0x2f, bytes: [] });
  tracks.push(encodeTrack(cond, true));

  // Musical tracks with heavy Running Status bursts & diverse Channel Voice events
  const scale = SCALES[songIdx % SCALES.length];
  for (let t = 0; t < nMusTracks; t++) {
    const ch = (t === nMusTracks - 1) ? 9 : (t + songIdx) % 15; // include percussion ch 9
    const evs = [];
    evs.push({ type: 'meta', delta: 0, kind: 0x03, bytes: [...Buffer.from(`Track ${t + 1} Ch${ch}`)] });
    evs.push({ type: 'meta', delta: 0, kind: 0x04, bytes: [...Buffer.from(INSTRUMENTS[t % INSTRUMENTS.length])] });
    evs.push({ type: 'meta', delta: 0, kind: 0x20, bytes: [ch] });
    evs.push({ type: 'midi', delta: 0, statusHi: 0xc, ch, data: [rint(0, 127)] }); // ProgramChange
    // Initial controllers (Volume CC7, Pan CC10, Expression CC11) -> triggers Running Status!
    evs.push({ type: 'midi', delta: 0, statusHi: 0xb, ch, data: [7, rint(80, 127)] });
    evs.push({ type: 'midi', delta: 0, statusHi: 0xb, ch, data: [10, rint(20, 108)] });
    evs.push({ type: 'midi', delta: 0, statusHi: 0xb, ch, data: [11, rint(90, 127)] });

    const noteCount = 52 + (songIdx % 7) * 4;
    for (let k = 0; k < noteCount; k++) {
      const baseOct = 36 + (t % 4) * 12;
      const key = Math.min(127, baseOct + scale[k % scale.length] + (rint(0, 1) * 12));
      const vel = rint(45, 127);
      const dt = (k % 13 === 0) ? rint(200, 18000) : rint(0, 240); // exercises 1-, 2-, and 3-byte VLQ
      // NoteOn
      evs.push({ type: 'midi', delta: dt, statusHi: 0x9, ch, data: [key, vel] });
      // Occasionally emit chord NoteOn immediately (Running Status!)
      if ((k & 3) === 0) {
        const key2 = Math.min(127, key + 4);
        evs.push({ type: 'midi', delta: 0, statusHi: 0x9, ch, data: [key2, Math.max(1, vel - 12)] });
        // NoteOff via NoteOn vel=0 (classic Running Status idiom!)
        evs.push({ type: 'midi', delta: rint(60, 180), statusHi: 0x9, ch, data: [key2, 0] });
      }
      // PitchBend / Controller / Aftertouch variety
      if (k % 7 === 0) {
        const bend = rint(0, 16383);
        evs.push({ type: 'midi', delta: rint(10, 40), statusHi: 0xe, ch, data: [bend & 0x7f, (bend >>> 7) & 0x7f] });
      } else if (k % 9 === 0) {
        evs.push({ type: 'midi', delta: rint(5, 30), statusHi: 0xa, ch, data: [key, rint(20, 110)] }); // Poly Aftertouch
      } else if (k % 11 === 0) {
        evs.push({ type: 'midi', delta: rint(5, 25), statusHi: 0xd, ch, data: [rint(30, 100)] }); // Channel Aftertouch
      } else if (k % 5 === 0) {
        evs.push({ type: 'midi', delta: rint(4, 20), statusHi: 0xb, ch, data: [64, (k & 1) ? 127 : 0] }); // Sustain pedal
      }
      if (k % 17 === 0) {
        evs.push({ type: 'meta', delta: 0, kind: 0x05, bytes: [...Buffer.from(`la${k}`)] }); // Lyric
      }
      // Explicit NoteOff
      evs.push({ type: 'midi', delta: rint(40, 200), statusHi: 0x8, ch, data: [key, rint(0, 64)] });
    }

    // Trailing SysEx on track 1
    if (t === 0) {
      evs.push({ type: 'sysex', delta: 16, bytes: [0x43, 0x10, 0x4c, 0x00, 0x00, 0x7e, 0x00, 0xf7] });
    }
    evs.push({ type: 'meta', delta: 120, kind: 0x2f, bytes: [] });
    // Mix Running Status enabled (most tracks) and explicit status bytes
    tracks.push(encodeTrack(evs, (t + songIdx) % 5 !== 0));
  }

  // Assemble MThd + MTrk chunks
  const out = [0x4d, 0x54, 0x68, 0x64]; // MThd
  pushU32BE(out, 6);
  pushU16BE(out, 1); // Format 1 (Parallel)
  pushU16BE(out, tracks.length);
  pushU16BE(out, ppqn);
  for (const tr of tracks) {
    for (let i = 0; i < tr.length; i++) out.push(tr[i]);
  }
  return Buffer.from(out);
}

// --- Independent binary SMF parser oracle (verifies our wire bytes AND computes FNV-1a) ---
const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const MASK = (1n << 64n) - 1n;
const mix = (h, v) => ((h ^ BigInt(v)) * FNV_PRIME) & MASK;
function foldBytes(h, buf, start, end) {
  for (let i = start; i < end; i++) {
    h = ((h ^ BigInt(buf[i])) * FNV_PRIME) & MASK;
  }
  return h;
}

function readVLQ(buf, pos, end) {
  let val = 0;
  for (let i = 0; i < 4; i++) {
    if (pos >= end) throw new Error('vlq eof');
    const b = buf[pos++];
    val = (val << 7) | (b & 0x7f);
    if ((b & 0x80) === 0) return [val, pos];
  }
  throw new Error('vlq too long');
}

function oracleFoldSmf(h, buf) {
  if (buf.subarray(0, 4).toString('ascii') !== 'MThd') throw new Error('bad MThd');
  const hlen = buf.readUInt32BE(4);
  const fmt = buf.readUInt16BE(8);
  const timingRaw = buf.readUInt16BE(12);
  h = mix(h, fmt);
  if (timingRaw & 0x8000) {
    const fps = (256 - ((timingRaw >>> 8) & 0xff)) & 0xff;
    const sub = timingRaw & 0xff;
    h = mix(h, 1);
    h = mix(h, fps);
    h = mix(h, sub);
  } else {
    h = mix(h, 0);
    h = mix(h, timingRaw & 0x7fff);
  }

  let pos = 8 + hlen;
  const tracks = [];
  while (pos + 8 <= buf.length) {
    const tag = buf.subarray(pos, pos + 4).toString('ascii');
    const clen = buf.readUInt32BE(pos + 4);
    const start = pos + 8;
    const end = Math.min(buf.length, start + clen);
    if (tag === 'MTrk') {
      tracks.push([start, end]);
    }
    pos = end;
  }

  h = mix(h, tracks.length);
  let totalEvents = 0;

  for (const [tStart, tEnd] of tracks) {
    let p = tStart;
    let rs = -1;
    const parsedEvents = [];
    while (p < tEnd) {
      const [delta, p1] = readVLQ(buf, p, tEnd);
      p = p1;
      let status = buf[p];
      if (status < 0x80) {
        if (rs < 0) throw new Error('missing running status');
        status = rs;
      } else {
        p++;
      }
      if (status >= 0x80 && status <= 0xef) {
        rs = status;
        const hi = status >>> 4;
        const ch = status & 0x0f;
        const d0 = buf[p++] & 0x7f;
        let d1 = 0;
        if (hi !== 0xc && hi !== 0xd) d1 = buf[p++] & 0x7f;
        parsedEvents.push({ delta, kind: 'midi', hi, ch, d0, d1 });
      } else if (status === 0xf0 || status === 0xf7) {
        rs = -1;
        const [len, p2] = readVLQ(buf, p, tEnd);
        p = p2;
        parsedEvents.push({ delta, kind: status === 0xf0 ? 'sysex' : 'escape', s: p, e: p + len });
        p += len;
      } else if (status === 0xff) {
        rs = -1;
        const mkind = buf[p++];
        const [len, p2] = readVLQ(buf, p, tEnd);
        p = p2;
        parsedEvents.push({ delta, kind: 'meta', mkind, s: p, e: p + len });
        p += len;
      } else {
        throw new Error(`unexpected status ${status}`);
      }
    }

    h = mix(h, parsedEvents.length);
    for (const ev of parsedEvents) {
      totalEvents++;
      h = mix(h, ev.delta);
      if (ev.kind === 'midi') {
        h = mix(h, 1);
        h = mix(h, ev.ch);
        if (ev.hi === 0x8) {
          h = mix(h, 1); h = mix(h, ev.d0); h = mix(h, ev.d1);
        } else if (ev.hi === 0x9) {
          h = mix(h, 2); h = mix(h, ev.d0); h = mix(h, ev.d1);
        } else if (ev.hi === 0xa) {
          h = mix(h, 3); h = mix(h, ev.d0); h = mix(h, ev.d1);
        } else if (ev.hi === 0xb) {
          h = mix(h, 4); h = mix(h, ev.d0); h = mix(h, ev.d1);
        } else if (ev.hi === 0xc) {
          h = mix(h, 5); h = mix(h, ev.d0);
        } else if (ev.hi === 0xd) {
          h = mix(h, 6); h = mix(h, ev.d0);
        } else if (ev.hi === 0xe) {
          const bendRaw = (ev.d1 << 7) | ev.d0;
          h = mix(h, 7); h = mix(h, bendRaw);
        }
      } else if (ev.kind === 'sysex') {
        h = mix(h, 2);
        h = mix(h, ev.e - ev.s);
        h = foldBytes(h, buf, ev.s, ev.e);
      } else if (ev.kind === 'escape') {
        h = mix(h, 3);
        h = mix(h, ev.e - ev.s);
        h = foldBytes(h, buf, ev.s, ev.e);
      } else if (ev.kind === 'meta') {
        h = mix(h, 4);
        const len = ev.e - ev.s;
        if (ev.mkind === 0x00) {
          h = mix(h, 0);
          if (len >= 2) { h = mix(h, 1); h = mix(h, buf.readUInt16BE(ev.s)); }
          else { h = mix(h, 0); }
        } else if (ev.mkind >= 0x01 && ev.mkind <= 0x09) {
          h = mix(h, ev.mkind);
          h = mix(h, len);
          h = foldBytes(h, buf, ev.s, ev.e);
        } else if (ev.mkind === 0x20) {
          h = mix(h, 10); h = mix(h, buf[ev.s] & 0x0f);
        } else if (ev.mkind === 0x21) {
          h = mix(h, 11); h = mix(h, buf[ev.s] & 0x7f);
        } else if (ev.mkind === 0x2f) {
          h = mix(h, 12);
        } else if (ev.mkind === 0x51) {
          const t24 = (buf[ev.s] << 16) | (buf[ev.s + 1] << 8) | buf[ev.s + 2];
          h = mix(h, 13); h = mix(h, t24);
        } else if (ev.mkind === 0x54) {
          const hr = buf[ev.s] & 0x1f;
          const fpsCode = (buf[ev.s] >>> 5) & 0x03;
          const fps = [24, 25, 29, 30][fpsCode];
          h = mix(h, 14);
          h = mix(h, hr); h = mix(h, buf[ev.s + 1]); h = mix(h, buf[ev.s + 2]);
          h = mix(h, buf[ev.s + 3]); h = mix(h, buf[ev.s + 4]); h = mix(h, fps);
        } else if (ev.mkind === 0x58) {
          h = mix(h, 15);
          h = mix(h, buf[ev.s]); h = mix(h, buf[ev.s + 1]);
          h = mix(h, buf[ev.s + 2]); h = mix(h, buf[ev.s + 3]);
        } else if (ev.mkind === 0x59) {
          h = mix(h, 16);
          h = mix(h, buf[ev.s]); // raw signed-byte bit pattern u8 (0..255)
          h = mix(h, buf[ev.s + 1] !== 0 ? 1 : 0);
        } else if (ev.mkind === 0x7f) {
          h = mix(h, 17);
          h = mix(h, len);
          h = foldBytes(h, buf, ev.s, ev.e);
        } else {
          h = mix(h, 18);
          h = mix(h, ev.mkind);
          h = mix(h, len);
          h = foldBytes(h, buf, ev.s, ev.e);
        }
      }
    }
  }
  return [mix(h, totalEvents), totalEvents];
}

const rng = mulberry32(0x8011d142);
const FILE_COUNT = 32;
const parts = [];
let oracleHash = FNV_OFFSET;
let grandTotalEvents = 0;

for (let i = 0; i < FILE_COUNT; i++) {
  const smf = buildSmf(i, rng);
  const hdr = Buffer.alloc(4);
  hdr.writeUInt32LE(smf.length, 0);
  parts.push(hdr, smf);
  const [nextH, evCnt] = oracleFoldSmf(oracleHash, smf);
  oracleHash = nextH;
  grandTotalEvents += evCnt;
}
oracleHash = mix(oracleHash, FILE_COUNT);
oracleHash = mix(oracleHash, grandTotalEvents);

const fixtureBuf = Buffer.concat(parts);
writeFileSync(OUT_PATH, fixtureBuf);

const sha = createHash('sha256').update(fixtureBuf).digest('hex');
console.log(
  `wrote ${OUT_PATH}: ${fixtureBuf.length} bytes (${FILE_COUNT} SMF files, ${grandTotalEvents} events), sha256=${sha}`,
);
if (process.argv.includes('--oracle')) {
  console.log(
    `oracle_fnv1a=0x${oracleHash.toString(16).padStart(16, '0')} (${oracleHash.toString()})`,
  );
}

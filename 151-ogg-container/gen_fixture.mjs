#!/usr/bin/env node
// Deterministic RFC 3533 Ogg physical bitstream fixture generator + independent JS oracle
// for Benchmark 151 (`ogg_container` vs Rust `ogg 0.9.2`).
//
// Generates `_bench/151-ogg-container/fixture.bin` (~240 KiB) containing 2 multiplexed logical
// bitstreams (Serial 0x11223344 Opus audio + Serial 0x55667788 auxiliary/metadata with large
// multi-page spanning packets of 255, 510, 4096, and 18000 bytes using `continued = 1`),
// totaling 250 packets across ~66 RFC 3533 pages with valid Ogg CRC-32 (0x04C11DB7) checksums.

import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(__dirname, 'fixture.bin');

const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const MASK64 = 0xffffffffffffffffn;
const GRANULE_UNSET = 0xffffffffffffffffn;

const SERIAL_AUDIO = 0x11223344;
const SERIAL_META = 0x55667788;

// ---------------------------------------------------------------------------
// Deterministic PRNG (Mulberry32)
// ---------------------------------------------------------------------------
function makeRng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0);
  };
}

function makePayload(rng, len, tagByte) {
  const buf = Buffer.allocUnsafe(len);
  let i = 0;
  if (len > 0) {
    buf[0] = tagByte & 0xff;
    i = 1;
  }
  while (i + 4 <= len) {
    const w = rng();
    buf[i] = w & 0xff;
    buf[i + 1] = (w >>> 8) & 0xff;
    buf[i + 2] = (w >>> 16) & 0xff;
    buf[i + 3] = (w >>> 24) & 0xff;
    i += 4;
  }
  while (i < len) {
    buf[i] = rng() & 0xff;
    i++;
  }
  return buf;
}

// ---------------------------------------------------------------------------
// RFC 3533 Direct Ogg CRC-32 (non-reflected, poly 0x04C11DB7, init 0, xor 0)
// ---------------------------------------------------------------------------
const OGG_CRC_TABLE = new Uint32Array(256);
for (let idx = 0; idx < 256; idx++) {
  let r = (idx << 24) >>> 0;
  for (let b = 0; b < 8; b++) {
    r = ((r << 1) ^ ((r & 0x80000000) ? 0x04c11db7 : 0)) >>> 0;
  }
  OGG_CRC_TABLE[idx] = r;
}

function oggCrc32Update(crc, buf) {
  crc = crc >>> 0;
  for (let i = 0; i < buf.length; i++) {
    crc = ((crc << 8) ^ OGG_CRC_TABLE[(buf[i] ^ (crc >>> 24)) & 0xff]) >>> 0;
  }
  return crc;
}

function oggPageCrcRaw(page) {
  let crc = oggCrc32Update(0, page.subarray(0, 22));
  crc = oggCrc32Update(crc, Buffer.alloc(4));
  crc = oggCrc32Update(crc, page.subarray(26));
  return crc;
}

function buildOggPage({ flags, granule, serial, seq, lacing, body }) {
  const hdr = Buffer.alloc(27);
  hdr[0] = 0x4f; // 'O'
  hdr[1] = 0x67; // 'g'
  hdr[2] = 0x67; // 'g'
  hdr[3] = 0x53; // 'S'
  hdr[4] = 0x00; // version 0
  hdr[5] = flags & 0xff;
  hdr.writeBigUInt64LE(BigInt(granule) & MASK64, 6);
  hdr.writeUInt32LE(serial >>> 0, 14);
  hdr.writeUInt32LE(seq >>> 0, 18);
  hdr.writeUInt32LE(0, 22); // placeholder CRC
  hdr[26] = lacing.length & 0xff;

  const segBuf = Buffer.from(lacing);
  const page = Buffer.concat([hdr, segBuf, body]);
  const crc = oggPageCrcRaw(page);
  page.writeUInt32LE(crc >>> 0, 22);
  return page;
}

// ---------------------------------------------------------------------------
// Stream Page Builder (supports custom max_segments_per_page like libogg ~4-8 KiB)
// ---------------------------------------------------------------------------
class StreamPageBuilder {
  constructor(serial, maxSegmentsPerPage) {
    this.serial = serial >>> 0;
    this.maxSegments = maxSegmentsPerPage;
    this.pages = [];
    this.firstPage = true;
    this.seq = 0;
    this.continuedFromPrev = false;
    this.lacing = [];
    this.bodyChunks = [];
    this.lastFinishingGranule = GRANULE_UNSET;
  }

  flushPage(isEos) {
    const flags =
      (this.continuedFromPrev ? 0x01 : 0) |
      (this.firstPage ? 0x02 : 0) |
      (isEos ? 0x04 : 0);
    const page = buildOggPage({
      flags,
      granule: this.lastFinishingGranule,
      serial: this.serial,
      seq: this.seq,
      lacing: this.lacing,
      body: Buffer.concat(this.bodyChunks),
    });
    this.pages.push(page);
    this.firstPage = false;
    this.seq += 1;
    this.lacing = [];
    this.bodyChunks = [];
    this.lastFinishingGranule = GRANULE_UNSET;
  }

  writePacket(payload, endMode, granule) {
    const isEos = endMode === 'EndStream';
    const len = payload.length;
    const lastSeg = len % 255;
    const neededSegs = Math.floor(len / 255) + 1;

    let srcOff = 0;
    let atPageEnd = false;
    for (let s = 0; s < neededSegs; s++) {
      const isLastSeg = s + 1 === neededSegs;
      const segLen = isLastSeg ? lastSeg : 255;
      this.lacing.push(segLen);
      if (segLen > 0) {
        this.bodyChunks.push(payload.subarray(srcOff, srcOff + segLen));
        srcOff += segLen;
      }
      if (isLastSeg) {
        this.lastFinishingGranule = BigInt(granule);
      }
      if (this.lacing.length === this.maxSegments) {
        if (!isLastSeg) {
          this.flushPage(false);
          this.continuedFromPrev = true;
        } else {
          this.flushPage(isEos);
          this.continuedFromPrev = false;
        }
        atPageEnd = true;
      } else {
        atPageEnd = false;
      }
    }

    if (endMode !== 'NormalPacket' && !atPageEnd) {
      this.flushPage(isEos);
      this.continuedFromPrev = false;
    }
  }
}

// ---------------------------------------------------------------------------
// Realistic OpusHead / OpusTags + Auxiliary Stream Builders
// ---------------------------------------------------------------------------
function makeOpusHead() {
  const b = Buffer.alloc(19);
  b.write('OpusHead', 0, 'ascii');
  b[8] = 1; // version
  b[9] = 2; // stereo
  b.writeUInt16LE(312, 10); // pre-skip
  b.writeUInt32LE(48000, 12); // input sample rate
  b.writeInt16LE(0, 16); // output gain
  b[18] = 0; // channel mapping family
  return b;
}

function makeOpusTags() {
  const vendor = Buffer.from('blood-ogg-container 0.1.0', 'utf8');
  const c1 = Buffer.from('ENCODER=ogg_container', 'utf8');
  const c2 = Buffer.from('TITLE=RFC3533 Multiplexed Benchmark Stream', 'utf8');
  const parts = [Buffer.from('OpusTags', 'ascii')];
  const vlen = Buffer.alloc(4);
  vlen.writeUInt32LE(vendor.length, 0);
  parts.push(vlen, vendor);
  const cnt = Buffer.alloc(4);
  cnt.writeUInt32LE(2, 0);
  parts.push(cnt);
  for (const c of [c1, c2]) {
    const cl = Buffer.alloc(4);
    cl.writeUInt32LE(c.length, 0);
    parts.push(cl, c);
  }
  return Buffer.concat(parts);
}

function makeMetaBos() {
  const b = Buffer.alloc(32);
  b.write('OggMeta\0', 0, 'ascii');
  b.writeUInt32LE(1, 8); // schema version
  b.writeUInt32LE(48000, 12); // clock rate
  b.write('BENCH-AUX-STREAM', 16, 'ascii');
  return b;
}

function buildFixture() {
  const rng = makeRng(0x1510_0992);

  // Stream A (0x11223344): Opus audio — OpusHead + OpusTags + 220 audio packets (80..480 B)
  // Packed up to 12 segments per page (~3-4 packets/page) with explicit page breaks every 7 packets.
  const streamA = new StreamPageBuilder(SERIAL_AUDIO, 255);
  streamA.writePacket(makeOpusHead(), 'EndPage', 0n);
  streamA.writePacket(makeOpusTags(), 'EndPage', 0n);

  const AUDIO_PACKETS = 220;
  let audioGranule = 0n;
  for (let i = 0; i < AUDIO_PACKETS; i++) {
    const len = 80 + (rng() % 401); // 80..480 bytes
    audioGranule += 960n; // 20ms @ 48 kHz
    const pay = makePayload(rng, len, 0x80 | (i & 0x3f));
    let mode = 'NormalPacket';
    if (i === AUDIO_PACKETS - 1) {
      mode = 'EndStream';
    } else if ((i + 1) % 7 === 0) {
      mode = 'EndPage';
    }
    streamA.writePacket(pay, mode, audioGranule);
  }

  // Stream B (0x55667788): Comments/Metadata + 26 packets including exact 255, 510, 4096, 18000 B
  // Uses maxSegments = 32 (~8,160 B/page, like libogg's watermark) so 4096 B packets crossing a
  // page boundary and every 18000 B packet (3 pages: 8160 + 8160 + 1680) emit real `continued = 1`
  // pages and `-1` intermediate granule positions!
  const streamB = new StreamPageBuilder(SERIAL_META, 32);
  streamB.writePacket(makeMetaBos(), 'EndPage', 0n);
  streamB.writePacket(makePayload(rng, 96, 0x03), 'EndPage', 0n);

  // 26 payload packets -> total Stream B = 28 packets; total physical stream = 250 packets!
  // Sizes: 4x255, 4x510, 10x4096, 7x18000, 1x0 (empty packet test!) = 170,148 B payload.
  const metaPlan = [
    255, 510, 4096, 18000,
    255, 4096, 18000, 510,
    4096, 4096, 18000, 0,
    255, 4096, 18000, 510,
    4096, 18000, 4096, 255,
    4096, 18000, 510, 4096,
    4096, 18000,
  ];

  let metaGranule = 0n;
  for (let i = 0; i < metaPlan.length; i++) {
    const len = metaPlan[i];
    metaGranule += 1000n;
    const pay = makePayload(rng, len, 0x40 | (i & 0x1f));
    const mode =
      i === metaPlan.length - 1
        ? 'EndStream'
        : (i % 3 === 2 ? 'EndPage' : 'NormalPacket');
    streamB.writePacket(pay, mode, metaGranule);
  }

  // RFC 3533 compliant physical multiplexing:
  // 1. All BOS pages MUST come first (Stream A BOS, then Stream B BOS).
  // 2. Remaining secondary headers (A1, B1).
  // 3. Interleave data pages of A and B deterministically until both streams finish.
  const muxPages = [];
  muxPages.push(streamA.pages[0]); // BOS A
  muxPages.push(streamB.pages[0]); // BOS B
  muxPages.push(streamA.pages[1]); // OpusTags
  muxPages.push(streamB.pages[1]); // Meta comments

  let ai = 2;
  let bi = 2;
  while (ai < streamA.pages.length || bi < streamB.pages.length) {
    if (ai < streamA.pages.length) {
      muxPages.push(streamA.pages[ai++]);
    }
    if (bi < streamB.pages.length) {
      muxPages.push(streamB.pages[bi++]);
    }
  }

  return {
    fixture: Buffer.concat(muxPages),
    pagesA: streamA.pages.length,
    pagesB: streamB.pages.length,
    totalPages: muxPages.length,
  };
}

// ---------------------------------------------------------------------------
// Independent JS RFC 3533 Oracle Decoder (mirrors ogg::PacketReader 1:1)
// ---------------------------------------------------------------------------
function mix(h, v) {
  return ((h ^ (BigInt(v) & MASK64)) * FNV_PRIME) & MASK64;
}

function foldBytes(h, buf) {
  for (let i = 0; i < buf.length; i++) {
    h = ((h ^ BigInt(buf[i])) * FNV_PRIME) & MASK64;
  }
  return h;
}

function runOracle(data) {
  let pos = 0;
  let h = FNV_OFFSET;
  let packetCount = 0;
  let pageCount = 0;
  let continuedPages = 0;
  let unsetGranulePages = 0;
  let spannedPackets = 0;
  const streams = new Map();

  while (pos < data.length) {
    if (data.length - pos < 27) throw new Error(`truncated header at ${pos}`);
    if (
      data[pos] !== 0x4f ||
      data[pos + 1] !== 0x67 ||
      data[pos + 2] !== 0x67 ||
      data[pos + 3] !== 0x53
    ) {
      throw new Error(`bad capture at ${pos}`);
    }
    if (data[pos + 4] !== 0) throw new Error(`bad version at ${pos}`);
    const flags = data[pos + 5];
    const isCont = (flags & 0x01) !== 0;
    const isBos = (flags & 0x02) !== 0;
    const isEos = (flags & 0x04) !== 0;
    const absgp = data.readBigUInt64LE(pos + 6);
    const serial = data.readUInt32LE(pos + 14);
    const storedCrc = data.readUInt32LE(pos + 22);
    const segCount = data[pos + 26];

    const segStart = pos + 27;
    const bodyStart = segStart + segCount;
    let bodyLen = 0;
    for (let i = 0; i < segCount; i++) bodyLen += data[segStart + i];
    const pageEnd = bodyStart + bodyLen;
    if (pageEnd > data.length) throw new Error(`truncated body at ${pos}`);

    const rawPage = data.subarray(pos, pageEnd);
    const calcCrc = oggPageCrcRaw(rawPage);
    if (calcCrc !== storedCrc) {
      throw new Error(`CRC mismatch at ${pos}: stored=${storedCrc} calc=${calcCrc}`);
    }

    pageCount++;
    if (isCont) continuedPages++;
    if (absgp === GRANULE_UNSET) unsetGranulePages++;

    // Parse segments
    let endsCont = isCont;
    const spans = [];
    let curOff = 0;
    let curLen = 0;
    let completed = 0;
    for (let i = 0; i < segCount; i++) {
      const lace = data[segStart + i];
      curLen += lace;
      if (lace < 255) {
        spans.push({ off: curOff, len: curLen, complete: true });
        curOff += curLen;
        curLen = 0;
        completed++;
        endsCont = false;
      } else {
        endsCont = true;
      }
    }
    if (endsCont) {
      spans.push({ off: curOff, len: curLen, complete: false });
    }

    let st = streams.get(serial);
    if (!st) {
      if (!isBos || isCont) throw new Error(`invalid initial page for serial ${serial}`);
      st = { expectCont: false, pending: [] };
      streams.set(serial, st);
    } else {
      if (isBos) throw new Error(`duplicate BOS for serial ${serial}`);
      if (isCont !== st.expectCont) throw new Error(`continuation mismatch for serial ${serial}`);
    }
    st.expectCont = endsCont;

    // Emit completed packets
    for (let idx = 0; idx < completed; idx++) {
      const sp = spans[idx];
      const slice = data.subarray(bodyStart + sp.off, bodyStart + sp.off + sp.len);
      let pktBytes;
      if (idx === 0 && isCont) {
        st.pending.push(slice);
        pktBytes = Buffer.concat(st.pending);
        st.pending = [];
        spannedPackets++;
      } else {
        pktBytes = slice;
      }
      const firstInPage = idx === 0;
      const lastInPage = idx + 1 === completed;
      const firstInStream = isBos && firstInPage;
      const lastInStream = isEos && lastInPage;

      packetCount++;
      h = mix(h, BigInt(serial));
      h = mix(h, absgp);
      h = mix(h, firstInStream ? 1n : 0n);
      h = mix(h, lastInStream ? 1n : 0n);
      h = mix(h, BigInt(pktBytes.length));
      h = foldBytes(h, pktBytes);
    }

    if (endsCont) {
      const lastSp = spans[spans.length - 1];
      st.pending.push(data.subarray(bodyStart + lastSp.off, bodyStart + lastSp.off + lastSp.len));
    }

    pos = pageEnd;
  }

  h = mix(h, BigInt(packetCount));
  return {
    checksum: h,
    packetCount,
    pageCount,
    continuedPages,
    unsetGranulePages,
    spannedPackets,
    streamCount: streams.size,
  };
}

function main() {
  const { fixture, pagesA, pagesB, totalPages } = buildFixture();
  writeFileSync(OUT_PATH, fixture);

  const sha256 = createHash('sha256').update(fixture).digest('hex');
  const oracle = runOracle(fixture);

  console.log(`wrote ${OUT_PATH}`);
  console.log(`total_bytes: ${fixture.length} (${(fixture.length / 1024).toFixed(2)} KiB)`);
  console.log(`pages: ${oracle.pageCount} (streamA=${pagesA}, streamB=${pagesB}, total=${totalPages})`);
  console.log(`continued_pages: ${oracle.continuedPages}, unset_granule_pages: ${oracle.unsetGranulePages}`);
  console.log(`packets: ${oracle.packetCount} (spanned_packets=${oracle.spannedPackets}, streams=${oracle.streamCount})`);
  console.log(`sha256: ${sha256}`);
  console.log(`oracle_fnv1a_hex: 0x${oracle.checksum.toString(16).padStart(16, '0')}`);
  console.log(`oracle_fnv1a_dec: ${oracle.checksum.toString(10)}`);
}

main();

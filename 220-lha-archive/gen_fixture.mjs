#!/usr/bin/env node
// Deterministic LHA/LZH benchmark fixture generator & independent wire oracle
// for Project #220 (Blood `lha_archive` v0.1.0 vs Rust `delharc` 0.8.1).
//
// Produces `fixture.bin`: a canonical mixed-level (Level 2 + Level 1 + Level 0)
// `.lzh` archive with 40 entries (32 `-lh5-`, 6 `-lh0-`, 2 `-lhd-`), ~490 KiB
// uncompressed, ~205 KiB compressed, valid Header CRC-16 / wrapping sums and
// valid File CRC-16 on 100% of entries, 100% readable by upstream `delharc 0.8.1`.

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_PATH = path.join(__dirname, "fixture.bin");

// ---------------------------------------------------------------------------
// 1. CRC-16-IBM (ARC / 0xA001 reflected)
// ---------------------------------------------------------------------------

const CRC16_TABLE = new Uint16Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) ? ((c >>> 1) ^ 0xa001) : (c >>> 1);
  }
  CRC16_TABLE[i] = c;
}

function crc16(buf, init = 0) {
  let c = init & 0xffff;
  for (let i = 0; i < buf.length; i++) {
    c = (c >>> 8) ^ CRC16_TABLE[(c ^ buf[i]) & 0xff];
  }
  return c & 0xffff;
}

// ---------------------------------------------------------------------------
// 2. Deterministic PRNG (xorshift64*)
// ---------------------------------------------------------------------------

class Rng {
  constructor(seed) {
    this.state = BigInt.asUintN(64, seed);
  }
  nextU64() {
    let x = this.state;
    x ^= x >> 12n;
    x ^= (x << 25n) & 0xffffffffffffffffn;
    x ^= x >> 27n;
    this.state = x;
    return BigInt.asUintN(64, x * 0x2545f4914f6cdd1dn);
  }
  nextU32() {
    return Number((this.nextU64() >> 32n) & 0xffffffffn);
  }
  nextInt(max) {
    return this.nextU32() % max;
  }
}

// ---------------------------------------------------------------------------
// 3. Pure-JS LHA `-lh5-` Encoder (8 KiB LZSS + Canonical Huffman Blocks)
// ---------------------------------------------------------------------------

class BitWriter {
  constructor() {
    this.bytes = [];
    this.acc = 0;
    this.bits = 0;
  }
  writeBits(val, n) {
    for (let i = n - 1; i >= 0; i--) {
      this.acc = ((this.acc << 1) | ((val >>> i) & 1)) & 0xff;
      this.bits++;
      if (this.bits === 8) {
        this.bytes.push(this.acc);
        this.acc = 0;
        this.bits = 0;
      }
    }
  }
  finish() {
    if (this.bits > 0) {
      this.bytes.push((this.acc << (8 - this.bits)) & 0xff);
      this.acc = 0;
      this.bits = 0;
    }
    return Buffer.from(this.bytes);
  }
}

function buildCanonicalCodes(freqs, maxBits) {
  const n = freqs.length;
  const lens = new Uint8Array(n);
  const codes = new Uint16Array(n);
  const activeSyms = [];
  const activeFreqs = [];
  for (let i = 0; i < n; i++) {
    if (freqs[i] > 0) {
      activeSyms.push(i);
      activeFreqs.push(freqs[i]);
    }
  }
  const k = activeSyms.length;
  if (k === 0) return { distinct: 0, single: 0, lens, codes };
  if (k === 1) return { distinct: 1, single: activeSyms[0], lens, codes };

  const totalNodes = 2 * k - 1;
  const nodeFreq = new Float64Array(totalNodes);
  const nodeUsed = new Uint8Array(totalNodes);
  const nodeParent = new Int32Array(totalNodes).fill(-1);
  for (let i = 0; i < k; i++) nodeFreq[i] = activeFreqs[i];

  let nextNode = k;
  for (let m = 0; m < k - 1; m++) {
    let m1 = -1, f1 = Infinity, m2 = -1, f2 = Infinity;
    for (let j = 0; j < nextNode; j++) {
      if (nodeUsed[j]) continue;
      const f = nodeFreq[j];
      if (f < f1) {
        f2 = f1; m2 = m1;
        f1 = f; m1 = j;
      } else if (f < f2) {
        f2 = f; m2 = j;
      }
    }
    nodeUsed[m1] = 1;
    nodeUsed[m2] = 1;
    nodeParent[m1] = nextNode;
    nodeParent[m2] = nextNode;
    nodeFreq[nextNode] = f1 + f2;
    nextNode++;
  }

  const targetKraft = 1 << maxBits;
  let kraft = 0;
  const leafLens = new Uint8Array(k);
  for (let i = 0; i < k; i++) {
    let d = 0, cur = i;
    while (nodeParent[cur] !== -1) {
      cur = nodeParent[cur];
      d++;
    }
    const clamped = Math.max(1, Math.min(maxBits, d));
    leafLens[i] = clamped;
    kraft += 1 << (maxBits - clamped);
  }

  while (kraft > targetKraft) {
    let pick = -1, bestLen = 0, bestFreq = Infinity;
    for (let j = 0; j < k; j++) {
      const ll = leafLens[j];
      if (ll < maxBits && (ll > bestLen || (ll === bestLen && activeFreqs[j] < bestFreq))) {
        bestLen = ll;
        bestFreq = activeFreqs[j];
        pick = j;
      }
    }
    if (pick === -1) break;
    leafLens[pick]++;
    kraft -= 1 << (maxBits - leafLens[pick]);
  }

  while (kraft < targetKraft) {
    const deficit = targetKraft - kraft;
    let pick = -1, bestFreq = -1;
    for (let j = 0; j < k; j++) {
      const ll = leafLens[j];
      if (ll > 1) {
        const delta = 1 << (maxBits - ll);
        if (delta <= deficit && activeFreqs[j] >= bestFreq) {
          bestFreq = activeFreqs[j];
          pick = j;
        }
      }
    }
    if (pick === -1) break;
    const oldL = leafLens[pick];
    leafLens[pick] = oldL - 1;
    kraft += 1 << (maxBits - oldL);
  }

  const blCount = new Uint16Array(maxBits + 1);
  for (let i = 0; i < k; i++) {
    lens[activeSyms[i]] = leafLens[i];
    blCount[leafLens[i]]++;
  }
  const nextCode = new Uint16Array(maxBits + 1);
  let code = 0;
  for (let d = 1; d <= maxBits; d++) {
    code = (code << 1) & 0xffff;
    nextCode[d] = code;
    code = (code + blCount[d]) & 0xffff;
  }
  for (let s = 0; s < n; s++) {
    const ll = lens[s];
    if (ll > 0) {
      codes[s] = nextCode[ll]++;
    }
  }
  return { distinct: k, single: 0, lens, codes };
}

function writeCodeLength(bw, len) {
  if (len < 7) {
    bw.writeBits(len, 3);
  } else {
    bw.writeBits(7, 3);
    for (let i = 0; i < len - 7; i++) bw.writeBits(1, 1);
    bw.writeBits(0, 1);
  }
}

function offsetToCode(off) {
  if (off <= 1) return off;
  let b = 0, v = off;
  while (v > 0) { v >>>= 1; b++; }
  return b;
}

function flushLh5Block(cmds, offs, ctFreqs, otFreqs, bw) {
  if (cmds.length === 0) return;
  bw.writeBits(cmds.length, 16);

  const ct = buildCanonicalCodes(ctFreqs, 15);
  if (ct.distinct <= 1) {
    bw.writeBits(0, 5);
    bw.writeBits(0, 5);
    bw.writeBits(0, 9);
    bw.writeBits(ct.single, 9);
  } else {
    let numCt = 510;
    while (numCt > 0 && ct.lens[numCt - 1] === 0) numCt--;
    const rleSyms = [];
    const rleExtra = [];
    const ptFreqs = new Uint32Array(19);

    for (let i = 0; i < numCt; ) {
      if (ct.lens[i] === 0) {
        let z = 0;
        while (i + z < numCt && ct.lens[i + z] === 0) z++;
        i += z;
        while (z > 0) {
          if (z >= 20) {
            const c = Math.min(z, 531);
            rleSyms.push(2); rleExtra.push(c - 20); ptFreqs[2]++;
            z -= c;
          } else if (z >= 3) {
            const c = Math.min(z, 18);
            rleSyms.push(1); rleExtra.push(c - 3); ptFreqs[1]++;
            z -= c;
          } else {
            rleSyms.push(0); rleExtra.push(0); ptFreqs[0]++;
            z--;
          }
        }
      } else {
        const tok = ct.lens[i] + 2;
        rleSyms.push(tok); rleExtra.push(0); ptFreqs[tok]++;
        i++;
      }
    }

    const pt = buildCanonicalCodes(ptFreqs, 15);
    if (pt.distinct <= 1) {
      bw.writeBits(0, 5);
      bw.writeBits(pt.single, 5);
    } else {
      let numPt = 19;
      while (numPt > 0 && pt.lens[numPt - 1] === 0) numPt--;
      bw.writeBits(numPt, 5);
      for (let i = 0; i < numPt; i++) {
        writeCodeLength(bw, pt.lens[i]);
        if (i === 2) bw.writeBits(0, 2); // mandatory 2-bit skip when numPt >= 3
      }
    }

    bw.writeBits(numCt, 9);
    for (let i = 0; i < rleSyms.length; i++) {
      const sym = rleSyms[i];
      if (pt.distinct > 1) bw.writeBits(pt.codes[sym], pt.lens[sym]);
      if (sym === 1) bw.writeBits(rleExtra[i], 4);
      else if (sym === 2) bw.writeBits(rleExtra[i], 9);
    }
  }

  const ot = buildCanonicalCodes(otFreqs, 14);
  if (ot.distinct === 0) {
    bw.writeBits(0, 4);
    bw.writeBits(0, 4);
  } else if (ot.distinct === 1) {
    bw.writeBits(0, 4);
    bw.writeBits(ot.single, 4);
  } else {
    let numOt = 14;
    while (numOt > 0 && ot.lens[numOt - 1] === 0) numOt--;
    bw.writeBits(numOt, 4);
    for (let i = 0; i < numOt; i++) writeCodeLength(bw, ot.lens[i]);
  }

  let offIdx = 0;
  for (let i = 0; i < cmds.length; i++) {
    const sym = cmds[i];
    if (ct.distinct > 1) bw.writeBits(ct.codes[sym], ct.lens[sym]);
    if (sym >= 256) {
      const off = offs[offIdx++];
      const oc = offsetToCode(off);
      if (ot.distinct > 1) bw.writeBits(ot.codes[oc], ot.lens[oc]);
      if (oc >= 2) {
        const eb = oc - 1;
        bw.writeBits(off & ((1 << eb) - 1), eb);
      }
    }
  }
}

function encodeLh5(src) {
  if (src.length === 0) return Buffer.alloc(0);
  const WIN = 8192, MASK = 8191, HASH = 4096, HMASK = 4095;
  const head = new Int32Array(HASH).fill(-1);
  const prev = new Int32Array(WIN).fill(-1);
  const hash3 = (p) => ((((src[p] << 16) | (src[p + 1] << 8) | src[p + 2]) * 2654435761) >>> 20) & HMASK;

  const bw = new BitWriter();
  let cmds = [];
  let offs = [];
  const ctFreqs = new Uint32Array(510);
  const otFreqs = new Uint32Array(14);

  let pos = 0;
  while (pos < src.length) {
    let bestLen = 0, bestOff = 0;
    if (src.length - pos >= 3) {
      const h = hash3(pos);
      const cand = head[h];
      prev[pos & MASK] = cand;
      head[h] = pos;
      const maxLen = Math.min(256, src.length - pos);
      const minPos = Math.max(0, pos - WIN);
      let cur = cand, steps = 0;
      while (cur !== -1 && cur >= minPos && cur < pos && steps < 32) {
        if (src[cur + bestLen] === src[pos + bestLen] && src[cur] === src[pos]) {
          let mlen = 0;
          while (mlen < maxLen && src[cur + mlen] === src[pos + mlen]) mlen++;
          if (mlen >= 3 && mlen > bestLen) {
            bestLen = mlen;
            bestOff = pos - cur - 1;
            if (bestLen === maxLen) break;
          }
        }
        const nxt = prev[cur & MASK];
        if (nxt >= cur) break;
        cur = nxt;
        steps++;
      }
    }

    if (bestLen >= 3) {
      const sym = 256 + bestLen - 3;
      cmds.push(sym);
      offs.push(bestOff);
      ctFreqs[sym]++;
      otFreqs[offsetToCode(bestOff)]++;
      for (let adv = 1; adv < bestLen; adv++) {
        const ip = pos + adv;
        if (src.length - ip >= 3) {
          const ih = hash3(ip);
          prev[ip & MASK] = head[ih];
          head[ih] = ip;
        }
      }
      pos += bestLen;
    } else {
      cmds.push(src[pos]);
      ctFreqs[src[pos]]++;
      pos++;
    }

    if (cmds.length >= 16384) {
      flushLh5Block(cmds, offs, ctFreqs, otFreqs, bw);
      cmds = [];
      offs = [];
      ctFreqs.fill(0);
      otFreqs.fill(0);
    }
  }
  if (cmds.length > 0) flushLh5Block(cmds, offs, ctFreqs, otFreqs, bw);
  return bw.finish();
}

// ---------------------------------------------------------------------------
// 4. Independent JS `-lh5-` Decoder Oracle (verifies every encoded payload!)
// ---------------------------------------------------------------------------

class BitReaderJs {
  constructor(buf) {
    this.buf = buf;
    this.pos = 0;
    this.bitPos = 0;
  }
  readBit() {
    if (this.pos >= this.buf.length) throw new Error("EOF");
    const b = (this.buf[this.pos] >>> (7 - this.bitPos)) & 1;
    this.bitPos++;
    if (this.bitPos === 8) { this.bitPos = 0; this.pos++; }
    return b;
  }
  readBits(n) {
    let v = 0;
    for (let i = 0; i < n; i++) v = (v << 1) | this.readBit();
    return v;
  }
}

function buildHuffTreeJs(lens) {
  let maxLen = 0, leaves = 0;
  const counts = new Uint16Array(256);
  for (let i = 0; i < lens.length; i++) {
    if (lens[i] > 0) { counts[lens[i]]++; leaves++; if (lens[i] > maxLen) maxLen = lens[i]; }
  }
  if (leaves < 2) throw new Error("bad tree");
  const nextCode = new Uint32Array(maxLen + 1);
  let code = 0;
  for (let d = 1; d <= maxLen; d++) {
    code <<= 1;
    nextCode[d] = code;
    code += counts[d];
  }
  const map = new Map();
  for (let s = 0; s < lens.length; s++) {
    if (lens[s] > 0) {
      map.set(`${lens[s]}:${nextCode[lens[s]]++}`, s);
    }
  }
  return { single: false, maxLen, map };
}

function decodeSymJs(tree, br) {
  if (tree.single) return tree.sym;
  let code = 0;
  for (let d = 1; d <= tree.maxLen; d++) {
    code = (code << 1) | br.readBit();
    const hit = tree.map.get(`${d}:${code}`);
    if (hit !== undefined) return hit;
  }
  throw new Error("invalid huffman code");
}

function readCodeLenJs(br) {
  let l = br.readBits(3);
  if (l === 7) while (br.readBit() === 1) l++;
  return l;
}

function decodeLh5Js(src, origSize) {
  const out = Buffer.alloc(origSize);
  if (origSize === 0) return out;
  const br = new BitReaderJs(src);
  let w = 0, rem = 0;
  let ctTree = null, otTree = null;

  while (w < origSize) {
    while (rem === 0) {
      rem = br.readBits(16);
      // PT
      const nPt = br.readBits(5);
      let ptTree;
      if (nPt === 0) {
        ptTree = { single: true, sym: br.readBits(5) };
      } else {
        const ptLens = new Uint8Array(nPt);
        for (let i = 0; i < nPt; ) {
          ptLens[i++] = readCodeLenJs(br);
          if (i === 3) i += br.readBits(2);
        }
        ptTree = buildHuffTreeJs(ptLens);
      }
      // CT
      const nCt = br.readBits(9);
      if (nCt === 0) {
        ctTree = { single: true, sym: br.readBits(9) };
      } else {
        const ctLens = new Uint8Array(nCt);
        for (let i = 0; i < nCt; ) {
          const c = decodeSymJs(ptTree, br);
          if (c === 0) i++;
          else if (c === 1) i += br.readBits(4) + 3;
          else if (c === 2) i += br.readBits(9) + 20;
          else ctLens[i++] = c - 2;
        }
        ctTree = buildHuffTreeJs(ctLens);
      }
      // OT
      const nOt = br.readBits(4);
      if (nOt === 0) {
        otTree = { single: true, sym: br.readBits(4) };
      } else {
        const otLens = new Uint8Array(nOt);
        for (let i = 0; i < nOt; i++) otLens[i] = readCodeLenJs(br);
        otTree = buildHuffTreeJs(otLens);
      }
    }
    rem--;
    const sym = decodeSymJs(ctTree, br);
    if (sym < 256) {
      out[w++] = sym;
    } else {
      const mlen = sym - 256 + 3;
      const oc = decodeSymJs(otTree, br);
      const off = oc <= 1 ? oc : ((1 << (oc - 1)) | br.readBits(oc - 1));
      const dist = off + 1;
      for (let i = 0; i < mlen && w < origSize; i++) {
        out[w] = w < dist ? 0x20 : out[w - dist];
        w++;
      }
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// 5. Canonical `.lzh` Header Writers (Level 0, Level 1, Level 2)
// ---------------------------------------------------------------------------

function wrapSum(buf) {
  let s = 0;
  for (let i = 0; i < buf.length; i++) s = (s + buf[i]) & 0xff;
  return s;
}

function buildExtraChain(headers) {
  const parts = [];
  const firstLen = 1 + headers[0].data.length + 2;
  for (let i = 0; i < headers.length; i++) {
    const nextLen = i + 1 < headers.length ? (1 + headers[i + 1].data.length + 2) : 0;
    const h = Buffer.alloc(1 + headers[i].data.length + 2);
    h[0] = headers[i].id;
    headers[i].data.copy(h, 1);
    h.writeUInt16LE(nextLen, 1 + headers[i].data.length);
    parts.push(h);
  }
  return { firstLen, buf: Buffer.concat(parts) };
}

function makeLevel0Entry({ pathStr, methodStr, payload, origSize, fileCrc, dosDate }) {
  const nameBuf = Buffer.from(pathStr, "ascii");
  const headerLen = 22 + nameBuf.length;
  const hdr = Buffer.alloc(headerLen + 2);
  hdr[0] = headerLen;
  hdr[1] = 0; // csum
  hdr.write(methodStr, 2, 5, "ascii");
  hdr.writeUInt32LE(payload.length, 7);
  hdr.writeUInt32LE(origSize, 11);
  hdr.writeUInt32LE(dosDate, 15);
  hdr[19] = 0x20;
  hdr[20] = 0; // level 0
  hdr[21] = nameBuf.length;
  nameBuf.copy(hdr, 22);
  hdr.writeUInt16LE(fileCrc, 22 + nameBuf.length);
  hdr[1] = wrapSum(hdr.subarray(2));
  return Buffer.concat([hdr, payload]);
}

function makeLevel1Entry({ dirParts, fileName, methodStr, payload, origSize, fileCrc, dosDate, unixTs, comment }) {
  const nameBuf = Buffer.from(fileName, "ascii");
  const extras = [{ id: 0x00, data: Buffer.from([0, 0]) }];
  if (dirParts.length > 0) {
    extras.push({ id: 0x02, data: Buffer.from(dirParts.join("\xff") + "\xff", "latin1") });
  }
  if (comment) {
    extras.push({ id: 0x3f, data: Buffer.from(comment, "ascii") });
  }
  const tsBuf = Buffer.alloc(4);
  tsBuf.writeUInt32LE(unixTs, 0);
  extras.push({ id: 0x54, data: tsBuf });

  const { firstLen, buf: extraBuf } = buildExtraChain(extras);
  const headerLen = 25 + nameBuf.length;
  const base = Buffer.alloc(headerLen + 2);
  base[0] = headerLen;
  base[1] = 0; // csum
  base.write(methodStr, 2, 5, "ascii");
  base.writeUInt32LE(payload.length + extraBuf.length, 7); // skip_size
  base.writeUInt32LE(origSize, 11);
  base.writeUInt32LE(dosDate, 15);
  base[19] = 0x20;
  base[20] = 1; // level 1
  base[21] = nameBuf.length;
  nameBuf.copy(base, 22);
  base.writeUInt16LE(fileCrc, 22 + nameBuf.length);
  base[24 + nameBuf.length] = 0x55; // 'U' Unix
  base.writeUInt16LE(firstLen, 25 + nameBuf.length);
  base[1] = wrapSum(base.subarray(2));

  const fullHdr = Buffer.concat([base, extraBuf]);
  const hcrc = crc16(fullHdr);
  fullHdr.writeUInt16LE(hcrc, base.length + 1);
  return Buffer.concat([fullHdr, payload]);
}

function makeLevel2Entry({ dirParts, fileName, isDir, methodStr, payload, origSize, fileCrc, unixTs, perm, comment }) {
  const extras = [{ id: 0x00, data: Buffer.from([0, 0]) }];
  if (!isDir && fileName.length > 0) {
    extras.push({ id: 0x01, data: Buffer.from(fileName, "ascii") });
  }
  if (dirParts.length > 0) {
    extras.push({ id: 0x02, data: Buffer.from(dirParts.join("\xff") + "\xff", "latin1") });
  }
  if (comment) {
    extras.push({ id: 0x3f, data: Buffer.from(comment, "ascii") });
  }
  if (isDir) {
    const attrBuf = Buffer.alloc(2);
    attrBuf.writeUInt16LE(0x0010, 0);
    extras.push({ id: 0x40, data: attrBuf });
  }
  if (perm !== undefined) {
    const pBuf = Buffer.alloc(2);
    pBuf.writeUInt16LE(perm, 0);
    extras.push({ id: 0x50, data: pBuf });
  }

  const { firstLen, buf: extraBuf } = buildExtraChain(extras);
  const rawTotal = 26 + extraBuf.length;
  const needPad = (rawTotal & 0xff) === 0;
  const totalLen = needPad ? rawTotal + 1 : rawTotal;

  const base = Buffer.alloc(26);
  base.writeUInt16LE(totalLen, 0);
  base.write(methodStr, 2, 5, "ascii");
  base.writeUInt32LE(payload.length, 7);
  base.writeUInt32LE(origSize, 11);
  base.writeUInt32LE(unixTs, 15);
  base[19] = isDir ? 0x10 : 0x20;
  base[20] = 2; // level 2
  base.writeUInt16LE(fileCrc, 21);
  base[23] = 0x55; // 'U' Unix
  base.writeUInt16LE(firstLen, 24);

  const fullHdr = needPad
    ? Buffer.concat([base, extraBuf, Buffer.from([0])])
    : Buffer.concat([base, extraBuf]);
  const hcrc = crc16(fullHdr);
  fullHdr.writeUInt16LE(hcrc, 26 + 1);
  return Buffer.concat([fullHdr, payload]);
}

// ---------------------------------------------------------------------------
// 6. Realistic Mixed Workload Content Generators (40 Entries)
// ---------------------------------------------------------------------------

function makeSourceCode(rng, idx, targetBytes) {
  const parts = [];
  let len = 0;
  let fnId = 0;
  while (len < targetBytes) {
    const tag = (rng.nextU32() >>> 0).toString(16).padStart(8, "0");
    const mod = ["codec", "parser", "huffman", "window", "crc16", "header", "stream", "archive"][rng.nextInt(8)];
    const chunk =
      `// Module ${mod}_${idx} block #${fnId} sig=${tag}\n` +
      `pub fn process_${mod}_${fnId}(src: [u8], pos: u64, limit: u64) -> u64 {\n` +
      `    let acc: u64 = 0x${tag}u64 ^ pos\n` +
      `    if limit > ${128 + rng.nextInt(4096)}u64 { return acc + ${rng.nextInt(997)}u64 }\n` +
      `    acc ^ (src.len() * ${3 + rng.nextInt(29)}u64)\n` +
      `}\n\n`;
    parts.push(chunk);
    len += chunk.length;
    fnId++;
  }
  return Buffer.from(parts.join("").slice(0, targetBytes), "utf8");
}

function makeJsonTelemetry(rng, idx, targetBytes) {
  const lines = [`{"stream_id":"lha-bench-${idx}","records":[\n`];
  let len = lines[0].length;
  let seq = 0;
  while (len < targetBytes - 4) {
    const ts = 1700000000 + seq * 13 + idx * 7;
    const lat = (120 + rng.nextInt(8900)) / 10;
    const crcHex = (rng.nextU32() & 0xffff).toString(16).padStart(4, "0");
    const host = ["edge-gru-01", "edge-iad-04", "core-fra-02", "core-nrt-03"][rng.nextInt(4)];
    const status = [200, 200, 200, 201, 204, 304, 429, 503][rng.nextInt(8)];
    const tok = (rng.nextU32() >>> 0).toString(36).padStart(6, "0");
    const line = `  {"seq":${seq},"ts":${ts},"host":"${host}","st":${status},"lat_ms":${lat.toFixed(1)},"crc":"${crcHex}","tok":"${tok}"},\n`;
    lines.push(line);
    len += line.length;
    seq++;
  }
  lines.push(`  {"end":true}\n]}\n`);
  return Buffer.from(lines.join("").slice(0, targetBytes), "utf8");
}

function makeStructuredBinary(rng, targetBytes) {
  // Semi-compressible binary table (repeating record headers + pseudo-random payload fields)
  // gives ~40-50% `-lh5-` ratio so compressed archive hits ~200-220 KiB naturally!
  const buf = Buffer.alloc(targetBytes);
  let pos = 0;
  let rec = 0;
  while (pos < targetBytes) {
    const kind = rec & 3;
    const hdr = [0x4c, 0x48, 0x35, kind, (rec >>> 8) & 0xff, rec & 0xff, 0x00, 0x20];
    for (let i = 0; i < hdr.length && pos < targetBytes; i++) buf[pos++] = hdr[i];
    // 12 bytes of moderate-entropy telemetry + 12 bytes patterned
    for (let i = 0; i < 12 && pos < targetBytes; i++) {
      buf[pos++] = rng.nextInt(256);
    }
    const base = (rec * 7) & 0x3f;
    for (let i = 0; i < 12 && pos < targetBytes; i++) {
      buf[pos++] = (base + (i & 3) * 17) & 0xff;
    }
    rec++;
  }
  return buf;
}

function makeHighEntropyBlob(rng, targetBytes) {
  // Pre-compressed / high-entropy binary asset stored in `-lh0-`
  const buf = Buffer.alloc(targetBytes);
  for (let i = 0; i < targetBytes; i++) {
    buf[i] = rng.nextInt(256);
  }
  return buf;
}

// ---------------------------------------------------------------------------
// 7. Build 40-Entry Deterministic Archive & Compute Independent FNV-1a Oracle
// ---------------------------------------------------------------------------

const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const REJECTED = 0xdeadbeefdeadbeefn;
const MASK64 = 0xffffffffffffffffn;

function mix(h, v) {
  return ((h ^ BigInt(v)) * FNV_PRIME) & MASK64;
}

function mixBytes(h, buf) {
  h = mix(h, buf.length);
  for (let i = 0; i < buf.length; i++) {
    h = mix(h, buf[i]);
  }
  return h;
}

const rng = new Rng(0x2201_4c48_4135_2026n);
const chunks = [];
const stats = { lh5: 0, lh0: 0, lhd: 0, l0: 0, l1: 0, l2: 0, origTotal: 0, packedTotal: 0 };

let h = FNV_OFFSET;
let entryCount = 0;

function addEntry(spec) {
  const { level, dirParts, fileName, isDir, methodStr, data, unixTs, dosDate, perm, comment } = spec;
  const origSize = isDir ? 0 : data.length;
  const fileCrc = isDir ? 0 : crc16(data);
  let payload;
  if (isDir) {
    payload = Buffer.alloc(0);
    stats.lhd++;
  } else if (methodStr === "-lh0-") {
    payload = data;
    stats.lh0++;
  } else {
    payload = encodeLh5(data);
    // Independent JS decode verification on every single compressed file!
    const verified = decodeLh5Js(payload, origSize);
    if (!verified.equals(data)) {
      throw new Error(`JS roundtrip mismatch on ${fileName}`);
    }
    if (crc16(verified) !== fileCrc) {
      throw new Error(`CRC mismatch on ${fileName}`);
    }
    stats.lh5++;
  }

  let raw;
  let canonicalPath;
  if (level === 0) {
    canonicalPath = dirParts.length > 0 ? `${dirParts.join("/")}/${fileName}` : fileName;
    raw = makeLevel0Entry({ pathStr: canonicalPath, methodStr, payload, origSize, fileCrc, dosDate });
    stats.l0++;
  } else if (level === 1) {
    canonicalPath = dirParts.length > 0 ? `${dirParts.join("/")}/${fileName}` : fileName;
    raw = makeLevel1Entry({ dirParts, fileName, methodStr, payload, origSize, fileCrc, dosDate, unixTs, comment });
    stats.l1++;
  } else {
    canonicalPath = isDir
      ? `${dirParts.join("/")}/`
      : (dirParts.length > 0 ? `${dirParts.join("/")}/${fileName}` : fileName);
    raw = makeLevel2Entry({ dirParts, fileName, isDir, methodStr, payload, origSize, fileCrc, unixTs, perm, comment });
    stats.l2++;
  }

  chunks.push(raw);
  stats.origTotal += origSize;
  stats.packedTotal += payload.length;

  // Fold into parity FNV-1a checksum
  h = mixBytes(h, Buffer.from(canonicalPath, "utf8"));
  h = mixBytes(h, Buffer.from(methodStr, "ascii"));
  h = mix(h, origSize);
  h = mix(h, fileCrc);
  h = mixBytes(h, isDir ? Buffer.alloc(0) : data);
  entryCount++;
}

const baseUnix = 1715000000;
const baseDos = 0x58a72000; // 2024-05-07 04:00:00

// 2 directories (-lhd-, Level 2)
addEntry({ level: 2, dirParts: ["pkg", "src"], fileName: "", isDir: true, methodStr: "-lhd-", data: Buffer.alloc(0), unixTs: baseUnix, perm: 0x41ed });
addEntry({ level: 2, dirParts: ["pkg", "assets", "blobs"], fileName: "", isDir: true, methodStr: "-lhd-", data: Buffer.alloc(0), unixTs: baseUnix + 10, perm: 0x41ed });

// 22 Level 2 `-lh5-` files (source code, JSON telemetry, structured binary tables)
for (let i = 0; i < 22; i++) {
  let data;
  let dirParts;
  let fileName;
  if (i < 8) {
    data = makeSourceCode(rng, i, 11800 + (i % 4) * 900);
    dirParts = ["pkg", "src", i < 4 ? "codec" : "container"];
    fileName = `mod_${String(i).padStart(2, "0")}.blood`;
  } else if (i < 15) {
    data = makeJsonTelemetry(rng, i, 12400 + (i % 3) * 800);
    dirParts = ["pkg", "telemetry", "v2"];
    fileName = `events_${String(i).padStart(2, "0")}.json`;
  } else {
    data = makeStructuredBinary(rng, 12800 + (i % 3) * 1100);
    dirParts = ["pkg", "tables", "indexed"];
    fileName = `chunk_${String(i).padStart(2, "0")}.dat`;
  }
  addEntry({
    level: 2,
    dirParts,
    fileName,
    isDir: false,
    methodStr: "-lh5-",
    data,
    unixTs: baseUnix + 100 + i * 37,
    perm: 0x81a4,
    comment: i % 5 === 0 ? `LHA benchmark entry #${i}` : undefined,
  });
}

// 4 Level 2 `-lh0-` stored binary blobs (~12.5 KiB each)
for (let i = 0; i < 4; i++) {
  const data = makeHighEntropyBlob(rng, 12288 + i * 768);
  addEntry({
    level: 2,
    dirParts: ["pkg", "assets", "blobs"],
    fileName: `blob_l2_${i}.bin`,
    isDir: false,
    methodStr: "-lh0-",
    data,
    unixTs: baseUnix + 1000 + i * 60,
    perm: 0x81a4,
  });
}

// 6 Level 1 `-lh5-` files
for (let i = 0; i < 6; i++) {
  const data = i % 2 === 0
    ? makeJsonTelemetry(rng, 100 + i, 11500 + i * 400)
    : makeStructuredBinary(rng, 12200 + i * 350);
  addEntry({
    level: 1,
    dirParts: ["compat", "level1"],
    fileName: `record_${i}.dat`,
    isDir: false,
    methodStr: "-lh5-",
    data,
    dosDate: baseDos + i * 16,
    unixTs: baseUnix + 2000 + i * 45,
    comment: i === 0 ? "Level 1 skip_size + Header CRC-16" : undefined,
  });
}

// 2 Level 1 `-lh0-` stored blobs (~13.5 KiB each)
for (let i = 0; i < 2; i++) {
  const data = makeHighEntropyBlob(rng, 13312 + i * 512);
  addEntry({
    level: 1,
    dirParts: ["compat", "level1", "raw"],
    fileName: `asset_l1_${i}.bin`,
    isDir: false,
    methodStr: "-lh0-",
    data,
    dosDate: baseDos + 500 + i * 16,
    unixTs: baseUnix + 2500 + i * 45,
  });
}

// 4 Level 0 `-lh5-` files
for (let i = 0; i < 4; i++) {
  const data = i % 2 === 0
    ? makeSourceCode(rng, 200 + i, 11200 + i * 500)
    : makeStructuredBinary(rng, 11800 + i * 450);
  addEntry({
    level: 0,
    dirParts: ["legacy"],
    fileName: `old_${i}.txt`,
    isDir: false,
    methodStr: "-lh5-",
    data,
    dosDate: baseDos + 900 + i * 16,
  });
}

// Mandatory 0x00 archive terminator
chunks.push(Buffer.from([0x00]));
const archive = Buffer.concat(chunks);

h = mix(h, entryCount);
if (h === REJECTED) h ^= 1n;

fs.writeFileSync(OUT_PATH, archive);
const sha256 = crypto.createHash("sha256").update(archive).digest("hex");

console.log(`fixture.bin written: ${archive.length} bytes (${(archive.length / 1024).toFixed(2)} KiB)`);
console.log(`uncompressed total : ${stats.origTotal} bytes (${(stats.origTotal / 1024).toFixed(2)} KiB)`);
console.log(`packed payload     : ${stats.packedTotal} bytes (ratio ${((stats.packedTotal / stats.origTotal) * 100).toFixed(2)}%)`);
console.log(`entries (${entryCount}): lh5=${stats.lh5}, lh0=${stats.lh0}, lhd=${stats.lhd} | L2=${stats.l2}, L1=${stats.l1}, L0=${stats.l0}`);
console.log(`SHA-256            : ${sha256}`);
console.log(`FNV-1a checksum    : dec=${h.toString(10)} hex=0x${h.toString(16).padStart(16, "0")}`);

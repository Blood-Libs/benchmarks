#!/usr/bin/env node
// Deterministic FIX 4.4 TagValue wire stream benchmark fixture generator for 89-fix-protocol.
// Format: Pure concatenated FIX 4.4 SOH-delimited (0x01) frames with exact BodyLength (tag 9)
// and exact 3-digit modulo-256 CheckSum (tag 10), zero inter-frame separator.
// Mixes NewOrderSingle (35=D), ExecutionReport (35=8), MarketDataSnapshotFullRefresh (35=W),
// and length-framed binary RawData (95/96) payloads containing embedded SOH (0x01) & '=' bytes.
// Pure deterministic Mulberry32 PRNG — zero Math.random(), zero wall-clock reads.

import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(__dirname, 'fixture.bin');

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const rng = mulberry32(0x89f14401);
const randInt = (lo, hi) => lo + Math.floor(rng() * (hi - lo + 1));
const pick = (arr) => arr[Math.floor(rng() * arr.length)];

const SOH = Buffer.from([0x01]);

function buildFixFrame(beginString, bodyFields) {
  const parts = [];
  for (const [tag, val] of bodyFields) {
    parts.push(Buffer.from(`${tag}=`, 'ascii'));
    parts.push(Buffer.isBuffer(val) ? val : Buffer.from(String(val), 'ascii'));
    parts.push(SOH);
  }
  const body = Buffer.concat(parts);
  const head = Buffer.from(`8=${beginString}\x019=${body.length}\x01`, 'ascii');
  const preChecksum = Buffer.concat([head, body]);
  let sum = 0;
  for (let i = 0; i < preChecksum.length; i++) {
    sum = (sum + preChecksum[i]) & 0xff;
  }
  const trailer = Buffer.from(`10=${String(sum).padStart(3, '0')}\x01`, 'ascii');
  return Buffer.concat([preChecksum, trailer]);
}

const SENDERS = ['ALGO_NY1', 'MM_LDN2', 'SOR_CHI3', 'EXEC_BR4', 'PROP_TYO5', 'DMA_SG6'];
const TARGETS = ['NASDAQ', 'BATS_EDGX', 'CME_GLOBEX', 'B3_PUMA', 'LSE_TURQ', 'ARCA'];
const SYMBOLS = [
  'AAPL', 'MSFT', 'NVDA', 'AMZN', 'META', 'GOOGL', 'TSLA', 'JPM',
  'PETR4', 'VALE3', 'ITUB4', 'SPY', 'QQQ', 'ESZ6', 'EUR/USD', 'BTC-USD',
];
const ACCOUNTS = ['ACC-001', 'ACC-042', 'PROP-77', 'INST-909', 'HEDGE-12'];

function fmtPrice(cents) {
  const whole = Math.floor(cents / 10000);
  const frac = String(cents % 10000).padStart(4, '0');
  return `${whole}.${frac}`;
}

function fmtTimestamp(seq) {
  const sec = seq % 60;
  const min = Math.floor(seq / 60) % 60;
  const hr = 13 + (Math.floor(seq / 3600) % 8);
  const us = String((seq * 7919) % 1000000).padStart(6, '0');
  return `20261230-${String(hr).padStart(2, '0')}:${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')}.${us}`;
}

const N_MSGS = 540;
const frames = [];
let countD = 0;
let count8 = 0;
let countW = 0;
let countRawData = 0;

for (let i = 0; i < N_MSGS; i++) {
  const seq = i + 1;
  const sender = pick(SENDERS);
  const target = pick(TARGETS);
  const sym = pick(SYMBOLS);
  const ts = fmtTimestamp(seq);
  const basePx = randInt(125000, 9850000); // 12.5000 .. 985.0000
  const qty = randInt(1, 250) * 10;
  const side = (i + randInt(0, 1)) % 2 === 0 ? '1' : '2';

  const kind = i % 3;
  if (kind === 0) {
    // NewOrderSingle (35=D)
    const fields = [
      [35, 'D'],
      [49, sender],
      [56, target],
      [34, seq],
      [52, ts],
      [11, `CLORD-${String(seq).padStart(6, '0')}`],
      [1, pick(ACCOUNTS)],
      [21, '1'],
      [55, sym],
      [54, side],
      [60, ts],
      [38, qty],
      [40, '2'],
      [44, fmtPrice(basePx)],
      [59, i % 4 === 0 ? '3' : '0'],
    ];
    if (i % 15 === 0) {
      // Binary RawData (95/96) containing embedded SOH (0x01) & '=' bytes!
      const raw = Buffer.from([
        0xde, 0x01, 0x35, 0x35, 0x3d, 0x46, 0x41, 0x4b, 0x45, 0x01, (i & 0xff), 0x42,
      ]);
      fields.push([95, raw.length]);
      fields.push([96, raw]);
      countRawData++;
    }
    frames.push(buildFixFrame('FIX.4.4', fields));
    countD++;
  } else if (kind === 1) {
    // ExecutionReport (35=8)
    const lastQty = Math.min(qty, randInt(1, 50) * 10);
    const leaves = qty - lastQty;
    const ordStatus = leaves === 0 ? '2' : '1';
    const execType = leaves === 0 ? 'F' : 'F';
    const pxStr = fmtPrice(basePx);
    const lastPxStr = fmtPrice(basePx + randInt(-25, 25));
    const fields = [
      [35, '8'],
      [49, target],
      [56, sender],
      [34, seq],
      [52, ts],
      [37, `ORD-${String(seq).padStart(7, '0')}`],
      [11, `CLORD-${String(seq - 1).padStart(6, '0')}`],
      [17, `EXEC-${String(seq).padStart(7, '0')}`],
      [150, execType],
      [39, ordStatus],
      [55, sym],
      [54, side],
      [38, qty],
      [44, pxStr],
      [32, lastQty],
      [31, lastPxStr],
      [151, leaves],
      [14, lastQty],
      [6, lastPxStr],
      [60, ts],
    ];
    frames.push(buildFixFrame('FIX.4.4', fields));
    count8++;
  } else {
    // MarketDataSnapshotFullRefresh (35=W)
    const nEntries = 2 + (i % 3); // 2, 3, or 4 book levels
    const fields = [
      [35, 'W'],
      [49, target],
      [56, sender],
      [34, seq],
      [52, ts],
      [262, `MDREQ-${String(seq).padStart(5, '0')}`],
      [55, sym],
      [268, nEntries],
    ];
    for (let k = 0; k < nEntries; k++) {
      const etype = k % 2 === 0 ? '0' : '1'; // Bid / Offer
      const delta = k % 2 === 0 ? -(k + 1) * 10 : (k + 1) * 10;
      fields.push([269, etype]);
      fields.push([270, fmtPrice(basePx + delta)]);
      fields.push([271, randInt(10, 500) * 10]);
    }
    frames.push(buildFixFrame('FIX.4.4', fields));
    countW++;
  }
}

const out = Buffer.concat(frames);
writeFileSync(OUT_PATH, out);
const sha = createHash('sha256').update(out).digest('hex');
console.log(
  `89-fix-protocol fixture.bin: ${out.length} bytes (${frames.length} FIX 4.4 frames: ${countD} D, ${count8} 8, ${countW} W, ${countRawData} RawData 95/96), sha256=${sha}`
);

#!/usr/bin/env node
// Deterministic ASC X12 (004010) EDI benchmark fixture generator for 92-edi-x12-edifact.
// Format: NUL-separated (0x00) UTF-8 ASC X12 interchanges (no trailing NUL).
// Generates realistic X12 850 (Purchase Order) and 810 (Invoice) interchanges with
// exact 106-byte ISA headers, multi-group / multi-transaction envelopes (ISA/GS/ST/SE/GE/IEA),
// exact SE01/GE01/IEA01 control counts and matching control numbers, and composite sub-elements.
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

const rng = mulberry32(0x92ed1012);
const randInt = (lo, hi) => lo + Math.floor(rng() * (hi - lo + 1));
const pick = (arr) => arr[Math.floor(rng() * arr.length)];
const padZero = (n, w) => String(n).padStart(w, '0');
const padRight = (s, w) => s.padEnd(w, ' ').slice(0, w);

const SENDERS = ['ACMEBUYER01', 'RETAILCORP88', 'GLOBALDIST42', 'OMNIMART77', 'TECHSUPPLY19'];
const RECEIVERS = ['APEXMFG001', 'PRIMEVENDOR9', 'LOGISTIX55', 'SUMMITWHSE3', 'NORDICPARTS7'];
const PARTIES = [
  { code: 'BY', name: 'ACME RETAIL HOLDINGS', id: '001122334', addr: '400 MARKET STREET', city: 'CHICAGO', st: 'IL', zip: '60606' },
  { code: 'ST', name: 'MIDWEST FULFILLMENT HUB', id: '009988776', addr: '1250 LOGISTICS PKWY', city: 'COLUMBUS', st: 'OH', zip: '43215' },
  { code: 'BT', name: 'ACME ACCOUNTS PAYABLE', id: '004455667', addr: '400 MARKET ST STE 900', city: 'CHICAGO', st: 'IL', zip: '60606' },
  { code: 'SE', name: 'APEX INDUSTRIAL SUPPLY', id: '007766554', addr: '880 COMMERCE BLVD', city: 'DALLAS', st: 'TX', zip: '75201' },
];
const ITEMS = [
  { sku: 'SKU-4401', upc: '012345678905', desc: 'INDUSTRIAL BARCODE SCANNER USB', uom: 'EA', price: '149.50' },
  { sku: 'SKU-4402', upc: '012345678912', desc: 'THERMAL LABEL PRINTER 300DPI', uom: 'EA', price: '289.00' },
  { sku: 'SKU-4403', upc: '012345678929', desc: 'SHIPPING LABELS 4X6 ROLL 1000', uom: 'CS', price: '42.75' },
  { sku: 'SKU-4404', upc: '012345678936', desc: 'CORRUGATED CARTON 18X14X12', uom: 'PK', price: '31.20' },
  { sku: 'SKU-4405', upc: '012345678943', desc: 'HEAVY DUTY PALLET WRAP 80GA', uom: 'RL', price: '18.95' },
  { sku: 'SKU-4406', upc: '012345678950', desc: 'WIRELESS RF HANDHELD TERMINAL', uom: 'EA', price: '520.00' },
  { sku: 'SKU-4407', upc: '012345678967', desc: 'STAINLESS FLOOR SCALE 5000LB', uom: 'EA', price: '1180.00' },
  { sku: 'SKU-4408', upc: '012345678974', desc: 'ANTI-FATIGUE WORKSTATION MAT', uom: 'EA', price: '64.40' },
];

function build850Tx(txCtrl, poNum, date8) {
  const body = [];
  body.push(`BEG*00*SA*${poNum}**${date8}`);
  body.push(`CUR*BY*USD`);
  body.push(`REF*DP*042`);
  body.push(`REF*IA*VEND-${txCtrl}`);
  body.push(`PER*BD*JANE DOE*TE*3125550199`);
  body.push(`FOB*PP*OR*CHICAGO`);
  body.push(`ITD*01*3*2**10**30`);
  body.push(`DTM*002*${date8}`);

  for (const p of [PARTIES[0], PARTIES[1]]) {
    body.push(`N1*${p.code}*${p.name}*92*${p.id}`);
    body.push(`N3*${p.addr}`);
    body.push(`N4*${p.city}*${p.st}*${p.zip}*US`);
  }

  const nLines = randInt(4, 8);
  let totalQty = 0;
  for (let li = 1; li <= nLines; li++) {
    const it = pick(ITEMS);
    const qty = randInt(5, 120);
    totalQty += qty;
    body.push(`PO1*${li}*${qty}*${it.uom}*${it.price}*PE*VP*${it.sku}*UP*${it.upc}`);
    body.push(`PID*F****${it.desc}`);
    body.push(`SCH*${qty}*${it.uom}***002*${date8}`);
  }
  body.push(`CTT*${nLines}*${totalQty}`);

  const segCount = body.length + 2; // ST + body + SE
  return [`ST*850*${txCtrl}`, ...body, `SE*${segCount}*${txCtrl}`];
}

function build810Tx(txCtrl, invNum, poNum, date8) {
  const body = [];
  body.push(`BIG*${date8}*${invNum}*${date8}*${poNum}***DI`);
  body.push(`REF*PO*${poNum}`);
  body.push(`REF*BM*BOL-${invNum}`);
  body.push(`ITD*01*3*2**10**30`);
  body.push(`DTM*011*${date8}`);

  for (const p of [PARTIES[2], PARTIES[3]]) {
    body.push(`N1*${p.code}*${p.name}*92*${p.id}`);
    body.push(`N3*${p.addr}`);
    body.push(`N4*${p.city}*${p.st}*${p.zip}*US`);
  }

  const nLines = randInt(4, 8);
  let totalCents = 0;
  let totalQty = 0;
  for (let li = 1; li <= nLines; li++) {
    const it = pick(ITEMS);
    const qty = randInt(2, 80);
    totalQty += qty;
    totalCents += Math.round(qty * Number(it.price) * 100);
    body.push(`IT1*${li}*${qty}*${it.uom}*${it.price}*PE*VP*${it.sku}*UP*${it.upc}`);
    body.push(`PID*F****${it.desc}`);
  }
  body.push(`TDS*${totalCents}`);
  body.push(`CAD*M***FDEG*FEDEX GROUND**BM*BOL-${invNum}`);
  body.push(`ISS*${totalQty}*CA`);
  body.push(`CTT*${nLines}`);

  const segCount = body.length + 2; // ST + body + SE
  return [`ST*810*${txCtrl}`, ...body, `SE*${segCount}*${txCtrl}`];
}

const N_INTERCHANGES = 80;
const interchanges = [];
let totalGroups = 0;
let totalTxs = 0;
let totalBodySegs = 0;

for (let i = 0; i < N_INTERCHANGES; i++) {
  const sender = pick(SENDERS);
  const receiver = pick(RECEIVERS);
  const day = padZero(1 + (i % 28), 2);
  const month = padZero(1 + (i % 12), 2);
  const hh = padZero((i * 5) % 24, 2);
  const mm = padZero((i * 11) % 60, 2);
  const date6 = `26${month}${day}`;
  const date8 = `2026${month}${day}`;
  const time4 = `${hh}${mm}`;
  const isaCtrl = padZero(100000001 + i, 9);
  const subSep = i % 3 === 0 ? '>' : ':';
  const sep = i % 2 === 0 ? '~\n' : '~';

  // Exact 106-byte ISA segment (without trailing \n; terminator '~' at offset 105)
  const isa =
    `ISA*00*${padRight('', 10)}*00*${padRight('', 10)}` +
    `*ZZ*${padRight(sender, 15)}*ZZ*${padRight(receiver, 15)}` +
    `*${date6}*${time4}*U*00401*${isaCtrl}*0*P*${subSep}`;
  if (isa.length !== 105) {
    throw new Error(`ISA length mismatch: ${isa.length}`);
  }

  const segs = [isa];
  const nGroups = i % 3 === 0 ? 2 : 1;
  for (let g = 1; g <= nGroups; g++) {
    const is850 = (i + g) % 2 === 1;
    const funcId = is850 ? 'PO' : 'IN';
    const gsCtrl = String(i * 10 + g);
    segs.push(`GS*${funcId}*${sender}*${receiver}*${date8}*${time4}*${gsCtrl}*X*004010`);

    const nTx = randInt(1, 2);
    for (let t = 1; t <= nTx; t++) {
      const txCtrl = padZero(i * 100 + g * 10 + t, 4);
      const poNum = `PO-2026-${padZero(i * 10 + t, 5)}`;
      const invNum = `INV-${padZero(50000 + i * 10 + t, 6)}`;
      const txSegs = is850
        ? build850Tx(txCtrl, poNum, date8)
        : build810Tx(txCtrl, invNum, poNum, date8);
      segs.push(...txSegs);
      totalTxs++;
      totalBodySegs += txSegs.length - 2;
    }

    segs.push(`GE*${nTx}*${gsCtrl}`);
    totalGroups++;
  }
  segs.push(`IEA*${nGroups}*${isaCtrl}`);

  interchanges.push(segs.join(sep) + '~');
}

const out = Buffer.from(interchanges.join('\0'), 'utf8');
writeFileSync(OUT_PATH, out);
const sha = createHash('sha256').update(out).digest('hex');
console.log(
  `92-edi-x12-edifact fixture.bin: ${out.length} bytes (${interchanges.length} interchanges, ${totalGroups} groups, ${totalTxs} txs, ${totalBodySegs} body segs), sha256=${sha}`
);

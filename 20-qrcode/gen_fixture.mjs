#!/usr/bin/env node
// Deterministic fixture generator for 20-qrcode (Blood qrcode vs Rust kennytm/qrcode-rust 0.15.0).
// Format: 80 lines of "<EC>\t<payload>\n" where <EC> in {L, M, Q, H}.
// Covers Numeric, Alphanumeric, and Byte (ASCII + UTF-8) modes across Normal QR versions v1..v22+.

import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = dirname(fileURLToPath(import.meta.url));

// Simple deterministic xorshift32 PRNG (no Math.random, no clock).
function makeRng(seed) {
  let s = seed >>> 0;
  return () => {
    s ^= (s << 13) >>> 0;
    s ^= s >>> 17;
    s ^= (s << 5) >>> 0;
    return s >>> 0;
  };
}

const rng = makeRng(0x2026_0020);
const ECS = ['L', 'M', 'Q', 'H'];
const ALPHA_CHARS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ $%*+-./:';

function genNumeric(len) {
  let out = '';
  for (let i = 0; i < len; i++) {
    out += String(rng() % 10);
  }
  return out;
}

function genAlphanumeric(len, prefix) {
  let out = prefix;
  while (out.length < len) {
    out += ALPHA_CHARS[rng() % ALPHA_CHARS.length];
  }
  return out.slice(0, len);
}

const UTF8_PHRASES = [
  'https://nerdofertas.com/oferta/',
  'Olá São Paulo — café & código #',
  'München Größe über Straße -> ',
  '{"env":"prod","region":"sa-east-1","ok":true,"token":"',
  'WIFI:T:WPA;S:NerdLab-5G;P:k9#mP2!qR7;H:false;;',
  'BEGIN:VCARD;FN:Leonardo Alonso;ORG:Nerd Ofertas;EMAIL:leo@nerdofertas.com;',
  'pix:00020126580014br.gov.bcb.pix0136a1b2c3d4-e5f6-4789-abcd-ef0123456789',
  'Resumen español: año, niño, corazón, acción -> ',
];

function genByte(targetBytes, idx) {
  let out = UTF8_PHRASES[idx % UTF8_PHRASES.length] + `id=${idx}&`;
  const alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789-_/.:?=&{}[]";,';
  while (Buffer.byteLength(out, 'utf8') < targetBytes) {
    if (rng() % 17 === 0) {
      const accents = ['é', 'á', 'ã', 'ç', 'ü', 'ö', 'ñ'];
      out += accents[rng() % accents.length];
    } else {
      out += alphabet[rng() % alphabet.length];
    }
  }
  // Trim cleanly on UTF-8 char boundary to <= targetBytes
  while (Buffer.byteLength(out, 'utf8') > targetBytes) {
    out = out.slice(0, -1);
  }
  return out;
}

const lines = [];

// 26 Numeric payloads spanning v1 through v22 (7 L, 6 M, 6 Q, 7 H)
const numSpecs = [
  ['M', 8],     // v1 (ISO Annex I size)
  ['L', 25],    // v1
  ['H', 16],    // v1
  ['Q', 42],    // v2
  ['M', 72],    // v3
  ['H', 64],    // v3
  ['L', 140],   // v4
  ['Q', 125],   // v5
  ['M', 210],   // v6
  ['H', 145],   // v6
  ['L', 340],   // v7
  ['Q', 250],   // v8
  ['M', 390],   // v9
  ['H', 260],   // v9
  ['L', 580],   // v10
  ['Q', 410],   // v11
  ['M', 620],   // v12
  ['H', 420],   // v13
  ['L', 900],   // v14
  ['Q', 650],   // v15
  ['M', 950],   // v16
  ['H', 630],   // v17
  ['L', 1180],  // v18
  ['Q', 880],   // v18
  ['L', 1350],  // v20
  ['H', 960],   // v21
];

for (let i = 0; i < numSpecs.length; i++) {
  const [ec, len] = numSpecs[i];
  lines.push(`${ec}\t${genNumeric(len)}`);
}

// 26 Alphanumeric payloads spanning v1 through v22 (6 L, 7 M, 7 Q, 6 H)
const alphaSpecs = [
  ['Q', 11, 'HELLO WORLD'],       // v1
  ['L', 22, 'HTTPS://BLOOD.DEV/'],// v1
  ['H', 10, 'QR-2026-OK'],        // v1
  ['M', 36, 'INV:2026-0042/'],    // v2
  ['Q', 44, 'ORDER*42+SHIP:'],    // v3
  ['H', 48, 'SKU-9981/BR:'],      // v4
  ['L', 120, 'BATCH-05:'],        // v5
  ['M', 140, 'ROUTE/SAO/'],       // v6
  ['Q', 130, 'CERT:SHA256:'],     // v7
  ['H', 115, 'TOKEN+AUTH:'],      // v8
  ['L', 280, 'MANIFEST/09/'],     // v9
  ['M', 290, 'CATALOG:10:'],      // v10
  ['Q', 250, 'INVOICE/11/'],      // v11
  ['H', 215, 'DISPATCH:12:'],     // v12
  ['L', 490, 'ARCHIVE/13/'],      // v13
  ['M', 440, 'LEDGER:14:'],       // v14
  ['Q', 390, 'RECEIPT/15/'],      // v15
  ['H', 350, 'AUDIT:16:'],        // v16
  ['L', 660, 'BUNDLE/17/'],       // v17
  ['M', 600, 'PAYLOAD:18:'],      // v18
  ['Q', 550, 'STREAM/19/'],       // v19
  ['H', 540, 'SIGN:20:'],         // v20
  ['Q', 650, 'VERIFY/21/'],       // v21
  ['M', 720, 'REPORT:20M:'],      // v20
  ['L', 820, 'INDEX/20L/'],       // v20
  ['M', 820, 'DIGEST/22M/'],      // v22
];

for (let i = 0; i < alphaSpecs.length; i++) {
  const [ec, len, prefix] = alphaSpecs[i];
  lines.push(`${ec}\t${genAlphanumeric(len, prefix)}`);
}

// 28 Byte (ASCII lowercase + UTF-8 accented Latin) payloads spanning v1 through v22
const byteSpecs = [
  ['L', 14],    // v1
  ['M', 12],    // v1
  ['Q', 10],    // v1
  ['H', 7],     // v1
  ['L', 28],    // v2
  ['M', 26],    // v2
  ['Q', 30],    // v3
  ['H', 22],    // v3
  ['L', 68],    // v4
  ['M', 60],    // v4
  ['Q', 58],    // v5
  ['H', 42],    // v5
  ['L', 120],   // v6
  ['M', 102],   // v6
  ['Q', 84],    // v7
  ['H', 62],    // v7
  ['L', 180],   // v8
  ['M', 148],   // v8
  ['Q', 126],   // v9
  ['H', 96],    // v9
  ['L', 260],   // v10
  ['M', 208],   // v10
  ['Q', 196],   // v12
  ['H', 170],   // v13
  ['L', 440],   // v14
  ['M', 390],   // v15
  ['Q', 370],   // v17
  ['H', 375],   // v20
];

for (let i = 0; i < byteSpecs.length; i++) {
  const [ec, bytes] = byteSpecs[i];
  lines.push(`${ec}\t${genByte(bytes, i)}`);
}

// Verify exact counts
if (lines.length !== 80) {
  throw new Error(`expected 80 payloads, got ${lines.length}`);
}

// Count EC distribution for transparency
const ecCounts = { L: 0, M: 0, Q: 0, H: 0 };
for (const ln of lines) {
  ecCounts[ln[0]]++;
}

const payload = Buffer.from(lines.join('\n') + '\n', 'utf8');
const outPath = join(DIR, 'fixture.bin');
writeFileSync(outPath, payload);
console.log(
  `wrote ${outPath} (${payload.length} bytes, ${lines.length} QR payloads, EC=${JSON.stringify(ecCounts)})`
);

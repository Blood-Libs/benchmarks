#!/usr/bin/env node
// Deterministic SubRip (.srt) benchmark fixture generator for 86-vtt-srt.
// Format: NUL-separated (0x00) UTF-8 SubRip (.srt) subtitle documents (no trailing NUL).
// Mixes LF and CRLF line endings, optional UTF-8 BOM, multi-line cues (1..3 lines),
// precise HH:MM:SS,mmm timestamps up to >2 hours, and multilingual UTF-8 dialogue text.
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

const rng = mulberry32(0x86527401);
const randInt = (lo, hi) => lo + Math.floor(rng() * (hi - lo + 1));
const pick = (arr) => arr[Math.floor(rng() * arr.length)];

function fmtSrtTime(totalMs) {
  const ms = totalMs % 1000;
  const totalSec = Math.floor(totalMs / 1000);
  const sec = totalSec % 60;
  const totalMin = Math.floor(totalSec / 60);
  const min = totalMin % 60;
  const hrs = Math.floor(totalMin / 60);
  return (
    String(hrs).padStart(2, '0') + ':' +
    String(min).padStart(2, '0') + ':' +
    String(sec).padStart(2, '0') + ',' +
    String(ms).padStart(3, '0')
  );
}

// Plain UTF-8 lines with zero leading/trailing whitespace and zero HTML/ASS markup characters (<, >, {, })
const LINES = [
  'The war had all but ground to a halt in the blink of an eye.',
  '- Did you hear that? Somebody is coming down the corridor.',
  '- Stay low and wait for the signal on channel four.',
  'Não acredito que conseguimos chegar a São Paulo antes da chuva!',
  'A transmissão começa em exatamente trinta segundos — atenção total.',
  '¿Dónde dejaste las llaves del servidor de respaldo esta mañana?',
  "C'est déjà terminé, allons-y avant que les portes ne se ferment !",
  'Überprüfung abgeschlossen: alle Systeme sind zu 100% einsatzbereit.',
  '準備はいいですか？今すぐ出発しましょう。',
  'Telemetry confirms orbital insertion at altitude 412.7 km.',
  'Hold steady... three, two, one — ignition confirmed!',
  'No one expected the archive from 1998 to still be readable.',
  '- Are you sure the checksum matched? - Bit for bit, every byte.',
  'O relatório de latência caiu para menos de dois milissegundos.',
  'Meanwhile, across the northern ridge, the fog began to lift.',
  'Please fasten your seatbelts and secure all loose instruments.',
  '"Never trust a silent clock," she whispered, closing the notebook.',
  'Episode IV: The Last Broadcast from Station Meridian.',
  'Music fades gently as the morning train crosses the viaduct.',
  'Next stop: Central Terminal — transfer here for lines A and C.',
  'Atenção passageiros: embarque imediato pelo portão número doze.',
  'Checking pressure valves... nominal across all four chambers.',
  'We only have forty-five seconds before the relay window closes.',
  'Thank you for watching — see you next week at the same time!',
];

const N_DOCS = 14;
const docs = [];
let totalCues = 0;

for (let d = 0; d < N_DOCS; d++) {
  const nl = d % 3 === 1 ? '\r\n' : '\n';
  const withBom = d % 6 === 0;
  const nCues = randInt(68, 92);
  let cursorMs = randInt(400, 3500) + (d % 3) * 1800000; // span 00:00..02:00+

  const blocks = [];
  for (let c = 1; c <= nCues; c++) {
    const startMs = cursorMs;
    const durMs = randInt(1150, 5400);
    const endMs = startMs + durMs;
    const gapMs = randInt(120, 2600);
    cursorMs = endMs + gapMs;

    const lineCount = c % 9 === 0 ? 3 : c % 3 === 0 ? 1 : 2;
    const textLines = [];
    for (let li = 0; li < lineCount; li++) {
      textLines.push(pick(LINES));
    }
    blocks.push(
      `${c}${nl}${fmtSrtTime(startMs)} --> ${fmtSrtTime(endMs)}${nl}${textLines.join(nl)}`
    );
  }

  const body = (withBom ? '\uFEFF' : '') + blocks.join(nl + nl) + nl;
  docs.push(body);
  totalCues += nCues;
}

const out = Buffer.from(docs.join('\0'), 'utf8');
writeFileSync(OUT_PATH, out);
const sha = createHash('sha256').update(out).digest('hex');
console.log(
  `86-vtt-srt fixture.bin: ${out.length} bytes (${docs.length} .srt docs, ${totalCues} cues), sha256=${sha}`
);

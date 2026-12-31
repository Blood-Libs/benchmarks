#!/usr/bin/env node
// Deterministic W3C MusicXML 4.0 String Quartet fixture generator + independent FNV-1a 64-bit oracle.
// Zero randomness (LCG PRNG with fixed seed), zero timestamps; repeated runs emit byte-identical output.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_PATH = path.join(__dirname, "fixture.bin");

// ---------------------------------------------------------------------------
// FNV-1a 64-bit oracle (wrapping unsigned 64-bit arithmetic via BigInt)
// ---------------------------------------------------------------------------
const MASK64 = 0xffff_ffff_ffff_ffffn;
const FNV_PRIME = 0x0100_0000_01b3n;
const FNV_OFFSET = 0xcbf2_9ce4_8422_2325n;
const REJECTED = 0xdead_beef_dead_beefn;

function mix(h, v) {
  return ((h ^ (BigInt(v) & MASK64)) * FNV_PRIME) & MASK64;
}

function foldBytes(h, buf) {
  for (let i = 0; i < buf.length; i++) {
    h = ((h ^ BigInt(buf[i])) * FNV_PRIME) & MASK64;
  }
  return h;
}

function foldStr(h, s) {
  const b = Buffer.from(s, "utf8");
  return foldBytes(mix(h, b.length), b);
}

function foldOptStr(h, s) {
  if (s === null || s === undefined) return mix(h, 0n);
  return foldStr(mix(h, 1n), s);
}

function foldOptU64(h, v) {
  if (v === null || v === undefined) return mix(h, 0n);
  return mix(mix(h, 1n), v);
}

function foldOptI32(h, v) {
  if (v === null || v === undefined) return mix(h, 0n);
  return mix(mix(h, 1n), BigInt(v >>> 0));
}

// Canonical codes (identical across Blood, Rust, and JS oracle)
const STEP_CODE = { C: 1, D: 2, E: 3, F: 4, G: 5, A: 6, B: 7 };
const STEP_SEMITONE = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const NOTE_TYPE_CODE = {
  maxima: 1, long: 2, breve: 3, whole: 4, half: 5, quarter: 6, eighth: 7,
  "16th": 8, "32nd": 9, "64th": 10, "128th": 11, "256th": 12, "512th": 13, "1024th": 14,
};
const ACCIDENTAL_CODE = {
  sharp: 1, natural: 2, flat: 3, "double-sharp": 4, "sharp-sharp": 5, "flat-flat": 6,
  "natural-sharp": 7, "natural-flat": 8, "quarter-flat": 9, "quarter-sharp": 10,
  "three-quarters-flat": 11, "three-quarters-sharp": 12, "triple-sharp": 13, "triple-flat": 14, other: 15,
};
const CLEF_SIGN_CODE = { G: 1, F: 2, C: 3, percussion: 4, TAB: 5, jianpu: 6, none: 7 };
const KEY_MODE_CODE = {
  major: 1, minor: 2, dorian: 3, phrygian: 4, lydian: 5,
  mixolydian: 6, aeolian: 7, locrian: 8, ionian: 9, none: 10,
};
const STEM_CODE = { up: 1, down: 2, double: 3, none: 4 };
const BAR_STYLE_CODE = {
  regular: 1, dotted: 2, dashed: 3, heavy: 4, "light-light": 5, "light-heavy": 6,
  "heavy-light": 7, "heavy-heavy": 8, tick: 9, short: 10, none: 11,
};
const BARLINE_LOC_CODE = { right: 1, left: 2, middle: 3 };
const DYNAMIC_CODE = {
  pppppp: 1, ppppp: 2, pppp: 3, ppp: 4, pp: 5, p: 6, mp: 7, mf: 8,
  f: 9, ff: 10, fff: 11, ffff: 12, fffff: 13, ffffff: 14, fp: 15,
  sf: 16, sfp: 17, sfpp: 18, sfz: 19, sffz: 20, sfzp: 21, rf: 22, rfz: 23, fz: 24, pf: 25, n: 26,
};

function toMidiNote(step, alter, octave) {
  const raw = (octave + 1) * 12 + STEP_SEMITONE[step] + alter;
  if (raw < 0) return 0;
  if (raw > 127) return 127;
  return raw;
}

// ---------------------------------------------------------------------------
// Deterministic String Quartet Generator (4 parts x 64 measures = 256 measures)
// ---------------------------------------------------------------------------
let rngState = 0x264b_100d;
function nextU32() {
  rngState = (Math.imul(rngState, 1664525) + 1013904223) >>> 0;
  return rngState;
}
function pick(arr) {
  return arr[nextU32() % arr.length];
}

const PARTS = [
  { id: "P1", name: "Violin I", abbr: "Vln. I", channel: 1, program: 41, clefSign: "G", clefLine: 2, baseOct: 4, stemDefault: "up" },
  { id: "P2", name: "Violin II", abbr: "Vln. II", channel: 2, program: 41, clefSign: "G", clefLine: 2, baseOct: 4, stemDefault: "up" },
  { id: "P3", name: "Viola", abbr: "Vla.", channel: 3, program: 42, clefSign: "C", clefLine: 3, baseOct: 3, stemDefault: "down" },
  { id: "P4", name: "Violoncello", abbr: "Vc.", channel: 4, program: 43, clefSign: "F", clefLine: 4, baseOct: 2, stemDefault: "down" },
];

const SECTIONS = [
  { startMeasure: 1, fifths: -1, mode: "minor", beats: "4", beatType: "4", bpm: "120", words: "Allegro con brio", dyn: "f" },
  { startMeasure: 17, fifths: 1, mode: "major", beats: "3", beatType: "4", bpm: "96", words: "dolce cantabile", dyn: "mp" },
  { startMeasure: 33, fifths: -2, mode: "minor", beats: "6", beatType: "8", bpm: "132", words: "agitato", dyn: "ff" },
  { startMeasure: 49, fifths: -1, mode: "minor", beats: "4", beatType: "4", bpm: "124", words: "Tempo I", dyn: "mf" },
];

// Scale tables per key (step, integer alter)
const SCALE_D_MINOR = [
  ["D", 0], ["E", 0], ["F", 0], ["G", 0], ["A", 0], ["B", -1], ["C", 1],
];
const SCALE_G_MAJOR = [
  ["G", 0], ["A", 0], ["B", 0], ["C", 0], ["D", 0], ["E", 0], ["F", 1],
];
const SCALE_G_MINOR = [
  ["G", 0], ["A", 0], ["B", -1], ["C", 0], ["D", 0], ["E", -1], ["F", 1],
];

function scaleForMeasure(m) {
  if (m >= 17 && m <= 32) return SCALE_G_MAJOR;
  if (m >= 33 && m <= 48) return SCALE_G_MINOR;
  return SCALE_D_MINOR;
}

function measureDivisionsTotal(m) {
  // divisions = 4 (1 quarter = 4, 1 eighth = 2, 1 sixteenth = 1)
  if (m >= 17 && m <= 32) return 12; // 3/4
  if (m >= 33 && m <= 48) return 12; // 6/8
  return 16; // 4/4
}

const RHYTHM_PATTERNS_16 = [
  // [dur, type, dots] — dense 6..8 notes per 4/4 measure
  [[2, "eighth", 0], [2, "eighth", 0], [2, "eighth", 0], [2, "eighth", 0], [4, "quarter", 0], [4, "quarter", 0]],
  [[4, "quarter", 0], [2, "eighth", 0], [1, "16th", 0], [1, "16th", 0], [2, "eighth", 0], [2, "eighth", 0], [4, "quarter", 0]],
  [[6, "quarter", 1], [2, "eighth", 0], [2, "eighth", 0], [2, "eighth", 0], [2, "eighth", 0], [2, "eighth", 0]],
  [[2, "eighth", 0], [1, "16th", 0], [1, "16th", 0], [4, "quarter", 0], [2, "eighth", 0], [2, "eighth", 0], [4, "quarter", 0]],
];

const RHYTHM_PATTERNS_12 = [
  // [dur, type, dots] — dense 5..7 notes per 3/4 or 6/8 measure
  [[2, "eighth", 0], [2, "eighth", 0], [2, "eighth", 0], [2, "eighth", 0], [4, "quarter", 0]],
  [[2, "eighth", 0], [2, "eighth", 0], [2, "eighth", 0], [1, "16th", 0], [1, "16th", 0], [2, "eighth", 0], [2, "eighth", 0]],
  [[4, "quarter", 0], [2, "eighth", 0], [2, "eighth", 0], [2, "eighth", 0], [2, "eighth", 0]],
  [[6, "quarter", 1], [2, "eighth", 0], [1, "16th", 0], [1, "16th", 0], [2, "eighth", 0]],
];

const DYN_CYCLE = ["pp", "p", "mp", "mf", "f", "ff", "sfz", "fp"];

const MEASURES_PER_PART = 64;
const lines = [];
let h = FNV_OFFSET;

const VERSION = "4.0";
const WORK_TITLE = "String Quartet No. 4 in D Minor";
const MOVEMENT_TITLE = "I. Allegro con brio";
const COMPOSER = "Clara Schumann";
const RIGHTS = "Public Domain";
const SOFTWARE = "MusicXML Bench Generator";
const ENC_YEAR = 2026;
const ENC_MONTH = 12;
const ENC_DAY = 31;
const ENC_DATE = "2026-12-31";

lines.push(`<?xml version="1.0" encoding="UTF-8"?>`);
lines.push(`<!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 4.0 Partwise//EN" "http://www.musicxml.org/dtds/partwise.dtd">`);
lines.push(`<score-partwise version="${VERSION}">`);
h = foldOptStr(mix(h, 0x2001), VERSION);

lines.push(`  <work><work-title>${WORK_TITLE}</work-title></work>`);
h = foldStr(mix(h, 0x2010), WORK_TITLE);

lines.push(`  <movement-title>${MOVEMENT_TITLE}</movement-title>`);
h = foldStr(mix(h, 0x2011), MOVEMENT_TITLE);

lines.push(`  <identification>`);
lines.push(`    <creator type="composer">${COMPOSER}</creator>`);
h = foldStr(foldOptStr(mix(h, 0x2012), "composer"), COMPOSER);
lines.push(`    <rights>${RIGHTS}</rights>`);
h = foldStr(mix(h, 0x2013), RIGHTS);
lines.push(`    <encoding>`);
lines.push(`      <software>${SOFTWARE}</software>`);
h = foldStr(mix(h, 0x2014), SOFTWARE);
lines.push(`      <encoding-date>${ENC_DATE}</encoding-date>`);
h = mix(mix(mix(mix(h, 0x2015), ENC_YEAR), ENC_MONTH), ENC_DAY);
lines.push(`    </encoding>`);
lines.push(`  </identification>`);

lines.push(`  <part-list>`);
for (const p of PARTS) {
  lines.push(`    <score-part id="${p.id}">`);
  lines.push(`      <part-name>${p.name}</part-name>`);
  lines.push(`      <part-abbreviation>${p.abbr}</part-abbreviation>`);
  lines.push(`      <midi-instrument id="${p.id}-I1">`);
  lines.push(`        <midi-channel>${p.channel}</midi-channel>`);
  lines.push(`        <midi-program>${p.program}</midi-program>`);
  lines.push(`      </midi-instrument>`);
  lines.push(`    </score-part>`);

  h = mix(h, 0x2020);
  h = foldStr(h, p.id);
  h = foldStr(h, p.name);
  h = foldOptStr(h, p.abbr);
  h = foldOptU64(h, p.channel);
  h = foldOptU64(h, p.program);
}
lines.push(`  </part-list>`);

let totalParts = 0;
let totalMeasures = 0;
let totalNotes = 0;
let totalRests = 0;
let totalChords = 0;
let totalBackups = 0;
let totalDirections = 0;
let totalBarlines = 0;
let totalDuration = 0n;

function emitNote(note) {
  totalNotes += 1;
  if (note.isRest) totalRests += 1;
  if (note.isChord) totalChords += 1;
  totalDuration += BigInt(note.duration);

  let s = `<note>`;
  if (note.isChord) s += `<chord/>`;
  if (note.isRest) {
    s += `<rest/>`;
  } else {
    s += `<pitch><step>${note.step}</step>`;
    if (note.alter !== 0) s += `<alter>${note.alter}</alter>`;
    s += `<octave>${note.octave}</octave></pitch>`;
  }
  s += `<duration>${note.duration}</duration>`;
  if (note.tieStop) s += `<tie type="stop"/>`;
  if (note.tieStart) s += `<tie type="start"/>`;
  if (note.voice !== null) s += `<voice>${note.voice}</voice>`;
  s += `<type>${note.type}</type>`;
  for (let d = 0; d < note.dots; d++) s += `<dot/>`;
  if (note.accidental) s += `<accidental>${note.accidental}</accidental>`;
  if (note.stem) s += `<stem>${note.stem}</stem>`;
  if (note.staff !== null) s += `<staff>${note.staff}</staff>`;
  s += `</note>`;
  lines.push(s);

  // Fold note into FNV-1a oracle
  const flags =
    (note.isRest ? 1 : 0) |
    (note.isChord ? 2 : 0) |
    (note.tieStart ? 8 : 0) |
    (note.tieStop ? 16 : 0);
  h = mix(mix(h, 0x2202), flags);
  if (!note.isRest) {
    h = mix(h, 1);
    h = mix(h, STEP_CODE[note.step]);
    h = mix(h, BigInt(note.alter >>> 0));
    h = mix(h, note.octave);
    h = mix(h, toMidiNote(note.step, note.alter, note.octave));
  } else {
    h = mix(h, 0);
  }
  h = foldOptU64(h, note.duration);
  h = foldOptStr(h, note.voice);
  h = mix(h, NOTE_TYPE_CODE[note.type]);
  h = mix(h, note.dots);
  h = mix(h, note.accidental ? ACCIDENTAL_CODE[note.accidental] : 0);
  h = foldOptU64(h, note.staff);
  h = mix(h, note.stem ? STEM_CODE[note.stem] : 0);
}

for (let pIdx = 0; pIdx < PARTS.length; pIdx++) {
  const part = PARTS[pIdx];
  totalParts += 1;
  lines.push(`  <part id="${part.id}">`);
  h = foldStr(mix(h, 0x2100), part.id);

  let carryTie = false;
  let carryPitch = null;

  for (let m = 1; m <= MEASURES_PER_PART; m++) {
    totalMeasures += 1;
    const mStr = String(m);
    lines.push(`    <measure number="${mStr}">`);
    h = foldStr(mix(h, 0x2110), mStr);

    const sec = SECTIONS.find((s) => s.startMeasure === m);
    if (sec) {
      lines.push(`      <attributes>`);
      h = mix(h, 0x2201);
      if (m === 1) {
        lines.push(`        <divisions>4</divisions>`);
        h = mix(mix(h, 0x2210), 4);
      }
      lines.push(`        <key><fifths>${sec.fifths}</fifths><mode>${sec.mode}</mode></key>`);
      h = mix(mix(mix(h, 0x2211), BigInt(sec.fifths >>> 0)), KEY_MODE_CODE[sec.mode]);
      lines.push(`        <time><beats>${sec.beats}</beats><beat-type>${sec.beatType}</beat-type></time>`);
      h = foldStr(foldStr(mix(h, 0x2212), sec.beats), sec.beatType);
      if (m === 1) {
        lines.push(`        <clef><sign>${part.clefSign}</sign><line>${part.clefLine}</line></clef>`);
        h = mix(mix(h, 0x2214), CLEF_SIGN_CODE[part.clefSign]);
        h = foldOptI32(h, part.clefLine);
        h = foldOptI32(h, null);
      }
      lines.push(`      </attributes>`);
      h = mix(h, 0x221f);

      if (pIdx === 0) {
        totalDirections += 1;
        lines.push(`      <direction placement="above">`);
        h = mix(h, 0x2205);
        lines.push(`        <direction-type><metronome><beat-unit>quarter</beat-unit><per-minute>${sec.bpm}</per-minute></metronome></direction-type>`);
        h = foldStr(mix(mix(mix(h, 0x2220), NOTE_TYPE_CODE.quarter), 0), sec.bpm);
        lines.push(`        <direction-type><words>${sec.words}</words></direction-type>`);
        h = foldStr(mix(h, 0x2222), sec.words);
        lines.push(`      </direction>`);
        h = mix(h, 0x222f);
      }

      totalDirections += 1;
      lines.push(`      <direction placement="below">`);
      h = mix(h, 0x2205);
      lines.push(`        <direction-type><dynamics><${sec.dyn}/></dynamics></direction-type>`);
      h = mix(mix(h, 0x2221), DYNAMIC_CODE[sec.dyn]);
      lines.push(`      </direction>`);
      h = mix(h, 0x222f);
    } else if (m % 8 === 5) {
      const dyn = DYN_CYCLE[(m + pIdx) % DYN_CYCLE.length];
      totalDirections += 1;
      lines.push(`      <direction placement="below">`);
      h = mix(h, 0x2205);
      lines.push(`        <direction-type><dynamics><${dyn}/></dynamics></direction-type>`);
      h = mix(mix(h, 0x2221), DYNAMIC_CODE[dyn]);
      lines.push(`      </direction>`);
      h = mix(h, 0x222f);
    }

    const scale = scaleForMeasure(m);
    const totalBarDur = measureDivisionsTotal(m);
    const pat = totalBarDur === 16 ? pick(RHYTHM_PATTERNS_16) : pick(RHYTHM_PATTERNS_12);

    // Voice 1 melody + occasional rests, ties, accidentals, and double-stop chords
    for (let idx = 0; idx < pat.length; idx++) {
      const [dur, ntype, dots] = pat[idx];
      const isLast = idx === pat.length - 1;
      const wantRest = idx > 0 && !carryTie && (nextU32() % 9 === 0);

      if (wantRest) {
        emitNote({
          isRest: true,
          isChord: false,
          step: null,
          alter: 0,
          octave: 0,
          duration: dur,
          tieStart: false,
          tieStop: false,
          voice: (m % 3 === 0) ? "1" : null,
          type: ntype,
          dots,
          accidental: null,
          stem: null,
          staff: (m % 3 === 0) ? 1 : null,
        });
        continue;
      }

      let step, alter, octave;
      let tieStop = false;
      if (carryTie && carryPitch) {
        ({ step, alter, octave } = carryPitch);
        tieStop = true;
        carryTie = false;
        carryPitch = null;
      } else {
        const deg = nextU32() % scale.length;
        [step, alter] = scale[deg];
        octave = part.baseOct + (deg >= 5 ? 1 : 0);
      }

      const startTie = isLast && m < MEASURES_PER_PART && (nextU32() % 7 === 0);
      if (startTie) {
        carryTie = true;
        carryPitch = { step, alter, octave };
      }

      const acc = alter === 1 ? "sharp" : alter === -1 ? "flat" : (nextU32() % 11 === 0 ? "natural" : null);
      const stem = octave >= part.baseOct + 1 ? "down" : part.stemDefault;

      emitNote({
        isRest: false,
        isChord: false,
        step,
        alter,
        octave,
        duration: dur,
        tieStart: startTie,
        tieStop,
        voice: (m % 3 === 0) ? "1" : null,
        type: ntype,
        dots,
        accidental: acc,
        stem,
        staff: (m % 3 === 0) ? 1 : null,
      });

      // Periodic double-stop chord tone on beats 1 or 3 (no ties on chord tones)
      if (idx === 0 && !tieStop && !startTie && (m + pIdx) % 3 === 0) {
        const deg2 = (nextU32() % scale.length);
        const [s2, a2] = scale[deg2];
        const o2 = Math.max(2, octave - (pIdx < 2 ? 0 : 1));
        emitNote({
          isRest: false,
          isChord: true,
          step: s2,
          alter: a2,
          octave: o2,
          duration: dur,
          tieStart: false,
          tieStop: false,
          voice: (m % 3 === 0) ? "1" : null,
          type: ntype,
          dots,
          accidental: a2 === 1 ? "sharp" : a2 === -1 ? "flat" : null,
          stem,
          staff: (m % 3 === 0) ? 1 : null,
        });
      }
    }

    // Periodic 2nd voice counter-line with <backup> (every 3rd measure)
    if (m % 3 === 0) {
      totalBackups += 1;
      lines.push(`      <backup><duration>${totalBarDur}</duration></backup>`);
      h = mix(mix(h, 0x2203), totalBarDur);

      const halfBar = totalBarDur / 2;
      const halfType = halfBar === 8 ? "half" : "quarter";
      const halfDots = halfBar === 6 ? 1 : 0;
      for (let v = 0; v < 2; v++) {
        const [sv, av] = scale[(m + v * 2) % scale.length];
        emitNote({
          isRest: false,
          isChord: false,
          step: sv,
          alter: av,
          octave: part.baseOct,
          duration: halfBar,
          tieStart: false,
          tieStop: false,
          voice: "2",
          type: halfType,
          dots: halfDots,
          accidental: null,
          stem: "down",
          staff: 1,
        });
      }
    }

    // Section / final barlines
    if (m === 16 || m === 32 || m === 48) {
      totalBarlines += 1;
      lines.push(`      <barline location="right"><bar-style>light-light</bar-style></barline>`);
      h = mix(mix(mix(h, 0x2206), BARLINE_LOC_CODE.right), BAR_STYLE_CODE["light-light"]);
    } else if (m === MEASURES_PER_PART) {
      totalBarlines += 1;
      lines.push(`      <barline location="right"><bar-style>light-heavy</bar-style></barline>`);
      h = mix(mix(mix(h, 0x2206), BARLINE_LOC_CODE.right), BAR_STYLE_CODE["light-heavy"]);
    }

    lines.push(`    </measure>`);
    h = mix(h, 0x211f);
  }

  lines.push(`  </part>`);
  h = mix(h, 0x210f);
}

lines.push(`</score-partwise>`);
lines.push(``);

h = mix(mix(mix(mix(mix(h, 0x2fff), totalParts), totalMeasures), totalNotes), totalDuration);
if (h === REJECTED) h = h ^ 1n;

const content = Buffer.from(lines.join("\n"), "utf8");
fs.writeFileSync(OUT_PATH, content);
const sha256 = crypto.createHash("sha256").update(content).digest("hex");

console.log(JSON.stringify({
  file: "fixture.bin",
  bytes: content.length,
  kib: Number((content.length / 1024).toFixed(2)),
  sha256,
  parts: totalParts,
  measures: totalMeasures,
  notes: totalNotes,
  rests: totalRests,
  chord_notes: totalChords,
  backups: totalBackups,
  directions: totalDirections,
  barlines: totalBarlines,
  total_duration: totalDuration.toString(),
  fnv1a_dec: h.toString(),
  fnv1a_hex: "0x" + h.toString(16).padStart(16, "0"),
}, null, 2));

#!/usr/bin/env node
// Deterministic SoundFont 2.01 (.sf2) benchmark fixture generator + independent JS wire oracle
// for 209-soundfont-sf2 (Blood `soundfont_sf2` v0.1.0 vs Rust `soundfont` 0.1.0).
//
// Produces `fixture.bin` (~240 KiB, bit-exact across runs):
// - Complete INFO chunk (ifil 2.1, isng, INAM, ICRD, IENG, IPRD, ICOP, ICMT, ISFT)
// - sdta/smpl: 24 synthetic musical 16-bit PCM waveforms (~117k samples / ~234 KiB incl. 46-zero tails)
// - pdta: 32 presets, 24 instruments, ~168 bags, ~900+ generators, 80 modulators, 24 sample headers + EOP/EOI/EOS

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_PATH = path.join(__dirname, "fixture.bin");

// ---------------------------------------------------------------------------
// Deterministic integer PRNG + integer-only musical waveform synthesizer
// ---------------------------------------------------------------------------

function makeRng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s ^ (s << 13)) >>> 0;
    s = (s ^ (s >>> 17)) >>> 0;
    s = (s ^ (s << 5)) >>> 0;
    return s;
  };
}

// Deterministic 1024-entry signed sine lookup table (amplitude +-30000) using exact integer rounding
// of standard IEEE-754 double sin(2*pi*k/1024), computed purely from a Taylor polynomial so it is
// 100% bit-identical across every JS runtime and CPU.
const SIN_TABLE = new Int16Array(1024);
(function initSinTable() {
  // Quadrant 0..256 using minimax/Taylor series of sin(x) for x in [0, pi/2]
  const PI = 3.141592653589793;
  for (let i = 0; i < 1024; i++) {
    let q = i & 1023;
    let sign = 1;
    if (q >= 512) {
      sign = -1;
      q -= 512;
    }
    if (q > 256) {
      q = 512 - q;
    }
    const x = (q / 256) * (PI / 2);
    const x2 = x * x;
    const x3 = x2 * x;
    const x5 = x3 * x2;
    const x7 = x5 * x2;
    const x9 = x7 * x2;
    const x11 = x9 * x2;
    const s = x - x3 / 6 + x5 / 120 - x7 / 5040 + x9 / 362880 - x11 / 39916800;
    SIN_TABLE[i] = Math.round(sign * s * 30000);
  }
})();

function lutSin(phase1024) {
  return SIN_TABLE[phase1024 & 1023];
}

function clampI16(v) {
  if (v > 32767) return 32767;
  if (v < -32768) return -32768;
  return v | 0;
}

function synthWaveform(kind, len, period, rng) {
  const out = new Int16Array(len);
  for (let i = 0; i < len; i++) {
    const p1 = Math.floor((i * 1024) / period) & 1023;
    const p2 = (p1 * 2) & 1023;
    const p3 = (p1 * 3) & 1023;
    const p5 = (p1 * 5) & 1023;
    let val = 0;
    switch (kind % 8) {
      case 0: // Pure / warm sine
        val = lutSin(p1);
        break;
      case 1: // Additive sawtooth (harmonics 1..5)
        val = Math.trunc(
          (lutSin(p1) * 10 + lutSin(p2) * 5 + lutSin(p3) * 3 + lutSin(p5) * 2) / 18
        );
        break;
      case 2: // Band-limited square (odd harmonics)
        val = Math.trunc((lutSin(p1) * 12 + lutSin(p3) * 4 + lutSin(p5) * 2) / 15);
        break;
      case 3: // Triangle wave
        {
          const t = p1 < 256 ? p1 : p1 < 768 ? 512 - p1 : p1 - 1024;
          val = Math.trunc((t * 28000) / 256);
        }
        break;
      case 4: // Organ drawbars (1 + 2 + 4 + 3)
        val = Math.trunc((lutSin(p1) * 8 + lutSin(p2) * 6 + lutSin(p3) * 4 + lutSin((p1 * 4) & 1023) * 3) / 18);
        break;
      case 5: // FM metallic bell
        {
          const mod = Math.trunc((lutSin(p3) * 180) / 30000);
          const env = Math.max(200, 1024 - Math.trunc((i * 800) / len));
          val = Math.trunc((lutSin(p1 + mod) * env) / 1024);
        }
        break;
      case 6: // Strings detuned pair
        {
          const pd = Math.floor((i * 1027) / period) & 1023;
          val = Math.trunc((lutSin(p1) + lutSin(pd) + Math.trunc(lutSin(p2) / 2)) / 2);
        }
        break;
      case 7: // Percussive hit (pitched body + deterministic noise transient)
        {
          const env = Math.max(0, 1024 - Math.trunc((i * 1024) / len));
          const noise = ((rng() & 0xffff) - 32768) >> 2;
          const body = lutSin(Math.floor((i * 1024) / (period + (i >> 5))) & 1023);
          const mix = i < 320 ? Math.trunc((body * 2 + noise) / 3) : body;
          val = Math.trunc((mix * env * env) / (1024 * 1024));
        }
        break;
    }
    out[i] = clampI16(val);
  }
  return out;
}

// ---------------------------------------------------------------------------
// RIFF & SF2 binary writers
// ---------------------------------------------------------------------------

function fourcc(s) {
  return Buffer.from(s, "ascii");
}

function u16le(v) {
  const b = Buffer.alloc(2);
  b.writeUInt16LE(v & 0xffff, 0);
  return b;
}

function i16le(v) {
  const b = Buffer.alloc(2);
  b.writeInt16LE(v, 0);
  return b;
}

function u32le(v) {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(v >>> 0, 0);
  return b;
}

function makeChunk(id, payload) {
  const pad = payload.length & 1 ? Buffer.from([0]) : Buffer.alloc(0);
  return Buffer.concat([fourcc(id), u32le(payload.length), payload, pad]);
}

function makeList(listType, body) {
  const payload = Buffer.concat([fourcc(listType), body]);
  return makeChunk("LIST", payload);
}

function makeInfoText(id, text) {
  const raw = Buffer.from(text, "ascii");
  const nulCount = (raw.length + 1) % 2 === 0 ? 1 : 2;
  return makeChunk(id, Buffer.concat([raw, Buffer.alloc(nulCount)]));
}

function fixedName20(text) {
  const b = Buffer.alloc(20);
  b.write(text.slice(0, 19), 0, "ascii");
  return b;
}

// SF2 GeneratorType constants
const GEN = {
  StartAddrsOffset: 0,
  ModLfoToPitch: 5,
  VibLfoToPitch: 6,
  InitialFilterFc: 8,
  InitialFilterQ: 9,
  ModEnvToFilterFc: 11,
  ChorusEffectsSend: 15,
  ReverbEffectsSend: 16,
  Pan: 17,
  DelayModLfo: 21,
  FreqModLfo: 22,
  DelayVibLfo: 23,
  FreqVibLfo: 24,
  AttackModEnv: 26,
  DecayModEnv: 28,
  SustainModEnv: 29,
  ReleaseModEnv: 30,
  DelayVolEnv: 33,
  AttackVolEnv: 34,
  HoldVolEnv: 35,
  DecayVolEnv: 36,
  SustainVolEnv: 37,
  ReleaseVolEnv: 38,
  Instrument: 41,
  KeyRange: 43,
  VelRange: 44,
  InitialAttenuation: 48,
  CoarseTune: 51,
  FineTune: 52,
  SampleID: 53,
  SampleModes: 54,
  ScaleTuning: 56,
  ExclusiveClass: 57,
  OverridingRootKey: 58,
};

function genRange(op, lo, hi) {
  return { op, raw: (lo & 0xff) | ((hi & 0xff) << 8) };
}
function genU16(op, val) {
  return { op, raw: val & 0xffff };
}
function genI16(op, val) {
  return { op, raw: val & 0xffff };
}

// Valid Modulator presets (dest <= 60, transform in {0, 2})
const MOD_TEMPLATES = [
  { src: 0x0502, dest: GEN.InitialAttenuation, amt: 960, amtSrc: 0x0000, trans: 0 },
  { src: 0x0102, dest: GEN.InitialFilterFc, amt: -2400, amtSrc: 0x0000, trans: 0 },
  { src: 0x0081, dest: GEN.VibLfoToPitch, amt: 50, amtSrc: 0x0000, trans: 0 },
  { src: 0x0587, dest: GEN.InitialAttenuation, amt: 960, amtSrc: 0x0000, trans: 0 },
  { src: 0x028a, dest: GEN.Pan, amt: 500, amtSrc: 0x0000, trans: 0 },
  { src: 0x000d, dest: GEN.VibLfoToPitch, amt: 75, amtSrc: 0x0000, trans: 0 },
  { src: 0x00db, dest: GEN.ReverbEffectsSend, amt: 200, amtSrc: 0x0000, trans: 0 },
  { src: 0x00dd, dest: GEN.ChorusEffectsSend, amt: 200, amtSrc: 0x0000, trans: 2 },
];

// ---------------------------------------------------------------------------
// Build complete SoundFont 2.01 fixture (~240 KiB)
// ---------------------------------------------------------------------------

function buildFixture() {
  const rng = makeRng(0x53463209);

  // 1. 24 synthetic musical waveforms (~4,800 samples + 46 zeros each -> ~116,304 samples = ~232.6 KiB)
  const SAMPLE_SPECS = [
    { name: "GrandPianoC3_L", kind: 0, len: 4864, period: 168, sr: 44100, pitch: 48, corr: 0, type: 4, link: 1 },
    { name: "GrandPianoC3_R", kind: 6, len: 4864, period: 168, sr: 44100, pitch: 48, corr: 1, type: 2, link: 0 },
    { name: "GrandPianoC5_L", kind: 0, len: 4608, period: 84, sr: 44100, pitch: 72, corr: -1, type: 4, link: 3 },
    { name: "GrandPianoC5_R", kind: 6, len: 4608, period: 84, sr: 44100, pitch: 72, corr: 0, type: 2, link: 2 },
    { name: "ElecPianoA3", kind: 5, len: 4800, period: 200, sr: 44100, pitch: 57, corr: 2, type: 1, link: 0 },
    { name: "ElecPianoA5", kind: 5, len: 4640, period: 100, sr: 44100, pitch: 81, corr: -2, type: 1, link: 0 },
    { name: "DrawbarOrganC4", kind: 4, len: 4920, period: 168, sr: 44100, pitch: 60, corr: 0, type: 1, link: 0 },
    { name: "ChurchOrganC3", kind: 4, len: 4920, period: 336, sr: 44100, pitch: 48, corr: 0, type: 1, link: 0 },
    { name: "WarmStringsC3_L", kind: 6, len: 4960, period: 336, sr: 44100, pitch: 48, corr: -3, type: 4, link: 9 },
    { name: "WarmStringsC3_R", kind: 6, len: 4960, period: 334, sr: 44100, pitch: 48, corr: 3, type: 2, link: 8 },
    { name: "WarmStringsC5_L", kind: 6, len: 4720, period: 84, sr: 44100, pitch: 72, corr: -2, type: 4, link: 11 },
    { name: "WarmStringsC5_R", kind: 6, len: 4720, period: 85, sr: 44100, pitch: 72, corr: 2, type: 2, link: 10 },
    { name: "AnalogSawC2", kind: 1, len: 4880, period: 672, sr: 44100, pitch: 36, corr: 0, type: 1, link: 0 },
    { name: "AnalogSawC4", kind: 1, len: 4760, period: 168, sr: 44100, pitch: 60, corr: 0, type: 1, link: 0 },
    { name: "AnalogSquareC3", kind: 2, len: 4800, period: 336, sr: 44100, pitch: 48, corr: 4, type: 1, link: 0 },
    { name: "AnalogSquareC5", kind: 2, len: 4680, period: 84, sr: 44100, pitch: 72, corr: -4, type: 1, link: 0 },
    { name: "SoftTriFluteC4", kind: 3, len: 4840, period: 168, sr: 48000, pitch: 60, corr: 0, type: 1, link: 0 },
    { name: "SoftTriFluteC6", kind: 3, len: 4640, period: 42, sr: 48000, pitch: 84, corr: 0, type: 1, link: 0 },
    { name: "SynthBassE1", kind: 1, len: 4920, period: 536, sr: 44100, pitch: 28, corr: -5, type: 1, link: 0 },
    { name: "SubSineBassC2", kind: 0, len: 4800, period: 672, sr: 44100, pitch: 36, corr: 0, type: 1, link: 0 },
    { name: "FmTubularBellC5", kind: 5, len: 4960, period: 84, sr: 48000, pitch: 72, corr: 5, type: 1, link: 0 },
    { name: "AcousticKick", kind: 7, len: 4400, period: 380, sr: 44100, pitch: 36, corr: 0, type: 1, link: 0 },
    { name: "StudioSnare", kind: 7, len: 4320, period: 190, sr: 44100, pitch: 38, corr: 0, type: 1, link: 0 },
    { name: "ClosedHiHat", kind: 7, len: 4160, period: 64, sr: 44100, pitch: 42, corr: 0, type: 1, link: 0 },
  ];

  const smplParts = [];
  const sampleHeaders = [];
  let cursorPts = 0;

  for (let i = 0; i < SAMPLE_SPECS.length; i++) {
    const sp = SAMPLE_SPECS[i];
    const pcm = synthWaveform(sp.kind, sp.len, sp.period, rng);
    const tailZeros = 46;
    const rawBuf = Buffer.alloc((sp.len + tailZeros) * 2);
    for (let k = 0; k < sp.len; k++) {
      rawBuf.writeInt16LE(pcm[k], k * 2);
    }
    smplParts.push(rawBuf);

    const start = cursorPts;
    const end = cursorPts + sp.len;
    const isPerc = sp.kind === 7;
    const loopStart = isPerc ? start : start + sp.period * 2;
    const loopEnd = isPerc ? start + 64 : end - sp.period;

    sampleHeaders.push({
      name: sp.name,
      start,
      end,
      loopStart,
      loopEnd,
      sampleRate: sp.sr,
      origPitch: sp.pitch,
      pitchCorr: sp.corr,
      sampleLink: sp.link,
      sampleType: sp.type,
    });
    cursorPts += sp.len + tailZeros;
  }
  const smplPayload = Buffer.concat(smplParts);

  // 2. 24 Instruments (2-4 zones each + global zone on even instruments -> ~88 bags, ~640 gens, 48 mods)
  const instruments = [];
  const INST_NAMES = [
    "ConcertGrand", "BrightPiano", "ElectricPiano", "HonkyTonk",
    "DrawbarOrgan", "PipeOrgan", "WarmStrings", "ChamberStrings",
    "SynthSawLead", "SupersawPad", "SquareChiptune", "HollowSquare",
    "TriFlute", "AiryOcarina", "AnalogBass", "SubBass808",
    "TubularBell", "CrystalBell", "HybridPianoStr", "StereoBrassSaw",
    "PluckedPoly", "DreamPad", "AmbientBellPad", "StandardDrumKit",
  ];

  for (let ii = 0; ii < 24; ii++) {
    const zones = [];
    // Global zone on half of instruments
    if (ii % 2 === 0) {
      zones.push({
        gens: [
          genI16(GEN.InitialFilterFc, 7200 + (ii * 200) % 5000),
          genI16(GEN.InitialFilterQ, (ii * 15) % 120),
          genI16(GEN.AttackVolEnv, -9000 + (ii * 350) % 4000),
          genI16(GEN.DecayVolEnv, -1200 + (ii * 180) % 2400),
          genI16(GEN.SustainVolEnv, 120 + (ii * 40) % 400),
          genI16(GEN.ReleaseVolEnv, -2400 + (ii * 220) % 3000),
        ],
        mods: [MOD_TEMPLATES[ii % MOD_TEMPLATES.length], MOD_TEMPLATES[(ii + 2) % MOD_TEMPLATES.length]],
      });
    }

    if (ii === 23) {
      // Standard Drum Kit: 3 key-mapped zones (Kick 36, Snare 38, Hat 42)
      const drumZones = [
        { kLo: 35, kHi: 36, sId: 21, ex: 0, pan: 0, fc: 12000 },
        { kLo: 38, kHi: 40, sId: 22, ex: 0, pan: -80, fc: 11500 },
        { kLo: 42, kHi: 46, sId: 23, ex: 1, pan: 180, fc: 13200 },
      ];
      for (const dz of drumZones) {
        zones.push({
          gens: [
            genRange(GEN.KeyRange, dz.kLo, dz.kHi),
            genRange(GEN.VelRange, 1, 127),
            genI16(GEN.InitialFilterFc, dz.fc),
            genI16(GEN.AttackVolEnv, -12000),
            genI16(GEN.DecayVolEnv, -1500),
            genI16(GEN.SustainVolEnv, 960),
            genI16(GEN.ReleaseVolEnv, -2000),
            genI16(GEN.Pan, dz.pan),
            genI16(GEN.SampleModes, 0),
            genI16(GEN.ExclusiveClass, dz.ex),
            genU16(GEN.SampleID, dz.sId),
          ],
          mods: [],
        });
      }
    } else {
      // 3 local zones per melodic instrument (low/mid/high or stereo pair + vel split)
      const numLocal = ii % 3 === 0 ? 4 : 3;
      const baseSample = (ii * 2) % 21;
      for (let z = 0; z < numLocal; z++) {
        const sId = (baseSample + z) % 21;
        const kLo = z === 0 ? 0 : z === 1 ? 48 : z === 2 ? 72 : 48;
        const kHi = z === 0 ? 59 : z === 1 ? 83 : z === 2 ? 127 : 96;
        const vLo = z === 3 ? 64 : 1;
        const vHi = z === 3 ? 127 : 127;
        const pan = z % 2 === 0 ? -250 + (ii * 19) % 200 : 250 - (ii * 17) % 200;
        const gens = [
          genRange(GEN.KeyRange, kLo, kHi),
          genRange(GEN.VelRange, vLo, vHi),
          genI16(GEN.InitialFilterFc, 6400 + ((ii * 311 + z * 907) % 6800)),
          genI16(GEN.AttackVolEnv, -10000 + ((ii * 233 + z * 419) % 5000)),
          genI16(GEN.DecayVolEnv, -2000 + ((ii * 173 + z * 313) % 3500)),
          genI16(GEN.SustainVolEnv, 80 + ((ii * 53 + z * 97) % 500)),
          genI16(GEN.ReleaseVolEnv, -3000 + ((ii * 197 + z * 277) % 4000)),
          genI16(GEN.Pan, pan),
          genI16(GEN.ReverbEffectsSend, (ii * 29 + z * 41) % 400),
          genI16(GEN.ChorusEffectsSend, (ii * 23 + z * 37) % 350),
          genI16(GEN.SampleModes, 1),
          genU16(GEN.SampleID, sId),
        ];
        const mods = z === 0 ? [MOD_TEMPLATES[(ii + z) % MOD_TEMPLATES.length]] : [];
        zones.push({ gens, mods });
      }
    }
    instruments.push({ name: INST_NAMES[ii], zones });
  }

  // 3. 32 Presets (banks 0, 1, 8, 128; global zones + split/layered zones -> ~80 bags, ~270 gens, 32 mods)
  const presets = [];
  for (let pi = 0; pi < 32; pi++) {
    const isDrum = pi === 31;
    const bank = isDrum ? 128 : pi < 20 ? 0 : pi < 26 ? 1 : 8;
    const prog = isDrum ? 0 : pi < 20 ? pi : pi < 26 ? pi - 20 : pi - 26;
    const name = isDrum ? "Standard Drum Kit" : `Preset_${String(pi).padStart(2, "0")}_${INST_NAMES[pi % 23].slice(0, 8)}`;
    const zones = [];

    if (pi % 2 === 0 && !isDrum) {
      zones.push({
        gens: [
          genI16(GEN.InitialFilterFc, -400 + (pi * 125) % 1600),
          genI16(GEN.ReverbEffectsSend, 100 + (pi * 17) % 300),
          genI16(GEN.ChorusEffectsSend, 50 + (pi * 13) % 250),
        ],
        mods: [MOD_TEMPLATES[pi % MOD_TEMPLATES.length]],
      });
    }

    if (isDrum) {
      zones.push({
        gens: [genRange(GEN.KeyRange, 0, 127), genRange(GEN.VelRange, 1, 127), genU16(GEN.Instrument, 23)],
        mods: [],
      });
    } else {
      const layers = pi % 4 === 0 ? 3 : 2;
      for (let l = 0; l < layers; l++) {
        const instId = (pi + l * 5) % 23;
        const kLo = layers === 2 ? (l === 0 ? 0 : 48) : l * 36;
        const kHi = layers === 2 ? (l === 0 ? 71 : 127) : l === 2 ? 127 : (l + 1) * 36 + 18;
        const vLo = l === 0 ? 1 : 32;
        const vHi = 127;
        const mods = l === 0 && pi % 2 === 1 ? [MOD_TEMPLATES[(pi + 3) % MOD_TEMPLATES.length]] : [];
        zones.push({
          gens: [
            genRange(GEN.KeyRange, kLo, kHi),
            genRange(GEN.VelRange, vLo, vHi),
            genI16(GEN.InitialAttenuation, (pi * 7 + l * 25) % 180),
            genI16(GEN.Pan, l === 0 ? -120 : 120),
            genI16(GEN.FineTune, ((pi + l) % 11) - 5),
            genU16(GEN.Instrument, instId),
          ],
          mods,
        });
      }
    }

    presets.push({
      name,
      preset: prog,
      bank,
      library: pi,
      genre: bank,
      morphology: 0,
      zones,
    });
  }

  // Serialize INFO
  const infoBody = Buffer.concat([
    makeChunk("ifil", Buffer.concat([u16le(2), u16le(1)])),
    makeInfoText("isng", "EMU8000"),
    makeInfoText("INAM", "Blood Synth GM Chamber Bank"),
    makeInfoText("ICRD", "2026-12-31"),
    makeInfoText("IENG", "Blood Libs Benchmark Audio"),
    makeInfoText("IPRD", "OxiSynth / Blood Audio"),
    makeInfoText("ICOP", "MIT License (Synthetic PCM)"),
    makeInfoText("ICMT", "Deterministic SoundFont 2.01 benchmark bank: 24 waveforms, 24 instruments, 32 presets"),
    makeInfoText("ISFT", "blood-sniper-sf2-gen 1.0"),
  ]);

  // Serialize sdta
  const sdtaBody = makeChunk("smpl", smplPayload);

  // Serialize pdta
  const phdrBufs = [];
  const pbagBufs = [];
  const pmodBufs = [];
  const pgenBufs = [];
  let pbagIdx = 0, pmodIdx = 0, pgenIdx = 0;

  for (const p of presets) {
    phdrBufs.push(
      Buffer.concat([
        fixedName20(p.name),
        u16le(p.preset),
        u16le(p.bank),
        u16le(pbagIdx),
        u32le(p.library),
        u32le(p.genre),
        u32le(p.morphology),
      ])
    );
    for (const z of p.zones) {
      pbagBufs.push(Buffer.concat([u16le(pgenIdx), u16le(pmodIdx)]));
      pbagIdx++;
      for (const g of z.gens) {
        pgenBufs.push(Buffer.concat([u16le(g.op), u16le(g.raw)]));
        pgenIdx++;
      }
      for (const m of z.mods) {
        pmodBufs.push(Buffer.concat([u16le(m.src), u16le(m.dest), i16le(m.amt), u16le(m.amtSrc), u16le(m.trans)]));
        pmodIdx++;
      }
    }
  }
  // Terminals: EOP, pbag, pmod, pgen
  phdrBufs.push(Buffer.concat([fixedName20("EOP"), u16le(0), u16le(0), u16le(pbagIdx), u32le(0), u32le(0), u32le(0)]));
  pbagBufs.push(Buffer.concat([u16le(pgenIdx), u16le(pmodIdx)]));
  pmodBufs.push(Buffer.alloc(10));
  pgenBufs.push(Buffer.alloc(4));

  const instBufs = [];
  const ibagBufs = [];
  const imodBufs = [];
  const igenBufs = [];
  let ibagIdx = 0, imodIdx = 0, igenIdx = 0;

  for (const inst of instruments) {
    instBufs.push(Buffer.concat([fixedName20(inst.name), u16le(ibagIdx)]));
    for (const z of inst.zones) {
      ibagBufs.push(Buffer.concat([u16le(igenIdx), u16le(imodIdx)]));
      ibagIdx++;
      for (const g of z.gens) {
        igenBufs.push(Buffer.concat([u16le(g.op), u16le(g.raw)]));
        igenIdx++;
      }
      for (const m of z.mods) {
        imodBufs.push(Buffer.concat([u16le(m.src), u16le(m.dest), i16le(m.amt), u16le(m.amtSrc), u16le(m.trans)]));
        imodIdx++;
      }
    }
  }
  // Terminals: EOI, ibag, imod, igen
  instBufs.push(Buffer.concat([fixedName20("EOI"), u16le(ibagIdx)]));
  ibagBufs.push(Buffer.concat([u16le(igenIdx), u16le(imodIdx)]));
  imodBufs.push(Buffer.alloc(10));
  igenBufs.push(Buffer.alloc(4));

  const shdrBufs = [];
  for (const sh of sampleHeaders) {
    const b = Buffer.alloc(46);
    fixedName20(sh.name).copy(b, 0);
    b.writeUInt32LE(sh.start, 20);
    b.writeUInt32LE(sh.end, 24);
    b.writeUInt32LE(sh.loopStart, 28);
    b.writeUInt32LE(sh.loopEnd, 32);
    b.writeUInt32LE(sh.sampleRate, 36);
    b.writeUInt8(sh.origPitch, 40);
    b.writeInt8(sh.pitchCorr, 41);
    b.writeUInt16LE(sh.sampleLink, 42);
    b.writeUInt16LE(sh.sampleType, 44);
    shdrBufs.push(b);
  }
  // Terminal EOS
  const eos = Buffer.alloc(46);
  fixedName20("EOS").copy(eos, 0);
  shdrBufs.push(eos);

  const pdtaBody = Buffer.concat([
    makeChunk("phdr", Buffer.concat(phdrBufs)),
    makeChunk("pbag", Buffer.concat(pbagBufs)),
    makeChunk("pmod", Buffer.concat(pmodBufs)),
    makeChunk("pgen", Buffer.concat(pgenBufs)),
    makeChunk("inst", Buffer.concat(instBufs)),
    makeChunk("ibag", Buffer.concat(ibagBufs)),
    makeChunk("imod", Buffer.concat(imodBufs)),
    makeChunk("igen", Buffer.concat(igenBufs)),
    makeChunk("shdr", Buffer.concat(shdrBufs)),
  ]);

  const lists = Buffer.concat([
    makeList("INFO", infoBody),
    makeList("sdta", sdtaBody),
    makeList("pdta", pdtaBody),
  ]);

  const riff = Buffer.concat([fourcc("RIFF"), u32le(4 + lists.length), fourcc("sfbk"), lists]);
  return {
    buf: riff,
    stats: {
      presets: presets.length,
      instruments: instruments.length,
      samples: sampleHeaders.length,
      samplePoints: cursorPts,
      pbags: pbagIdx,
      pmods: pmodIdx,
      pgens: pgenIdx,
      ibags: ibagIdx,
      imods: imodIdx,
      igens: igenIdx,
    },
  };
}

// ---------------------------------------------------------------------------
// Independent JS Wire Oracle (FNV-1a 64-bit) — parses raw bytes from scratch
// ---------------------------------------------------------------------------

const FNV_OFFSET = 0xcbf29ce484222325n;
const FNV_PRIME = 0x0100000001b3n;
const MASK64 = 0xffffffffffffffffn;
const REJECTED = 0xdeadbeefdeadbeefn;

function mix(h, v) {
  return ((h ^ BigInt(v)) * FNV_PRIME) & MASK64;
}

function foldBytes(h, buf) {
  for (let i = 0; i < buf.length; i++) {
    h = ((h ^ BigInt(buf[i])) * FNV_PRIME) & MASK64;
  }
  return h;
}

function foldStr(h, buf) {
  h = mix(h, buf.length);
  return foldBytes(h, buf);
}

function foldOptStr(h, optBuf) {
  if (optBuf === null || optBuf === undefined) {
    return mix(h, 0);
  }
  h = mix(h, 1);
  return foldStr(h, optBuf);
}

function trimNul(buf) {
  const idx = buf.indexOf(0);
  return idx >= 0 ? buf.subarray(0, idx) : buf;
}

function trimNulEndWs(buf) {
  const s = trimNul(buf);
  let end = s.length;
  while (end > 0 && (s[end - 1] === 0x20 || s[end - 1] === 0x09 || s[end - 1] === 0x0d || s[end - 1] === 0x0a)) {
    end--;
  }
  return s.subarray(0, end);
}

function oracleOneCall(data) {
  if (data.length < 12) return REJECTED;
  if (data.subarray(0, 4).toString("ascii") !== "RIFF") return REJECTED;
  const riffSize = data.readUInt32LE(4);
  if (8 + riffSize > data.length) return REJECTED;
  if (data.subarray(8, 12).toString("ascii") !== "sfbk") return REJECTED;

  const riffEnd = 8 + riffSize;
  let infoSlice = null;
  let smplOff = 0, smplLen = 0, hasSmpl = false;
  let sm24Off = 0, sm24Len = 0, hasSm24 = false;
  const pdta = {};

  let off = 12;
  while (off + 8 <= riffEnd) {
    const id = data.subarray(off, off + 4).toString("ascii");
    const sz = data.readUInt32LE(off + 4);
    if (id !== "LIST" || sz < 4 || off + 8 + sz > riffEnd) return REJECTED;
    const lt = data.subarray(off + 8, off + 12).toString("ascii");
    const bodyStart = off + 12;
    const bodyEnd = off + 8 + sz;
    if (lt === "INFO") {
      infoSlice = data.subarray(bodyStart, bodyEnd);
    } else if (lt === "sdta") {
      let p = bodyStart;
      while (p + 8 <= bodyEnd) {
        const sid = data.subarray(p, p + 4).toString("ascii");
        const ssz = data.readUInt32LE(p + 4);
        if (sid === "smpl") {
          hasSmpl = true;
          smplOff = p + 8;
          smplLen = ssz;
        } else if (sid === "sm24") {
          hasSm24 = true;
          sm24Off = p + 8;
          sm24Len = ssz;
        }
        p += 8 + ssz + (ssz & 1);
      }
    } else if (lt === "pdta") {
      let p = bodyStart;
      while (p + 8 <= bodyEnd) {
        const sid = data.subarray(p, p + 4).toString("ascii");
        const ssz = data.readUInt32LE(p + 4);
        pdta[sid] = data.subarray(p + 8, p + 8 + ssz);
        p += 8 + ssz + (ssz & 1);
      }
    }
    off += 8 + sz + (sz & 1);
  }

  if (!infoSlice || !pdta.phdr || !pdta.inst || !pdta.shdr) return REJECTED;

  // Parse INFO sub-chunks
  const info = {
    major: 0, minor: 0,
    bankName: Buffer.alloc(0),
    soundEngine: Buffer.alloc(0),
    software: null,
    creationDate: null,
    engineers: null,
    product: null,
    copyright: null,
    comments: null,
  };
  let ip = 0;
  while (ip + 8 <= infoSlice.length) {
    const sid = infoSlice.subarray(ip, ip + 4).toString("ascii");
    const ssz = infoSlice.readUInt32LE(ip + 4);
    const pay = infoSlice.subarray(ip + 8, ip + 8 + ssz);
    if (sid === "ifil") {
      info.major = pay.readUInt16LE(0);
      info.minor = pay.readUInt16LE(2);
    } else if (sid === "INAM") info.bankName = trimNul(pay);
    else if (sid === "isng") info.soundEngine = trimNul(pay);
    else if (sid === "ISFT") info.software = trimNul(pay);
    else if (sid === "ICRD") info.creationDate = trimNul(pay);
    else if (sid === "IENG") info.engineers = trimNul(pay);
    else if (sid === "IPRD") info.product = trimNul(pay);
    else if (sid === "ICOP") info.copyright = trimNul(pay);
    else if (sid === "ICMT") info.comments = trimNul(pay);
    ip += 8 + ssz + (ssz & 1);
  }

  let h = FNV_OFFSET;
  // 1. INFO
  h = mix(h, info.major);
  h = mix(h, info.minor);
  h = foldStr(h, info.bankName);
  h = foldStr(h, info.soundEngine);
  h = foldOptStr(h, info.software);
  h = foldOptStr(h, info.creationDate);
  h = foldOptStr(h, info.engineers);
  h = foldOptStr(h, info.product);
  h = foldOptStr(h, info.copyright);
  h = foldOptStr(h, info.comments);

  function foldZoneRange(hIn, bagBuf, genBuf, modBuf, bagStart, bagEnd) {
    let hz = mix(hIn, bagEnd - bagStart);
    for (let bi = bagStart; bi < bagEnd; bi++) {
      const gStart = bagBuf.readUInt16LE(bi * 4);
      const mStart = bagBuf.readUInt16LE(bi * 4 + 2);
      const gEnd = bagBuf.readUInt16LE((bi + 1) * 4);
      const mEnd = bagBuf.readUInt16LE((bi + 1) * 4 + 2);

      hz = mix(hz, gEnd - gStart);
      for (let gi = gStart; gi < gEnd; gi++) {
        const op = genBuf.readUInt16LE(gi * 4);
        const lo = genBuf[gi * 4 + 2];
        const hi = genBuf[gi * 4 + 3];
        const raw = genBuf.readUInt16LE(gi * 4 + 2);
        hz = mix(hz, op);
        if (op === 43 || op === 44) {
          hz = mix(hz, 1);
          hz = mix(hz, lo);
          hz = mix(hz, hi);
        } else if (op === 41 || op === 53) {
          hz = mix(hz, 2);
          hz = mix(hz, raw);
        } else {
          hz = mix(hz, 3);
          hz = mix(hz, raw);
        }
      }

      hz = mix(hz, mEnd - mStart);
      for (let mi = mStart; mi < mEnd; mi++) {
        const mo = mi * 10;
        hz = mix(hz, modBuf.readUInt16LE(mo));
        hz = mix(hz, modBuf.readUInt16LE(mo + 2));
        hz = mix(hz, modBuf.readUInt16LE(mo + 4));
        hz = mix(hz, modBuf.readUInt16LE(mo + 6));
        hz = mix(hz, modBuf.readUInt16LE(mo + 8));
      }
    }
    return hz;
  }

  // 2. Presets (excluding EOP)
  const presetCount = pdta.phdr.length / 38 - 1;
  h = mix(h, presetCount);
  for (let i = 0; i < presetCount; i++) {
    const o = i * 38;
    const name = trimNulEndWs(pdta.phdr.subarray(o, o + 20));
    const preset = pdta.phdr.readUInt16LE(o + 20);
    const bank = pdta.phdr.readUInt16LE(o + 22);
    const bagId = pdta.phdr.readUInt16LE(o + 24);
    const nextBagId = pdta.phdr.readUInt16LE(o + 38 + 24);
    const library = pdta.phdr.readUInt32LE(o + 26);
    const genre = pdta.phdr.readUInt32LE(o + 30);
    const morphology = pdta.phdr.readUInt32LE(o + 34);
    h = foldStr(h, name);
    h = mix(h, preset);
    h = mix(h, bank);
    h = mix(h, bagId);
    h = mix(h, library);
    h = mix(h, genre);
    h = mix(h, morphology);
    h = foldZoneRange(h, pdta.pbag, pdta.pgen, pdta.pmod, bagId, nextBagId);
  }

  // 3. Instruments (excluding EOI)
  const instCount = pdta.inst.length / 22 - 1;
  h = mix(h, instCount);
  for (let i = 0; i < instCount; i++) {
    const o = i * 22;
    const name = trimNulEndWs(pdta.inst.subarray(o, o + 20));
    const bagId = pdta.inst.readUInt16LE(o + 20);
    const nextBagId = pdta.inst.readUInt16LE(o + 22 + 20);
    h = foldStr(h, name);
    h = mix(h, bagId);
    h = foldZoneRange(h, pdta.ibag, pdta.igen, pdta.imod, bagId, nextBagId);
  }

  // 4. Sample headers (excluding EOS)
  const shdrCount = pdta.shdr.length / 46 - 1;
  h = mix(h, shdrCount);
  for (let i = 0; i < shdrCount; i++) {
    const o = i * 46;
    const name = trimNulEndWs(pdta.shdr.subarray(o, o + 20));
    h = foldStr(h, name);
    h = mix(h, pdta.shdr.readUInt32LE(o + 20)); // start
    h = mix(h, pdta.shdr.readUInt32LE(o + 24)); // end
    h = mix(h, pdta.shdr.readUInt32LE(o + 28)); // loop_start
    h = mix(h, pdta.shdr.readUInt32LE(o + 32)); // loop_end
    h = mix(h, pdta.shdr.readUInt32LE(o + 36)); // sample_rate
    h = mix(h, pdta.shdr[o + 40]); // origpitch
    h = mix(h, pdta.shdr[o + 41]); // pitchadj as u8
    h = mix(h, pdta.shdr.readUInt16LE(o + 42)); // sample_link
    h = mix(h, pdta.shdr.readUInt16LE(o + 44)); // sample_type
  }

  // 5. SampleData (smpl + PCM samples + sm24)
  h = mix(h, hasSmpl ? 1 : 0);
  if (hasSmpl) {
    h = mix(h, smplOff);
    h = mix(h, smplLen);
    const nPts = smplLen >>> 1;
    for (let i = 0; i < nPts; i++) {
      const u = data.readUInt16LE(smplOff + i * 2);
      h = mix(h, u);
    }
  }
  h = mix(h, hasSm24 ? 1 : 0);
  if (hasSm24) {
    h = mix(h, sm24Off);
    h = mix(h, sm24Len);
  }

  return h === REJECTED ? (h ^ 1n) : h;
}

// Run generator twice to prove determinism
const run1 = buildFixture();
const run2 = buildFixture();
if (!run1.buf.equals(run2.buf)) {
  console.error("ERROR: non-deterministic fixture generation!");
  process.exit(1);
}

fs.writeFileSync(OUT_PATH, run1.buf);
const sha256 = crypto.createHash("sha256").update(run1.buf).digest("hex");
const cs = oracleOneCall(run1.buf);
if (cs === REJECTED) {
  console.error("ERROR: JS wire oracle rejected generated fixture!");
  process.exit(1);
}

console.log(`Wrote ${OUT_PATH}`);
console.log(`Size:     ${run1.buf.length} bytes (${(run1.buf.length / 1024).toFixed(2)} KiB)`);
console.log(`SHA-256:  ${sha256}`);
console.log(`Stats:    ${JSON.stringify(run1.stats)}`);
console.log(`Checksum: 0x${cs.toString(16).padStart(16, "0")} (${cs.toString(10)})`);

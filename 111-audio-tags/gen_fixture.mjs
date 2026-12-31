#!/usr/bin/env node
// Deterministic ID3v2.3 & ID3v2.4 fixture generator + independent FNV-1a parity oracle
// for Blood Sniper benchmark 111-audio-tags.
// Zero Math.random(), zero wall-clock reads.

import { writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(__dirname, "fixture.bin");

// --- Deterministic Mulberry32 PRNG ---
function makeRng(seed) {
  let a = seed >>> 0;
  return function nextU32() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0);
  };
}

// --- FNV-1a 64-bit Oracle (matches kernel.blood and kernel.rs bit-for-bit) ---
const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const MASK64 = 0xffffffffffffffffn;

function mix(h, v) {
  return ((h ^ BigInt(v)) * FNV_PRIME) & MASK64;
}

function foldBytes(h, buf) {
  let acc = h;
  for (let i = 0; i < buf.length; i++) {
    acc = ((acc ^ BigInt(buf[i])) * FNV_PRIME) & MASK64;
  }
  return acc;
}

function foldStr(h, s) {
  const b = Buffer.from(s, "utf8");
  return foldBytes(mix(h, b.length), b);
}

function foldOptStr(h, opt) {
  if (opt === null || opt === undefined) {
    return mix(h, 0n);
  }
  return foldStr(mix(h, 1n), opt);
}

function foldOptU32(h, opt) {
  if (opt === null || opt === undefined) {
    return mix(h, 0n);
  }
  return mix(mix(h, 1n), BigInt(opt >>> 0));
}

// --- ID3v2 Encoding Helpers ---
const ENC_LATIN1 = 0;
const ENC_UTF16_BOM = 1;
const ENC_UTF16_BE = 2;
const ENC_UTF8 = 3;

function encodeSynchsafeU32(val) {
  const b = Buffer.alloc(4);
  b[0] = (val >>> 21) & 0x7f;
  b[1] = (val >>> 14) & 0x7f;
  b[2] = (val >>> 7) & 0x7f;
  b[3] = val & 0x7f;
  return b;
}

function encodeU32BE(val) {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(val >>> 0, 0);
  return b;
}

function encodeUnsync(buf) {
  const out = [];
  for (let i = 0; i < buf.length; i++) {
    const b = buf[i];
    out.push(b);
    if (b === 0xff && i + 1 < buf.length) {
      const nxt = buf[i + 1];
      if (nxt === 0x00 || (nxt & 0xe0) === 0xe0) {
        out.push(0x00);
      }
    }
  }
  return Buffer.from(out);
}

function encodeTextBytes(enc, str, useBeBom = false) {
  if (enc === ENC_LATIN1) {
    const out = Buffer.alloc(str.length);
    for (let i = 0; i < str.length; i++) {
      out[i] = str.charCodeAt(i) & 0xff;
    }
    return out;
  }
  if (enc === ENC_UTF8) {
    return Buffer.from(str, "utf8");
  }
  if (enc === ENC_UTF16_BE) {
    const le = Buffer.from(str, "utf16le");
    const be = Buffer.alloc(le.length);
    for (let i = 0; i < le.length; i += 2) {
      be[i] = le[i + 1];
      be[i + 1] = le[i];
    }
    return be;
  }
  // ENC_UTF16_BOM
  if (useBeBom) {
    const be = encodeTextBytes(ENC_UTF16_BE, str);
    return Buffer.concat([Buffer.from([0xfe, 0xff]), be]);
  }
  return Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(str, "utf16le")]);
}

function delimFor(enc) {
  return enc === ENC_LATIN1 || enc === ENC_UTF8
    ? Buffer.from([0x00])
    : Buffer.from([0x00, 0x00]);
}

function buildTextPayload(enc, text, useBeBom) {
  return Buffer.concat([Buffer.from([enc]), encodeTextBytes(enc, text, useBeBom)]);
}

function buildTxxxPayload(enc, desc, val, useBeBom) {
  return Buffer.concat([
    Buffer.from([enc]),
    encodeTextBytes(enc, desc, useBeBom),
    delimFor(enc),
    encodeTextBytes(enc, val, useBeBom),
  ]);
}

function buildCommOrUsltPayload(enc, lang, desc, text, useBeBom) {
  return Buffer.concat([
    Buffer.from([enc]),
    Buffer.from(lang.slice(0, 3), "latin1"),
    encodeTextBytes(enc, desc, useBeBom),
    delimFor(enc),
    encodeTextBytes(enc, text, useBeBom),
  ]);
}

function buildWxxxPayload(enc, desc, link, useBeBom) {
  return Buffer.concat([
    Buffer.from([enc]),
    encodeTextBytes(enc, desc, useBeBom),
    delimFor(enc),
    Buffer.from(link, "latin1"),
  ]);
}

function buildPopmPayload(email, rating, count) {
  return Buffer.concat([
    Buffer.from(email, "latin1"),
    Buffer.from([0x00, rating & 0xff]),
    encodeU32BE(count >>> 0),
  ]);
}

function buildApicPayload(enc, mime, picType, desc, imgBuf, useBeBom) {
  return Buffer.concat([
    Buffer.from([enc]),
    Buffer.from(mime, "latin1"),
    Buffer.from([0x00, picType & 0xff]),
    encodeTextBytes(enc, desc, useBeBom),
    delimFor(enc),
    imgBuf,
  ]);
}

function wrapFrame(version, id, payload, perFrameUnsync) {
  let body = payload;
  let flagsHi = 0;
  let flagsLo = 0;
  if (version === 4 && perFrameUnsync) {
    body = encodeUnsync(payload);
    flagsLo = 0x02;
  }
  const sizeBuf = version === 4 ? encodeSynchsafeU32(body.length) : encodeU32BE(body.length);
  return Buffer.concat([
    Buffer.from(id, "ascii"),
    sizeBuf,
    Buffer.from([flagsHi, flagsLo]),
    body,
  ]);
}

// --- Rich Deterministic Corpus Tables ---
const TITLES_LATIN1 = [
  "Midnight Telemetry",
  "Café da Manhã",
  "Neon Horizon",
  "Sinfonia Eléctrica",
  "Analog Pulse",
  "Velvet Mirage",
  "Solaris Overdrive",
  "Nocturne in C Minor",
  "Chuva de Verão",
  "Orbital Resonance",
  "Starlight Cascade",
  "Echoes of Lisbon",
];

const TITLES_UNICODE = [
  "星屑のシンフォニー",
  "Música da Manhã — Ao Vivo",
  "Κύματα του Αιγαίου",
  "Ночной Экспресс",
  "서울의 밤하늘",
  "Synthwave 🎧 Session",
  "L'Étoile Filante",
  "Björk & Friends — Æther",
];

const ARTISTS_LATIN1 = [
  "Nova Collective",
  "Aurora Circuit",
  "Estúdio Atlântico",
  "Silver Vector",
  "Chroma Ensemble",
  "Tangerine Signal",
  "Prism Orchestra",
  "Kinetic Echo",
];

const ALBUMS_LATIN1 = [
  "Digital Horizons Vol. 1",
  "Memórias Analógicas",
  "Spectral Drift",
  "Soundscapes 2026",
  "Harmonic Lattice",
  "Late Night Frequencies",
  "Northern Lights",
  "Studio Sessions",
];

const GENRES = [
  "Synthwave",
  "Electronic",
  "Progressive Rock",
  "Ambient",
  "Jazz Fusion",
  "Classical",
  "Techno",
  "Lo-Fi",
  "Indie Rock",
  "Downtempo",
];

const LYRIC_STANZAS = [
  "Underneath the midnight sky\nSignals crossing far and high\nWaves of light begin to gleam\nEchoing inside the stream",
  "Sob a luz do amanhecer\nCada nota faz viver\nRitmo quente no compasso\nEcoando pelo espaço",
  "Across the silver frequency\nDrifting through eternity\nPulse and harmony align\nMoving past the edge of time",
  "静かな夜に響く音\n光が舞う遠い空\n夢の続きを探して\n明日へ続くメロディ",
];

const COMMENTS_NOTES = [
  "Mastered at 96kHz/24-bit in Studio A",
  "Recorded live during the autumn European tour",
  "Gravação remasterizada a partir das fitas originais",
  "Direct analog-to-digital transfer with minimal compression",
  "Archival release — verified lossless reference",
];

const PIC_TYPES = [3, 4, 6, 18, 19, 0]; // CoverFront, CoverBack, Media, Illustration, BandLogo, Other

function makeSyntheticImage(rng, isJpeg, size) {
  const buf = Buffer.alloc(size);
  if (isJpeg) {
    buf[0] = 0xff;
    buf[1] = 0xd8;
    buf[2] = 0xff;
    buf[3] = 0xe0;
    buf[4] = 0x00;
    buf[5] = 0x10;
    buf.write("JFIF\0", 6, "latin1");
    for (let i = 11; i < size - 2; i++) {
      buf[i] = rng() & 0xff;
    }
    buf[size - 2] = 0xff;
    buf[size - 1] = 0xd9;
  } else {
    const pngSig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
    for (let i = 0; i < pngSig.length; i++) buf[i] = pngSig[i];
    for (let i = 8; i < size - 1; i++) {
      buf[i] = rng() & 0xff;
    }
    buf[size - 1] = 0x82; // non-0xFF end byte
  }
  return buf;
}

// --- Generate 140 Rich ID3v2.3 & ID3v2.4 Tags (~205 KiB) ---
const TAG_COUNT = 140;
const rng = makeRng(0x111a0d10);
const chunks = [];

let oracleH = FNV_OFFSET;
let totalFrames = 0;
let v23Count = 0;
let v24Count = 0;
let unsyncCount = 0;

for (let i = 0; i < TAG_COUNT; i++) {
  const version = i % 2 === 0 ? 4 : 3;
  if (version === 4) v24Count++;
  else v23Count++;

  // Select text encoding mix for this tag:
  // v2.3: Latin-1 (0), UTF-16 LE BOM (1), UTF-16 BE BOM (1)
  // v2.4: UTF-8 (3), Latin-1 (0), UTF-16 LE BOM (1), UTF-16 BE BOM (1)
  const useUnicodeTitle = i % 3 === 1;
  let titleEnc;
  let useBeBom = false;
  if (useUnicodeTitle) {
    if (version === 4 && i % 6 === 1) {
      titleEnc = ENC_UTF8;
    } else {
      titleEnc = ENC_UTF16_BOM;
      useBeBom = i % 4 === 1;
    }
  } else {
    if (version === 4 && i % 4 === 0) titleEnc = ENC_UTF8;
    else if (i % 4 === 2) titleEnc = ENC_UTF16_BOM;
    else titleEnc = ENC_LATIN1;
  }

  const title = useUnicodeTitle
    ? `${TITLES_UNICODE[i % TITLES_UNICODE.length]} #${i + 1}`
    : `${TITLES_LATIN1[i % TITLES_LATIN1.length]} #${i + 1}`;
  const artist = ARTISTS_LATIN1[i % ARTISTS_LATIN1.length];
  const album = ALBUMS_LATIN1[(i * 3) % ALBUMS_LATIN1.length];
  const genre = GENRES[i % GENRES.length];
  const track = (i % 16) + 1;
  const totalTracks = 16;
  const disc = (i % 2) + 1;
  const totalDiscs = 2;
  const year = 2015 + (i % 12);
  const month = String((i % 12) + 1).padStart(2, "0");
  const day = String((i % 28) + 1).padStart(2, "0");
  const dateStr = version === 4 ? `${year}-${month}-${day}` : `${year}`;
  const bpm = String(85 + (i % 75));
  const encoderStr = version === 4 ? "BloodAudioTag 0.1.0 (v2.4)" : "BloodAudioTag 0.1.0 (v2.3)";

  // Use per-frame unsync on 15% of v2.4 tags (clean parity across both parsers!)
  const usePerFrameUnsync = version === 4 && i % 7 === 0;
  if (usePerFrameUnsync) unsyncCount++;

  const logicalFrames = [];
  const rawFrames = [];

  const addText = (id, enc, text, beBom = false) => {
    logicalFrames.push({ kind: "text", id, text });
    rawFrames.push(wrapFrame(version, id, buildTextPayload(enc, text, beBom), usePerFrameUnsync));
  };

  addText("TIT2", titleEnc, title, useBeBom);
  addText("TPE1", version === 4 ? ENC_UTF8 : ENC_LATIN1, artist);
  addText("TALB", i % 5 === 0 ? ENC_UTF16_BOM : ENC_LATIN1, album, i % 10 === 0);
  addText("TRCK", ENC_LATIN1, `${track}/${totalTracks}`);
  addText("TPOS", ENC_LATIN1, `${disc}/${totalDiscs}`);
  addText("TCON", version === 4 ? ENC_UTF8 : ENC_LATIN1, genre);
  addText(version === 4 ? "TDRC" : "TYER", ENC_LATIN1, dateStr);
  addText("TBPM", ENC_LATIN1, bpm);
  addText("TSSE", ENC_LATIN1, encoderStr);

  // Two TXXX frames exercising Latin-1, UTF-16 BOM, and UTF-8
  const rgVal = `-${(2 + (i % 8)).toFixed(2)} dB`;
  const txxx1Enc = version === 4 ? ENC_UTF8 : ENC_LATIN1;
  logicalFrames.push({ kind: "txxx", id: "TXXX", desc: "REPLAYGAIN_TRACK_GAIN", val: rgVal });
  rawFrames.push(
    wrapFrame(version, "TXXX", buildTxxxPayload(txxx1Enc, "REPLAYGAIN_TRACK_GAIN", rgVal, false), usePerFrameUnsync),
  );

  const catVal = useUnicodeTitle ? `CAT-${1000 + i} — Edição` : `CAT-${1000 + i}`;
  const txxx2Enc = ENC_UTF16_BOM;
  const txxx2Be = i % 2 === 1;
  logicalFrames.push({ kind: "txxx", id: "TXXX", desc: "CATALOG_NUMBER", val: catVal });
  rawFrames.push(
    wrapFrame(version, "TXXX", buildTxxxPayload(txxx2Enc, "CATALOG_NUMBER", catVal, txxx2Be), usePerFrameUnsync),
  );

  // COMM frames (multi-language)
  const note1 = COMMENTS_NOTES[i % COMMENTS_NOTES.length];
  const comm1Enc = version === 4 ? ENC_UTF8 : ENC_UTF16_BOM;
  logicalFrames.push({ kind: "comm", id: "COMM", lang: "eng", desc: "Notes", text: note1 });
  rawFrames.push(
    wrapFrame(version, "COMM", buildCommOrUsltPayload(comm1Enc, "eng", "Notes", note1, false), usePerFrameUnsync),
  );
  if (i % 2 === 0) {
    const note2 = `Faixa ${track} de ${totalTracks} — ${album}`;
    const comm2Enc = version === 4 ? ENC_UTF8 : ENC_UTF16_BOM;
    logicalFrames.push({ kind: "comm", id: "COMM", lang: "por", desc: "Resumo", text: note2 });
    rawFrames.push(
      wrapFrame(version, "COMM", buildCommOrUsltPayload(comm2Enc, "por", "Resumo", note2, i % 4 === 0), usePerFrameUnsync),
    );
  }

  // USLT (lyrics)
  const stanzaIdx = version === 3 && i % 4 === 3 ? 0 : i % LYRIC_STANZAS.length;
  const lyricText = LYRIC_STANZAS[stanzaIdx];
  const lyricLang = stanzaIdx === 1 ? "por" : stanzaIdx === 3 ? "jpn" : "eng";
  const lyricEnc = stanzaIdx === 3 ? (version === 4 ? ENC_UTF8 : ENC_UTF16_BOM) : (version === 4 ? ENC_UTF8 : ENC_UTF16_BOM);
  logicalFrames.push({ kind: "uslt", id: "USLT", lang: lyricLang, desc: "Verse", text: lyricText });
  rawFrames.push(
    wrapFrame(version, "USLT", buildCommOrUsltPayload(lyricEnc, lyricLang, "Verse", lyricText, false), usePerFrameUnsync),
  );

  // WXXX (URL)
  const wxxxUrl = `https://audio.example.org/tracks/${10000 + i}`;
  logicalFrames.push({ kind: "wxxx", id: "WXXX", desc: "Official", link: wxxxUrl });
  rawFrames.push(
    wrapFrame(version, "WXXX", buildWxxxPayload(ENC_LATIN1, "Official", wxxxUrl, false), usePerFrameUnsync),
  );

  // POPM (popularimeter)
  const email = `user${i % 25}@music.example.org`;
  const rating = (i * 19 + 37) & 0xff;
  const playCount = (rng() >>> 0) % 50000;
  logicalFrames.push({ kind: "popm", id: "POPM", email, rating, count: playCount });
  rawFrames.push(
    wrapFrame(version, "POPM", buildPopmPayload(email, rating, playCount), usePerFrameUnsync),
  );

  // APIC (512..1024 byte binary cover art)
  const isJpeg = i % 3 !== 0;
  const mime = isJpeg ? "image/jpeg" : "image/png";
  const picType = PIC_TYPES[i % PIC_TYPES.length];
  const picDesc = isJpeg ? `Cover Art #${i + 1}` : `Booklet Art #${i + 1}`;
  const imgSize = 512 + (rng() % 513); // 512..=1024 bytes
  const imgBuf = makeSyntheticImage(rng, isJpeg, imgSize);
  const apicEnc = i % 3 === 1 ? ENC_UTF16_BOM : ENC_LATIN1;
  logicalFrames.push({ kind: "apic", id: "APIC", mime, picType, desc: picDesc, data: imgBuf });
  rawFrames.push(
    wrapFrame(version, "APIC", buildApicPayload(apicEnc, mime, picType, picDesc, imgBuf, i % 6 === 1), usePerFrameUnsync),
  );

  // Assemble full ID3v2 tag with 16 bytes of zero padding
  const body = Buffer.concat([...rawFrames, Buffer.alloc(16, 0)]);
  const headerFlags = usePerFrameUnsync ? 0x80 : 0x00;
  const header = Buffer.concat([
    Buffer.from("ID3", "ascii"),
    Buffer.from([version, 0, headerFlags]),
    encodeSynchsafeU32(body.length),
  ]);
  const tagBytes = Buffer.concat([header, body]);

  // Length-prefix (u32 LE)
  const lenPrefix = Buffer.alloc(4);
  lenPrefix.writeUInt32LE(tagBytes.length, 0);
  chunks.push(lenPrefix, tagBytes);

  // --- Update Independent FNV-1a Oracle (exact same sequence as kernel.blood & kernel.rs) ---
  oracleH = mix(oracleH, version);
  oracleH = mix(oracleH, logicalFrames.length);
  oracleH = foldOptStr(oracleH, title);
  oracleH = foldOptStr(oracleH, artist);
  oracleH = foldOptStr(oracleH, album);
  oracleH = foldOptStr(oracleH, genre);
  oracleH = foldOptU32(oracleH, track);
  oracleH = foldOptU32(oracleH, totalTracks);
  oracleH = foldOptU32(oracleH, disc);
  oracleH = foldOptU32(oracleH, totalDiscs);

  for (const f of logicalFrames) {
    oracleH = foldStr(oracleH, f.id);
    if (f.kind === "text") {
      oracleH = mix(oracleH, 1n);
      oracleH = foldStr(oracleH, f.text);
    } else if (f.kind === "txxx") {
      oracleH = mix(oracleH, 2n);
      oracleH = foldStr(oracleH, f.desc);
      oracleH = foldStr(oracleH, f.val);
    } else if (f.kind === "comm") {
      oracleH = mix(oracleH, 3n);
      oracleH = foldStr(oracleH, f.lang);
      oracleH = foldStr(oracleH, f.desc);
      oracleH = foldStr(oracleH, f.text);
    } else if (f.kind === "uslt") {
      oracleH = mix(oracleH, 4n);
      oracleH = foldStr(oracleH, f.lang);
      oracleH = foldStr(oracleH, f.desc);
      oracleH = foldStr(oracleH, f.text);
    } else if (f.kind === "wxxx") {
      oracleH = mix(oracleH, 5n);
      oracleH = foldStr(oracleH, f.desc);
      oracleH = foldStr(oracleH, f.link);
    } else if (f.kind === "popm") {
      oracleH = mix(oracleH, 7n);
      oracleH = foldStr(oracleH, f.email);
      oracleH = mix(oracleH, f.rating);
      oracleH = mix(oracleH, f.count);
    } else if (f.kind === "apic") {
      oracleH = mix(oracleH, 8n);
      oracleH = foldStr(oracleH, f.mime);
      oracleH = mix(oracleH, f.picType);
      oracleH = foldStr(oracleH, f.desc);
      oracleH = mix(oracleH, f.data.length);
      oracleH = foldBytes(oracleH, f.data);
    }
  }
  totalFrames += logicalFrames.length;
}

oracleH = mix(mix(oracleH, TAG_COUNT), totalFrames);

const fixture = Buffer.concat(chunks);
writeFileSync(OUT_PATH, fixture);
const sha256 = createHash("sha256").update(fixture).digest("hex");

console.log(
  JSON.stringify(
    {
      path: OUT_PATH,
      bytes: fixture.length,
      tags: TAG_COUNT,
      id3v23: v23Count,
      id3v24: v24Count,
      per_frame_unsync_tags: unsyncCount,
      total_frames: totalFrames,
      sha256,
      oracle_fnv1a_hex: "0x" + oracleH.toString(16).padStart(16, "0"),
      oracle_fnv1a_dec: oracleH.toString(10),
    },
    null,
    2,
  ),
);

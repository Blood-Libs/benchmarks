#!/usr/bin/env node
// Deterministic fixture generator + independent wire oracle for 174-hls-m3u8.
// Produces _bench/174-hls-m3u8/fixture.bin (~245 KiB) containing 18 real RFC 8216
// HLS M3U8 playlists framed as (len: u32_be, utf8_bytes[len]):
//
//   6x Master Playlists (8-12 variants each: 4K/1440p/1080p/720p/540p/480p/360p + audio-only
//      + #EXT-X-I-FRAME-STREAM-INF, multi-language #EXT-X-MEDIA audio/subtitles/CC,
//      #EXT-X-SESSION-DATA, #EXT-X-SESSION-KEY, #EXT-X-START, #EXT-X-INDEPENDENT-SEGMENTS)
//   12x Media Playlists (VOD + Live/Event, 1,800 total segments with exact dyadic #EXTINF
//      durations 4.0/6.0/2.5/3.25/1.75/5.5/3.75/4.5, #EXT-X-BYTERANGE, #EXT-X-KEY AES-128 &
//      SAMPLE-AES, #EXT-X-MAP, #EXT-X-DISCONTINUITY, #EXT-X-PROGRAM-DATE-TIME,
//      #EXT-X-DATERANGE, #EXT-X-ENDLIST).

import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(__dirname, 'fixture.bin');

// Deterministic Mulberry32 PRNG (no Math.random, no Date.now).
function makeRng(seed) {
  let state = seed >>> 0;
  return function nextU32() {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return (t ^ (t >>> 14)) >>> 0;
  };
}

// ---------------------------------------------------------------------------
// FNV-1a 64-bit Independent Oracle Helpers
// ---------------------------------------------------------------------------

const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const REJECTED = 0xdeadbeefdeadbeefn;
const MASK64 = 0xffffffffffffffffn;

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
  const b = Buffer.from(s, 'utf8');
  h = mix(h, BigInt(b.length));
  return foldBytes(h, b);
}

function foldOptStr(h, s) {
  if (s === null || s === undefined) return mix(h, 0n);
  return foldStr(mix(h, 1n), s);
}

function foldOptU64(h, v) {
  if (v === null || v === undefined) return mix(h, 0n);
  return mix(mix(h, 1n), BigInt(v));
}

function foldBool(h, b) {
  return mix(h, b ? 1n : 0n);
}

const f32Buf = new ArrayBuffer(4);
const f32View = new DataView(f32Buf);
const f64Buf = new ArrayBuffer(8);
const f64View = new DataView(f64Buf);

function f32Bits(v) {
  if (v === 0) return 0n;
  f32View.setFloat32(0, v, true);
  return BigInt(f32View.getUint32(0, true));
}

function f64Bits(v) {
  if (v === 0) return 0n;
  f64View.setFloat64(0, v, true);
  return f64View.getBigUint64(0, true);
}

function foldF32(h, v) {
  return mix(h, f32Bits(v));
}

function foldF64(h, v) {
  return mix(h, f64Bits(v));
}

function foldOptF64(h, v) {
  if (v === null || v === undefined) return mix(h, 0n);
  return foldF64(mix(h, 1n), v);
}

function foldByteRangeOpt(h, br) {
  if (!br) return mix(h, 0n);
  h = mix(h, 1n);
  h = mix(h, BigInt(br.length));
  return foldOptU64(h, br.offset);
}

function foldKeyOpt(h, k) {
  if (!k) return mix(h, 0n);
  h = mix(h, 1n);
  if (k.method === 'NONE') {
    h = mix(h, 0n);
  } else if (k.method === 'AES-128') {
    h = mix(h, 1n);
  } else if (k.method === 'SAMPLE-AES') {
    h = mix(h, 2n);
  } else {
    h = foldStr(mix(h, 3n), k.method);
  }
  h = foldOptStr(h, k.uri);
  h = foldOptStr(h, k.iv);
  h = foldOptStr(h, k.keyformat);
  h = foldOptStr(h, k.keyformatversions);
  return h;
}

function foldMapOpt(h, m) {
  if (!m) return mix(h, 0n);
  h = mix(h, 1n);
  h = foldStr(h, m.uri);
  return foldByteRangeOpt(h, m.byteRange);
}

function foldStartOpt(h, s) {
  if (!s) return mix(h, 0n);
  h = mix(h, 1n);
  h = foldF64(h, s.timeOffset);
  return foldBool(h, !!s.precise);
}

function parseIso8601(str) {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?(Z|[+-]\d{2}:\d{2})$/.exec(str);
  if (!m) throw new Error(`invalid ISO-8601: ${str}`);
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const hour = Number(m[4]);
  const minute = Number(m[5]);
  const second = Number(m[6]);
  const fracStr = m[7] || '';
  const ms = fracStr ? Number((fracStr + '000').slice(0, 3)) : 0;
  let offsetSec = 0;
  if (m[8] !== 'Z') {
    const sign = m[8][0] === '-' ? -1 : 1;
    const oh = Number(m[8].slice(1, 3));
    const om = Number(m[8].slice(4, 6));
    offsetSec = sign * (oh * 3600 + om * 60);
  }
  const localMs = Date.UTC(year, month - 1, day, hour, minute, second, ms);
  const unixMillis = BigInt(localMs) - BigInt(offsetSec) * 1000n;
  return { unixMillis, offsetSec };
}

function foldDateTimeOpt(h, dtStr) {
  if (!dtStr) return mix(h, 0n);
  const { unixMillis, offsetSec } = parseIso8601(dtStr);
  h = mix(h, 1n);
  h = mix(h, BigInt.asUintN(64, unixMillis));
  h = mix(h, BigInt.asUintN(64, BigInt(offsetSec)));
  return h;
}

function formatIso8601(baseUtcMs, offsetSec) {
  const localMs = baseUtcMs + offsetSec * 1000;
  const d = new Date(localMs);
  const pad2 = (n) => String(n).padStart(2, '0');
  const pad3 = (n) => String(n).padStart(3, '0');
  const y = String(d.getUTCFullYear()).padStart(4, '0');
  const mo = pad2(d.getUTCMonth() + 1);
  const da = pad2(d.getUTCDate());
  const ho = pad2(d.getUTCHours());
  const mi = pad2(d.getUTCMinutes());
  const se = pad2(d.getUTCSeconds());
  const ms = pad3(d.getUTCMilliseconds());
  let tz = 'Z';
  if (offsetSec !== 0) {
    const sign = offsetSec < 0 ? '-' : '+';
    const abs = Math.abs(offsetSec);
    tz = `${sign}${pad2(Math.floor(abs / 3600))}:${pad2(Math.floor((abs % 3600) / 60))}`;
  }
  return `${y}-${mo}-${da}T${ho}:${mi}:${se}.${ms}${tz}`;
}

// ---------------------------------------------------------------------------
// Master Playlist Builder (6 rich real-world Master Playlists)
// ---------------------------------------------------------------------------

function buildMasterPlaylist(idx, rng) {
  const profiles = [
    { name: 'live-uhd-sports', ver: 7, indep: true, start: { timeOffset: -12.5, precise: false } },
    { name: 'vod-cinema-4k', ver: 7, indep: true, start: { timeOffset: 0.0, precise: true } },
    { name: 'news-global-24x7', ver: 6, indep: true, start: null },
    { name: 'concert-hdr-atmos', ver: 7, indep: true, start: { timeOffset: 4.25, precise: true } },
    { name: 'edu-lecture-multi', ver: 6, indep: false, start: null },
    { name: 'gaming-60fps-abr', ver: 7, indep: true, start: { timeOffset: 2.5, precise: false } },
  ];
  const prof = profiles[idx];
  const lines = ['#EXTM3U', `#EXT-X-VERSION:${prof.ver}`];
  if (prof.indep) lines.push('#EXT-X-INDEPENDENT-SEGMENTS');

  const alternatives = [];
  const audioLangs = [
    { lang: 'en', assoc: 'en-US', name: 'English (Dolby 5.1)', ch: '6', def: true, auto: true, char: 'public.accessibility.describes-music-and-sound' },
    { lang: 'pt-BR', assoc: 'pt', name: 'Portugues (Brasil)', ch: '2', def: false, auto: true, char: null },
    { lang: 'es', assoc: 'es-419', name: 'Espanol', ch: '2', def: false, auto: true, char: null },
    { lang: 'fr', assoc: null, name: 'Francais', ch: '2', def: false, auto: false, char: null },
    { lang: 'de', assoc: null, name: 'Deutsch', ch: '2', def: false, auto: false, char: null },
    { lang: 'ja', assoc: null, name: 'Japanese', ch: '2', def: false, auto: false, char: null },
  ];
  for (const a of audioLangs) {
    const uri = `https://cdn${idx}.example.com/${prof.name}/audio/${a.lang}/index.m3u8`;
    let tag = `#EXT-X-MEDIA:TYPE=AUDIO,URI="${uri}",GROUP-ID="audio-main",LANGUAGE="${a.lang}"`;
    if (a.assoc) tag += `,ASSOC-LANGUAGE="${a.assoc}"`;
    tag += `,NAME="${a.name}",DEFAULT=${a.def ? 'YES' : 'NO'},AUTOSELECT=${a.auto ? 'YES' : 'NO'}`;
    if (a.char) tag += `,CHARACTERISTICS="${a.char}"`;
    tag += `,CHANNELS="${a.ch}"`;
    lines.push(tag);
    alternatives.push({
      mediaType: 'AUDIO', uri, groupId: 'audio-main', language: a.lang, assocLanguage: a.assoc,
      name: a.name, default: a.def, autoselect: a.auto, forced: false, instreamId: null,
      characteristics: a.char, channels: a.ch,
    });
  }

  const subLangs = [
    { lang: 'en', name: 'English CC', forced: false, def: true },
    { lang: 'pt-BR', name: 'Portugues Forced', forced: true, def: false },
    { lang: 'es', name: 'Espanol', forced: false, def: false },
    { lang: 'ja', name: 'Japanese', forced: false, def: false },
  ];
  for (const s of subLangs) {
    const uri = `https://cdn${idx}.example.com/${prof.name}/subs/${s.lang}/webvtt.m3u8`;
    let tag = `#EXT-X-MEDIA:TYPE=SUBTITLES,URI="${uri}",GROUP-ID="subs-vtt",LANGUAGE="${s.lang}",NAME="${s.name}",DEFAULT=${s.def ? 'YES' : 'NO'},AUTOSELECT=YES`;
    if (s.forced) tag += ',FORCED=YES';
    lines.push(tag);
    alternatives.push({
      mediaType: 'SUBTITLES', uri, groupId: 'subs-vtt', language: s.lang, assocLanguage: null,
      name: s.name, default: s.def, autoselect: true, forced: s.forced, instreamId: null,
      characteristics: null, channels: null,
    });
  }

  // Closed captions (no URI, mandatory INSTREAM-ID)
  lines.push('#EXT-X-MEDIA:TYPE=CLOSED-CAPTIONS,GROUP-ID="cc-608",LANGUAGE="en",NAME="English CC1",DEFAULT=YES,AUTOSELECT=YES,INSTREAM-ID="CC1"');
  alternatives.push({
    mediaType: 'CLOSED-CAPTIONS', uri: null, groupId: 'cc-608', language: 'en', assocLanguage: null,
    name: 'English CC1', default: true, autoselect: true, forced: false, instreamId: { kind: 'CC', n: 1 },
    characteristics: null, channels: null,
  });
  lines.push('#EXT-X-MEDIA:TYPE=CLOSED-CAPTIONS,GROUP-ID="cc-608",LANGUAGE="es",NAME="Spanish Service 2",AUTOSELECT=YES,INSTREAM-ID="SERVICE2"');
  alternatives.push({
    mediaType: 'CLOSED-CAPTIONS', uri: null, groupId: 'cc-608', language: 'es', assocLanguage: null,
    name: 'Spanish Service 2', default: false, autoselect: true, forced: false, instreamId: { kind: 'SERVICE', n: 2 },
    characteristics: null, channels: null,
  });

  // 9 ABR video variants + 1 audio-only + 2 I-frame trick-play variants = 12 variants per master
  const ladder = [
    { label: '2160p60', bw: 16800000, avg: 14200000, w: 3840, h: 2160, fps: 60.0, codecs: 'hvc1.2.4.L153.B0,ec-3', hdcp: 'TYPE-1', cc: { kind: 'GroupId', s: 'cc-608' } },
    { label: '2160p30', bw: 12400000, avg: 10800000, w: 3840, h: 2160, fps: 30.0, codecs: 'hvc1.1.6.L150.90,mp4a.40.2', hdcp: 'TYPE-1', cc: { kind: 'GroupId', s: 'cc-608' } },
    { label: '1440p60', bw: 9200000, avg: 8100000, w: 2560, h: 1440, fps: 60.0, codecs: 'avc1.640032,mp4a.40.2', hdcp: 'TYPE-0', cc: { kind: 'GroupId', s: 'cc-608' } },
    { label: '1080p60', bw: 6500000, avg: 5800000, w: 1920, h: 1080, fps: 60.0, codecs: 'avc1.64002a,mp4a.40.2', hdcp: 'TYPE-0', cc: { kind: 'GroupId', s: 'cc-608' } },
    { label: '1080p30', bw: 4800000, avg: 4200000, w: 1920, h: 1080, fps: 30.0, codecs: 'avc1.640028,mp4a.40.2', hdcp: 'TYPE-0', cc: { kind: 'GroupId', s: 'cc-608' } },
    { label: '720p60', bw: 3400000, avg: 2950000, w: 1280, h: 720, fps: 60.0, codecs: 'avc1.640020,mp4a.40.2', hdcp: 'NONE', cc: { kind: 'GroupId', s: 'cc-608' } },
    { label: '720p30', bw: 2400000, avg: 2100000, w: 1280, h: 720, fps: 30.0, codecs: 'avc1.4d401f,mp4a.40.2', hdcp: 'NONE', cc: { kind: 'None' } },
    { label: '540p30', bw: 1500000, avg: 1280000, w: 960, h: 540, fps: 30.0, codecs: 'avc1.4d401f,mp4a.40.2', hdcp: 'NONE', cc: { kind: 'None' } },
    { label: '480p25', bw: 950000, avg: 820000, w: 854, h: 480, fps: 25.0, codecs: 'avc1.4d401e,mp4a.40.2', hdcp: 'NONE', cc: { kind: 'None' } },
    { label: '360p24', bw: 580000, avg: 490000, w: 640, h: 360, fps: 24.0, codecs: 'avc1.42c01e,mp4a.40.2', hdcp: 'NONE', cc: { kind: 'None' } },
  ];

  const variants = [];
  for (const r of ladder) {
    const jitter = (rng() % 50) * 1000;
    const bw = r.bw + jitter;
    const avg = r.avg + Math.floor(jitter / 2);
    const uri = `video/${r.label}/stream_${idx}.m3u8`;
    let tag = `#EXT-X-STREAM-INF:BANDWIDTH=${bw},AVERAGE-BANDWIDTH=${avg},CODECS="${r.codecs}",RESOLUTION=${r.w}x${r.h},FRAME-RATE=${r.fps.toFixed(1)},HDCP-LEVEL=${r.hdcp},AUDIO="audio-main",SUBTITLES="subs-vtt"`;
    if (r.cc.kind === 'None') tag += ',CLOSED-CAPTIONS=NONE';
    else tag += `,CLOSED-CAPTIONS="${r.cc.s}"`;
    lines.push(tag);
    lines.push(uri);
    variants.push({
      isIFrame: false, uri, bandwidth: bw, averageBandwidth: avg, codecs: r.codecs,
      resolution: { width: r.w, height: r.h }, frameRate: r.fps, hdcpLevel: r.hdcp,
      audio: 'audio-main', video: null, subtitles: 'subs-vtt', closedCaptions: r.cc,
    });
  }

  // I-frame trick play streams
  const iframes = [
    { label: '2160p-iframe', bw: 1200000, w: 3840, h: 2160, codecs: 'hvc1.1.6.L150.90' },
    { label: '1080p-iframe', bw: 450000, w: 1920, h: 1080, codecs: 'avc1.640028' },
  ];
  for (const ifr of iframes) {
    const uri = `video/${ifr.label}/iframes_${idx}.m3u8`;
    lines.push(`#EXT-X-I-FRAME-STREAM-INF:BANDWIDTH=${ifr.bw},CODECS="${ifr.codecs}",RESOLUTION=${ifr.w}x${ifr.h},URI="${uri}"`);
    variants.push({
      isIFrame: true, uri, bandwidth: ifr.bw, averageBandwidth: null, codecs: ifr.codecs,
      resolution: { width: ifr.w, height: ifr.h }, frameRate: null, hdcpLevel: null,
      audio: null, video: null, subtitles: null, closedCaptions: null,
    });
  }

  // Session data
  const sessionData = [
    { dataId: 'com.example.stream.title', kind: 'VALUE', val: `Broadcast Channel ${idx + 1} - ${prof.name}`, lang: 'en' },
    { dataId: 'com.example.stream.catalog', kind: 'URI', val: `https://meta.example.com/v1/catalog_${idx}.json`, lang: null },
  ];
  for (const sd of sessionData) {
    let tag = `#EXT-X-SESSION-DATA:DATA-ID="${sd.dataId}",${sd.kind}="${sd.val}"`;
    if (sd.lang) tag += `,LANGUAGE="${sd.lang}"`;
    lines.push(tag);
  }

  // Session key
  const ivHex = `0x${(0x10000000 + idx * 0x1111).toString(16).padStart(32, '0')}`;
  const skey = {
    method: 'AES-128',
    uri: `https://drm.example.com/keys/session_${idx}.key`,
    iv: ivHex,
    keyformat: 'identity',
    keyformatversions: '1',
  };
  lines.push(`#EXT-X-SESSION-KEY:METHOD=${skey.method},URI="${skey.uri}",IV=${skey.iv},KEYFORMAT="${skey.keyformat}",KEYFORMATVERSIONS="${skey.keyformatversions}"`);

  if (prof.start) {
    lines.push(`#EXT-X-START:TIME-OFFSET=${prof.start.timeOffset},PRECISE=${prof.start.precise ? 'YES' : 'NO'}`);
  }

  const text = lines.join('\n') + '\n';
  return {
    kind: 'master',
    bytes: Buffer.from(text, 'utf8'),
    model: {
      version: prof.ver,
      independentSegments: prof.indep,
      start: prof.start,
      variants,
      alternatives,
      sessionData,
      sessionKeys: [skey],
    },
  };
}

// ---------------------------------------------------------------------------
// Media Playlist Builder (12 Media Playlists, 150 segments each = 1,800 segs)
// ---------------------------------------------------------------------------

const DYADIC_DURATIONS = [4.0, 6.0, 2.5, 3.25, 1.75, 5.5, 3.75, 4.5];

function buildMediaPlaylist(idx, rng) {
  const isVod = idx % 3 !== 2; // 8 VOD, 4 Live/Event
  const isByteRange = idx % 2 === 0;
  const isIFramesOnly = idx === 11;
  const version = isByteRange ? 7 : 6;
  const targetDuration = 6;
  const mediaSeq = isVod ? 0 : 10000 + idx * 1000;
  const discSeq = isVod ? 0 : idx;
  const playlistType = isVod ? 'VOD' : (idx % 6 === 2 ? 'EVENT' : null);
  const indep = idx % 2 === 0;
  const start = idx % 4 === 0 ? { timeOffset: isVod ? 0.0 : -12.0, precise: isVod } : null;
  const segCount = 150; // 12 * 150 = 1,800 segments

  const lines = ['#EXTM3U', `#EXT-X-VERSION:${version}`];
  if (indep) lines.push('#EXT-X-INDEPENDENT-SEGMENTS');
  lines.push(`#EXT-X-TARGETDURATION:${targetDuration}`);
  if (mediaSeq !== 0) lines.push(`#EXT-X-MEDIA-SEQUENCE:${mediaSeq}`);
  if (discSeq !== 0) lines.push(`#EXT-X-DISCONTINUITY-SEQUENCE:${discSeq}`);
  if (playlistType) lines.push(`#EXT-X-PLAYLIST-TYPE:${playlistType}`);
  if (isIFramesOnly) lines.push('#EXT-X-I-FRAMES-ONLY');
  if (start) {
    lines.push(`#EXT-X-START:TIME-OFFSET=${start.timeOffset},PRECISE=${start.precise ? 'YES' : 'NO'}`);
  }

  const tzOffsets = [0, -10800, 7200, 0]; // Z, -03:00, +02:00, Z
  const tzOffset = tzOffsets[idx % tzOffsets.length];
  let currentUtcMs = Date.UTC(2026, 0, 15, 12, 0, 0, 0) + idx * 3600_000;
  let byteCursor = 720;

  const segments = [];
  for (let s = 0; s < segCount; s++) {
    const seqNum = mediaSeq + s;
    const dur = DYADIC_DURATIONS[(s + idx + (rng() % 3)) % DYADIC_DURATIONS.length];
    const hasTitle = (s % 2 === 0);
    const title = hasTitle ? `channel-${idx}-segment-${seqNum}-hd` : null;
    const isDisc = (s > 0 && s % 35 === 0);
    const hasMap = (s === 0 || isDisc);
    const hasKey = (s === 0 || s % 30 === 0);
    const hasPdt = (s === 0 || isDisc || s % 3 === 0);
    const hasDr = (s === 35 || s === 70 || s === 105);

    let mapObj = null;
    if (hasMap) {
      const mapUri = `init_${idx}_${Math.floor(s / 35)}.mp4`;
      const mapBr = isByteRange ? { length: 720, offset: 0 } : null;
      if (mapBr) {
        lines.push(`#EXT-X-MAP:URI="${mapUri}",BYTERANGE="${mapBr.length}@${mapBr.offset}"`);
      } else {
        lines.push(`#EXT-X-MAP:URI="${mapUri}"`);
      }
      mapObj = { uri: mapUri, byteRange: mapBr };
      byteCursor = 720;
    }

    let brObj = null;
    if (isByteRange) {
      const blen = 32768 + ((rng() % 64) * 512);
      const explicitOff = (s === 0 || isDisc || s % 3 === 0);
      if (explicitOff) {
        lines.push(`#EXT-X-BYTERANGE:${blen}@${byteCursor}`);
        brObj = { length: blen, offset: byteCursor };
      } else {
        lines.push(`#EXT-X-BYTERANGE:${blen}`);
        brObj = { length: blen, offset: null };
      }
      byteCursor += blen;
    }

    if (isDisc) {
      lines.push('#EXT-X-DISCONTINUITY');
    }

    let keyObj = null;
    if (hasKey) {
      const keyRot = Math.floor(s / 30);
      const method = (idx % 5 === 4 && keyRot % 2 === 1) ? 'SAMPLE-AES' : 'AES-128';
      const uri = `https://keys.example.com/hls/v1/channel-${idx}/rotation_${keyRot}.key`;
      const iv = `0x${(seqNum + idx * 0x10000).toString(16).padStart(32, '0')}`;
      lines.push(`#EXT-X-KEY:METHOD=${method},URI="${uri}",IV=${iv},KEYFORMAT="identity",KEYFORMATVERSIONS="1"`);
      keyObj = { method, uri, iv, keyformat: 'identity', keyformatversions: '1' };
    }

    let pdtStr = null;
    if (hasPdt) {
      pdtStr = formatIso8601(currentUtcMs, tzOffset);
      lines.push(`#EXT-X-PROGRAM-DATE-TIME:${pdtStr}`);
    }

    let drObj = null;
    if (hasDr) {
      const drId = `splice-${idx}-${s}`;
      const drStart = formatIso8601(currentUtcMs, 0);
      const drEnd = s === 35 ? formatIso8601(currentUtcMs + 30000, 0) : null;
      const drDur = s === 35 ? 30.0 : null;
      const drPlanned = 30.0;
      const endOnNext = s === 105;
      let tag = `#EXT-X-DATERANGE:ID="${drId}",CLASS="com.example.ad-break",START-DATE="${drStart}"`;
      if (drEnd) tag += `,END-DATE="${drEnd}"`;
      if (drDur !== null) tag += `,DURATION=${drDur.toFixed(1)}`;
      tag += `,PLANNED-DURATION=${drPlanned.toFixed(1)}`;
      if (endOnNext) tag += ',END-ON-NEXT=YES';
      lines.push(tag);
      drObj = {
        id: drId,
        class: 'com.example.ad-break',
        startDate: drStart,
        endDate: drEnd,
        duration: drDur,
        plannedDuration: drPlanned,
        endOnNext,
      };
    }

    const durStr = Number.isInteger(dur) ? `${dur}.0` : String(dur);
    lines.push(`#EXTINF:${durStr},${title ?? ''}`);
    const segUri = isByteRange
      ? `https://edge-${idx % 4}.cdn.example.com/hls/ch${idx}/fmp4/track_${Math.floor(s / 35)}.m4s`
      : `https://edge-${idx % 4}.cdn.example.com/hls/ch${idx}/ts/segment_${String(seqNum).padStart(6, '0')}.ts`;
    lines.push(segUri);

    segments.push({
      uri: segUri,
      duration: dur,
      title,
      byteRange: brObj,
      discontinuity: isDisc,
      key: keyObj,
      map: mapObj,
      programDateTime: pdtStr,
      daterange: drObj,
    });
    currentUtcMs += Math.round(dur * 1000);
  }

  if (isVod) {
    lines.push('#EXT-X-ENDLIST');
  }

  const text = lines.join('\n') + '\n';
  return {
    kind: 'media',
    bytes: Buffer.from(text, 'utf8'),
    model: {
      version,
      targetDuration,
      mediaSequence: mediaSeq,
      discontinuitySequence: discSeq,
      endList: isVod,
      playlistType,
      iFramesOnly: isIFramesOnly,
      independentSegments: indep,
      start,
      segments,
    },
  };
}

// ---------------------------------------------------------------------------
// Oracle Checksum Calculation
// ---------------------------------------------------------------------------

function foldMasterOracle(h, m) {
  h = mix(h, 1n);

  let hVar = FNV_OFFSET;
  for (const v of m.variants) {
    hVar = foldBool(hVar, v.isIFrame);
    hVar = foldStr(hVar, v.uri);
    hVar = mix(hVar, BigInt(v.bandwidth));
    hVar = foldOptU64(hVar, v.averageBandwidth);
    hVar = foldOptStr(hVar, v.codecs);
    if (v.resolution) {
      hVar = mix(hVar, 1n);
      hVar = mix(hVar, BigInt(v.resolution.width));
      hVar = mix(hVar, BigInt(v.resolution.height));
    } else {
      hVar = mix(hVar, 0n);
    }
    hVar = foldOptF64(hVar, v.frameRate);
    if (!v.hdcpLevel) hVar = mix(hVar, 0n);
    else if (v.hdcpLevel === 'NONE') hVar = mix(hVar, 1n);
    else if (v.hdcpLevel === 'TYPE-0') hVar = mix(hVar, 2n);
    else if (v.hdcpLevel === 'TYPE-1') hVar = mix(hVar, 3n);
    else hVar = foldStr(mix(hVar, 4n), v.hdcpLevel);
    hVar = foldOptStr(hVar, v.audio);
    hVar = foldOptStr(hVar, v.video);
    hVar = foldOptStr(hVar, v.subtitles);
    if (!v.closedCaptions) hVar = mix(hVar, 0n);
    else if (v.closedCaptions.kind === 'None') hVar = mix(hVar, 1n);
    else if (v.closedCaptions.kind === 'GroupId') hVar = foldStr(mix(hVar, 2n), v.closedCaptions.s);
    else hVar = foldStr(mix(hVar, 3n), v.closedCaptions.s);
  }

  let hAlt = FNV_OFFSET;
  for (const a of m.alternatives) {
    if (a.mediaType === 'AUDIO') hAlt = mix(hAlt, 0n);
    else if (a.mediaType === 'VIDEO') hAlt = mix(hAlt, 1n);
    else if (a.mediaType === 'SUBTITLES') hAlt = mix(hAlt, 2n);
    else if (a.mediaType === 'CLOSED-CAPTIONS') hAlt = mix(hAlt, 3n);
    else hAlt = foldStr(mix(hAlt, 4n), a.mediaType);
    hAlt = foldOptStr(hAlt, a.uri);
    hAlt = foldStr(hAlt, a.groupId);
    hAlt = foldOptStr(hAlt, a.language);
    hAlt = foldOptStr(hAlt, a.assocLanguage);
    hAlt = foldStr(hAlt, a.name);
    hAlt = foldBool(hAlt, a.default);
    hAlt = foldBool(hAlt, a.autoselect);
    hAlt = foldBool(hAlt, a.forced);
    if (!a.instreamId) hAlt = mix(hAlt, 0n);
    else if (a.instreamId.kind === 'CC') hAlt = mix(mix(hAlt, 1n), BigInt(a.instreamId.n));
    else if (a.instreamId.kind === 'SERVICE') hAlt = mix(mix(hAlt, 2n), BigInt(a.instreamId.n));
    else hAlt = foldStr(mix(hAlt, 3n), a.instreamId.s);
    hAlt = foldOptStr(hAlt, a.characteristics);
    hAlt = foldOptStr(hAlt, a.channels);
  }

  let hSdata = FNV_OFFSET;
  for (const sd of m.sessionData) {
    hSdata = foldStr(hSdata, sd.dataId);
    if (sd.kind === 'VALUE') hSdata = foldStr(mix(hSdata, 1n), sd.val);
    else hSdata = foldStr(mix(hSdata, 2n), sd.val);
    hSdata = foldOptStr(hSdata, sd.lang);
  }

  let hSkey = FNV_OFFSET;
  for (const sk of m.sessionKeys) {
    hSkey = foldKeyOpt(hSkey, sk);
  }

  h = foldOptU64(h, m.version);
  h = foldBool(h, m.independentSegments);
  h = foldStartOpt(h, m.start);
  h = mix(h, BigInt(m.variants.length));
  h = mix(h, hVar);
  h = mix(h, BigInt(m.alternatives.length));
  h = mix(h, hAlt);
  h = mix(h, BigInt(m.sessionData.length));
  h = mix(h, hSdata);
  h = mix(h, BigInt(m.sessionKeys.length));
  h = mix(h, hSkey);
  return h;
}

function foldMediaOracle(h, m) {
  h = mix(h, 2n);
  for (const seg of m.segments) {
    h = foldStr(h, seg.uri);
    h = foldF32(h, seg.duration);
    h = foldOptStr(h, seg.title);
    h = foldByteRangeOpt(h, seg.byteRange);
    h = foldBool(h, seg.discontinuity);
    h = foldKeyOpt(h, seg.key);
    h = foldMapOpt(h, seg.map);
    h = foldDateTimeOpt(h, seg.programDateTime);
    if (!seg.daterange) {
      h = mix(h, 0n);
    } else {
      const dr = seg.daterange;
      h = mix(h, 1n);
      h = foldStr(h, dr.id);
      h = foldOptStr(h, dr.class);
      h = foldDateTimeOpt(h, dr.startDate);
      h = foldDateTimeOpt(h, dr.endDate);
      h = foldOptF64(h, dr.duration);
      h = foldOptF64(h, dr.plannedDuration);
      h = foldBool(h, dr.endOnNext);
    }
  }
  h = mix(h, BigInt(m.segments.length));
  h = foldOptU64(h, m.version);
  h = mix(h, BigInt(m.targetDuration));
  h = mix(h, BigInt(m.mediaSequence));
  h = mix(h, BigInt(m.discontinuitySequence));
  h = foldBool(h, m.endList);
  if (!m.playlistType) h = mix(h, 0n);
  else if (m.playlistType === 'EVENT') h = mix(h, 1n);
  else if (m.playlistType === 'VOD') h = mix(h, 2n);
  else h = foldStr(mix(h, 3n), m.playlistType);
  h = foldBool(h, m.iFramesOnly);
  h = foldBool(h, m.independentSegments);
  h = foldStartOpt(h, m.start);
  return h;
}

// ---------------------------------------------------------------------------
// Assemble fixture.bin (6 Master + 12 Media = 18 playlists)
// ---------------------------------------------------------------------------

const rng = makeRng(0x1740cafe);
const playlists = [];
for (let i = 0; i < 6; i++) {
  playlists.push(buildMasterPlaylist(i, rng));
}
for (let i = 0; i < 12; i++) {
  playlists.push(buildMediaPlaylist(i, rng));
}

const chunks = [];
let h = FNV_OFFSET;
let masterCount = 0n;
let mediaCount = 0n;
let totalSegments = 0n;
let masterBytes = 0;
let mediaBytes = 0;

for (const pl of playlists) {
  const hdr = Buffer.alloc(4);
  hdr.writeUInt32BE(pl.bytes.length, 0);
  chunks.push(hdr, pl.bytes);
  h = mix(h, BigInt(pl.bytes.length));
  if (pl.kind === 'master') {
    h = foldMasterOracle(h, pl.model);
    masterCount += 1n;
    masterBytes += pl.bytes.length;
  } else {
    h = foldMediaOracle(h, pl.model);
    mediaCount += 1n;
    mediaBytes += pl.bytes.length;
    totalSegments += BigInt(pl.model.segments.length);
  }
}

const total = masterCount + mediaCount;
h = mix(h, masterCount);
h = mix(h, mediaCount);
h = mix(h, total);
h = mix(h, totalSegments);
if (h === REJECTED) h = h ^ 1n;

const fixture = Buffer.concat(chunks);
writeFileSync(OUT_PATH, fixture);
const sha256 = createHash('sha256').update(fixture).digest('hex');

console.log(`Wrote ${OUT_PATH}`);
console.log(`  Total bytes   : ${fixture.length} (${(fixture.length / 1024).toFixed(2)} KiB)`);
console.log(`  Master (6)    : ${masterBytes} bytes (${(masterBytes / 1024).toFixed(2)} KiB)`);
console.log(`  Media (12)    : ${mediaBytes} bytes (${(mediaBytes / 1024).toFixed(2)} KiB), ${totalSegments} segments`);
console.log(`  SHA-256       : ${sha256}`);
console.log(`  Oracle FNV-1a : 0x${h.toString(16).padStart(16, '0')} (${h.toString(10)})`);

#!/usr/bin/env node
// Deterministic MPEG-DASH (.mpd) benchmark fixture generator & independent FNV-1a 64-bit oracle
// for 183-dash-mpd (Blood `dash_mpd` v0.1.0 vs Rust `dash-mpd-core` 0.1.1 / `dash-mpd` 0.21.0).
//
// Zero Math.random(), zero wall-clock reads (deterministic Mulberry32 PRNG).
// Emits _bench/183-dash-mpd/fixture.bin:
//   [n_docs: u32_be (12)]
//   repeated 12 times: [doc_len: u32_be][utf8_xml_bytes[doc_len]]

import { writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(__dirname, "fixture.bin");

// ---------------------------------------------------------------------------
// Deterministic Mulberry32 PRNG
// ---------------------------------------------------------------------------
function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0);
  };
}

// ---------------------------------------------------------------------------
// Exact FNV-1a 64-bit Helpers (BigInt, bit-for-bit identical to Blood & Rust)
// ---------------------------------------------------------------------------
const MASK64 = 0xffffffffffffffffn;
const FNV_OFFSET = 0xcbf29ce484222325n;
const FNV_PRIME = 0x0100000001b3n;
const REJECTED = 0xdeadbeefdeadbeefn;

function u64(v) {
  return BigInt(v) & MASK64;
}

function mix(h, v) {
  return ((h ^ u64(v)) * FNV_PRIME) & MASK64;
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
  if (opt === null || opt === undefined) return mix(h, 0n);
  return foldStr(mix(h, 1n), opt);
}

function foldOptU64(h, opt) {
  if (opt === null || opt === undefined) return mix(h, 0n);
  return mix(mix(h, 1n), u64(opt));
}

function foldOptI64(h, opt) {
  if (opt === null || opt === undefined) return mix(h, 0n);
  return mix(mix(h, 1n), BigInt.asUintN(64, BigInt(opt)));
}

function foldOptBool(h, opt) {
  if (opt === null || opt === undefined) return mix(h, 0n);
  return mix(mix(h, 1n), opt ? 1n : 0n);
}

function f64ToBits(v) {
  const ab = new ArrayBuffer(8);
  const dv = new DataView(ab);
  dv.setFloat64(0, v === 0 ? 0.0 : v, true);
  return dv.getBigUint64(0, true);
}

function foldOptF64(h, opt) {
  if (opt === null || opt === undefined) return mix(h, 0n);
  return mix(mix(h, 1n), f64ToBits(opt));
}

function foldOptDur(h, opt) {
  if (opt === null || opt === undefined) return mix(h, 0n);
  return mix(mix(mix(h, 1n), u64(opt.secs)), u64(opt.nanos));
}

function foldOptDt(h, opt) {
  if (opt === null || opt === undefined) return mix(h, 0n);
  return mix(mix(mix(h, 1n), BigInt.asUintN(64, BigInt(opt.unixSecs))), u64(opt.nanos));
}

function foldBaseUrls(h, list) {
  h = mix(h, list.length);
  for (const bu of list) {
    h = foldStr(h, bu.url);
    h = foldOptStr(h, bu.serviceLocation);
  }
  return h;
}

function foldDescriptors(h, list) {
  h = mix(h, list.length);
  for (const d of list) {
    h = foldStr(h, d.schemeIdUri);
    h = foldOptStr(h, d.value);
  }
  return h;
}

function foldContentProtections(h, list) {
  h = mix(h, list.length);
  for (const cp of list) {
    h = foldStr(h, cp.schemeIdUri);
    h = foldOptStr(h, cp.value);
    h = foldOptStr(h, cp.defaultKid);
    h = mix(h, cp.pssh.length);
    for (const p of cp.pssh) {
      h = foldStr(h, p);
    }
    h = foldOptStr(h, cp.msprPro);
  }
  return h;
}

function foldInitOpt(h, opt) {
  if (!opt) return mix(h, 0n);
  h = mix(h, 1n);
  h = foldOptStr(h, opt.sourceURL);
  h = foldOptStr(h, opt.range);
  return h;
}

function foldSegmentBaseOpt(h, opt) {
  if (!opt) return mix(h, 0n);
  h = mix(h, 1n);
  h = foldOptU64(h, opt.timescale);
  h = foldOptU64(h, opt.presentationTimeOffset);
  h = foldOptStr(h, opt.indexRange);
  h = foldOptBool(h, opt.indexRangeExact);
  h = foldInitOpt(h, opt.initialization);
  return h;
}

function foldSegmentListOpt(h, opt) {
  if (!opt) return mix(h, 0n);
  h = mix(h, 1n);
  h = foldOptU64(h, opt.timescale);
  h = foldOptU64(h, opt.duration);
  h = foldInitOpt(h, opt.initialization);
  h = mix(h, opt.segmentUrls.length);
  for (const su of opt.segmentUrls) {
    h = foldOptStr(h, su.media);
    h = foldOptStr(h, su.mediaRange);
    h = foldOptStr(h, su.index);
    h = foldOptStr(h, su.indexRange);
  }
  return h;
}

function foldSegmentTemplateOpt(h, opt) {
  if (!opt) return mix(h, 0n);
  h = mix(h, 1n);
  h = foldOptU64(h, opt.timescale);
  h = foldOptF64(h, opt.duration);
  h = foldOptU64(h, opt.startNumber);
  h = foldOptU64(h, opt.presentationTimeOffset);
  h = foldOptStr(h, opt.initialization);
  h = foldOptStr(h, opt.media);
  if (!opt.timeline) {
    h = mix(h, 0n);
  } else {
    h = mix(h, 1n);
    h = mix(h, opt.timeline.length);
    for (const s of opt.timeline) {
      h = foldOptU64(h, s.t);
      h = mix(h, u64(s.d));
      h = foldOptI64(h, s.r);
    }
  }
  return h;
}

function foldMpd(h, mpd) {
  h = foldOptStr(h, mpd.id);
  h = mix(h, mpd.type === "static" ? 1n : mpd.type === "dynamic" ? 2n : 0n);
  h = foldOptStr(h, mpd.profiles);
  h = foldOptDur(h, mpd.mediaPresentationDuration);
  h = foldOptDur(h, mpd.minBufferTime);
  h = foldOptDur(h, mpd.minimumUpdatePeriod);
  h = foldOptDur(h, mpd.timeShiftBufferDepth);
  h = foldOptDur(h, mpd.suggestedPresentationDelay);
  h = foldOptDur(h, mpd.maxSegmentDuration);
  h = foldOptDt(h, mpd.availabilityStartTime);
  h = foldOptDt(h, mpd.publishTime);

  h = foldBaseUrls(h, mpd.baseUrls);
  h = mix(h, mpd.locations.length);
  for (const loc of mpd.locations) h = foldStr(h, loc);

  h = mix(h, mpd.programInformation.length);
  for (const pi of mpd.programInformation) {
    h = foldOptStr(h, pi.lang);
    h = foldOptStr(h, pi.title);
    h = foldOptStr(h, pi.source);
    h = foldOptStr(h, pi.copyright);
  }

  h = foldDescriptors(h, mpd.utcTiming);

  h = mix(h, mpd.periods.length);
  for (const p of mpd.periods) {
    h = foldOptStr(h, p.id);
    h = foldOptDur(h, p.start);
    h = foldOptDur(h, p.duration);
    h = foldOptBool(h, p.bitstreamSwitching);
    h = foldBaseUrls(h, p.baseUrls);
    h = foldSegmentTemplateOpt(h, p.segmentTemplate);
    h = foldSegmentBaseOpt(h, p.segmentBase);
    h = foldSegmentListOpt(h, p.segmentList);

    h = mix(h, p.eventStreams.length);
    for (const es of p.eventStreams) {
      h = foldStr(h, es.schemeIdUri);
      h = foldOptStr(h, es.value);
      h = foldOptU64(h, es.timescale);
      h = mix(h, es.events.length);
      for (const ev of es.events) {
        h = foldOptStr(h, ev.id);
        h = mix(h, u64(ev.presentationTime ?? 0));
        h = foldOptU64(h, ev.duration);
        h = foldOptStr(h, ev.messageData);
        h = foldOptStr(h, ev.content);
      }
    }

    h = mix(h, p.adaptationSets.length);
    for (const a of p.adaptationSets) {
      h = foldOptStr(h, a.id);
      h = foldOptStr(h, a.mimeType);
      h = foldOptStr(h, a.contentType);
      h = foldOptStr(h, a.lang);
      h = foldOptStr(h, a.codecs);
      h = foldOptStr(h, a.par);
      h = foldOptStr(h, a.frameRate);
      h = foldOptU64(h, a.minBandwidth);
      h = foldOptU64(h, a.maxBandwidth);
      h = foldOptU64(h, a.minWidth);
      h = foldOptU64(h, a.maxWidth);
      h = foldOptU64(h, a.minHeight);
      h = foldOptU64(h, a.maxHeight);
      h = foldOptBool(h, a.segmentAlignment);
      h = foldOptBool(h, a.subsegmentAlignment);
      h = foldOptU64(h, a.startWithSAP);

      h = foldContentProtections(h, a.contentProtection);
      h = foldDescriptors(h, a.roles);
      h = foldDescriptors(h, a.accessibilities);
      h = foldDescriptors(h, a.audioChannelConfiguration);
      h = foldSegmentTemplateOpt(h, a.segmentTemplate);
      h = foldSegmentBaseOpt(h, a.segmentBase);
      h = foldSegmentListOpt(h, a.segmentList);

      h = mix(h, a.representations.length);
      for (const r of a.representations) {
        h = foldOptStr(h, r.id);
        h = foldOptU64(h, r.bandwidth);
        h = foldOptU64(h, r.width);
        h = foldOptU64(h, r.height);
        h = foldOptStr(h, r.frameRate);
        h = foldOptStr(h, r.sar);
        h = foldOptStr(h, r.codecs);
        h = foldOptStr(h, r.mimeType);
        h = foldOptStr(h, r.audioSamplingRate);
        h = foldOptU64(h, r.startWithSAP);
        h = foldBaseUrls(h, r.baseUrls);
        h = foldDescriptors(h, r.audioChannelConfiguration);
        h = foldContentProtections(h, r.contentProtection);
        h = foldSegmentBaseOpt(h, r.segmentBase);
        h = foldSegmentListOpt(h, r.segmentList);
        h = foldSegmentTemplateOpt(h, r.segmentTemplate);
      }
    }
  }
  return h;
}

// ---------------------------------------------------------------------------
// XML Serializer (ISO/IEC 23009-1 canonical, 100% compatible with dash-mpd-core)
// ---------------------------------------------------------------------------
function xmlEsc(s) {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function fmtDur(d) {
  const h = Math.floor(d.secs / 3600);
  const m = Math.floor((d.secs % 3600) / 60);
  const s = d.secs % 60;
  let frac = "";
  if (d.nanos > 0) {
    frac = "." + String(d.nanos).padStart(9, "0").replace(/0+$/, "");
  }
  if (h > 0) return `PT${h}H${m}M${s}${frac}S`;
  if (m > 0) return `PT${m}M${s}${frac}S`;
  return `PT${s}${frac}S`;
}

function fmtDt(dt) {
  const d = new Date(dt.unixSecs * 1000);
  const yyyy = String(d.getUTCFullYear()).padStart(4, "0");
  const mm = String(d.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(d.getUTCDate()).padStart(2, "0");
  const hh = String(d.getUTCHours()).padStart(2, "0");
  const mi = String(d.getUTCMinutes()).padStart(2, "0");
  const ss = String(d.getUTCSeconds()).padStart(2, "0");
  const frac = dt.nanos > 0 ? "." + String(dt.nanos).padStart(9, "0").replace(/0+$/, "") : "";
  return `${yyyy}-${mm}-${dd}T${hh}:${mi}:${ss}${frac}Z`;
}

function attr(k, v) {
  return v === null || v === undefined ? "" : ` ${k}="${xmlEsc(String(v))}"`;
}

function serializeSegTemplate(st, ind) {
  if (!st) return "";
  let s = `${ind}<SegmentTemplate${attr("timescale", st.timescale)}${attr("duration", st.duration)}${attr("startNumber", st.startNumber)}${attr("presentationTimeOffset", st.presentationTimeOffset)}${attr("initialization", st.initialization)}${attr("media", st.media)}`;
  if (!st.timeline) return `${s}/>\n`;
  s += `>\n${ind}  <SegmentTimeline>\n`;
  for (const e of st.timeline) {
    s += `${ind}    <S${attr("t", e.t)}${attr("d", e.d)}${attr("r", e.r)}/>\n`;
  }
  s += `${ind}  </SegmentTimeline>\n${ind}</SegmentTemplate>\n`;
  return s;
}

function serializeSegBase(sb, ind) {
  if (!sb) return "";
  let s = `${ind}<SegmentBase${attr("timescale", sb.timescale)}${attr("presentationTimeOffset", sb.presentationTimeOffset)}${attr("indexRange", sb.indexRange)}${attr("indexRangeExact", sb.indexRangeExact)}`;
  if (!sb.initialization) return `${s}/>\n`;
  s += `>\n${ind}  <Initialization${attr("sourceURL", sb.initialization.sourceURL)}${attr("range", sb.initialization.range)}/>\n${ind}</SegmentBase>\n`;
  return s;
}

function serializeSegList(sl, ind) {
  if (!sl) return "";
  let s = `${ind}<SegmentList${attr("timescale", sl.timescale)}${attr("duration", sl.duration)}>\n`;
  if (sl.initialization) {
    s += `${ind}  <Initialization${attr("sourceURL", sl.initialization.sourceURL)}${attr("range", sl.initialization.range)}/>\n`;
  }
  for (const su of sl.segmentUrls) {
    s += `${ind}  <SegmentURL${attr("media", su.media)}${attr("mediaRange", su.mediaRange)}${attr("index", su.index)}${attr("indexRange", su.indexRange)}/>\n`;
  }
  s += `${ind}</SegmentList>\n`;
  return s;
}

function serializeCps(cps, ind) {
  let out = "";
  for (const cp of cps) {
    const hasChild = cp.pssh.length > 0 || cp.msprPro !== null;
    out += `${ind}<ContentProtection${attr("schemeIdUri", cp.schemeIdUri)}${attr("value", cp.value)}${attr("cenc:default_KID", cp.defaultKid)}`;
    if (!hasChild) {
      out += "/>\n";
    } else {
      out += ">\n";
      for (const p of cp.pssh) {
        out += `${ind}  <cenc:pssh>${xmlEsc(p)}</cenc:pssh>\n`;
      }
      if (cp.msprPro !== null) {
        out += `${ind}  <mspr:pro>${xmlEsc(cp.msprPro)}</mspr:pro>\n`;
      }
      out += `${ind}</ContentProtection>\n`;
    }
  }
  return out;
}

function serializeMpd(mpd) {
  let x = `<?xml version="1.0" encoding="UTF-8"?>\n`;
  x += `<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" xmlns:cenc="urn:mpeg:cenc:2013" xmlns:mspr="urn:microsoft:playready"`;
  x += attr("id", mpd.id);
  x += attr("type", mpd.type);
  x += attr("profiles", mpd.profiles);
  if (mpd.mediaPresentationDuration) x += attr("mediaPresentationDuration", fmtDur(mpd.mediaPresentationDuration));
  if (mpd.minBufferTime) x += attr("minBufferTime", fmtDur(mpd.minBufferTime));
  if (mpd.minimumUpdatePeriod) x += attr("minimumUpdatePeriod", fmtDur(mpd.minimumUpdatePeriod));
  if (mpd.timeShiftBufferDepth) x += attr("timeShiftBufferDepth", fmtDur(mpd.timeShiftBufferDepth));
  if (mpd.suggestedPresentationDelay) x += attr("suggestedPresentationDelay", fmtDur(mpd.suggestedPresentationDelay));
  if (mpd.maxSegmentDuration) x += attr("maxSegmentDuration", fmtDur(mpd.maxSegmentDuration));
  if (mpd.availabilityStartTime) x += attr("availabilityStartTime", fmtDt(mpd.availabilityStartTime));
  if (mpd.publishTime) x += attr("publishTime", fmtDt(mpd.publishTime));
  x += ">\n";

  for (const pi of mpd.programInformation) {
    x += `  <ProgramInformation${attr("lang", pi.lang)}>\n`;
    if (pi.title !== null) x += `    <Title>${xmlEsc(pi.title)}</Title>\n`;
    if (pi.source !== null) x += `    <Source>${xmlEsc(pi.source)}</Source>\n`;
    if (pi.copyright !== null) x += `    <Copyright>${xmlEsc(pi.copyright)}</Copyright>\n`;
    x += `  </ProgramInformation>\n`;
  }
  for (const bu of mpd.baseUrls) {
    x += `  <BaseURL${attr("serviceLocation", bu.serviceLocation)}>${xmlEsc(bu.url)}</BaseURL>\n`;
  }
  for (const loc of mpd.locations) {
    x += `  <Location>${xmlEsc(loc)}</Location>\n`;
  }
  for (const p of mpd.periods) {
    x += `  <Period${attr("id", p.id)}`;
    if (p.start) x += attr("start", fmtDur(p.start));
    if (p.duration) x += attr("duration", fmtDur(p.duration));
    x += attr("bitstreamSwitching", p.bitstreamSwitching);
    x += ">\n";
    for (const bu of p.baseUrls) {
      x += `    <BaseURL${attr("serviceLocation", bu.serviceLocation)}>${xmlEsc(bu.url)}</BaseURL>\n`;
    }
    x += serializeSegTemplate(p.segmentTemplate, "    ");
    x += serializeSegBase(p.segmentBase, "    ");
    x += serializeSegList(p.segmentList, "    ");
    for (const es of p.eventStreams) {
      x += `    <EventStream${attr("schemeIdUri", es.schemeIdUri)}${attr("value", es.value)}${attr("timescale", es.timescale)}>\n`;
      for (const ev of es.events) {
        x += `      <Event${attr("id", ev.id)}${attr("presentationTime", ev.presentationTime)}${attr("duration", ev.duration)}${attr("messageData", ev.messageData)}`;
        if (ev.content !== null) {
          x += `>${xmlEsc(ev.content)}</Event>\n`;
        } else {
          x += "/>\n";
        }
      }
      x += `    </EventStream>\n`;
    }
    for (const a of p.adaptationSets) {
      x += `    <AdaptationSet${attr("id", a.id)}${attr("mimeType", a.mimeType)}${attr("contentType", a.contentType)}${attr("lang", a.lang)}${attr("codecs", a.codecs)}${attr("par", a.par)}${attr("frameRate", a.frameRate)}${attr("minBandwidth", a.minBandwidth)}${attr("maxBandwidth", a.maxBandwidth)}${attr("minWidth", a.minWidth)}${attr("maxWidth", a.maxWidth)}${attr("minHeight", a.minHeight)}${attr("maxHeight", a.maxHeight)}${attr("segmentAlignment", a.segmentAlignment)}${attr("subsegmentAlignment", a.subsegmentAlignment)}${attr("startWithSAP", a.startWithSAP)}>\n`;
      x += serializeCps(a.contentProtection, "      ");
      for (const d of a.roles) x += `      <Role${attr("schemeIdUri", d.schemeIdUri)}${attr("value", d.value)}/>\n`;
      for (const d of a.accessibilities) x += `      <Accessibility${attr("schemeIdUri", d.schemeIdUri)}${attr("value", d.value)}/>\n`;
      for (const d of a.audioChannelConfiguration) x += `      <AudioChannelConfiguration${attr("schemeIdUri", d.schemeIdUri)}${attr("value", d.value)}/>\n`;
      x += serializeSegTemplate(a.segmentTemplate, "      ");
      x += serializeSegBase(a.segmentBase, "      ");
      x += serializeSegList(a.segmentList, "      ");
      for (const r of a.representations) {
        x += `      <Representation${attr("id", r.id)}${attr("bandwidth", r.bandwidth)}${attr("width", r.width)}${attr("height", r.height)}${attr("frameRate", r.frameRate)}${attr("sar", r.sar)}${attr("codecs", r.codecs)}${attr("mimeType", r.mimeType)}${attr("audioSamplingRate", r.audioSamplingRate)}${attr("startWithSAP", r.startWithSAP)}`;
        const hasChild = r.baseUrls.length > 0 || r.audioChannelConfiguration.length > 0 || r.contentProtection.length > 0 || r.segmentBase || r.segmentList || r.segmentTemplate;
        if (!hasChild) {
          x += "/>\n";
        } else {
          x += ">\n";
          for (const bu of r.baseUrls) x += `        <BaseURL${attr("serviceLocation", bu.serviceLocation)}>${xmlEsc(bu.url)}</BaseURL>\n`;
          for (const d of r.audioChannelConfiguration) x += `        <AudioChannelConfiguration${attr("schemeIdUri", d.schemeIdUri)}${attr("value", d.value)}/>\n`;
          x += serializeCps(r.contentProtection, "        ");
          x += serializeSegBase(r.segmentBase, "        ");
          x += serializeSegList(r.segmentList, "        ");
          x += serializeSegTemplate(r.segmentTemplate, "        ");
          x += `      </Representation>\n`;
        }
      }
      x += `    </AdaptationSet>\n`;
    }
    x += `  </Period>\n`;
  }
  for (const u of mpd.utcTiming) {
    x += `  <UTCTiming${attr("schemeIdUri", u.schemeIdUri)}${attr("value", u.value)}/>\n`;
  }
  x += `</MPD>\n`;
  return x;
}

// ---------------------------------------------------------------------------
// Construct 12 Realistic MPEG-DASH Manifests (6 VOD + 6 Live, ~220 KiB total)
// ---------------------------------------------------------------------------
const rng = mulberry32(0x1830da51);

function makeDrmSet(idx) {
  const hex = (n) => ((((rng() >>> 0) ^ Math.imul(idx + 1, 2654435761)) >>> 0).toString(16).padStart(8, "0")).slice(0, n);
  const kid = `${hex(8)}-${hex(4)}-${hex(4)}-${hex(4)}-${hex(8)}${hex(4)}`;
  return [
    {
      schemeIdUri: "urn:mpeg:dash:mp4protection:2011",
      value: "cenc",
      defaultKid: kid,
      pssh: [],
      msprPro: null,
    },
    {
      schemeIdUri: "urn:uuid:edef8ba9-79d6-4ace-a3c8-27dcd51d21ed",
      value: "Widevine",
      defaultKid: null,
      pssh: [`AAAATHBzc2gAAAAA7e+LqXnWSs6jyCfc1R0h7QAAACwIARIQ${String(idx).padStart(4, "0")}VGVzdEtpZE1QRDE4Mw==`],
      msprPro: null,
    },
    {
      schemeIdUri: "urn:uuid:9a04f079-9840-4286-ab92-e65be0885f95",
      value: "MSPR 2.0",
      defaultKid: null,
      pssh: [],
      msprPro: `PHBybz5QbGF5UmVhZHlIZWFkZXJf${String(idx).padStart(3, "0")}PC9wcm8+`,
    },
  ];
}

function makeTimeline(count, baseT, baseD, jitter) {
  const list = [];
  let curT = baseT;
  for (let i = 0; i < count; i++) {
    const d = baseD + ((rng() % jitter) * 3000);
    const r = (i % 7 === 0) ? (1 + (rng() % 4)) : null;
    const explicitT = (i === 0 || i % 16 === 0) ? curT : null;
    list.push({ t: explicitT, d, r });
    curT += d * ((r ?? 0) + 1);
  }
  return list;
}

const VIDEO_LADDERS = [
  [
    { id: "v360", bw: 850000, w: 640, h: 360, fps: "30000/1001", codec: "avc1.4d401e" },
    { id: "v720", bw: 2800000, w: 1280, h: 720, fps: "30000/1001", codec: "avc1.64001f" },
    { id: "v1080", bw: 6200000, w: 1920, h: 1080, fps: "60000/1001", codec: "avc1.64002a" },
    { id: "v2160", bw: 16500000, w: 3840, h: 2160, fps: "60000/1001", codec: "hvc1.2.4.L153.B0" },
  ],
  [
    { id: "av1_480", bw: 900000, w: 854, h: 480, fps: "24000/1001", codec: "av01.0.04M.08" },
    { id: "av1_1080", bw: 3800000, w: 1920, h: 1080, fps: "24000/1001", codec: "av01.0.08M.10" },
    { id: "av1_1440", bw: 7400000, w: 2560, h: 1440, fps: "24000/1001", codec: "av01.0.12M.10" },
    { id: "av1_2160", bw: 13200000, w: 3840, h: 2160, fps: "24000/1001", codec: "av01.0.13M.10" },
  ],
  [
    { id: "hevc_540", bw: 1200000, w: 960, h: 540, fps: "50", codec: "hev1.1.6.L93.90" },
    { id: "hevc_720", bw: 3100000, w: 1280, h: 720, fps: "50", codec: "hev1.1.6.L120.90" },
    { id: "hevc_1080", bw: 6800000, w: 1920, h: 1080, fps: "50", codec: "hev1.2.4.L123.B0" },
    { id: "hevc_2160", bw: 18400000, w: 3840, h: 2160, fps: "50", codec: "hev1.2.4.L153.B0" },
  ],
];

const VOD_TITLES = [
  "Horizon 4K HDR & Dolby Vision Feature",
  "Deep Ocean UltraHD Documentary (Pt. 1 & 2)",
  "Grand Prix 2026 Highlight Cinema Cut",
  "Symphony Hall Live in 4K Atmos",
  "Nordic Wildlife AV1 Showcase",
  "Orbital Station 60fps Master Archive",
];

const LIVE_NAMES = [
  "live-uhd-sports-ch1",
  "live-global-news-24x7",
  "live-esports-arena-60fps",
  "live-concert-hdr-main",
  "live-financial-desk-hd",
  "live-motorsport-onboard",
];

const manifests = [];

// 6 VOD Multi-Period Manifests
for (let i = 0; i < 6; i++) {
  const ladder = VIDEO_LADDERS[i % VIDEO_LADDERS.length];
  const periods = [];
  for (let pi = 0; pi < 2; pi++) {
    const pStart = pi * 1800;
    const videoSegTpl = {
      timescale: 90000,
      duration: null,
      startNumber: 1 + pi * 500,
      presentationTimeOffset: pi * 162000000,
      initialization: "$RepresentationID$/init.mp4",
      media: "$RepresentationID$/seg-$Number%04d$.m4s",
      timeline: makeTimeline(64, pi * 162000000, 360000, 3),
    };
    const audioSegTpl = {
      timescale: 48000,
      duration: null,
      startNumber: 1 + pi * 500,
      presentationTimeOffset: pi * 86400000,
      initialization: "$RepresentationID$/init.mp4",
      media: "$RepresentationID$/seg-$Number%04d$.m4s",
      timeline: makeTimeline(60, pi * 86400000, 192000, 2),
    };

    const subUrls = [];
    for (let si = 0; si < 14; si++) {
      subUrls.push({
        media: `sub_p${pi}_${String(si + 1).padStart(3, "0")}.vtt`,
        mediaRange: `${si * 1024}-${si * 1024 + 1023}`,
        index: null,
        indexRange: null,
      });
    }

    periods.push({
      id: `vod${i}_p${pi}`,
      start: { secs: pStart, nanos: 0 },
      duration: { secs: 1800, nanos: 500000000 },
      bitstreamSwitching: true,
      baseUrls: [{ url: `p${pi}/`, serviceLocation: `origin-${pi}` }],
      segmentTemplate: null,
      segmentBase: null,
      segmentList: null,
      eventStreams: [
        {
          schemeIdUri: "urn:mpeg:dash:event:2012",
          value: "chapter",
          timescale: 1000,
          events: [
            { id: `ch-${pi}-0`, presentationTime: 0, duration: 5000, messageData: "intro", content: `Chapter ${pi + 1} Start` },
            { id: `ch-${pi}-1`, presentationTime: 900000, duration: 5000, messageData: "mid", content: `Chapter ${pi + 1} Mid` },
          ],
        },
      ],
      adaptationSets: [
        {
          id: "1",
          mimeType: "video/mp4",
          contentType: "video",
          lang: null,
          codecs: null,
          par: "16:9",
          frameRate: ladder[0].fps,
          minBandwidth: ladder[0].bw,
          maxBandwidth: ladder[ladder.length - 1].bw,
          minWidth: ladder[0].w,
          maxWidth: ladder[ladder.length - 1].w,
          minHeight: ladder[0].h,
          maxHeight: ladder[ladder.length - 1].h,
          segmentAlignment: true,
          subsegmentAlignment: true,
          startWithSAP: 1,
          contentProtection: makeDrmSet(i * 10 + pi),
          roles: [{ schemeIdUri: "urn:mpeg:dash:role:2011", value: "main" }],
          accessibilities: [],
          audioChannelConfiguration: [],
          segmentTemplate: videoSegTpl,
          segmentBase: null,
          segmentList: null,
          representations: ladder.map((r) => ({
            id: r.id,
            bandwidth: r.bw,
            width: r.w,
            height: r.h,
            frameRate: r.fps,
            sar: "1:1",
            codecs: r.codec,
            mimeType: "video/mp4",
            audioSamplingRate: null,
            startWithSAP: 1,
            baseUrls: [],
            audioChannelConfiguration: [],
            contentProtection: [],
            segmentBase: null,
            segmentList: null,
            segmentTemplate: null,
          })),
        },
        {
          id: "2",
          mimeType: "audio/mp4",
          contentType: "audio",
          lang: "en",
          codecs: "mp4a.40.2",
          par: null,
          frameRate: null,
          minBandwidth: 128000,
          maxBandwidth: 384000,
          minWidth: null,
          maxWidth: null,
          minHeight: null,
          maxHeight: null,
          segmentAlignment: true,
          subsegmentAlignment: true,
          startWithSAP: 1,
          contentProtection: makeDrmSet(i * 10 + pi + 100),
          roles: [{ schemeIdUri: "urn:mpeg:dash:role:2011", value: "main" }],
          accessibilities: [],
          audioChannelConfiguration: [{ schemeIdUri: "urn:mpeg:dash:23003:3:audio_channel_configuration:2011", value: "2" }],
          segmentTemplate: audioSegTpl,
          segmentBase: null,
          segmentList: null,
          representations: [
            {
              id: "aud_en_aac",
              bandwidth: 128000,
              width: null,
              height: null,
              frameRate: null,
              sar: null,
              codecs: "mp4a.40.2",
              mimeType: "audio/mp4",
              audioSamplingRate: "48000",
              startWithSAP: 1,
              baseUrls: [],
              audioChannelConfiguration: [{ schemeIdUri: "urn:mpeg:dash:23003:3:audio_channel_configuration:2011", value: "2" }],
              contentProtection: [],
              segmentBase: null,
              segmentList: null,
              segmentTemplate: null,
            },
            {
              id: "aud_en_ec3",
              bandwidth: 384000,
              width: null,
              height: null,
              frameRate: null,
              sar: null,
              codecs: "ec-3",
              mimeType: "audio/mp4",
              audioSamplingRate: "48000",
              startWithSAP: 1,
              baseUrls: [],
              audioChannelConfiguration: [{ schemeIdUri: "urn:dolby:dash:audio_channel_configuration:2011", value: "F801" }],
              contentProtection: [],
              segmentBase: null,
              segmentList: null,
              segmentTemplate: null,
            },
          ],
        },
        {
          id: "3",
          mimeType: "audio/mp4",
          contentType: "audio",
          lang: "pt-BR",
          codecs: "mp4a.40.2",
          par: null,
          frameRate: null,
          minBandwidth: 192000,
          maxBandwidth: 192000,
          minWidth: null,
          maxWidth: null,
          minHeight: null,
          maxHeight: null,
          segmentAlignment: true,
          subsegmentAlignment: true,
          startWithSAP: 1,
          contentProtection: [],
          roles: [{ schemeIdUri: "urn:mpeg:dash:role:2011", value: "dub" }],
          accessibilities: [],
          audioChannelConfiguration: [{ schemeIdUri: "urn:mpeg:dash:23003:3:audio_channel_configuration:2011", value: "2" }],
          segmentTemplate: null,
          segmentBase: null,
          segmentList: null,
          representations: [
            {
              id: "aud_pt_base",
              bandwidth: 192000,
              width: null,
              height: null,
              frameRate: null,
              sar: null,
              codecs: "mp4a.40.2",
              mimeType: "audio/mp4",
              audioSamplingRate: "48000",
              startWithSAP: 1,
              baseUrls: [{ url: `aud_pt_p${pi}.m4a`, serviceLocation: null }],
              audioChannelConfiguration: [],
              contentProtection: [],
              segmentBase: {
                timescale: 48000,
                presentationTimeOffset: 0,
                indexRange: "744-2983",
                indexRangeExact: true,
                initialization: { sourceURL: null, range: "0-743" },
              },
              segmentList: null,
              segmentTemplate: null,
            },
          ],
        },
        {
          id: "4",
          mimeType: (i % 2 === 0) ? "text/vtt" : "application/ttml+xml",
          contentType: "text",
          lang: "en",
          codecs: null,
          par: null,
          frameRate: null,
          minBandwidth: 4096,
          maxBandwidth: 4096,
          minWidth: null,
          maxWidth: null,
          minHeight: null,
          maxHeight: null,
          segmentAlignment: true,
          subsegmentAlignment: null,
          startWithSAP: null,
          contentProtection: [],
          roles: [{ schemeIdUri: "urn:mpeg:dash:role:2011", value: "subtitle" }],
          accessibilities: [{ schemeIdUri: "urn:tva:metadata:cs:AudioPurposeCS:2007", value: "2" }],
          audioChannelConfiguration: [],
          segmentTemplate: null,
          segmentBase: null,
          segmentList: null,
          representations: [
            {
              id: `sub_en_${pi}`,
              bandwidth: 4096,
              width: null,
              height: null,
              frameRate: null,
              sar: null,
              codecs: null,
              mimeType: (i % 2 === 0) ? "text/vtt" : "application/ttml+xml",
              audioSamplingRate: null,
              startWithSAP: null,
              baseUrls: [],
              audioChannelConfiguration: [],
              contentProtection: [],
              segmentBase: null,
              segmentList: {
                timescale: 1000,
                duration: 10000,
                initialization: { sourceURL: `sub_p${pi}_init.vtt`, range: null },
                segmentUrls: subUrls,
              },
              segmentTemplate: null,
            },
          ],
        },
      ],
    });
  }

  manifests.push({
    id: `vod-manifest-${i}`,
    type: "static",
    profiles: "urn:mpeg:dash:profile:isoff-live:2011,urn:mpeg:dash:profile:isoff-on-demand:2011",
    mediaPresentationDuration: { secs: 3601, nanos: 0 },
    minBufferTime: { secs: 2, nanos: 0 },
    minimumUpdatePeriod: null,
    timeShiftBufferDepth: null,
    suggestedPresentationDelay: null,
    maxSegmentDuration: { secs: 4, nanos: 500000000 },
    availabilityStartTime: null,
    publishTime: { unixSecs: 1780000000 + i * 3600, nanos: 0 },
    baseUrls: [
      { url: `https://cdn-primary.example/vod/${i}/`, serviceLocation: "cdn-primary" },
      { url: `https://cdn-backup.example/vod/${i}/`, serviceLocation: "cdn-backup" },
    ],
    locations: [],
    programInformation: [
      {
        lang: "en",
        title: VOD_TITLES[i],
        source: "Blood Media Broadcast Group",
        copyright: "(c) 2026 Blood Media",
      },
    ],
    utcTiming: [],
    periods,
  });
}

// 6 Live Dynamic Manifests with Dense SegmentTimelines (72 <S> per video & audio adaptation)
for (let i = 0; i < 6; i++) {
  const ladder = VIDEO_LADDERS[(i + 1) % VIDEO_LADDERS.length];
  const baseEpoch = 1780500000 + i * 7200;
  const vTimeline = makeTimeline(72, 108000000 + i * 900000, 180000, 4);
  const aTimeline = makeTimeline(72, 57600000 + i * 480000, 96000, 3);
  const sTimeline = makeTimeline(36, 1200000 + i * 10000, 4000, 2);

  manifests.push({
    id: LIVE_NAMES[i],
    type: "dynamic",
    profiles: "urn:mpeg:dash:profile:isoff-live:2011,urn:dvb:dash:profile:dvb-dash:2014",
    mediaPresentationDuration: null,
    minBufferTime: { secs: 1, nanos: 500000000 },
    minimumUpdatePeriod: { secs: 2, nanos: 0 },
    timeShiftBufferDepth: { secs: 300, nanos: 0 },
    suggestedPresentationDelay: { secs: 4, nanos: 0 },
    maxSegmentDuration: { secs: 3, nanos: 0 },
    availabilityStartTime: { unixSecs: baseEpoch, nanos: 0 },
    publishTime: { unixSecs: baseEpoch + 1440, nanos: 250000000 },
    baseUrls: [{ url: `https://edge-${i}.example/live/${LIVE_NAMES[i]}/`, serviceLocation: `edge-${i}` }],
    locations: [`https://edge-${i}.example/live/${LIVE_NAMES[i]}/manifest.mpd`],
    programInformation: [
      {
        lang: "en",
        title: `Live Stream ${LIVE_NAMES[i]}`,
        source: "Live Encoder Cluster",
        copyright: null,
      },
    ],
    utcTiming: [
      { schemeIdUri: "urn:mpeg:dash:utc:http-xsdate:2014", value: "https://time.example/xsdate" },
    ],
    periods: [
      {
        id: `live_p_${i}`,
        start: { secs: 0, nanos: 0 },
        duration: null,
        bitstreamSwitching: true,
        baseUrls: [],
        segmentTemplate: null,
        segmentBase: null,
        segmentList: null,
        eventStreams: [
          {
            schemeIdUri: "urn:scte:scte35:2013:xml",
            value: "splice",
            timescale: 90000,
            events: [
              { id: `ev-${i}-1`, presentationTime: 108000000, duration: 2700000, messageData: "ad-pod-a", content: "SCTE35-CUE-OUT" },
              { id: `ev-${i}-2`, presentationTime: 110700000, duration: 90000, messageData: "ad-pod-b", content: "SCTE35-CUE-IN" },
              { id: `ev-${i}-3`, presentationTime: 114300000, duration: 1800000, messageData: "promo", content: "PROMO-MARKER" },
            ],
          },
        ],
        adaptationSets: [
          {
            id: "10",
            mimeType: "video/mp4",
            contentType: "video",
            lang: null,
            codecs: null,
            par: "16:9",
            frameRate: ladder[0].fps,
            minBandwidth: ladder[0].bw,
            maxBandwidth: ladder[ladder.length - 1].bw,
            minWidth: ladder[0].w,
            maxWidth: ladder[ladder.length - 1].w,
            minHeight: ladder[0].h,
            maxHeight: ladder[ladder.length - 1].h,
            segmentAlignment: true,
            subsegmentAlignment: true,
            startWithSAP: 1,
            contentProtection: makeDrmSet(500 + i),
            roles: [{ schemeIdUri: "urn:mpeg:dash:role:2011", value: "main" }],
            accessibilities: [],
            audioChannelConfiguration: [],
            segmentTemplate: {
              timescale: 90000,
              duration: null,
              startNumber: 10000 + i * 100,
              presentationTimeOffset: 90000,
              initialization: "$RepresentationID$/init.mp4",
              media: "$RepresentationID$/$Time$.m4s",
              timeline: vTimeline,
            },
            segmentBase: null,
            segmentList: null,
            representations: ladder.map((r) => ({
              id: r.id,
              bandwidth: r.bw,
              width: r.w,
              height: r.h,
              frameRate: r.fps,
              sar: "1:1",
              codecs: r.codec,
              mimeType: "video/mp4",
              audioSamplingRate: null,
              startWithSAP: 1,
              baseUrls: [],
              audioChannelConfiguration: [],
              contentProtection: [],
              segmentBase: null,
              segmentList: null,
              segmentTemplate: null,
            })),
          },
          {
            id: "20",
            mimeType: "audio/mp4",
            contentType: "audio",
            lang: "en",
            codecs: "mp4a.40.2",
            par: null,
            frameRate: null,
            minBandwidth: 96000,
            maxBandwidth: 256000,
            minWidth: null,
            maxWidth: null,
            minHeight: null,
            maxHeight: null,
            segmentAlignment: true,
            subsegmentAlignment: true,
            startWithSAP: 1,
            contentProtection: makeDrmSet(600 + i),
            roles: [{ schemeIdUri: "urn:mpeg:dash:role:2011", value: "main" }],
            accessibilities: [],
            audioChannelConfiguration: [{ schemeIdUri: "urn:mpeg:dash:23003:3:audio_channel_configuration:2011", value: "2" }],
            segmentTemplate: {
              timescale: 48000,
              duration: null,
              startNumber: 10000 + i * 100,
              presentationTimeOffset: 48000,
              initialization: "$RepresentationID$/init.mp4",
              media: "$RepresentationID$/$Time$.m4s",
              timeline: aTimeline,
            },
            segmentBase: null,
            segmentList: null,
            representations: [
              {
                id: "live_a96",
                bandwidth: 96000,
                width: null,
                height: null,
                frameRate: null,
                sar: null,
                codecs: "mp4a.40.2",
                mimeType: "audio/mp4",
                audioSamplingRate: "48000",
                startWithSAP: 1,
                baseUrls: [],
                audioChannelConfiguration: [],
                contentProtection: [],
                segmentBase: null,
                segmentList: null,
                segmentTemplate: null,
              },
              {
                id: "live_a256",
                bandwidth: 256000,
                width: null,
                height: null,
                frameRate: null,
                sar: null,
                codecs: "ec-3",
                mimeType: "audio/mp4",
                audioSamplingRate: "48000",
                startWithSAP: 1,
                baseUrls: [],
                audioChannelConfiguration: [{ schemeIdUri: "urn:dolby:dash:audio_channel_configuration:2011", value: "F801" }],
                contentProtection: [],
                segmentBase: null,
                segmentList: null,
                segmentTemplate: null,
              },
            ],
          },
          {
            id: "30",
            mimeType: "application/mp4",
            contentType: "text",
            lang: "es",
            codecs: "stpp.ttml.im1t",
            par: null,
            frameRate: null,
            minBandwidth: 8000,
            maxBandwidth: 8000,
            minWidth: null,
            maxWidth: null,
            minHeight: null,
            maxHeight: null,
            segmentAlignment: true,
            subsegmentAlignment: null,
            startWithSAP: 1,
            contentProtection: [],
            roles: [{ schemeIdUri: "urn:mpeg:dash:role:2011", value: "subtitle" }],
            accessibilities: [{ schemeIdUri: "urn:tva:metadata:cs:AudioPurposeCS:2007", value: "2" }],
            audioChannelConfiguration: [],
            segmentTemplate: {
              timescale: 1000,
              duration: null,
              startNumber: 500 + i,
              presentationTimeOffset: 0,
              initialization: "$RepresentationID$/init.mp4",
              media: "$RepresentationID$/$Time$.m4s",
              timeline: sTimeline,
            },
            segmentBase: null,
            segmentList: null,
            representations: [
              {
                id: "sub_es_ttml",
                bandwidth: 8000,
                width: null,
                height: null,
                frameRate: null,
                sar: null,
                codecs: "stpp.ttml.im1t",
                mimeType: "application/mp4",
                audioSamplingRate: null,
                startWithSAP: 1,
                baseUrls: [],
                audioChannelConfiguration: [],
                contentProtection: [],
                segmentBase: null,
                segmentList: null,
                segmentTemplate: null,
              },
            ],
          },
        ],
      },
    ],
  });
}

// Serialize all 12 manifests and pack length-prefixed stream + compute oracle checksum
const chunks = [];
const hdr = Buffer.alloc(4);
hdr.writeUInt32BE(manifests.length, 0);
chunks.push(hdr);

let oracleH = mix(FNV_OFFSET, manifests.length);
let totalXmlBytes = 0;
let totalTimelineS = 0;

for (const mpd of manifests) {
  const xml = serializeMpd(mpd);
  const buf = Buffer.from(xml, "utf8");
  totalXmlBytes += buf.length;
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(buf.length, 0);
  chunks.push(lenBuf, buf);

  oracleH = mix(oracleH, buf.length);
  oracleH = foldMpd(oracleH, mpd);

  for (const p of mpd.periods) {
    for (const a of p.adaptationSets) {
      if (a.segmentTemplate?.timeline) totalTimelineS += a.segmentTemplate.timeline.length;
    }
  }
}

oracleH = mix(oracleH, manifests.length);
if (oracleH === REJECTED) oracleH = (oracleH ^ 1n) & MASK64;

const fixture = Buffer.concat(chunks);
writeFileSync(OUT_PATH, fixture);

const sha256 = createHash("sha256").update(fixture).digest("hex");
console.log(`Wrote ${OUT_PATH}`);
console.log(`  docs         = ${manifests.length} (6 VOD multi-period + 6 Live dynamic)`);
console.log(`  timeline <S> = ${totalTimelineS}`);
console.log(`  xml_bytes    = ${totalXmlBytes} (${(totalXmlBytes / 1024).toFixed(2)} KiB)`);
console.log(`  total_bytes  = ${fixture.length} (${(fixture.length / 1024).toFixed(2)} KiB)`);
console.log(`  sha256       = ${sha256}`);
console.log(`  oracle_hex   = 0x${oracleH.toString(16).padStart(16, "0")}`);
console.log(`  oracle_dec   = ${oracleH.toString(10)}`);

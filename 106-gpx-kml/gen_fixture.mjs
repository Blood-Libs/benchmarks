#!/usr/bin/env node
// Deterministic GPX 1.1 multi-document benchmark fixture generator for 106-gpx-kml.
// Binary layout:
//   [0..4]      n_docs: u32 LE (4)
//   Repeated n_docs times:
//     [len: u32 LE]
//     [xml_bytes: len UTF-8 bytes of a realistic GPX 1.1 document]
// Total size: ~215-235 KiB across 4 GPX 1.1 documents with 1,700+ trackpoints,
// named waypoints, routes, metadata (author, email, copyright, links, bounds, UTC time),
// elevations, ISO-8601 UTC timestamps, fix types, satellite counts, and HDOP/VDOP/PDOP.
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

// Independent FNV-1a 64-bit oracle matching blood/kernel.blood and rust/src/kernel.rs bit-for-bit
const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const MASK64 = 0xffffffffffffffffn;

function mix(h, v) {
  return (((h ^ (BigInt(v) & MASK64)) * FNV_PRIME) & MASK64);
}

function foldBytes(h, buf) {
  let acc = h;
  for (let i = 0; i < buf.length; i++) {
    acc = (((acc ^ BigInt(buf[i])) * FNV_PRIME) & MASK64);
  }
  return acc;
}

function foldStr(h, s) {
  const b = Buffer.from(s, 'utf8');
  return foldBytes(mix(h, BigInt(b.length)), b);
}

function foldOptStr(h, opt) {
  if (opt === null || opt === undefined) return mix(h, 0n);
  return foldStr(mix(h, 1n), opt);
}

function q1e6(v) {
  // All fixture floats have <= 5 decimal places, so v * 1e6 is an exact integer (never near .5)
  const r = Math.round(v * 1_000_000.0);
  return BigInt.asUintN(64, BigInt(r));
}

function foldOptQ1e6(h, opt) {
  if (opt === null || opt === undefined) return mix(h, 0n);
  return mix(mix(h, 1n), q1e6(opt));
}

function foldOptTime(h, opt) {
  if (opt === null || opt === undefined) return mix(h, 0n);
  return mix(mix(mix(h, 1n), BigInt.asUintN(64, BigInt(opt.unixSecs))), BigInt(opt.nanos));
}

function foldOptU64(h, opt) {
  if (opt === null || opt === undefined) return mix(h, 0n);
  return mix(mix(h, 1n), BigInt(opt));
}

function foldFix(h, opt) {
  if (opt === null || opt === undefined) return mix(h, 0n);
  switch (opt) {
    case 'none': return mix(h, 1n);
    case '2d': return mix(h, 2n);
    case '3d': return mix(h, 3n);
    case 'dgps': return mix(h, 4n);
    case 'pps': return mix(h, 5n);
    default: return foldStr(mix(h, 6n), opt);
  }
}

function foldWaypoint(h, wp) {
  h = mix(h, q1e6(wp.lat));
  h = mix(h, q1e6(wp.lon));
  h = foldOptQ1e6(h, wp.ele);
  h = foldOptTime(h, wp.time);
  h = foldOptStr(h, wp.name);
  h = foldOptStr(h, wp.desc);
  h = foldOptStr(h, wp.sym);
  h = foldFix(h, wp.fix);
  h = foldOptU64(h, wp.sat);
  h = foldOptQ1e6(h, wp.hdop);
  h = foldOptQ1e6(h, wp.vdop);
  h = foldOptQ1e6(h, wp.pdop);
  return h;
}

function xmlEscape(s) {
  return s
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

function fmtUtcIso(unixSecs) {
  const d = new Date(unixSecs * 1000);
  const pad2 = (n) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}T${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}:${pad2(d.getUTCSeconds())}Z`;
}

function roundDec(v, decimals) {
  const p = 10 ** decimals;
  return Math.round(v * p) / p;
}

function fmtDec(v, decimals) {
  return v.toFixed(decimals);
}

const FIX_CYCLE = ['3d', 'dgps', '3d', '2d', '3d', 'pps'];
const SYM_CYCLE = ['Flag, Blue', 'Summit', 'Water Source', 'Campground', 'Scenic Area', 'Trail Head'];

function buildGpxSpec(cfg, rng) {
  const baseUnix = cfg.startUnix;
  let minLat = 90.0;
  let maxLat = -90.0;
  let minLon = 180.0;
  let maxLon = -180.0;

  const trackBounds = (lat, lon) => {
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
    if (lon < minLon) minLon = lon;
    if (lon > maxLon) maxLon = lon;
  };

  // Waypoints
  const waypoints = [];
  for (let i = 0; i < cfg.wptCount; i++) {
    const lat = roundDec(cfg.lat0 + (rng() - 0.5) * 0.12, 5);
    const lon = roundDec(cfg.lon0 + (rng() - 0.5) * 0.12, 5);
    const ele = roundDec(cfg.ele0 + rng() * 350.0, 2);
    const ts = baseUnix + i * 180;
    const fix = FIX_CYCLE[i % FIX_CYCLE.length];
    const sat = 6 + (i % 7);
    const hdop = roundDec(0.85 + (i % 9) * 0.17, 2);
    const vdop = roundDec(1.15 + (i % 7) * 0.21, 2);
    const pdop = roundDec(1.45 + (i % 8) * 0.24, 2);
    trackBounds(lat, lon);
    waypoints.push({
      lat,
      lon,
      ele,
      time: { unixSecs: ts, nanos: 0 },
      name: `${cfg.prefix} WPT ${i + 1}`,
      desc: `Checkpoint ${i + 1} along ${cfg.title}`,
      sym: SYM_CYCLE[i % SYM_CYCLE.length],
      fix,
      sat,
      hdop,
      vdop,
      pdop,
    });
  }

  // Tracks & segments
  const tracks = [];
  let curUnix = baseUnix;
  for (let t = 0; t < cfg.tracks.length; t++) {
    const tCfg = cfg.tracks[t];
    const segments = [];
    let lat = cfg.lat0 + t * 0.015;
    let lon = cfg.lon0 + t * 0.015;
    let ele = cfg.ele0;

    for (let s = 0; s < tCfg.segLens.length; s++) {
      const segLen = tCfg.segLens[s];
      const points = [];
      for (let k = 0; k < segLen; k++) {
        lat = roundDec(lat + (rng() - 0.38) * 0.00045, 5);
        lon = roundDec(lon + (rng() - 0.35) * 0.00055, 5);
        ele = roundDec(Math.max(5.0, ele + (rng() - 0.45) * 3.8), 2);
        trackBounds(lat, lon);
        curUnix += 5;
        const hasDop = (k % 3) === 0;
        const hasName = (k % 40) === 0;
        const hasFix = (k % 10) === 0;
        points.push({
          lat,
          lon,
          ele,
          time: { unixSecs: curUnix, nanos: 0 },
          name: hasName ? `KM-${Math.floor(k / 40) + 1}` : null,
          desc: null,
          sym: null,
          fix: hasFix ? FIX_CYCLE[(k / 10) % FIX_CYCLE.length] : null,
          sat: hasDop ? 7 + (k % 6) : null,
          hdop: hasDop ? roundDec(0.9 + (k % 11) * 0.13, 2) : null,
          vdop: null,
          pdop: null,
        });
      }
      curUnix += 60;
      segments.push({ points });
    }
    tracks.push({
      name: tCfg.name,
      type: tCfg.type,
      number: t + 1,
      segments,
    });
  }

  // Routes
  const routes = [];
  for (let r = 0; r < cfg.rteCount; r++) {
    const points = [];
    for (let p = 0; p < cfg.rtePts; p++) {
      const lat = roundDec(cfg.lat0 + p * 0.004 + r * 0.002, 5);
      const lon = roundDec(cfg.lon0 + p * 0.005, 5);
      const ele = roundDec(cfg.ele0 + p * 12.25, 2);
      trackBounds(lat, lon);
      points.push({
        lat,
        lon,
        ele,
        time: null,
        name: `Turn ${p + 1}`,
        desc: `Route leg ${p + 1}`,
        sym: null,
        fix: null,
        sat: null,
        hdop: null,
        vdop: null,
        pdop: null,
      });
    }
    routes.push({
      name: `${cfg.prefix} Route ${r + 1}`,
      type: cfg.routeType,
      number: r + 1,
      points,
    });
  }

  const doc = {
    version: 11,
    creator: cfg.creator,
    metadata: {
      name: cfg.title,
      desc: cfg.desc,
      author: {
        name: cfg.authorName,
        email: `${cfg.emailId}@${cfg.emailDomain}`,
        emailId: cfg.emailId,
        emailDomain: cfg.emailDomain,
        linkHref: cfg.authorUrl,
      },
      copyright: {
        author: cfg.copyrightAuthor,
        year: 2025,
        license: 'https://creativecommons.org/licenses/by/4.0/',
      },
      links: [
        { href: cfg.linkHref, text: cfg.linkText, type: 'text/html' },
      ],
      time: { unixSecs: baseUnix, nanos: 0 },
      keywords: cfg.keywords,
      bounds: { minLat, minLon, maxLat, maxLon },
    },
    waypoints,
    tracks,
    routes,
  };

  // Serialize GPX 1.1 XML
  const lines = [];
  lines.push('<?xml version="1.0" encoding="UTF-8"?>');
  lines.push(`<gpx version="1.1" creator="${xmlEscape(doc.creator)}" xmlns="http://www.topografix.com/GPX/1/1">`);
  lines.push('  <metadata>');
  lines.push(`    <name>${xmlEscape(doc.metadata.name)}</name>`);
  lines.push(`    <desc>${xmlEscape(doc.metadata.desc)}</desc>`);
  lines.push('    <author>');
  lines.push(`      <name>${xmlEscape(doc.metadata.author.name)}</name>`);
  lines.push(`      <email id="${xmlEscape(doc.metadata.author.emailId)}" domain="${xmlEscape(doc.metadata.author.emailDomain)}"/>`);
  lines.push(`      <link href="${xmlEscape(doc.metadata.author.linkHref)}"/>`);
  lines.push('    </author>');
  lines.push(`    <copyright author="${xmlEscape(doc.metadata.copyright.author)}">`);
  lines.push(`      <year>${doc.metadata.copyright.year}</year>`);
  lines.push(`      <license>${xmlEscape(doc.metadata.copyright.license)}</license>`);
  lines.push('    </copyright>');
  for (const lk of doc.metadata.links) {
    lines.push(`    <link href="${xmlEscape(lk.href)}"><text>${xmlEscape(lk.text)}</text><type>${xmlEscape(lk.type)}</type></link>`);
  }
  lines.push(`    <time>${fmtUtcIso(doc.metadata.time.unixSecs)}</time>`);
  lines.push(`    <keywords>${xmlEscape(doc.metadata.keywords)}</keywords>`);
  lines.push(
    `    <bounds minlat="${fmtDec(minLat, 5)}" minlon="${fmtDec(minLon, 5)}" maxlat="${fmtDec(maxLat, 5)}" maxlon="${fmtDec(maxLon, 5)}"/>`
  );
  lines.push('  </metadata>');

  const emitPoint = (tag, indent, wp) => {
    let s = `${indent}<${tag} lat="${fmtDec(wp.lat, 5)}" lon="${fmtDec(wp.lon, 5)}">`;
    if (wp.ele !== null) s += `<ele>${fmtDec(wp.ele, 2)}</ele>`;
    if (wp.time !== null) s += `<time>${fmtUtcIso(wp.time.unixSecs)}</time>`;
    if (wp.name !== null) s += `<name>${xmlEscape(wp.name)}</name>`;
    if (wp.desc !== null) s += `<desc>${xmlEscape(wp.desc)}</desc>`;
    if (wp.sym !== null) s += `<sym>${xmlEscape(wp.sym)}</sym>`;
    if (wp.fix !== null) s += `<fix>${xmlEscape(wp.fix)}</fix>`;
    if (wp.sat !== null) s += `<sat>${wp.sat}</sat>`;
    if (wp.hdop !== null) s += `<hdop>${fmtDec(wp.hdop, 2)}</hdop>`;
    if (wp.vdop !== null) s += `<vdop>${fmtDec(wp.vdop, 2)}</vdop>`;
    if (wp.pdop !== null) s += `<pdop>${fmtDec(wp.pdop, 2)}</pdop>`;
    s += `</${tag}>`;
    lines.push(s);
  };

  for (const wp of doc.waypoints) {
    emitPoint('wpt', '  ', wp);
  }
  for (const rte of doc.routes) {
    lines.push('  <rte>');
    lines.push(`    <name>${xmlEscape(rte.name)}</name>`);
    lines.push(`    <number>${rte.number}</number>`);
    lines.push(`    <type>${xmlEscape(rte.type)}</type>`);
    for (const pt of rte.points) {
      emitPoint('rtept', '    ', pt);
    }
    lines.push('  </rte>');
  }
  for (const trk of doc.tracks) {
    lines.push('  <trk>');
    lines.push(`    <name>${xmlEscape(trk.name)}</name>`);
    lines.push(`    <number>${trk.number}</number>`);
    lines.push(`    <type>${xmlEscape(trk.type)}</type>`);
    for (const seg of trk.segments) {
      lines.push('    <trkseg>');
      for (const pt of seg.points) {
        emitPoint('trkpt', '      ', pt);
      }
      lines.push('    </trkseg>');
    }
    lines.push('  </trk>');
  }
  lines.push('</gpx>\n');
  return { doc, xml: Buffer.from(lines.join('\n'), 'utf8') };
}

function foldDoc(h, doc) {
  h = mix(h, BigInt(doc.version));
  h = foldOptStr(h, doc.creator);

  // Metadata
  const m = doc.metadata;
  h = mix(h, 1n);
  h = foldOptStr(h, m.name);
  h = foldOptStr(h, m.desc);
  // Author
  h = mix(h, 1n);
  h = foldOptStr(h, m.author.name);
  h = foldOptStr(h, m.author.email);
  h = foldStr(mix(h, 1n), m.author.linkHref);
  // Copyright
  h = mix(h, 1n);
  h = foldOptStr(h, m.copyright.author);
  h = mix(mix(h, 1n), BigInt.asUintN(64, BigInt(m.copyright.year)));
  h = foldOptStr(h, m.copyright.license);
  // Links
  h = mix(h, BigInt(m.links.length));
  for (const lk of m.links) {
    h = foldStr(h, lk.href);
    h = foldOptStr(h, lk.text);
    h = foldOptStr(h, lk.type);
  }
  h = foldOptTime(h, m.time);
  h = foldOptStr(h, m.keywords);
  // Bounds
  h = mix(h, 1n);
  h = mix(h, q1e6(m.bounds.minLat));
  h = mix(h, q1e6(m.bounds.minLon));
  h = mix(h, q1e6(m.bounds.maxLat));
  h = mix(h, q1e6(m.bounds.maxLon));

  // Waypoints
  h = mix(h, BigInt(doc.waypoints.length));
  for (const wp of doc.waypoints) {
    h = foldWaypoint(h, wp);
  }

  // Tracks
  h = mix(h, BigInt(doc.tracks.length));
  for (const trk of doc.tracks) {
    h = foldOptStr(h, trk.name);
    h = foldOptStr(h, trk.type);
    h = foldOptU64(h, trk.number);
    h = mix(h, BigInt(trk.segments.length));
    for (const seg of trk.segments) {
      h = mix(h, BigInt(seg.points.length));
      for (const pt of seg.points) {
        h = foldWaypoint(h, pt);
      }
    }
  }

  // Routes
  h = mix(h, BigInt(doc.routes.length));
  for (const rte of doc.routes) {
    h = foldOptStr(h, rte.name);
    h = foldOptStr(h, rte.type);
    h = foldOptU64(h, rte.number);
    h = mix(h, BigInt(rte.points.length));
    for (const pt of rte.points) {
      h = foldWaypoint(h, pt);
    }
  }

  return h;
}

const rng = mulberry32(0x106_978_5a);

const DOC_CONFIGS = [
  {
    prefix: 'ALP',
    title: 'Alpine Traverse & Glacier Pass',
    desc: 'High-altitude ridge traverse across Bavarian & Tyrolean Alps',
    creator: 'Blood-GPS Logger 2.1',
    authorName: 'Lukas Bergmann',
    emailId: 'lukas.bergmann',
    emailDomain: 'alptracks.example',
    authorUrl: 'https://alptracks.example/lukas',
    copyrightAuthor: 'Alpine Survey Team',
    linkHref: 'https://alptracks.example/routes/glacier-pass',
    linkText: 'Glacier Pass Guide',
    keywords: 'alpine, hiking, glacier, elevation',
    lat0: 47.48448,
    lon0: 10.97568,
    ele0: 1420.5,
    startUnix: 1749880800, // 2025-06-14T06:00:00Z
    wptCount: 12,
    tracks: [
      { name: 'Ascent & Summit Ridge', type: 'hiking', segLens: [160, 150, 140] },
    ],
    rteCount: 1,
    rtePts: 14,
    routeType: 'hiking',
  },
  {
    prefix: 'CYC',
    title: 'Serra do Mar Gran Fondo',
    desc: 'Coastal climb and valley descent in Sao Paulo & Santos',
    creator: 'Garmin Edge 1040',
    authorName: 'Mariana Costa',
    emailId: 'mariana.costa',
    emailDomain: 'velobrasil.example',
    authorUrl: 'https://velobrasil.example/mariana',
    copyrightAuthor: 'VeloBrasil Club',
    linkHref: 'https://velobrasil.example/events/serra-do-mar',
    linkText: 'Gran Fondo Stage Map',
    keywords: 'cycling, climb, coastal, endurance',
    lat0: -23.75124,
    lon0: -46.42186,
    ele0: 760.25,
    startUnix: 1752300000, // 2025-07-12T06:00:00Z
    wptCount: 10,
    tracks: [
      { name: 'Stage 1: Plateau', type: 'cycling', segLens: [150, 120] },
      { name: 'Stage 2: Coastal Descent', type: 'cycling', segLens: [180] },
    ],
    rteCount: 1,
    rtePts: 12,
    routeType: 'cycling',
  },
  {
    prefix: 'RUN',
    title: 'Pacific Northwest Trail Marathon',
    desc: 'Forest loop through temperate rainforest & ridge overlooks',
    creator: 'Coros Apex Pro 2',
    authorName: 'Elena Vance',
    emailId: 'elena.vance',
    emailDomain: 'pnwtrails.example',
    authorUrl: 'https://pnwtrails.example/elena',
    copyrightAuthor: 'PNW Trail Runners',
    linkHref: 'https://pnwtrails.example/marathon',
    linkText: 'Course Overview',
    keywords: 'running, trail, marathon, pacific',
    lat0: 47.64454,
    lon0: -122.32689,
    ele0: 45.8,
    startUnix: 1755327600, // 2025-08-16T07:00:00Z
    wptCount: 8,
    tracks: [
      { name: 'Full Marathon Loop', type: 'running', segLens: [210, 210] },
    ],
    rteCount: 1,
    rtePts: 10,
    routeType: 'running',
  },
  {
    prefix: 'PAT',
    title: 'Patagonia Fitz Roy Circuit',
    desc: 'Multi-day trekking circuit across glacial valleys & moraines',
    creator: 'Garmin GPSMAP 67i',
    authorName: 'Mateo Rojas',
    emailId: 'mateo.rojas',
    emailDomain: 'andesmap.example',
    authorUrl: 'https://andesmap.example/mateo',
    copyrightAuthor: 'Andes Expedition Archive',
    linkHref: 'https://andesmap.example/fitz-roy',
    linkText: 'Circuit Topo',
    keywords: 'trekking, patagonia, andes, backcountry',
    lat0: -49.27125,
    lon0: -72.99142,
    ele0: 610.0,
    startUnix: 1762851600, // 2025-11-11T09:00:00Z
    wptCount: 8,
    tracks: [
      { name: 'Laguna de los Tres', type: 'trekking', segLens: [190, 190] },
    ],
    rteCount: 1,
    rtePts: 10,
    routeType: 'trekking',
  },
];

const built = DOC_CONFIGS.map((cfg) => buildGpxSpec(cfg, rng));

// Assemble length-prefixed binary buffer: [n_docs: u32 LE] + ([len: u32 LE][xml_bytes])*
const totalBytes = 4 + built.reduce((acc, d) => acc + 4 + d.xml.length, 0);
const out = Buffer.alloc(totalBytes);
out.writeUInt32LE(built.length, 0);
let off = 4;
for (const item of built) {
  out.writeUInt32LE(item.xml.length, off);
  off += 4;
  item.xml.copy(out, off);
  off += item.xml.length;
}

writeFileSync(OUT_PATH, out);

// Compute independent oracle FNV-1a checksum
let h = mix(FNV_OFFSET, BigInt(built.length));
let totalTrkpts = 0;
let totalWpts = 0;
let totalRtepts = 0;
for (const item of built) {
  h = foldDoc(h, item.doc);
  totalWpts += item.doc.waypoints.length;
  for (const t of item.doc.tracks) {
    for (const s of t.segments) totalTrkpts += s.points.length;
  }
  for (const r of item.doc.routes) totalRtepts += r.points.length;
}
h = mix(h, BigInt(built.length));

const sha256 = createHash('sha256').update(out).digest('hex');
console.log(`Generated ${OUT_PATH}`);
console.log(`  bytes:    ${out.length} (${(out.length / 1024).toFixed(2)} KiB)`);
console.log(`  docs:     ${built.length} (wpts=${totalWpts}, trkpts=${totalTrkpts}, rtepts=${totalRtepts}, total_pts=${totalWpts + totalTrkpts + totalRtepts})`);
console.log(`  sha256:   ${sha256}`);
console.log(`  oracle:   0x${h.toString(16).padStart(16, '0')} (${h.toString(10)})`);

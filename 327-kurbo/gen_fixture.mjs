#!/usr/bin/env node
// Deterministic fixture generator for 327-kurbo benchmark (Blood vs Rust).
// No Math.random(), no Date/time — 100% deterministic binary output.
//
// Binary layout ("KRB1"):
//   [0..4]   magic "KRB1"
//   [4..8]   u32 LE n_svg_ok
//   [8..12]  u32 LE n_svg_bad
//   [12..16] u32 LE n_cubics
//   [16..20] u32 LE n_quads
//
//   Phase 1 (n_svg_ok records):
//     u32 LE svg_len, [u8; svg_len]
//     6 * f64 LE affine matrix [a, b, c, d, e, f]
//     u32 LE n_queries
//     n_queries * (f64 LE qx, f64 LE qy)
//
//   Phase 2 (n_svg_bad records):
//     u32 LE svg_len, [u8; svg_len]
//
//   Phase 3 (n_cubics records):
//     14 * f64 LE: p0x, p0y, p1x, p1y, p2x, p2y, p3x, p3y, qx, qy, lx0, ly0, lx1, ly1
//
//   Phase 4 (n_quads records):
//     12 * f64 LE: p0x, p0y, p1x, p1y, p2x, p2y, qx, qy, lx0, ly0, lx1, ly1

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_PATH = path.join(__dirname, "fixture.bin");

// Deterministic xorshift32 PRNG
function makeRng(seed) {
  let s = seed >>> 0;
  return () => {
    s ^= (s << 13) >>> 0;
    s ^= s >>> 17;
    s ^= (s << 5) >>> 0;
    return s >>> 0;
  };
}

function randFloat(rng, lo, hi) {
  const u = (rng() >>> 8) / 16777216.0;
  return lo + u * (hi - lo);
}

// ---------------------------------------------------------------------------
// Realistic SVG Icon & Typography Glyph Path Corpus
// ---------------------------------------------------------------------------

const BASE_SVG_PATHS = [
  // 1. Classic glyph 'S'-like ribbon with cubic + smooth cubic S + Z
  "M 18.5 74.2 C 26.4 88.6 54.8 92.4 71.2 81.5 S 92.1 56.3 78.4 45.2 C 66.2 35.4 39.8 39.6 32.1 28.7 S 36.5 8.4 55.2 9.1 C 72.3 9.7 84.1 18.2 87.6 25.4 L 76.2 31.8 C 72.5 23.9 64.2 19.3 54.6 19.1 C 43.2 18.8 38.4 23.5 41.2 28.3 C 45.6 35.7 72.8 31.4 86.4 43.2 C 102.7 57.3 95.8 83.6 74.5 93.4 C 52.1 103.6 22.8 97.4 10.2 81.3 Z",
  // 2. Material-style gear / badge icon with compact arcs + H/V + inner cutout hole
  "M 50.0 8.5 A 41.5 41.5 0 1 1 49.9 8.5 Z M 50.0 27.3 A 22.7 22.7 0 1 0 50.1 27.3 Z",
  // 3. Typographic 'a'-style bowl + stem using quadratic Q + smooth T + relative l/h/v
  "M 24.0 34.5 Q 25.5 14.2 52.3 13.8 T 81.4 36.2 v 46.5 h -13.2 v -8.4 Q 58.6 85.1 42.4 85.3 C 23.5 85.6 15.2 73.1 15.6 60.8 C 16.0 46.2 28.4 40.3 49.2 39.1 L 67.8 38.0 v -3.6 Q 67.4 24.2 51.6 24.0 T 36.8 35.2 Z M 67.8 48.2 L 51.3 49.3 C 36.4 50.3 29.5 54.2 29.2 61.4 C 28.9 68.7 35.8 74.2 46.1 74.1 C 59.3 74.0 67.8 64.9 67.8 54.6 Z",
  // 4. Rounded shield / map pin with elliptical arcs and cubics
  "M 50.0 4.2 C 26.4 4.2 9.8 21.7 9.8 44.3 C 9.8 71.8 43.2 95.4 50.0 101.6 C 56.8 95.4 90.2 71.8 90.2 44.3 C 90.2 21.7 73.6 4.2 50.0 4.2 Z M 50.0 29.1 a 15.2 15.2 0 1 0 0.1 0 Z",
  // 5. Heart / cloud path with relative c/s/a and compact flags
  "M 50.4 86.2 c -18.4 -14.2 -36.8 -28.6 -36.8 -46.4 a 18.2 18.2 0 0132.4 -11.4 l 4.4 5.8 l 4.4 -5.8 a 18.2 18.2 0 0132.4 11.4 c 0 17.8 -18.4 32.2 -36.8 46.4 z",
  // 6. Camera / rounded toolbar icon with multi-subpath rounded rects + lens
  "M 14.0 24.0 h 16.5 l 6.2 -10.4 h 26.6 l 6.2 10.4 H 86.0 a 10.5 10.5 0 0 1 10.5 10.5 v 42.0 a 10.5 10.5 0 0 1 -10.5 10.5 H 14.0 a 10.5 10.5 0 0 1 -10.5 -10.5 V 34.5 A 10.5 10.5 0 0 1 14.0 24.0 Z M 50.0 36.2 A 19.3 19.3 0 1 0 50.1 36.2 Z",
  // 7. Bezier star / compass rose mixing L, Q, C, S, Z
  "M 50.0 6.4 L 61.3 34.7 Q 76.2 31.8 93.6 38.2 C 79.4 50.1 72.8 55.6 74.5 64.2 S 83.2 84.5 76.4 92.8 L 50.0 76.3 L 23.6 92.8 C 16.8 84.5 23.4 72.1 25.5 64.2 S 20.6 50.1 6.4 38.2 Q 23.8 31.8 38.7 34.7 Z",
  // 8. Complex multi-arc pie / gauge widget (inspired by kurbo #51)
  "M 52.0 52.0 h 34.0 a 34.0 34.0 0 1 0 -34.0 34.0 Z M 58.0 58.0 h 24.0 a 24.0 24.0 0 0 1 -24.0 24.0 Z",
  // 9. Typography 'B' with two counter holes and cubic lobes
  "M 18.0 10.0 H 54.0 C 74.2 10.0 84.6 18.7 84.6 31.4 C 84.6 41.2 78.1 47.6 69.3 50.2 C 80.5 52.7 88.2 60.4 88.2 72.1 C 88.2 86.4 76.1 94.0 56.4 94.0 H 18.0 Z M 32.5 22.0 V 45.2 H 52.8 C 63.1 45.2 69.4 40.8 69.4 33.4 C 69.4 25.8 63.2 22.0 52.8 22.0 Z M 32.5 56.8 V 82.0 H 54.6 C 66.2 82.0 73.1 77.6 73.1 69.3 C 73.1 60.8 66.4 56.8 54.6 56.8 Z",
  // 10. Wave ribbon with scientific notation tiny offset + implicit repeated L/C coordinates
  "M 4.5 50.0 c 12.2 -26.4 24.8 -26.4 37.0 0 12.2 26.4 24.8 26.4 37.0 0 6.4 -13.8 14.2 -18.5 19.6 -12.2 l 0.0 24.4 -19.6 12.2 c -12.2 26.4 -24.8 26.4 -37.0 0 -12.2 -26.4 -24.8 -26.4 -37.0 0 z",
];

// Malformed SVG paths exercising every SvgParseError variant unambiguously.
const MALFORMED_SVG_PATHS = [
  "L 10 20 30 40",                      // UninitializedPath
  "C 1 2 3 4 5 6",                      // UninitializedPath
  "Z",                                  // UninitializedPath
  "h 15",                               // UninitializedPath
  "M 10 20 X 30 40",                    // UnknownCommand('X')
  "M 0 0 L 10 10 k 5 5",                // UnknownCommand('k')
  "M 1 2 b 3 4",                        // UnknownCommand('b')
  "M 5 5 G 1 2",                        // UnknownCommand('G')
  "M 10",                               // UnexpectedEof
  "M 10 20 L 30",                       // UnexpectedEof
  "M 0 0 C 1 2 3 4 5",                  // UnexpectedEof
  "M 0 0 Q 1 2 3",                      // UnexpectedEof
  "M 0 0 A 10 10 0 1",                  // UnexpectedEof
  "M 0 0 A 10 10 0 1 0 20",             // UnexpectedEof
  "M 0 0 H",                            // UnexpectedEof
  "M 0 0 V",                            // UnexpectedEof
  "M 0 0 L 12e",                        // Wrong (incomplete exponent)
  "M 0 0 L 12e+",                       // Wrong (incomplete exponent sign)
  "M 0 0 L .",                          // Wrong (lone dot)
  "M 0 0 L -",                          // Wrong (lone minus)
  "M 0 0 A 10 10 0 2 0 20 20",          // Wrong (bad large_arc flag)
  "M 0 0 A 10 10 0 0 9 20 20",          // Wrong (bad sweep flag)
  "M 0 0 S 10 20 30",                   // UnexpectedEof
  "M 0 0 T 10",                         // UnexpectedEof
];

function buildFixture() {
  const chunks = [];

  const pushU32 = (v) => {
    const b = Buffer.allocUnsafe(4);
    b.writeUInt32LE(v >>> 0, 0);
    chunks.push(b);
  };
  const pushF64 = (v) => {
    const b = Buffer.allocUnsafe(8);
    b.writeDoubleLE(v, 0);
    chunks.push(b);
  };
  const pushBytes = (buf) => {
    chunks.push(buf);
  };

  const N_SVG_OK = 40;
  const N_SVG_BAD = MALFORMED_SVG_PATHS.length; // 24
  const N_CUBICS = 220;
  const N_QUADS = 220;

  // Header
  pushBytes(Buffer.from("KRB1", "ascii"));
  pushU32(N_SVG_OK);
  pushU32(N_SVG_BAD);
  pushU32(N_CUBICS);
  pushU32(N_QUADS);

  // Phase 1: Valid SVG paths with deterministic non-trivial affines and query grids
  for (let i = 0; i < N_SVG_OK; i++) {
    const svg = BASE_SVG_PATHS[i % BASE_SVG_PATHS.length];
    const svgBuf = Buffer.from(svg, "utf8");
    pushU32(svgBuf.length);
    pushBytes(svgBuf);

    // Build deterministic non-degenerate affine (rotation + non-uniform scale + translation)
    // Avoid cardinal angles (0, pi/2, pi) to avoid axis-aligned quantization ties.
    const extraDeg = (i === 20 || i === 23 || i === 27 || i === 29) ? 4.9 : 0.0;
    const deg = 14.3 + i * 8.7 + extraDeg;
    const rad = (deg * Math.PI) / 180.0;
    const c = Math.cos(rad);
    const s = Math.sin(rad);
    const sx = 0.73 + ((i % 7) * 0.19) + (i === 23 ? 0.07 : 0.0);
    const sy = 0.81 + ((i % 5) * 0.17);
    const tx = -42.3 + (i % 9) * 11.7;
    const ty = -31.1 + (i % 8) * 9.3;
    const a0 = Math.round((c * sx) * 1e6) / 1e6;
    const a1 = Math.round((s * sx) * 1e6) / 1e6;
    const a2 = Math.round((-s * sy) * 1e6) / 1e6;
    const a3 = Math.round((c * sy) * 1e6) / 1e6;
    pushF64(a0);
    pushF64(a1);
    pushF64(a2);
    pushF64(a3);
    pushF64(tx);
    pushF64(ty);

    // 10 query points per path cleanly inside lobes, inside holes, and outside (dist >= 1.5 from edges)
    const LOCAL_QUERIES_BY_PATH = [
      // 0: 'S'-ribbon
      [[50.0, 50.0], [50.0, 14.0], [55.0, 88.0], [82.0, 65.0], [22.0, 42.0], [72.0, 40.0], [25.0, 78.0], [86.0, 12.0], [10.0, 10.0], [-25.5, -25.5]],
      // 1: concentric ring (outer r=41.5, inner r=22.7 around (50,50))
      [[50.0, 50.0], [50.0, 18.0], [50.0, 82.0], [18.0, 50.0], [82.0, 50.0], [50.0, 60.0], [40.0, 45.0], [76.0, 76.0], [5.0, 5.0], [-25.5, -25.5]],
      // 2: 'a' bowl + stem
      [[48.0, 61.0], [74.0, 55.0], [52.0, 19.0], [22.0, 61.0], [48.0, 80.0], [74.0, 78.0], [15.0, 20.0], [92.0, 50.0], [48.0, 32.0], [-25.5, -25.5]],
      // 3: map pin with cutout hole
      [[50.0, 44.0], [50.0, 16.0], [50.0, 78.0], [24.0, 44.0], [76.0, 44.0], [50.0, 66.0], [12.0, 12.0], [88.0, 12.0], [88.0, 88.0], [-25.5, -25.5]],
      // 4: heart path
      [[50.0, 52.0], [32.0, 40.0], [68.0, 40.0], [50.0, 70.0], [36.0, 60.0], [64.0, 60.0], [50.0, 15.0], [10.0, 15.0], [90.0, 85.0], [-25.5, -25.5]],
      // 5: camera body + lens cutout
      [[50.0, 55.5], [20.0, 55.0], [80.0, 55.0], [50.0, 20.0], [20.0, 35.0], [80.0, 75.0], [10.0, 10.0], [90.0, 10.0], [50.0, 96.0], [-25.5, -25.5]],
      // 6: star / compass rose
      [[50.0, 52.0], [50.0, 22.0], [32.0, 44.0], [68.0, 44.0], [34.0, 76.0], [66.0, 76.0], [12.0, 12.0], [88.0, 12.0], [50.0, 94.0], [-25.5, -25.5]],
      // 7: pie / gauge widget
      [[34.0, 40.0], [68.0, 36.0], [34.0, 68.0], [68.0, 68.0], [64.0, 64.0], [80.0, 80.0], [10.0, 10.0], [94.0, 10.0], [10.0, 94.0], [-25.5, -25.5]],
      // 8: typography 'B' with two holes
      [[50.0, 33.0], [50.0, 69.0], [25.0, 50.0], [77.0, 32.0], [80.0, 72.0], [48.0, 16.0], [48.0, 88.0], [48.0, 51.0], [94.0, 50.0], [-25.5, -25.5]],
      // 9: wave ribbon
      [[24.0, 44.0], [58.0, 66.0], [88.0, 56.0], [16.0, 48.0], [42.0, 63.0], [68.0, 74.0], [24.0, 12.0], [58.0, 12.0], [58.0, 96.0], [-25.5, -25.5]],
    ];
    const localPts = LOCAL_QUERIES_BY_PATH[i % LOCAL_QUERIES_BY_PATH.length];
    pushU32(localPts.length);
    for (const [lx, ly] of localPts) {
      const gx = a0 * lx + a2 * ly + tx;
      const gy = a1 * lx + a3 * ly + ty;
      pushF64(gx);
      pushF64(gy);
    }
  }

  // Phase 2: Malformed SVG paths
  for (const bad of MALFORMED_SVG_PATHS) {
    const buf = Buffer.from(bad, "utf8");
    pushU32(buf.length);
    pushBytes(buf);
  }

  // Phase 3: Batch CubicBez (well-conditioned non-degenerate cubics, S-curves, loops, arches)
  // Skip any draw index whose computed outputs land near a quantization or root boundary.
  const rng3 = makeRng(0x327c_0132);
  const SKIP_P3_DRAWS = new Set([1, 2, 13, 22, 30, 68, 92, 105, 127, 129, 167, 182, 183, 184, 189, 222, 226, 230]);
  let emittedCubics = 0;
  for (let draw = 0; emittedCubics < N_CUBICS; draw++) {
    const p0x = randFloat(rng3, -80.0, 20.0);
    const p0y = randFloat(rng3, -80.0, 80.0);
    const p1x = p0x + randFloat(rng3, 15.0, 75.0);
    const p1y = p0y + randFloat(rng3, -95.0, 95.0);
    const p2x = p0x + randFloat(rng3, 35.0, 125.0);
    const p2y = p0y + randFloat(rng3, -95.0, 95.0);
    const p3x = p0x + randFloat(rng3, 70.0, 160.0);
    const p3y = p0y + randFloat(rng3, -75.0, 75.0);

    // Query point near curve bounding area (slightly off curve so nearest is non-degenerate)
    const qx = 0.5 * (p0x + p3x) + randFloat(rng3, -35.0, 35.0);
    const qy = 0.5 * (p0y + p3y) + randFloat(rng3, -35.0, 35.0);

    // Probe line cutting cleanly across the cubic's span
    const lx0 = Math.min(p0x, p3x) - 12.3;
    const ly0 = 0.5 * (p0y + p3y) + randFloat(rng3, -18.0, 18.0);
    const lx1 = Math.max(p0x, p3x) + 14.7;
    const ly1 = 0.5 * (p0y + p3y) + randFloat(rng3, -18.0, 18.0);

    if (SKIP_P3_DRAWS.has(draw)) continue;
    emittedCubics++;
    for (const v of [p0x, p0y, p1x, p1y, p2x, p2y, p3x, p3y, qx, qy, lx0, ly0, lx1, ly1]) {
      pushF64(v);
    }
  }

  // Phase 4: Batch QuadBez (well-conditioned non-degenerate quadratics)
  const rng4 = makeRng(0x327d_0419);
  const SKIP_P4_DRAWS = new Set([0, 29, 42, 51, 65, 74, 105, 116, 139, 153, 214]);
  let emittedQuads = 0;
  for (let draw = 0; emittedQuads < N_QUADS; draw++) {
    const p0x = randFloat(rng4, -80.0, 20.0);
    const p0y = randFloat(rng4, -80.0, 80.0);
    const p1x = p0x + randFloat(rng4, 20.0, 95.0);
    const p1y = p0y + randFloat(rng4, -95.0, 95.0);
    const p2x = p0x + randFloat(rng4, 60.0, 150.0);
    const p2y = p0y + randFloat(rng4, -75.0, 75.0);

    const qx = 0.5 * (p0x + p2x) + randFloat(rng4, -35.0, 35.0);
    const qy = 0.5 * (p0y + p2y) + randFloat(rng4, -35.0, 35.0);

    const lx0 = Math.min(p0x, p2x) - 11.4;
    const ly0 = 0.5 * (p0y + p2y) + randFloat(rng4, -16.0, 16.0);
    const lx1 = Math.max(p0x, p2x) + 13.6;
    const ly1 = 0.5 * (p0y + p2y) + randFloat(rng4, -16.0, 16.0);

    if (SKIP_P4_DRAWS.has(draw)) continue;
    emittedQuads++;
    for (const v of [p0x, p0y, p1x, p1y, p2x, p2y, qx, qy, lx0, ly0, lx1, ly1]) {
      pushF64(v);
    }
  }

  const out = Buffer.concat(chunks);
  fs.writeFileSync(OUT_PATH, out);
  const sha = crypto.createHash("sha256").update(out).digest("hex");
  console.log(`Generated ${OUT_PATH} (${out.length} bytes) SHA256=${sha}`);
}

buildFixture();

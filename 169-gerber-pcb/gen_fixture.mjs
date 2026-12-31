#!/usr/bin/env node
// Deterministic generator for _bench/169-gerber-pcb/fixture.bin (~250 KiB dense Gerber X2 PCB)
// plus independent JS wire-oracle FNV-1a 64-bit checksum matching both Blood `gerber_pcb`
// and Rust `gerber_parser 0.5.0` bit-for-bit.
//
// Zero randomness (deterministic SplitMix32 / LCG), zero wall-clock timestamps.

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_PATH = path.join(__dirname, "fixture.bin");

const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const REJECTED = 0xdeadbeefdeadbeefn;
const MASK64 = 0xffffffffffffffffn;

function mix(h, v) {
  return ((h ^ BigInt.asUintN(64, v)) * FNV_PRIME) & MASK64;
}

function foldBytes(h, strOrBuf) {
  const buf = typeof strOrBuf === "string" ? Buffer.from(strOrBuf, "utf8") : strOrBuf;
  for (let i = 0; i < buf.length; i++) {
    h = ((h ^ BigInt(buf[i])) * FNV_PRIME) & MASK64;
  }
  return h;
}

function f64ToBits(val) {
  const ab = new ArrayBuffer(8);
  const dv = new DataView(ab);
  dv.setFloat64(0, val, true);
  return dv.getBigUint64(0, true);
}

function foldOptCoord(h, val) {
  if (val === null || val === undefined) {
    return mix(h, 0n);
  }
  h = mix(h, 1n);
  return mix(h, BigInt.asUintN(64, BigInt(val)));
}

// Deterministic xorshift32 PRNG (no Math.random)
let prngState = 0x169c0de1;
function nextU32() {
  let x = prngState >>> 0;
  x ^= (x << 13) >>> 0;
  x ^= x >>> 17;
  x ^= (x << 5) >>> 0;
  prngState = x >>> 0;
  return prngState;
}

function nextRange(lo, hi) {
  return lo + (nextU32() % (hi - lo + 1));
}

// Builder that emits canonical Gerber X2 lines AND computes the exact FNV-1a oracle checksum
const lines = [];
let h = FNV_OFFSET;
let cmdCount = 0n;
let apertureCount = 0n;
let opCount = 0n;

function emitComment(text) {
  lines.push(`G04 ${text}*`);
  h = mix(h, 25n);
  h = mix(h, 0n);
  const b = Buffer.from(text, "utf8");
  h = mix(h, BigInt(b.length));
  h = foldBytes(h, b);
  cmdCount += 1n;
}

function emitFormatSpec(integer, decimal) {
  lines.push(`%FSLAX${integer}${decimal}Y${integer}${decimal}*%`);
  h = mix(h, 1n);
  h = mix(h, 0n); // Leading
  h = mix(h, 0n); // Absolute
  h = mix(h, BigInt(integer));
  h = mix(h, BigInt(decimal));
  cmdCount += 1n;
}

function emitUnitsMM() {
  lines.push("%MOMM*%");
  h = mix(h, 2n);
  h = mix(h, 0n); // MM
  cmdCount += 1n;
}

function emitTfGenSoftware(vendor, app, ver) {
  lines.push(`%TF.GenerationSoftware,${vendor},${app},${ver}*%`);
  h = mix(h, 10n);
  h = mix(h, 1n);
  for (const s of [vendor, app, ver]) {
    const b = Buffer.from(s, "utf8");
    h = mix(h, BigInt(b.length));
    h = foldBytes(h, b);
  }
  cmdCount += 1n;
}

function emitTfPartSingle() {
  lines.push("%TF.Part,Single*%");
  h = mix(h, 10n);
  h = mix(h, 2n);
  h = mix(h, 1n);
  cmdCount += 1n;
}

function emitTfFileFunctionCopper(layer, posStr, posCode, typeStr, typeCode) {
  lines.push(`%TF.FileFunction,Copper,L${layer},${posStr},${typeStr}*%`);
  h = mix(h, 10n);
  h = mix(h, 3n);
  h = mix(h, BigInt(layer));
  h = mix(h, BigInt(posCode));
  h = mix(h, BigInt(typeCode));
  cmdCount += 1n;
}

function emitTfFilePolarity(positive) {
  lines.push(`%TF.FilePolarity,${positive ? "Positive" : "Negative"}*%`);
  h = mix(h, 10n);
  h = mix(h, 4n);
  h = mix(h, positive ? 1n : 2n);
  cmdCount += 1n;
}

function emitTfMd5(hex) {
  lines.push(`%TF.MD5,${hex}*%`);
  h = mix(h, 10n);
  h = mix(h, 5n);
  const b = Buffer.from(hex, "utf8");
  h = mix(h, BigInt(b.length));
  h = foldBytes(h, b);
  cmdCount += 1n;
}

function emitTaAperFunc(specStr, fnCode) {
  lines.push(`%TA.AperFunction,${specStr}*%`);
  h = mix(h, 11n);
  h = mix(h, BigInt(fnCode));
  cmdCount += 1n;
}

function emitToNet(netName) {
  lines.push(`%TO.N,${netName}*%`);
  h = mix(h, 12n);
  h = mix(h, 1n);
  h = mix(h, 1n); // 1 net name
  const b = Buffer.from(netName, "utf8");
  h = mix(h, BigInt(b.length));
  h = foldBytes(h, b);
  cmdCount += 1n;
}

function emitToComponent(refdes) {
  lines.push(`%TO.C,${refdes}*%`);
  h = mix(h, 12n);
  h = mix(h, 2n);
  const b = Buffer.from(refdes, "utf8");
  h = mix(h, BigInt(b.length));
  h = foldBytes(h, b);
  cmdCount += 1n;
}

function emitToPin(refdes, pinName, pinFunc) {
  if (pinFunc !== null) {
    lines.push(`%TO.P,${refdes},${pinName},${pinFunc}*%`);
  } else {
    lines.push(`%TO.P,${refdes},${pinName}*%`);
  }
  h = mix(h, 12n);
  h = mix(h, 3n);
  const br = Buffer.from(refdes, "utf8");
  h = mix(h, BigInt(br.length));
  h = foldBytes(h, br);
  const bn = Buffer.from(pinName, "utf8");
  h = mix(h, BigInt(bn.length));
  h = foldBytes(h, bn);
  if (pinFunc !== null) {
    h = mix(h, 1n);
    const bf = Buffer.from(pinFunc, "utf8");
    h = mix(h, BigInt(bf.length));
    h = foldBytes(h, bf);
  } else {
    h = mix(h, 0n);
  }
  cmdCount += 1n;
}

function emitTdAll() {
  lines.push("%TD*%");
  h = mix(h, 13n);
  h = mix(h, 0n);
  cmdCount += 1n;
}

function emitTdSingle(name) {
  lines.push(`%TD${name}*%`);
  h = mix(h, 13n);
  h = mix(h, 1n);
  const b = Buffer.from(name, "utf8");
  h = mix(h, BigInt(b.length));
  h = foldBytes(h, b);
  cmdCount += 1n;
}

function emitApertureCircle(code, diam, hole = null) {
  lines.push(hole === null ? `%ADD${code}C,${diam}*%` : `%ADD${code}C,${diam}X${hole}*%`);
  h = mix(h, 3n);
  h = mix(h, BigInt(code));
  h = mix(h, 1n);
  h = mix(h, f64ToBits(diam));
  if (hole !== null) {
    h = mix(h, 1n);
    h = mix(h, f64ToBits(hole));
  } else {
    h = mix(h, 0n);
  }
  cmdCount += 1n;
  apertureCount += 1n;
}

function emitApertureRect(code, x, y, hole = null) {
  lines.push(hole === null ? `%ADD${code}R,${x}X${y}*%` : `%ADD${code}R,${x}X${y}X${hole}*%`);
  h = mix(h, 3n);
  h = mix(h, BigInt(code));
  h = mix(h, 2n);
  h = mix(h, f64ToBits(x));
  h = mix(h, f64ToBits(y));
  if (hole !== null) {
    h = mix(h, 1n);
    h = mix(h, f64ToBits(hole));
  } else {
    h = mix(h, 0n);
  }
  cmdCount += 1n;
  apertureCount += 1n;
}

function emitApertureObround(code, x, y, hole = null) {
  lines.push(hole === null ? `%ADD${code}O,${x}X${y}*%` : `%ADD${code}O,${x}X${y}X${hole}*%`);
  h = mix(h, 3n);
  h = mix(h, BigInt(code));
  h = mix(h, 3n);
  h = mix(h, f64ToBits(x));
  h = mix(h, f64ToBits(y));
  if (hole !== null) {
    h = mix(h, 1n);
    h = mix(h, f64ToBits(hole));
  } else {
    h = mix(h, 0n);
  }
  cmdCount += 1n;
  apertureCount += 1n;
}

function emitAperturePolygon(code, diam, verts, rot = null, hole = null) {
  let body = `${diam}X${verts}`;
  if (rot !== null) {
    body += `X${rot}`;
    if (hole !== null) body += `X${hole}`;
  }
  lines.push(`%ADD${code}P,${body}*%`);
  h = mix(h, 3n);
  h = mix(h, BigInt(code));
  h = mix(h, 4n);
  h = mix(h, f64ToBits(diam));
  h = mix(h, BigInt(verts));
  if (rot !== null) {
    h = mix(h, 1n);
    h = mix(h, f64ToBits(rot));
  } else {
    h = mix(h, 0n);
  }
  if (hole !== null) {
    h = mix(h, 1n);
    h = mix(h, f64ToBits(hole));
  } else {
    h = mix(h, 0n);
  }
  cmdCount += 1n;
  apertureCount += 1n;
}

function emitPolarity(dark) {
  lines.push(dark ? "%LPD*%" : "%LPC*%");
  h = mix(h, 4n);
  h = mix(h, dark ? 1n : 0n);
  cmdCount += 1n;
}

function emitMirroring(modeStr, code) {
  lines.push(`%LM${modeStr}*%`);
  h = mix(h, 5n);
  h = mix(h, BigInt(code));
  cmdCount += 1n;
}

function emitRotation(deg) {
  lines.push(`%LR${deg}*%`);
  h = mix(h, 6n);
  h = mix(h, f64ToBits(deg));
  cmdCount += 1n;
}

function emitScaling(scale) {
  lines.push(`%LS${scale}*%`);
  h = mix(h, 7n);
  h = mix(h, f64ToBits(scale));
  cmdCount += 1n;
}

function emitStepRepeatOpen(rx, ry, sx, sy) {
  lines.push(`%SRX${rx}Y${ry}I${sx}J${sy}*%`);
  h = mix(h, 8n);
  h = mix(h, 1n);
  h = mix(h, BigInt(rx));
  h = mix(h, BigInt(ry));
  h = mix(h, f64ToBits(sx));
  h = mix(h, f64ToBits(sy));
  cmdCount += 1n;
}

function emitStepRepeatClose() {
  lines.push("%SR*%");
  h = mix(h, 8n);
  h = mix(h, 0n);
  cmdCount += 1n;
}

function emitApertureBlockOpen(code) {
  lines.push(`%ABD${code}*%`);
  h = mix(h, 9n);
  h = mix(h, 1n);
  h = mix(h, BigInt(code));
  cmdCount += 1n;
}

function emitApertureBlockClose() {
  lines.push("%AB*%");
  h = mix(h, 9n);
  h = mix(h, 0n);
  cmdCount += 1n;
}

function emitSelectAperture(code) {
  lines.push(`D${code}*`);
  h = mix(h, 23n);
  h = mix(h, BigInt(code));
  cmdCount += 1n;
}

function emitInterpolation(modeCode) {
  lines.push(`G0${modeCode}*`);
  h = mix(h, 24n);
  h = mix(h, BigInt(modeCode));
  cmdCount += 1n;
}

function emitRegion(begin) {
  lines.push(begin ? "G36*" : "G37*");
  h = mix(h, 26n);
  h = mix(h, begin ? 1n : 0n);
  cmdCount += 1n;
}

function emitQuadrant(multi) {
  lines.push(multi ? "G75*" : "G74*");
  h = mix(h, 27n);
  h = mix(h, multi ? 2n : 1n);
  cmdCount += 1n;
}

function emitMove(x, y) {
  let s = "";
  if (x !== null) s += `X${x}`;
  if (y !== null) s += `Y${y}`;
  lines.push(`${s}D02*`);
  h = mix(h, 21n);
  h = foldOptCoord(h, x);
  h = foldOptCoord(h, y);
  cmdCount += 1n;
  opCount += 1n;
}

function emitDraw(x, y, i = null, j = null) {
  let s = "";
  if (x !== null) s += `X${x}`;
  if (y !== null) s += `Y${y}`;
  if (i !== null) s += `I${i}`;
  if (j !== null) s += `J${j}`;
  lines.push(`${s}D01*`);
  h = mix(h, 20n);
  h = foldOptCoord(h, x);
  h = foldOptCoord(h, y);
  h = foldOptCoord(h, i);
  h = foldOptCoord(h, j);
  cmdCount += 1n;
  opCount += 1n;
}

function emitFlash(x, y) {
  let s = "";
  if (x !== null) s += `X${x}`;
  if (y !== null) s += `Y${y}`;
  lines.push(`${s}D03*`);
  h = mix(h, 22n);
  h = foldOptCoord(h, x);
  h = foldOptCoord(h, y);
  cmdCount += 1n;
  opCount += 1n;
}

function emitEof() {
  lines.push("M02*");
  h = mix(h, 28n);
  cmdCount += 1n;
}

// ---------------------------------------------------------------------------
// Build Realistic 6-Layer High-Speed SoC Carrier PCB Top Copper Gerber X2
// ---------------------------------------------------------------------------

emitComment("BloodEDA Gerber X2 CAM Export - High-Speed 6-Layer SoC Carrier Rev 2.4");
emitTfGenSoftware("BloodEDA", "GerberPCB", "0.1.0");
emitTfPartSingle();
emitTfFileFunctionCopper(1, "Top", 1, "Signal", 2);
emitTfFilePolarity(true);
emitTfMd5("9f86d081884c7d659a2feaa0c55ad015");
emitFormatSpec(4, 6);
emitUnitsMM();

emitComment("Aperture Table: 24 standard C/R/O/P manufacturing apertures (exact binary mm)");
// 8 Circle apertures (D10..D17): trace widths, vias, pads with holes
emitTaAperFunc("Conductor", 1);
emitApertureCircle(10, 0.125);
emitApertureCircle(11, 0.1875);
emitApertureCircle(12, 0.25);
emitApertureCircle(13, 0.375);
emitApertureCircle(14, 0.5);
emitTdSingle(".AperFunction");

emitTaAperFunc("ViaPad", 4);
emitApertureCircle(15, 0.625);
emitApertureCircle(16, 0.875, 0.375);
emitApertureCircle(17, 1.25, 0.625);
emitTdSingle(".AperFunction");

// 6 Rectangle apertures (D18..D23): 0402/0603/QFN/SOIC/Power SMD pads
emitTaAperFunc("SMDPad,CuDef", 2);
emitApertureRect(18, 0.5, 0.625);
emitApertureRect(19, 0.875, 0.875);
emitApertureRect(20, 1.25, 0.375);
emitApertureRect(21, 0.375, 1.25);
emitApertureRect(22, 2.5, 1.5);
emitApertureRect(23, 3.0, 2.0, 0.75);
emitTdSingle(".AperFunction");

// 6 Obround apertures (D24..D29): DIP/Header/USB-C/Connector pads
emitTaAperFunc("ComponentPad", 5);
emitApertureObround(24, 1.5, 0.75);
emitApertureObround(25, 0.75, 1.5);
emitApertureObround(26, 2.0, 1.0, 0.5);
emitApertureObround(27, 1.0, 2.0, 0.5);
emitApertureObround(28, 2.5, 1.25, 0.625);
emitApertureObround(29, 3.25, 1.75, 0.875);
emitTdSingle(".AperFunction");

// 4 Polygon apertures (D30..D33): thermal/shield/fiducial pads
emitTaAperFunc("FiducialPad,Global", 7);
emitAperturePolygon(30, 1.5, 6);
emitAperturePolygon(31, 2.0, 8, 22.5);
emitAperturePolygon(32, 2.5, 4, 45.0);
emitAperturePolygon(33, 3.0, 6, 30.0, 0.75);
emitTdAll();

// Define an Aperture Block D100 (fiducial + clearance marker)
emitComment("Aperture Block D100: fiducial cluster");
emitApertureBlockOpen(100);
emitSelectAperture(30);
emitFlash(0, 0);
emitSelectAperture(10);
emitInterpolation(1);
emitMove(-1000000, 0);
emitDraw(1000000, 0);
emitApertureBlockClose();

// Set initial modal graphics state
emitPolarity(true);
emitMirroring("N", 0);
emitRotation(0.0);
emitScaling(1.0);
emitQuadrant(true);
emitInterpolation(1);

// 1. Board Perimeter Outline & Keepout Guard Ring (160mm x 100mm)
emitComment("Section 1: Board perimeter guard trace and rounded corners");
emitSelectAperture(12);
emitToNet("GND");
emitMove(2000000, 0);
emitDraw(158000000, 0);
emitInterpolation(3); // CCW corner arc r=2mm
emitDraw(160000000, 2000000, 0, 2000000);
emitInterpolation(1);
emitDraw(160000000, 98000000);
emitInterpolation(3);
emitDraw(158000000, 100000000, -2000000, 0);
emitInterpolation(1);
emitDraw(2000000, 100000000);
emitInterpolation(3);
emitDraw(0, 98000000, 0, -2000000);
emitInterpolation(1);
emitDraw(0, 2000000);
emitInterpolation(3);
emitDraw(2000000, 0, 2000000, 0);
emitInterpolation(1);

// 2. Dense BGA-400 + QFN-64 + Decoupling Cap Pad Flashes (~1,600 flashes)
emitComment("Section 2: BGA-400 SoC array, QFN-64 PMIC, and passive SMD pad flashes");
emitToComponent("U1");
emitSelectAperture(15);
for (let row = 0; row < 20; row++) {
  for (let col = 0; col < 20; col++) {
    // 0.8 mm pitch centered around (80, 50) mm
    const bx = 72000000 + col * 800000;
    const by = 42000000 + row * 800000;
    if ((row === 0 && col === 0) || (row === 19 && col === 19)) {
      emitToPin("U1", `B${row}_${col}`, "GND");
    }
    emitFlash(bx, by);
  }
}

// 4 QFN-64 packages around U1 (256 pads) + 280 decoupling/resistor 0402/0603 pads + 240 connector pads
const smdAps = [18, 19, 20, 21, 22, 23];
const obAps = [24, 25, 26, 27, 28, 29];
const polyAps = [30, 31, 32, 33];

for (let pkg = 0; pkg < 4; pkg++) {
  const cx = 30000000 + pkg * 32000000;
  const cy = 20000000 + (pkg % 2) * 60000000;
  emitToComponent(`U${pkg + 2}`);
  emitSelectAperture(20);
  for (let p = 0; p < 16; p++) {
    emitFlash(cx - 5000000, cy - 3750000 + p * 500000);
    emitFlash(cx + 5000000, cy - 3750000 + p * 500000);
  }
  emitSelectAperture(21);
  for (let p = 0; p < 16; p++) {
    emitFlash(cx - 3750000 + p * 500000, cy - 5000000);
    emitFlash(cx - 3750000 + p * 500000, cy + 5000000);
  }
}

// Discrete SMD + Obround + Polygon flashes (~800 flashes)
for (let k = 0; k < 480; k++) {
  const ap = smdAps[k % smdAps.length];
  if (k % 24 === 0) emitSelectAperture(ap);
  const px = 6000000 + ((k * 3137) % 148) * 1000000;
  const py = 5000000 + ((k * 1789) % 90) * 1000000;
  emitFlash(px, py);
}
for (let k = 0; k < 240; k++) {
  if (k % 40 === 0) emitSelectAperture(obAps[(k / 40) % obAps.length]);
  const px = 8000000 + (k % 60) * 2500000;
  const py = 4000000 + Math.floor(k / 60) * 28000000;
  emitFlash(px, py);
}
for (let k = 0; k < 64; k++) {
  if (k % 16 === 0) emitSelectAperture(polyAps[(k / 16) % polyAps.length]);
  emitFlash(10000000 + (k % 16) * 9000000, 12000000 + Math.floor(k / 16) * 25000000);
}

// 3. High-Speed Differential Pair & Bus Routing (~9,500 D01/D02 segments + arcs)
emitComment("Section 3: High-speed bus routing, meander length matching, and serpentine arcs");
const traceAps = [10, 11, 12, 13, 14];
const nets = ["DDR_DQ0", "DDR_DQ1", "DDR_CLK_P", "DDR_CLK_N", "PCIE_TX0", "PCIE_RX0", "VCC_3V3", "VCC_1V8"];

for (let bus = 0; bus < 280; bus++) {
  const ap = traceAps[bus % traceAps.length];
  if (bus % 5 === 0) {
    emitSelectAperture(ap);
    emitToNet(nets[bus % nets.length]);
  }
  let x = 5000000 + nextRange(0, 120) * 1000000;
  let y = 5000000 + nextRange(0, 75) * 1000000;
  emitMove(x, y);

  // 26 linear trace segments (including modal X-only & Y-only moves)
  for (let seg = 0; seg < 26; seg++) {
    const mode = seg % 4;
    if (mode === 0) {
      x = Math.max(2000000, Math.min(156000000, x + nextRange(-4000, 4000) * 1000));
      emitDraw(x, null); // horizontal modal X-only
    } else if (mode === 1) {
      y = Math.max(2000000, Math.min(96000000, y + nextRange(-3000, 3000) * 1000));
      emitDraw(null, y); // vertical modal Y-only
    } else {
      x = Math.max(2000000, Math.min(156000000, x + nextRange(-2500, 2500) * 1000));
      y = Math.max(2000000, Math.min(96000000, y + nextRange(-2500, 2500) * 1000));
      emitDraw(x, y);
    }
  }

  // Serpentine circular arc pair (G02 CW + G03 CCW) on every bus
  const r = 500000; // 0.5 mm radius
  emitInterpolation(2); // CW 180-deg U-turn
  emitDraw(x, y + 2 * r, 0, r);
  y += 2 * r;
  emitInterpolation(3); // CCW 180-deg U-turn
  emitDraw(x, y + 2 * r, 0, r);
  y += 2 * r;
  emitInterpolation(1);

  // Fanout via flash at end of route
  emitSelectAperture(16);
  emitFlash(x, y);
  emitSelectAperture(ap);
}

// 4. Copper Pour Ground & Power Planes (G36/G37 Regions + Polarity Clearances LPC/LPD)
emitComment("Section 4: Copper pour regions (G36/G37) and clear-polarity antipad cutouts (LPC/LPD)");
emitToNet("GND");
for (let zone = 0; zone < 80; zone++) {
  const x0 = 4000000 + (zone % 10) * 15000000;
  const y0 = 4000000 + Math.floor(zone / 10) * 15000000;
  const w = 12000000;
  const ht = 11000000;
  const ch = 1000000; // 1 mm chamfered corners

  // Dark copper pour octogonal region
  emitPolarity(true);
  emitRegion(true);
  emitInterpolation(1);
  emitMove(x0 + ch, y0);
  emitDraw(x0 + w - ch, y0);
  emitDraw(x0 + w, y0 + ch);
  emitDraw(x0 + w, y0 + ht - ch);
  emitDraw(x0 + w - ch, y0 + ht);
  emitDraw(x0 + ch, y0 + ht);
  emitDraw(x0, y0 + ht - ch);
  emitDraw(x0, y0 + ch);
  emitDraw(x0 + ch, y0);
  emitRegion(false);

  // Clear-polarity antipad cutout inside copper pour
  emitPolarity(false);
  emitSelectAperture(17);
  emitFlash(x0 + w / 2, y0 + ht / 2);

  // Clear-polarity rectangular slot region
  emitRegion(true);
  emitMove(x0 + 2000000, y0 + 2000000);
  emitDraw(x0 + 4000000, y0 + 2000000);
  emitDraw(x0 + 4000000, y0 + 3000000);
  emitDraw(x0 + 2000000, y0 + 3000000);
  emitDraw(x0 + 2000000, y0 + 2000000);
  emitRegion(false);
}

// 5. Transform & Step-and-Repeat Test Coupon Section
emitComment("Section 5: Rotated/mirrored test coupon via LM/LR/LS and Step-and-Repeat SR");
emitPolarity(true);
emitMirroring("X", 1);
emitRotation(90.0);
emitScaling(1.25);
emitStepRepeatOpen(2, 2, 12.5, 10.0);
emitSelectAperture(18);
for (let c = 0; c < 12; c++) {
  emitFlash(135000000 + (c % 4) * 1500000, 75000000 + Math.floor(c / 4) * 1500000);
}
emitStepRepeatClose();
emitMirroring("N", 0);
emitRotation(0.0);
emitScaling(1.0);

// Single-quadrant arc verification snippet (G74 -> G75)
emitQuadrant(false);
emitSelectAperture(12);
emitInterpolation(2);
emitMove(145000000, 88000000);
emitDraw(147000000, 86000000, 0, 2000000);
emitQuadrant(true);
emitInterpolation(1);

emitTdAll();
emitEof();

// Finalize FNV-1a checksum matching Blood and Rust kernels
h = mix(h, cmdCount);
h = mix(h, apertureCount);
h = mix(h, opCount);
if (h === REJECTED) {
  h = h ^ 1n;
}

const payload = lines.join("\n") + "\n";
const buf = Buffer.from(payload, "utf8");
fs.writeFileSync(OUT_PATH, buf);

const sha256 = crypto.createHash("sha256").update(buf).digest("hex");
console.log(`fixture: ${OUT_PATH}`);
console.log(`bytes:   ${buf.length} (${(buf.length / 1024).toFixed(2)} KiB)`);
console.log(`lines:   ${lines.length}`);
console.log(`cmds:    ${cmdCount}, apertures: ${apertureCount}, ops: ${opCount}`);
console.log(`sha256:  ${sha256}`);
console.log(`oracle:  0x${h.toString(16).padStart(16, "0")} (${h.toString(10)})`);

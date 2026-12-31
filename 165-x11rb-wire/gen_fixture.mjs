#!/usr/bin/env node
// Deterministic X11 Core Wire benchmark fixture generator + independent FNV-1a 64-bit oracle
// for Project #165 (`165-x11rb-wire`: Blood `x11rb_wire` vs Rust `x11rb-protocol 0.14.0`).
//
// Produces `fixture.bin` (~215-235 KiB, little-endian):
//   - 1 realistic X.Org-style `Setup` block (7 pixmap formats, 2 screens, 8 depths, 20 visuals)
//   - 1,500 framed X11 wire packets covering all 33 core 32-byte Events (2..=34, with send_event
//     bit & ClientMessage 8/16/32) + GeGenericEvent (35), all 17 core Errors (0), 10 core Replies
//     (GetGeometry, GetWindowAttributes, QueryTree, GetProperty 8/16/32, ListExtensions,
//     QueryPointer, InternAtom, GetAtomName, QueryExtension, GetKeyboardMapping), and 16 core
//     Requests (CreateWindow, ChangeWindowAttributes, MapWindow, UnmapWindow, ConfigureWindow,
//     GetGeometry, QueryTree, InternAtom, ChangeProperty, GetProperty, SendEvent, CreateGC,
//     FreeGC, PolyFillRectangle, PutImage, QueryExtension).

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_PATH = path.join(__dirname, "fixture.bin");

const FNV_OFFSET = 0xcbf29ce484222325n;
const FNV_PRIME = 0x0100000001b3n;
const MASK64 = 0xffffffffffffffffn;
const REJECTED = 0xdeadbeefdeadbeefn;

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

// Deterministic xorshift32 PRNG
function makeRng(seed) {
  let s = seed >>> 0;
  return {
    u32() {
      s ^= (s << 13) >>> 0;
      s ^= s >>> 17;
      s ^= (s << 5) >>> 0;
      return s >>> 0;
    },
    u16() {
      return this.u32() & 0xffff;
    },
    u8() {
      return this.u32() & 0xff;
    },
    i16() {
      const v = this.u16();
      return v >= 0x8000 ? v - 0x10000 : v;
    },
    range(lo, hi) {
      return lo + (this.u32() % (hi - lo + 1));
    },
    bytes(n) {
      const b = Buffer.alloc(n);
      for (let i = 0; i < n; i++) b[i] = this.u8();
      return b;
    },
  };
}

class BufWriter {
  constructor() {
    this.parts = [];
    this.length = 0;
  }
  u8(v) {
    const b = Buffer.alloc(1);
    b[0] = v & 0xff;
    this.parts.push(b);
    this.length += 1;
  }
  u16le(v) {
    const b = Buffer.alloc(2);
    b.writeUInt16LE(v & 0xffff, 0);
    this.parts.push(b);
    this.length += 2;
  }
  i16le(v) {
    const b = Buffer.alloc(2);
    b.writeInt16LE(v, 0);
    this.parts.push(b);
    this.length += 2;
  }
  u32le(v) {
    const b = Buffer.alloc(4);
    b.writeUInt32LE(v >>> 0, 0);
    this.parts.push(b);
    this.length += 4;
  }
  raw(buf) {
    const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
    this.parts.push(b);
    this.length += b.length;
  }
  zeros(n) {
    if (n > 0) {
      this.parts.push(Buffer.alloc(n));
      this.length += n;
    }
  }
  pad4() {
    const p = (4 - (this.length & 3)) & 3;
    this.zeros(p);
  }
  finish() {
    return Buffer.concat(this.parts, this.length);
  }
}

function popcount32(m) {
  let v = m >>> 0;
  let c = 0;
  while (v !== 0) {
    v &= v - 1;
    c++;
  }
  return c;
}

// ---------------------------------------------------------------------------
// 1. Build Realistic X.Org Setup Block
// ---------------------------------------------------------------------------
function buildSetupBlock() {
  const w = new BufWriter();
  const vendor = Buffer.from("The X.Org Foundation", "ascii"); // 20 bytes (4-aligned)
  const formats = [
    { depth: 1, bpp: 1, pad: 32 },
    { depth: 4, bpp: 8, pad: 32 },
    { depth: 8, bpp: 8, pad: 32 },
    { depth: 15, bpp: 16, pad: 32 },
    { depth: 16, bpp: 16, pad: 32 },
    { depth: 24, bpp: 32, pad: 32 },
    { depth: 32, bpp: 32, pad: 32 },
  ];
  const screens = [
    {
      root: 0x00000511,
      cmap: 0x00000020,
      white: 0x00ffffff,
      black: 0x00000000,
      masks: 0x007a003f,
      wpx: 2560,
      hpx: 1440,
      wmm: 677,
      hmm: 381,
      minMaps: 1,
      maxMaps: 1,
      rootVis: 0x00000021,
      backing: 0,
      saveUnders: 0,
      rootDepth: 24,
      depths: [
        { depth: 24, count: 10 },
        { depth: 1, count: 0 },
        { depth: 16, count: 4 },
        { depth: 32, count: 8 },
      ],
    },
    {
      root: 0x00000622,
      cmap: 0x00000030,
      white: 0x00ffffff,
      black: 0x00000000,
      masks: 0x0052001d,
      wpx: 1920,
      hpx: 1080,
      wmm: 508,
      hmm: 286,
      minMaps: 1,
      maxMaps: 1,
      rootVis: 0x00000041,
      backing: 1,
      saveUnders: 1,
      rootDepth: 24,
      depths: [
        { depth: 24, count: 8 },
        { depth: 8, count: 4 },
        { depth: 15, count: 4 },
        { depth: 32, count: 6 },
      ],
    },
  ];

  const body = new BufWriter();
  body.u32le(12101009); // release_number
  body.u32le(0x04000000); // resource_id_base
  body.u32le(0x001fffff); // resource_id_mask
  body.u32le(256); // motion_buffer_size
  body.u16le(vendor.length);
  body.u16le(65535); // max_request_length
  body.u8(screens.length);
  body.u8(formats.length);
  body.u8(0); // image_byte_order LSBFirst
  body.u8(0); // bitmap_format_bit_order LeastSignificant
  body.u8(32); // scanline_unit
  body.u8(32); // scanline_pad
  body.u8(8); // min_keycode
  body.u8(255); // max_keycode
  body.zeros(4);
  body.raw(vendor);
  body.pad4();

  for (const f of formats) {
    body.u8(f.depth);
    body.u8(f.bpp);
    body.u8(f.pad);
    body.zeros(5);
  }

  let nextVisId = 0x21;
  for (const s of screens) {
    body.u32le(s.root);
    body.u32le(s.cmap);
    body.u32le(s.white);
    body.u32le(s.black);
    body.u32le(s.masks);
    body.u16le(s.wpx);
    body.u16le(s.hpx);
    body.u16le(s.wmm);
    body.u16le(s.hmm);
    body.u16le(s.minMaps);
    body.u16le(s.maxMaps);
    body.u32le(s.rootVis);
    body.u8(s.backing);
    body.u8(s.saveUnders);
    body.u8(s.rootDepth);
    body.u8(s.depths.length);
    for (const d of s.depths) {
      body.u8(d.depth);
      body.u8(0);
      body.u16le(d.count);
      body.zeros(4);
      for (let v = 0; v < d.count; v++) {
        body.u32le(nextVisId++);
        body.u8(v % 2 === 0 ? 4 : 5); // TrueColor / DirectColor
        body.u8(d.depth >= 24 ? 8 : 5);
        body.u16le(d.depth >= 24 ? 256 : 32);
        body.u32le(d.depth >= 24 ? 0x00ff0000 : 0x0000f800);
        body.u32le(d.depth >= 24 ? 0x0000ff00 : 0x000007e0);
        body.u32le(d.depth >= 24 ? 0x000000ff : 0x0000001f);
        body.zeros(4);
      }
    }
  }
  const bodyBuf = body.finish();
  w.u8(1); // status = Success
  w.u8(0);
  w.u16le(11);
  w.u16le(0);
  w.u16le(bodyBuf.length / 4);
  w.raw(bodyBuf);
  return w.finish();
}

// ---------------------------------------------------------------------------
// 2. Builders for Events, Errors, Replies, and Requests
// ---------------------------------------------------------------------------
const EXT_NAMES = [
  "BIG-REQUESTS",
  "Composite",
  "DAMAGE",
  "DOUBLE-BUFFER",
  "DPMS",
  "DRI2",
  "DRI3",
  "Generic Event Extension",
  "GLX",
  "MIT-SHM",
  "Present",
  "RANDR",
  "RECORD",
  "RENDER",
  "SHAPE",
  "SYNC",
  "X-Resource",
  "XC-MISC",
  "XFIXES",
  "XINERAMA",
  "XInputExtension",
  "XKEYBOARD",
  "XTEST",
  "XVideo",
];

const ATOM_NAMES = [
  "UTF8_STRING",
  "_NET_WM_NAME",
  "_NET_WM_STATE",
  "_NET_WM_WINDOW_TYPE",
  "WM_PROTOCOLS",
  "WM_DELETE_WINDOW",
  "CLIPBOARD",
  "TARGETS",
  "_MOTIF_WM_HINTS",
  "_NET_CLIENT_LIST",
];

function buildEvent(code, rng, seq) {
  const sendBit = (rng.u8() & 3) === 0 ? 0x80 : 0;
  const rt = code | sendBit;
  if (code === 35) {
    // GeGenericEvent (32 + 4 * extraWords)
    const extraWords = rng.range(2, 14);
    const b = Buffer.alloc(32 + extraWords * 4);
    b[0] = rt;
    b[1] = rng.range(128, 160); // extension opcode
    b.writeUInt16LE(seq & 0xffff, 2);
    b.writeUInt32LE(extraWords, 4);
    b.writeUInt16LE(rng.range(1, 24), 8); // event_type
    for (let i = 10; i < b.length; i++) b[i] = rng.u8();
    return b;
  }
  const b = Buffer.alloc(32);
  b[0] = rt;
  if (code === 11) {
    // KeymapNotify: 31 keymap bytes
    for (let i = 1; i < 32; i++) b[i] = rng.u8();
    return b;
  }
  b.writeUInt16LE(seq & 0xffff, 2);
  if (code >= 2 && code <= 6) {
    b[1] = code === 6 ? (rng.u8() & 1) : rng.range(8, 240);
    b.writeUInt32LE(rng.u32(), 4); // time
    b.writeUInt32LE(0x00000511, 8); // root
    b.writeUInt32LE(0x04000000 + rng.range(1, 500), 12); // event
    b.writeUInt32LE(rng.u8() & 1 ? 0 : 0x04000000 + rng.range(1, 500), 16); // child
    b.writeInt16LE(rng.range(-400, 2560), 20);
    b.writeInt16LE(rng.range(-200, 1440), 22);
    b.writeInt16LE(rng.range(-100, 1920), 24);
    b.writeInt16LE(rng.range(-100, 1080), 26);
    b.writeUInt16LE(rng.u16() & 0x1fff, 28);
    b[30] = rng.u8() & 1;
  } else if (code === 7 || code === 8) {
    b[1] = rng.range(0, 7);
    b.writeUInt32LE(rng.u32(), 4);
    b.writeUInt32LE(0x00000511, 8);
    b.writeUInt32LE(0x04000000 + rng.range(1, 500), 12);
    b.writeUInt32LE(0x04000000 + rng.range(1, 500), 16);
    b.writeInt16LE(rng.range(-200, 2560), 20);
    b.writeInt16LE(rng.range(-200, 1440), 22);
    b.writeInt16LE(rng.range(-100, 1920), 24);
    b.writeInt16LE(rng.range(-100, 1080), 26);
    b.writeUInt16LE(rng.u16() & 0x1fff, 28);
    b[30] = rng.range(0, 3);
    b[31] = rng.range(0, 3);
  } else if (code === 9 || code === 10) {
    b[1] = rng.range(0, 7);
    b.writeUInt32LE(0x04000000 + rng.range(1, 500), 4);
    b[8] = rng.range(0, 3);
  } else if (code === 12) {
    b.writeUInt32LE(0x04000000 + rng.range(1, 500), 4);
    b.writeUInt16LE(rng.range(0, 1920), 8);
    b.writeUInt16LE(rng.range(0, 1080), 10);
    b.writeUInt16LE(rng.range(1, 800), 12);
    b.writeUInt16LE(rng.range(1, 600), 14);
    b.writeUInt16LE(rng.range(0, 4), 16);
  } else if (code === 13) {
    b.writeUInt32LE(0x04000000 + rng.range(1, 500), 4);
    b.writeUInt16LE(rng.range(0, 1024), 8);
    b.writeUInt16LE(rng.range(0, 768), 10);
    b.writeUInt16LE(rng.range(1, 512), 12);
    b.writeUInt16LE(rng.range(1, 512), 14);
    b.writeUInt16LE(rng.range(0, 4), 16);
    b.writeUInt16LE(rng.range(0, 3), 18);
    b[20] = 62; // CopyArea
  } else if (code === 14) {
    b.writeUInt32LE(0x04000000 + rng.range(1, 500), 4);
    b.writeUInt16LE(0, 8);
    b[10] = 62;
  } else if (code === 15) {
    b.writeUInt32LE(0x04000000 + rng.range(1, 500), 4);
    b[8] = rng.range(0, 2);
  } else if (code === 16) {
    b.writeUInt32LE(0x00000511, 4);
    b.writeUInt32LE(0x04000000 + rng.range(1, 500), 8);
    b.writeInt16LE(rng.range(-50, 1000), 12);
    b.writeInt16LE(rng.range(-50, 1000), 14);
    b.writeUInt16LE(rng.range(100, 1920), 16);
    b.writeUInt16LE(rng.range(100, 1080), 18);
    b.writeUInt16LE(rng.range(0, 4), 20);
    b[22] = rng.u8() & 1;
  } else if (code === 17 || code === 20) {
    b.writeUInt32LE(0x00000511, 4);
    b.writeUInt32LE(0x04000000 + rng.range(1, 500), 8);
  } else if (code === 18 || code === 19) {
    b.writeUInt32LE(0x00000511, 4);
    b.writeUInt32LE(0x04000000 + rng.range(1, 500), 8);
    b[12] = rng.u8() & 1;
  } else if (code === 21) {
    b.writeUInt32LE(0x00000511, 4);
    b.writeUInt32LE(0x04000000 + rng.range(1, 500), 8);
    b.writeUInt32LE(0x04000000 + rng.range(1, 500), 12);
    b.writeInt16LE(rng.range(-20, 400), 16);
    b.writeInt16LE(rng.range(-20, 400), 18);
    b[20] = rng.u8() & 1;
  } else if (code === 22) {
    b.writeUInt32LE(0x00000511, 4);
    b.writeUInt32LE(0x04000000 + rng.range(1, 500), 8);
    b.writeUInt32LE(0x04000000 + rng.range(1, 500), 12);
    b.writeInt16LE(rng.range(-100, 1920), 16);
    b.writeInt16LE(rng.range(-100, 1080), 18);
    b.writeUInt16LE(rng.range(64, 2560), 20);
    b.writeUInt16LE(rng.range(64, 1440), 22);
    b.writeUInt16LE(rng.range(0, 4), 24);
    b[26] = rng.u8() & 1;
  } else if (code === 23) {
    b[1] = rng.range(0, 4);
    b.writeUInt32LE(0x00000511, 4);
    b.writeUInt32LE(0x04000000 + rng.range(1, 500), 8);
    b.writeUInt32LE(0x04000000 + rng.range(1, 500), 12);
    b.writeInt16LE(rng.range(-50, 1200), 16);
    b.writeInt16LE(rng.range(-50, 900), 18);
    b.writeUInt16LE(rng.range(100, 1920), 20);
    b.writeUInt16LE(rng.range(100, 1080), 22);
    b.writeUInt16LE(rng.range(0, 4), 24);
    b.writeUInt16LE(rng.range(1, 0x7f), 26);
  } else if (code === 24) {
    b.writeUInt32LE(0x00000511, 4);
    b.writeUInt32LE(0x04000000 + rng.range(1, 500), 8);
    b.writeInt16LE(rng.range(-50, 500), 12);
    b.writeInt16LE(rng.range(-50, 500), 14);
  } else if (code === 25) {
    b.writeUInt32LE(0x04000000 + rng.range(1, 500), 4);
    b.writeUInt16LE(rng.range(100, 2560), 8);
    b.writeUInt16LE(rng.range(100, 1440), 10);
  } else if (code === 26 || code === 27) {
    b.writeUInt32LE(0x00000511, 4);
    b.writeUInt32LE(0x04000000 + rng.range(1, 500), 8);
    b[16] = rng.u8() & 1;
  } else if (code === 28) {
    b.writeUInt32LE(0x04000000 + rng.range(1, 500), 4);
    b.writeUInt32LE(rng.range(1, 500), 8);
    b.writeUInt32LE(rng.u32(), 12);
    b[16] = rng.u8() & 1;
  } else if (code === 29) {
    b.writeUInt32LE(rng.u32(), 4);
    b.writeUInt32LE(0x04000000 + rng.range(1, 500), 8);
    b.writeUInt32LE(rng.range(1, 500), 12);
  } else if (code === 30) {
    b.writeUInt32LE(rng.u32(), 4);
    b.writeUInt32LE(0x04000000 + rng.range(1, 500), 8);
    b.writeUInt32LE(0x04000000 + rng.range(1, 500), 12);
    b.writeUInt32LE(rng.range(1, 500), 16);
    b.writeUInt32LE(rng.range(1, 500), 20);
    b.writeUInt32LE(rng.range(1, 500), 24);
  } else if (code === 31) {
    b.writeUInt32LE(rng.u32(), 4);
    b.writeUInt32LE(0x04000000 + rng.range(1, 500), 8);
    b.writeUInt32LE(rng.range(1, 500), 12);
    b.writeUInt32LE(rng.range(1, 500), 16);
    b.writeUInt32LE(rng.range(1, 500), 20);
  } else if (code === 32) {
    b.writeUInt32LE(0x04000000 + rng.range(1, 500), 4);
    b.writeUInt32LE(0x00000020 + rng.range(0, 16), 8);
    b[12] = rng.u8() & 1;
    b[13] = rng.u8() & 1;
  } else if (code === 33) {
    const fmts = [8, 16, 32];
    b[1] = fmts[rng.range(0, 2)];
    b.writeUInt32LE(0x04000000 + rng.range(1, 500), 4);
    b.writeUInt32LE(rng.range(200, 400), 8);
    for (let i = 12; i < 32; i++) b[i] = rng.u8();
  } else if (code === 34) {
    b[4] = rng.range(0, 2);
    b[5] = rng.range(8, 240);
    b[6] = rng.range(1, 16);
  }
  return b;
}

function buildError(rng, seq) {
  const b = Buffer.alloc(32);
  b[0] = 0; // Error
  b[1] = rng.range(1, 17); // core error_code 1..=17
  b.writeUInt16LE(seq & 0xffff, 2);
  b.writeUInt32LE(0x04000000 + rng.range(1, 10000), 4);
  b.writeUInt16LE(0, 8);
  b[10] = rng.range(1, 119);
  return b;
}

function buildReply(sub, rng, seq) {
  const w = new BufWriter();
  if (sub === 1) {
    // GetGeometryReply (32B)
    w.u8(1);
    w.u8(24);
    w.u16le(seq);
    w.u32le(0);
    w.u32le(0x00000511);
    w.i16le(rng.range(-200, 2000));
    w.i16le(rng.range(-200, 1200));
    w.u16le(rng.range(64, 2560));
    w.u16le(rng.range(64, 1440));
    w.u16le(rng.range(0, 4));
    w.zeros(10);
  } else if (sub === 2) {
    // GetWindowAttributesReply (44B, length=3)
    w.u8(1);
    w.u8(rng.range(0, 2));
    w.u16le(seq);
    w.u32le(3);
    w.u32le(0x21 + rng.range(0, 8));
    w.u16le(rng.range(1, 2));
    w.u8(rng.range(0, 10));
    w.u8(rng.range(0, 10));
    w.u32le(0xffffffff);
    w.u32le(rng.u32());
    w.u8(rng.u8() & 1);
    w.u8(rng.u8() & 1);
    w.u8(rng.range(0, 2));
    w.u8(rng.u8() & 1);
    w.u32le(0x20);
    w.u32le(rng.u32() & 0x01ffffff);
    w.u32le(rng.u32() & 0x01ffffff);
    w.u16le(rng.u16() & 0x0fff);
    w.zeros(2);
  } else if (sub === 3) {
    // QueryTreeReply (32 + 4*n)
    const n = rng.range(16, 64);
    w.u8(1);
    w.u8(0);
    w.u16le(seq);
    w.u32le(n);
    w.u32le(0x00000511);
    w.u32le(0x04000001);
    w.u16le(n);
    w.zeros(14);
    for (let i = 0; i < n; i++) w.u32le(0x04001000 + i + rng.range(0, 50));
  } else if (sub === 4) {
    // GetPropertyReply (format 8, 16, or 32)
    const fmt = [8, 16, 32][rng.range(0, 2)];
    const elemBytes = fmt / 8;
    const count = fmt === 8 ? rng.range(160, 512) : fmt === 16 ? rng.range(80, 256) : rng.range(40, 128);
    const payload = rng.bytes(count * elemBytes);
    const pad = (4 - (payload.length & 3)) & 3;
    const words = (payload.length + pad) / 4;
    w.u8(1);
    w.u8(fmt);
    w.u16le(seq);
    w.u32le(words);
    w.u32le(fmt === 8 ? 31 : 6); // STRING / CARDINAL
    w.u32le(0);
    w.u32le(count);
    w.zeros(12);
    w.raw(payload);
    w.zeros(pad);
  } else if (sub === 5) {
    // ListExtensionsReply (STR8 list)
    const n = rng.range(12, EXT_NAMES.length);
    const strBuf = new BufWriter();
    for (let i = 0; i < n; i++) {
      const name = Buffer.from(EXT_NAMES[(i + seq) % EXT_NAMES.length], "ascii");
      strBuf.u8(name.length);
      strBuf.raw(name);
    }
    strBuf.pad4();
    const extra = strBuf.finish();
    w.u8(1);
    w.u8(n);
    w.u16le(seq);
    w.u32le(extra.length / 4);
    w.zeros(24);
    w.raw(extra);
  } else if (sub === 6) {
    // QueryPointerReply (32B)
    w.u8(1);
    w.u8(1);
    w.u16le(seq);
    w.u32le(0);
    w.u32le(0x00000511);
    w.u32le(0x04000000 + rng.range(1, 500));
    w.i16le(rng.range(0, 2560));
    w.i16le(rng.range(0, 1440));
    w.i16le(rng.range(-50, 1920));
    w.i16le(rng.range(-50, 1080));
    w.u16le(rng.u16() & 0x1fff);
    w.zeros(6);
  } else if (sub === 7) {
    // InternAtomReply (32B)
    w.u8(1);
    w.u8(0);
    w.u16le(seq);
    w.u32le(0);
    w.u32le(rng.range(1, 999));
    w.zeros(20);
  } else if (sub === 8) {
    // GetAtomNameReply
    const nm = Buffer.from(ATOM_NAMES[rng.range(0, ATOM_NAMES.length - 1)], "ascii");
    const pad = (4 - (nm.length & 3)) & 3;
    w.u8(1);
    w.u8(0);
    w.u16le(seq);
    w.u32le((nm.length + pad) / 4);
    w.u16le(nm.length);
    w.zeros(22);
    w.raw(nm);
    w.zeros(pad);
  } else if (sub === 9) {
    // QueryExtensionReply (32B)
    w.u8(1);
    w.u8(0);
    w.u16le(seq);
    w.u32le(0);
    w.u8(rng.u8() & 1);
    w.u8(rng.range(128, 160));
    w.u8(rng.range(64, 120));
    w.u8(rng.range(128, 180));
    w.zeros(20);
  } else if (sub === 10) {
    // GetKeyboardMappingReply
    const perCode = 4;
    const keycodes = rng.range(24, 60);
    const totalSyms = perCode * keycodes;
    w.u8(1);
    w.u8(perCode);
    w.u16le(seq);
    w.u32le(totalSyms);
    w.zeros(24);
    for (let i = 0; i < totalSyms; i++) w.u32le(0x0020 + rng.range(0, 0x06ff));
  }
  return w.finish();
}

function buildRequest(kindIdx, rng) {
  const w = new BufWriter();
  switch (kindIdx) {
    case 0: {
      // CreateWindow (1)
      const mask = (rng.u32() & 0x7fff) | 0x0802; // always include BACK_PIXEL | EVENT_MASK
      const cnt = popcount32(mask);
      const len = 32 + cnt * 4;
      w.u8(1);
      w.u8(24);
      w.u16le(len / 4);
      w.u32le(0x04000000 + rng.range(1, 5000));
      w.u32le(0x00000511);
      w.i16le(rng.range(-50, 1000));
      w.i16le(rng.range(-50, 800));
      w.u16le(rng.range(100, 1920));
      w.u16le(rng.range(100, 1080));
      w.u16le(rng.range(0, 4));
      w.u16le(1); // InputOutput
      w.u32le(0x21);
      w.u32le(mask);
      for (let b = 0; b < 15; b++) {
        if ((mask & (1 << b)) !== 0) {
          if (b === 4 || b === 5) w.u32le(rng.range(0, 10));
          else if (b === 6) w.u32le(rng.range(0, 2));
          else if (b === 9 || b === 10) w.u32le(rng.u8() & 1);
          else if (b === 11 || b === 12) w.u32le(rng.u32() & 0x01ffffff);
          else w.u32le(rng.u32());
        }
      }
      break;
    }
    case 1: {
      // ChangeWindowAttributes (2)
      const mask = (rng.u32() & 0x7fff) | 0x0800;
      const cnt = popcount32(mask);
      w.u8(2);
      w.u8(0);
      w.u16le((12 + cnt * 4) / 4);
      w.u32le(0x04000000 + rng.range(1, 5000));
      w.u32le(mask);
      for (let b = 0; b < 15; b++) {
        if ((mask & (1 << b)) !== 0) {
          if (b === 4 || b === 5) w.u32le(rng.range(0, 10));
          else if (b === 6) w.u32le(rng.range(0, 2));
          else w.u32le(rng.u32() & 0x00ffffff);
        }
      }
      break;
    }
    case 2: {
      // MapWindow (8)
      w.u8(8); w.u8(0); w.u16le(2); w.u32le(0x04000000 + rng.range(1, 5000));
      break;
    }
    case 3: {
      // UnmapWindow (10)
      w.u8(10); w.u8(0); w.u16le(2); w.u32le(0x04000000 + rng.range(1, 5000));
      break;
    }
    case 4: {
      // ConfigureWindow (12)
      const mask = (rng.u16() & 0x7f) | 0x0f;
      const cnt = popcount32(mask);
      w.u8(12);
      w.u8(0);
      w.u16le((12 + cnt * 4) / 4);
      w.u32le(0x04000000 + rng.range(1, 5000));
      w.u16le(mask);
      w.zeros(2);
      for (let b = 0; b < 7; b++) {
        if ((mask & (1 << b)) !== 0) {
          if (b === 0 || b === 1) w.u32le((rng.range(-100, 1500)) >>> 0);
          else if (b === 6) w.u32le(rng.range(0, 4));
          else w.u32le(rng.range(1, 1920));
        }
      }
      break;
    }
    case 5: {
      // GetGeometry (14)
      w.u8(14); w.u8(0); w.u16le(2); w.u32le(0x04000000 + rng.range(1, 5000));
      break;
    }
    case 6: {
      // QueryTree (15)
      w.u8(15); w.u8(0); w.u16le(2); w.u32le(0x04000000 + rng.range(1, 5000));
      break;
    }
    case 7: {
      // InternAtom (16)
      const nm = Buffer.from(ATOM_NAMES[rng.range(0, ATOM_NAMES.length - 1)], "ascii");
      const pad = (4 - (nm.length & 3)) & 3;
      w.u8(16);
      w.u8(rng.u8() & 1);
      w.u16le((8 + nm.length + pad) / 4);
      w.u16le(nm.length);
      w.zeros(2);
      w.raw(nm);
      w.zeros(pad);
      break;
    }
    case 8: {
      // ChangeProperty (18)
      const fmt = [8, 16, 32][rng.range(0, 2)];
      const elem = fmt / 8;
      const cnt = fmt === 8 ? rng.range(128, 480) : fmt === 16 ? rng.range(64, 240) : rng.range(32, 120);
      const data = rng.bytes(cnt * elem);
      const pad = (4 - (data.length & 3)) & 3;
      w.u8(18);
      w.u8(rng.range(0, 2)); // PropMode
      w.u16le((24 + data.length + pad) / 4);
      w.u32le(0x04000000 + rng.range(1, 5000));
      w.u32le(rng.range(1, 400));
      w.u32le(fmt === 8 ? 31 : 6);
      w.u8(fmt);
      w.zeros(3);
      w.u32le(cnt);
      w.raw(data);
      w.zeros(pad);
      break;
    }
    case 9: {
      // GetProperty (20)
      w.u8(20);
      w.u8(rng.u8() & 1);
      w.u16le(6);
      w.u32le(0x04000000 + rng.range(1, 5000));
      w.u32le(rng.range(1, 400));
      w.u32le(0);
      w.u32le(0);
      w.u32le(4096);
      break;
    }
    case 10: {
      // SendEvent (25)
      w.u8(25);
      w.u8(rng.u8() & 1);
      w.u16le(11);
      w.u32le(0x04000000 + rng.range(1, 5000));
      w.u32le(0x00180000);
      w.raw(buildEvent(33, rng, rng.u16()));
      break;
    }
    case 11: {
      // CreateGC (55)
      const mask = (rng.u32() & 0x007fffff) | 0x000c; // FOREGROUND | BACKGROUND
      const cnt = popcount32(mask);
      w.u8(55);
      w.u8(0);
      w.u16le((16 + cnt * 4) / 4);
      w.u32le(0x04100000 + rng.range(1, 1000));
      w.u32le(0x04000000 + rng.range(1, 5000));
      w.u32le(mask);
      for (let b = 0; b < 23; b++) {
        if ((mask & (1 << b)) !== 0) {
          if (b === 0) w.u32le(rng.range(0, 15));
          else if (b === 5) w.u32le(rng.range(0, 2));
          else if (b === 6 || b === 8) w.u32le(rng.range(0, 3));
          else if (b === 7) w.u32le(rng.range(0, 2));
          else if (b === 9 || b === 15 || b === 16 || b === 22) w.u32le(rng.u8() & 1);
          else w.u32le(rng.u32() & 0x00ffffff);
        }
      }
      break;
    }
    case 12: {
      // FreeGC (60)
      w.u8(60); w.u8(0); w.u16le(2); w.u32le(0x04100000 + rng.range(1, 1000));
      break;
    }
    case 13: {
      // PolyFillRectangle (70)
      const n = rng.range(16, 60);
      w.u8(70);
      w.u8(0);
      w.u16le((12 + n * 8) / 4);
      w.u32le(0x04000000 + rng.range(1, 5000));
      w.u32le(0x04100000 + rng.range(1, 1000));
      for (let i = 0; i < n; i++) {
        w.i16le(rng.range(-50, 1920));
        w.i16le(rng.range(-50, 1080));
        w.u16le(rng.range(4, 300));
        w.u16le(rng.range(4, 200));
      }
      break;
    }
    case 14: {
      // PutImage (72) — realistic 32bpp RGBA ZPixmap tile (multiple of 4 bytes)
      const pw = rng.range(24, 48);
      const ph = rng.range(14, 28);
      const pixels = rng.bytes(pw * ph * 4);
      w.u8(72);
      w.u8(2); // ZPixmap
      w.u16le((24 + pixels.length) / 4);
      w.u32le(0x04000000 + rng.range(1, 5000));
      w.u32le(0x04100000 + rng.range(1, 1000));
      w.u16le(pw);
      w.u16le(ph);
      w.i16le(rng.range(-10, 1000));
      w.i16le(rng.range(-10, 800));
      w.u8(0);
      w.u8(24);
      w.zeros(2);
      w.raw(pixels);
      break;
    }
    case 15: {
      // QueryExtension (98)
      const nm = Buffer.from(EXT_NAMES[rng.range(0, EXT_NAMES.length - 1)], "ascii");
      const pad = (4 - (nm.length & 3)) & 3;
      w.u8(98);
      w.u8(0);
      w.u16le((8 + nm.length + pad) / 4);
      w.u16le(nm.length);
      w.zeros(2);
      w.raw(nm);
      w.zeros(pad);
      break;
    }
  }
  return w.finish();
}

function frameRecord(kind, sub, blob) {
  const hdr = Buffer.alloc(6);
  hdr[0] = kind & 0xff;
  hdr[1] = sub & 0xff;
  hdr.writeUInt32BE(blob.length >>> 0, 2);
  return Buffer.concat([hdr, blob]);
}

// ---------------------------------------------------------------------------
// 3. Independent JS Wire Oracle (exact FNV-1a 64-bit reference)
// ---------------------------------------------------------------------------
function oracleFoldSetup(h, b) {
  h = mix(h, b[0]); // status
  h = mix(h, b.readUInt16LE(2)); // major
  h = mix(h, b.readUInt16LE(4)); // minor
  h = mix(h, b.readUInt32LE(8)); // release
  h = mix(h, b.readUInt32LE(12)); // rid_base
  h = mix(h, b.readUInt32LE(16)); // rid_mask
  h = mix(h, b.readUInt32LE(20)); // motion_buffer_size
  const vendorLen = b.readUInt16LE(24);
  h = mix(h, b.readUInt16LE(26)); // max_req_len
  const rootsLen = b[28];
  const formatsLen = b[29];
  h = mix(h, b[30]); // image_byte_order
  h = mix(h, b[31]); // bitmap_format_bit_order
  h = mix(h, b[32]); // scanline_unit
  h = mix(h, b[33]); // scanline_pad
  h = mix(h, b[34]); // min_keycode
  h = mix(h, b[35]); // max_keycode

  const vendor = b.subarray(40, 40 + vendorLen);
  h = mix(h, vendor.length);
  h = foldBytes(h, vendor);

  let pos = 40 + vendorLen + ((4 - (vendorLen & 3)) & 3);
  for (let i = 0; i < formatsLen; i++) {
    h = mix(h, b[pos]);
    h = mix(h, b[pos + 1]);
    h = mix(h, b[pos + 2]);
    pos += 8;
  }
  h = mix(h, formatsLen);

  for (let si = 0; si < rootsLen; si++) {
    h = mix(h, b.readUInt32LE(pos));
    h = mix(h, b.readUInt32LE(pos + 4));
    h = mix(h, b.readUInt32LE(pos + 8));
    h = mix(h, b.readUInt32LE(pos + 12));
    h = mix(h, b.readUInt32LE(pos + 16));
    h = mix(h, b.readUInt16LE(pos + 20));
    h = mix(h, b.readUInt16LE(pos + 22));
    h = mix(h, b.readUInt16LE(pos + 24));
    h = mix(h, b.readUInt16LE(pos + 26));
    h = mix(h, b.readUInt16LE(pos + 28));
    h = mix(h, b.readUInt16LE(pos + 30));
    h = mix(h, b.readUInt32LE(pos + 32));
    h = mix(h, b[pos + 36]);
    h = mix(h, b[pos + 37] !== 0 ? 1 : 0);
    h = mix(h, b[pos + 38]);
    const depthsLen = b[pos + 39];
    pos += 40;
    for (let di = 0; di < depthsLen; di++) {
      h = mix(h, b[pos]);
      const visLen = b.readUInt16LE(pos + 2);
      pos += 8;
      for (let vi = 0; vi < visLen; vi++) {
        h = mix(h, b.readUInt32LE(pos));
        h = mix(h, b[pos + 4]);
        h = mix(h, b[pos + 5]);
        h = mix(h, b.readUInt16LE(pos + 6));
        h = mix(h, b.readUInt32LE(pos + 8));
        h = mix(h, b.readUInt32LE(pos + 12));
        h = mix(h, b.readUInt32LE(pos + 16));
        pos += 24;
      }
      h = mix(h, visLen);
    }
    h = mix(h, depthsLen);
  }
  return mix(h, rootsLen);
}

function oracleFoldEvent(h, b) {
  const rt = b[0];
  const code = rt & 0x7f;
  h = mix(h, rt);
  if (code >= 2 && code <= 6) {
    h = mix(h, b[1]);
    h = mix(h, b.readUInt16LE(2));
    h = mix(h, b.readUInt32LE(4));
    h = mix(h, b.readUInt32LE(8));
    h = mix(h, b.readUInt32LE(12));
    h = mix(h, b.readUInt32LE(16));
    h = mix(h, b.readUInt16LE(20));
    h = mix(h, b.readUInt16LE(22));
    h = mix(h, b.readUInt16LE(24));
    h = mix(h, b.readUInt16LE(26));
    h = mix(h, b.readUInt16LE(28));
    h = mix(h, b[30] !== 0 ? 1 : 0);
  } else if (code === 7 || code === 8) {
    h = mix(h, b[1]);
    h = mix(h, b.readUInt16LE(2));
    h = mix(h, b.readUInt32LE(4));
    h = mix(h, b.readUInt32LE(8));
    h = mix(h, b.readUInt32LE(12));
    h = mix(h, b.readUInt32LE(16));
    h = mix(h, b.readUInt16LE(20));
    h = mix(h, b.readUInt16LE(22));
    h = mix(h, b.readUInt16LE(24));
    h = mix(h, b.readUInt16LE(26));
    h = mix(h, b.readUInt16LE(28));
    h = mix(h, b[30]);
    h = mix(h, b[31]);
  } else if (code === 9 || code === 10) {
    h = mix(h, b[1]);
    h = mix(h, b.readUInt16LE(2));
    h = mix(h, b.readUInt32LE(4));
    h = mix(h, b[8]);
  } else if (code === 11) {
    h = foldBytes(h, b.subarray(1, 32));
  } else if (code === 12) {
    h = mix(h, b.readUInt16LE(2));
    h = mix(h, b.readUInt32LE(4));
    h = mix(h, b.readUInt16LE(8));
    h = mix(h, b.readUInt16LE(10));
    h = mix(h, b.readUInt16LE(12));
    h = mix(h, b.readUInt16LE(14));
    h = mix(h, b.readUInt16LE(16));
  } else if (code === 13) {
    h = mix(h, b.readUInt16LE(2));
    h = mix(h, b.readUInt32LE(4));
    h = mix(h, b.readUInt16LE(8));
    h = mix(h, b.readUInt16LE(10));
    h = mix(h, b.readUInt16LE(12));
    h = mix(h, b.readUInt16LE(14));
    h = mix(h, b.readUInt16LE(16));
    h = mix(h, b.readUInt16LE(18));
    h = mix(h, b[20]);
  } else if (code === 14) {
    h = mix(h, b.readUInt16LE(2));
    h = mix(h, b.readUInt32LE(4));
    h = mix(h, b.readUInt16LE(8));
    h = mix(h, b[10]);
  } else if (code === 15) {
    h = mix(h, b.readUInt16LE(2));
    h = mix(h, b.readUInt32LE(4));
    h = mix(h, b[8]);
  } else if (code === 16) {
    h = mix(h, b.readUInt16LE(2));
    h = mix(h, b.readUInt32LE(4));
    h = mix(h, b.readUInt32LE(8));
    h = mix(h, b.readUInt16LE(12));
    h = mix(h, b.readUInt16LE(14));
    h = mix(h, b.readUInt16LE(16));
    h = mix(h, b.readUInt16LE(18));
    h = mix(h, b.readUInt16LE(20));
    h = mix(h, b[22] !== 0 ? 1 : 0);
  } else if (code === 17 || code === 20) {
    h = mix(h, b.readUInt16LE(2));
    h = mix(h, b.readUInt32LE(4));
    h = mix(h, b.readUInt32LE(8));
  } else if (code === 18 || code === 19) {
    h = mix(h, b.readUInt16LE(2));
    h = mix(h, b.readUInt32LE(4));
    h = mix(h, b.readUInt32LE(8));
    h = mix(h, b[12] !== 0 ? 1 : 0);
  } else if (code === 21) {
    h = mix(h, b.readUInt16LE(2));
    h = mix(h, b.readUInt32LE(4));
    h = mix(h, b.readUInt32LE(8));
    h = mix(h, b.readUInt32LE(12));
    h = mix(h, b.readUInt16LE(16));
    h = mix(h, b.readUInt16LE(18));
    h = mix(h, b[20] !== 0 ? 1 : 0);
  } else if (code === 22) {
    h = mix(h, b.readUInt16LE(2));
    h = mix(h, b.readUInt32LE(4));
    h = mix(h, b.readUInt32LE(8));
    h = mix(h, b.readUInt32LE(12));
    h = mix(h, b.readUInt16LE(16));
    h = mix(h, b.readUInt16LE(18));
    h = mix(h, b.readUInt16LE(20));
    h = mix(h, b.readUInt16LE(22));
    h = mix(h, b.readUInt16LE(24));
    h = mix(h, b[26] !== 0 ? 1 : 0);
  } else if (code === 23) {
    h = mix(h, b[1]);
    h = mix(h, b.readUInt16LE(2));
    h = mix(h, b.readUInt32LE(4));
    h = mix(h, b.readUInt32LE(8));
    h = mix(h, b.readUInt32LE(12));
    h = mix(h, b.readUInt16LE(16));
    h = mix(h, b.readUInt16LE(18));
    h = mix(h, b.readUInt16LE(20));
    h = mix(h, b.readUInt16LE(22));
    h = mix(h, b.readUInt16LE(24));
    h = mix(h, b.readUInt16LE(26));
  } else if (code === 24) {
    h = mix(h, b.readUInt16LE(2));
    h = mix(h, b.readUInt32LE(4));
    h = mix(h, b.readUInt32LE(8));
    h = mix(h, b.readUInt16LE(12));
    h = mix(h, b.readUInt16LE(14));
  } else if (code === 25) {
    h = mix(h, b.readUInt16LE(2));
    h = mix(h, b.readUInt32LE(4));
    h = mix(h, b.readUInt16LE(8));
    h = mix(h, b.readUInt16LE(10));
  } else if (code === 26 || code === 27) {
    h = mix(h, b.readUInt16LE(2));
    h = mix(h, b.readUInt32LE(4));
    h = mix(h, b.readUInt32LE(8));
    h = mix(h, b[16]);
  } else if (code === 28) {
    h = mix(h, b.readUInt16LE(2));
    h = mix(h, b.readUInt32LE(4));
    h = mix(h, b.readUInt32LE(8));
    h = mix(h, b.readUInt32LE(12));
    h = mix(h, b[16]);
  } else if (code === 29) {
    h = mix(h, b.readUInt16LE(2));
    h = mix(h, b.readUInt32LE(4));
    h = mix(h, b.readUInt32LE(8));
    h = mix(h, b.readUInt32LE(12));
  } else if (code === 30) {
    h = mix(h, b.readUInt16LE(2));
    h = mix(h, b.readUInt32LE(4));
    h = mix(h, b.readUInt32LE(8));
    h = mix(h, b.readUInt32LE(12));
    h = mix(h, b.readUInt32LE(16));
    h = mix(h, b.readUInt32LE(20));
    h = mix(h, b.readUInt32LE(24));
  } else if (code === 31) {
    h = mix(h, b.readUInt16LE(2));
    h = mix(h, b.readUInt32LE(4));
    h = mix(h, b.readUInt32LE(8));
    h = mix(h, b.readUInt32LE(12));
    h = mix(h, b.readUInt32LE(16));
    h = mix(h, b.readUInt32LE(20));
  } else if (code === 32) {
    h = mix(h, b.readUInt16LE(2));
    h = mix(h, b.readUInt32LE(4));
    h = mix(h, b.readUInt32LE(8));
    h = mix(h, b[12] !== 0 ? 1 : 0);
    h = mix(h, b[13]);
  } else if (code === 33) {
    const fmt = b[1];
    h = mix(h, fmt);
    h = mix(h, b.readUInt16LE(2));
    h = mix(h, b.readUInt32LE(4));
    h = mix(h, b.readUInt32LE(8));
    if (fmt === 8) {
      h = foldBytes(h, b.subarray(12, 32));
    } else if (fmt === 16) {
      for (let i = 0; i < 10; i++) h = mix(h, b.readUInt16LE(12 + i * 2));
    } else if (fmt === 32) {
      for (let i = 0; i < 5; i++) h = mix(h, b.readUInt32LE(12 + i * 4));
    } else {
      throw new Error("bad ClientMessage format " + fmt);
    }
  } else if (code === 34) {
    h = mix(h, b.readUInt16LE(2));
    h = mix(h, b[4]);
    h = mix(h, b[5]);
    h = mix(h, b[6]);
  } else if (code === 35) {
    h = mix(h, b[1]);
    h = mix(h, b.readUInt16LE(2));
    h = mix(h, b.readUInt32LE(4));
    h = mix(h, b.readUInt16LE(8));
  } else {
    throw new Error("unexpected event code " + code);
  }
  return h;
}

function oracleFoldError(h, b) {
  h = mix(h, b[1]);
  h = mix(h, b.readUInt16LE(2));
  h = mix(h, b.readUInt32LE(4));
  h = mix(h, b.readUInt16LE(8));
  h = mix(h, b[10]);
  return h;
}

function oracleFoldReply(h, sub, b) {
  if (sub === 1) {
    h = mix(h, b[1]);
    h = mix(h, b.readUInt16LE(2));
    h = mix(h, b.readUInt32LE(4));
    h = mix(h, b.readUInt32LE(8));
    h = mix(h, b.readUInt16LE(12));
    h = mix(h, b.readUInt16LE(14));
    h = mix(h, b.readUInt16LE(16));
    h = mix(h, b.readUInt16LE(18));
    h = mix(h, b.readUInt16LE(20));
  } else if (sub === 2) {
    h = mix(h, b[1]);
    h = mix(h, b.readUInt16LE(2));
    h = mix(h, b.readUInt32LE(4));
    h = mix(h, b.readUInt32LE(8));
    h = mix(h, b.readUInt16LE(12));
    h = mix(h, b[14]);
    h = mix(h, b[15]);
    h = mix(h, b.readUInt32LE(16));
    h = mix(h, b.readUInt32LE(20));
    h = mix(h, b[24] !== 0 ? 1 : 0);
    h = mix(h, b[25] !== 0 ? 1 : 0);
    h = mix(h, b[26]);
    h = mix(h, b[27] !== 0 ? 1 : 0);
    h = mix(h, b.readUInt32LE(28));
    h = mix(h, b.readUInt32LE(32));
    h = mix(h, b.readUInt32LE(36));
    h = mix(h, b.readUInt16LE(40));
  } else if (sub === 3) {
    h = mix(h, b.readUInt16LE(2));
    h = mix(h, b.readUInt32LE(4));
    h = mix(h, b.readUInt32LE(8));
    h = mix(h, b.readUInt32LE(12));
    const n = b.readUInt16LE(16);
    for (let i = 0; i < n; i++) h = mix(h, b.readUInt32LE(32 + i * 4));
    h = mix(h, n);
  } else if (sub === 4) {
    const fmt = b[1];
    const vlen = b.readUInt32LE(16);
    const bytes = vlen * (fmt / 8);
    h = mix(h, fmt);
    h = mix(h, b.readUInt16LE(2));
    h = mix(h, b.readUInt32LE(4));
    h = mix(h, b.readUInt32LE(8));
    h = mix(h, b.readUInt32LE(12));
    h = mix(h, vlen);
    h = mix(h, bytes);
    h = foldBytes(h, b.subarray(32, 32 + bytes));
  } else if (sub === 5) {
    const n = b[1];
    h = mix(h, b.readUInt16LE(2));
    h = mix(h, b.readUInt32LE(4));
    let pos = 32;
    for (let i = 0; i < n; i++) {
      const sl = b[pos++];
      h = mix(h, sl);
      h = foldBytes(h, b.subarray(pos, pos + sl));
      pos += sl;
    }
    h = mix(h, n);
  } else if (sub === 6) {
    h = mix(h, b[1] !== 0 ? 1 : 0);
    h = mix(h, b.readUInt16LE(2));
    h = mix(h, b.readUInt32LE(4));
    h = mix(h, b.readUInt32LE(8));
    h = mix(h, b.readUInt32LE(12));
    h = mix(h, b.readUInt16LE(16));
    h = mix(h, b.readUInt16LE(18));
    h = mix(h, b.readUInt16LE(20));
    h = mix(h, b.readUInt16LE(22));
    h = mix(h, b.readUInt16LE(24));
  } else if (sub === 7) {
    h = mix(h, b.readUInt16LE(2));
    h = mix(h, b.readUInt32LE(4));
    h = mix(h, b.readUInt32LE(8));
  } else if (sub === 8) {
    const nl = b.readUInt16LE(8);
    h = mix(h, b.readUInt16LE(2));
    h = mix(h, b.readUInt32LE(4));
    h = mix(h, nl);
    h = foldBytes(h, b.subarray(32, 32 + nl));
  } else if (sub === 9) {
    h = mix(h, b.readUInt16LE(2));
    h = mix(h, b.readUInt32LE(4));
    h = mix(h, b[8] !== 0 ? 1 : 0);
    h = mix(h, b[9]);
    h = mix(h, b[10]);
    h = mix(h, b[11]);
  } else if (sub === 10) {
    const syms = b.readUInt32LE(4);
    h = mix(h, b[1]);
    h = mix(h, b.readUInt16LE(2));
    for (let i = 0; i < syms; i++) h = mix(h, b.readUInt32LE(32 + i * 4));
    h = mix(h, syms);
  }
  return h;
}

function oracleFoldRequest(h, b) {
  const major = b[0];
  h = mix(h, major);
  if (major === 1) {
    h = mix(h, b[1]);
    h = mix(h, b.readUInt32LE(4));
    h = mix(h, b.readUInt32LE(8));
    h = mix(h, b.readUInt16LE(12));
    h = mix(h, b.readUInt16LE(14));
    h = mix(h, b.readUInt16LE(16));
    h = mix(h, b.readUInt16LE(18));
    h = mix(h, b.readUInt16LE(20));
    h = mix(h, b.readUInt16LE(22));
    h = mix(h, b.readUInt32LE(24));
    const mask = b.readUInt32LE(28);
    h = mix(h, mask);
    const cnt = popcount32(mask & 0x7fff);
    for (let i = 0; i < cnt; i++) h = mix(h, b.readUInt32LE(32 + i * 4));
    h = mix(h, cnt);
  } else if (major === 2) {
    h = mix(h, b.readUInt32LE(4));
    const mask = b.readUInt32LE(8);
    h = mix(h, mask);
    const cnt = popcount32(mask & 0x7fff);
    for (let i = 0; i < cnt; i++) h = mix(h, b.readUInt32LE(12 + i * 4));
    h = mix(h, cnt);
  } else if (major === 8 || major === 10 || major === 14 || major === 15 || major === 60) {
    h = mix(h, b.readUInt32LE(4));
  } else if (major === 12) {
    h = mix(h, b.readUInt32LE(4));
    const mask = b.readUInt16LE(8);
    h = mix(h, mask);
    const cnt = popcount32(mask & 0x7f);
    for (let i = 0; i < cnt; i++) h = mix(h, b.readUInt32LE(12 + i * 4));
    h = mix(h, cnt);
  } else if (major === 16) {
    const nl = b.readUInt16LE(4);
    h = mix(h, b[1] !== 0 ? 1 : 0);
    h = mix(h, nl);
    h = foldBytes(h, b.subarray(8, 8 + nl));
  } else if (major === 18) {
    const fmt = b[16];
    const dlen = b.readUInt32LE(20);
    const bytes = dlen * (fmt / 8);
    h = mix(h, b[1]);
    h = mix(h, b.readUInt32LE(4));
    h = mix(h, b.readUInt32LE(8));
    h = mix(h, b.readUInt32LE(12));
    h = mix(h, fmt);
    h = mix(h, dlen);
    h = mix(h, bytes);
    h = foldBytes(h, b.subarray(24, 24 + bytes));
  } else if (major === 20) {
    h = mix(h, b[1] !== 0 ? 1 : 0);
    h = mix(h, b.readUInt32LE(4));
    h = mix(h, b.readUInt32LE(8));
    h = mix(h, b.readUInt32LE(12));
    h = mix(h, b.readUInt32LE(16));
    h = mix(h, b.readUInt32LE(20));
  } else if (major === 25) {
    h = mix(h, b[1] !== 0 ? 1 : 0);
    h = mix(h, b.readUInt32LE(4));
    h = mix(h, b.readUInt32LE(8));
    h = foldBytes(h, b.subarray(12, 44));
  } else if (major === 55) {
    h = mix(h, b.readUInt32LE(4));
    h = mix(h, b.readUInt32LE(8));
    const mask = b.readUInt32LE(12);
    h = mix(h, mask);
    const cnt = popcount32(mask & 0x007fffff);
    for (let i = 0; i < cnt; i++) h = mix(h, b.readUInt32LE(16 + i * 4));
    h = mix(h, cnt);
  } else if (major === 70) {
    h = mix(h, b.readUInt32LE(4));
    h = mix(h, b.readUInt32LE(8));
    const n = (b.length - 12) / 8;
    for (let i = 0; i < n; i++) {
      const p = 12 + i * 8;
      h = mix(h, b.readUInt16LE(p));
      h = mix(h, b.readUInt16LE(p + 2));
      h = mix(h, b.readUInt16LE(p + 4));
      h = mix(h, b.readUInt16LE(p + 6));
    }
    h = mix(h, n);
  } else if (major === 72) {
    h = mix(h, b[1]);
    h = mix(h, b.readUInt32LE(4));
    h = mix(h, b.readUInt32LE(8));
    h = mix(h, b.readUInt16LE(12));
    h = mix(h, b.readUInt16LE(14));
    h = mix(h, b.readUInt16LE(16));
    h = mix(h, b.readUInt16LE(18));
    h = mix(h, b[20]);
    h = mix(h, b[21]);
    const data = b.subarray(24);
    h = mix(h, data.length);
    h = foldBytes(h, data);
  } else if (major === 98) {
    const nl = b.readUInt16LE(4);
    h = mix(h, nl);
    h = foldBytes(h, b.subarray(8, 8 + nl));
  } else {
    throw new Error("unexpected request major " + major);
  }
  return h;
}

function oracleOneCall(stream) {
  let pos = 0;
  let h = FNV_OFFSET;
  let setupCnt = 0;
  let eventCnt = 0;
  let errorCnt = 0;
  let replyCnt = 0;
  let reqCnt = 0;

  while (pos < stream.length) {
    if (stream.length - pos < 6) return REJECTED;
    const kind = stream[pos];
    const sub = stream[pos + 1];
    const len = stream.readUInt32BE(pos + 2);
    pos += 6;
    if (len === 0 || len > stream.length - pos) return REJECTED;
    const blob = stream.subarray(pos, pos + len);
    pos += len;

    h = mix(h, kind);
    h = mix(h, sub);
    h = mix(h, len);
    if (kind === 0) {
      h = oracleFoldSetup(h, blob);
      setupCnt++;
    } else if (kind === 1) {
      h = oracleFoldEvent(h, blob);
      eventCnt++;
    } else if (kind === 2) {
      h = oracleFoldError(h, blob);
      errorCnt++;
    } else if (kind === 3) {
      h = oracleFoldReply(h, sub, blob);
      replyCnt++;
    } else if (kind === 4) {
      h = oracleFoldRequest(h, blob);
      reqCnt++;
    } else {
      return REJECTED;
    }
  }
  const total = setupCnt + eventCnt + errorCnt + replyCnt + reqCnt;
  if (setupCnt === 0 || total === 0) return REJECTED;
  h = mix(h, setupCnt);
  h = mix(h, eventCnt);
  h = mix(h, errorCnt);
  h = mix(h, replyCnt);
  h = mix(h, reqCnt);
  h = mix(h, total);
  return h === REJECTED ? (h ^ 1n) : h;
}

// ---------------------------------------------------------------------------
// 4. Generate `fixture.bin` (1 Setup + 1,500 X11 Wire Packets)
// ---------------------------------------------------------------------------
const rng = makeRng(0x11b1_0165);
const frames = [];

// Record 0: Setup block
const setupBlob = buildSetupBlock();
frames.push(frameRecord(0, 0, setupBlob));

// 1,500 X11 wire packets:
//   - 510 Events (all 33 core 32B events 2..=34 cycled 14x = 462 + 48 GeGenericEvent 35)
//   - 150 Errors (all 17 error codes)
//   - 440 Replies (44 each of the 10 core reply kinds 1..=10)
//   - 400 Requests (25 each of the 16 core request kinds 0..=15)
// Interleaved deterministically for realistic branch prediction behavior.
const schedule = [];
for (let i = 0; i < 462; i++) schedule.push({ kind: 1, sub: 0, code: 2 + (i % 33) });
for (let i = 0; i < 48; i++) schedule.push({ kind: 1, sub: 0, code: 35 });
for (let i = 0; i < 150; i++) schedule.push({ kind: 2, sub: 0 });
for (let i = 0; i < 440; i++) schedule.push({ kind: 3, sub: 1 + (i % 10) });
for (let i = 0; i < 400; i++) schedule.push({ kind: 4, sub: 0, reqIdx: i % 16 });

// Deterministic Fisher-Yates shuffle
for (let i = schedule.length - 1; i > 0; i--) {
  const j = rng.u32() % (i + 1);
  const tmp = schedule[i];
  schedule[i] = schedule[j];
  schedule[j] = tmp;
}

let seq = 1;
for (const item of schedule) {
  let blob;
  if (item.kind === 1) blob = buildEvent(item.code, rng, seq++);
  else if (item.kind === 2) blob = buildError(rng, seq++);
  else if (item.kind === 3) blob = buildReply(item.sub, rng, seq++);
  else blob = buildRequest(item.reqIdx, rng);
  frames.push(frameRecord(item.kind, item.sub, blob));
}

const out = Buffer.concat(frames);
fs.writeFileSync(OUT_PATH, out);

const sha = crypto.createHash("sha256").update(out).digest("hex");
const cs = oracleOneCall(out);
console.log(`Generated ${OUT_PATH}`);
console.log(`  Records:   1 Setup (${setupBlob.length} B) + ${schedule.length} X11 wire packets = ${frames.length} records`);
console.log(`  Size:      ${out.length} bytes (${(out.length / 1024).toFixed(2)} KiB)`);
console.log(`  SHA-256:   ${sha}`);
console.log(`  Oracle CS: 0x${cs.toString(16).padStart(16, "0")} (${cs.toString(10)})`);

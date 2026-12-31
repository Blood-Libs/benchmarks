#!/usr/bin/env node
// Deterministic Tiled TMX fixture generator & independent FNV-1a 64-bit wire oracle
// for benchmark 168-tiled-tmx (Blood tiled_tmx v0.1.0 vs Rust tiled 0.16.1).
//
// Produces fixture.bin (~160-260 KiB) containing 6 complete TMX 1.10 maps framed as
//   (len: u32_be, tmx_xml_bytes[len])
// exercising CSV, Base64 raw, Base64+Zlib, Base64+Gzip, finite & infinite (<chunk>)
// tile layers, Orthogonal/Isometric/Staggered orientations, embedded tilesets with
// animations & collision objectgroups, all 4 layer kinds (including nested <group>),
// Rect/Ellipse/Point/Polygon/Polyline/Text/Tile objects, and typed custom properties.

import { writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { deflateSync, gzipSync } from "node:zlib";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(HERE, "fixture.bin");

// ---------------------------------------------------------------------------
// Deterministic PRNG (xorshift64*)
// ---------------------------------------------------------------------------

class Rng {
  constructor(seed) {
    this.state = BigInt(seed) & 0xffffffffffffffffn;
  }
  nextU64() {
    let x = this.state;
    x ^= x >> 12n;
    x ^= (x << 25n) & 0xffffffffffffffffn;
    x ^= x >> 27n;
    this.state = x;
    return (x * 0x2545f4914f6cdd1dn) & 0xffffffffffffffffn;
  }
  nextU32() {
    return Number(this.nextU64() & 0xffffffffn);
  }
  pick(n) {
    return this.nextU32() % n;
  }
}

// ---------------------------------------------------------------------------
// Independent FNV-1a 64-bit Oracle (bit-exact with Blood & Rust kernels)
// ---------------------------------------------------------------------------

const FNV_OFFSET = 0xcbf29ce484222325n;
const FNV_PRIME = 0x0100000001b3n;
const MASK64 = 0xffffffffffffffffn;
const REJECTED = 0xdeadbeefdeadbeefn;

const FLIP_H = 0x80000000;
const FLIP_V = 0x40000000;
const FLIP_D = 0x20000000;
const GID_MASK = 0x0fffffff;

const f32Buf = new ArrayBuffer(4);
const f32View = new DataView(f32Buf);

function f32Bits(v) {
  const f = Math.fround(v);
  if (f === 0) return 0n;
  f32View.setFloat32(0, f, true);
  return BigInt(f32View.getUint32(0, true));
}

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
  h = mix(h, b.length);
  return foldBytes(h, b);
}

function foldF32(h, v) {
  return mix(h, f32Bits(v));
}

function argbU32(c) {
  return (((c.a & 0xff) << 24) | ((c.r & 0xff) << 16) | ((c.g & 0xff) << 8) | (c.b & 0xff)) >>> 0;
}

function foldColorOpt(h, c) {
  if (!c) return mix(h, 0);
  h = mix(h, 1);
  return mix(h, argbU32(c));
}

function compareUtf8(a, b) {
  const ba = Buffer.from(a, "utf8");
  const bb = Buffer.from(b, "utf8");
  return Buffer.compare(ba, bb);
}

function foldPropVal(h, v) {
  switch (v.kind) {
    case "bool":
      return mix(mix(h, 1), v.val ? 1 : 0);
    case "int":
      return mix(mix(h, 2), v.val >>> 0);
    case "float":
      return foldF32(mix(h, 3), v.val);
    case "color":
      return mix(mix(h, 4), argbU32(v.val));
    case "string":
      return foldStr(mix(h, 5), v.val);
    case "file":
      return foldStr(mix(h, 6), v.val);
    case "object":
      return mix(mix(h, 7), v.val >>> 0);
    case "class":
      h = foldStr(mix(h, 8), v.propertyType);
      return foldProperties(h, v.properties);
    case "list":
      h = mix(mix(h, 9), v.items.length);
      for (const item of v.items) {
        h = foldPropVal(h, item);
      }
      return h;
    default:
      throw new Error(`Unknown prop kind ${v.kind}`);
  }
}

function foldProperties(h, props) {
  const sorted = [...props].sort((a, b) => compareUtf8(a.name, b.name));
  h = mix(h, sorted.length);
  for (const p of sorted) {
    h = foldStr(h, p.name);
    h = foldPropVal(h, p.value);
  }
  return h;
}

function resolveGid(raw, firstGids) {
  const u = raw >>> 0;
  const gid = (u & GID_MASK) >>> 0;
  if (gid === 0) return null;
  for (let i = firstGids.length - 1; i >= 0; i--) {
    if (firstGids[i] > 0 && firstGids[i] <= gid) {
      return {
        tilesetIndex: i,
        id: (gid - firstGids[i]) >>> 0,
        flipH: (u & FLIP_H) !== 0,
        flipV: (u & FLIP_V) !== 0,
        flipD: (u & FLIP_D) !== 0,
      };
    }
  }
  return null;
}

function packTile(t) {
  if (!t) return 0n;
  return (
    (1n << 63n) |
    (BigInt(t.tilesetIndex) << 40n) |
    (BigInt(t.id) << 4n) |
    (t.flipH ? 4n : 0n) |
    (t.flipV ? 2n : 0n) |
    (t.flipD ? 1n : 0n)
  );
}

const ORIENTATION_CODE = {
  orthogonal: 0,
  isometric: 1,
  staggered: 2,
  hexagonal: 3,
  oblique: 4,
};

const RENDERORDER_CODE = {
  "right-down": 0,
  "right-up": 1,
  "left-down": 2,
  "left-up": 3,
};

function foldLayers(h, layers, firstGids) {
  h = mix(h, layers.length);
  for (const layer of layers) {
    h = mix(h, layer.id >>> 0);
    h = foldStr(h, layer.name);
    h = mix(h, layer.visible ? 1 : 0);
    h = foldF32(h, layer.opacity);
    h = foldF32(h, layer.offsetX);
    h = foldF32(h, layer.offsetY);
    h = foldProperties(h, layer.properties);

    if (layer.kind === "tile_finite") {
      h = mix(h, 1);
      h = mix(h, 1);
      h = mix(h, layer.width >>> 0);
      h = mix(h, layer.height >>> 0);
      for (let i = 0; i < layer.gids.length; i++) {
        const t = resolveGid(layer.gids[i], firstGids);
        h = mix(h, packTile(t));
      }
    } else if (layer.kind === "tile_infinite") {
      h = mix(h, 1);
      h = mix(h, 2);
      const entries = [];
      for (const ch of layer.chunks) {
        for (let row = 0; row < ch.height; row++) {
          for (let col = 0; col < ch.width; col++) {
            const raw = ch.gids[row * ch.width + col];
            const t = resolveGid(raw, firstGids);
            if (t) {
              entries.push({ x: ch.x + col, y: ch.y + row, packed: packTile(t) });
            }
          }
        }
      }
      entries.sort((a, b) => (a.y !== b.y ? a.y - b.y : a.x - b.x));
      h = mix(h, entries.length);
      for (const e of entries) {
        h = mix(h, e.x >>> 0);
        h = mix(h, e.y >>> 0);
        h = mix(h, e.packed);
      }
    } else if (layer.kind === "objectgroup") {
      h = mix(h, 2);
      h = foldColorOpt(h, layer.color);
      h = mix(h, layer.drawOrder === "index" ? 1 : 0);
      h = mix(h, layer.objects.length);
      for (const obj of layer.objects) {
        h = mix(h, obj.id >>> 0);
        h = foldStr(h, obj.name);
        h = foldStr(h, obj.userType);
        h = foldF32(h, obj.x);
        h = foldF32(h, obj.y);
        h = foldF32(h, obj.rotation);
        h = mix(h, obj.visible ? 1 : 0);
        if (obj.gid !== undefined) {
          const ot = resolveGid(obj.gid, firstGids);
          h = mix(h, packTile(ot));
        } else {
          h = mix(h, 0);
        }
        switch (obj.shape.kind) {
          case "rect":
            h = foldF32(foldF32(mix(h, 1), obj.shape.width), obj.shape.height);
            break;
          case "ellipse":
            h = foldF32(foldF32(mix(h, 2), obj.shape.width), obj.shape.height);
            break;
          case "point":
            h = mix(h, 3);
            break;
          case "polygon":
            h = mix(mix(h, 4), obj.shape.points.length);
            for (const [px, py] of obj.shape.points) {
              h = foldF32(foldF32(h, px), py);
            }
            break;
          case "polyline":
            h = mix(mix(h, 5), obj.shape.points.length);
            for (const [px, py] of obj.shape.points) {
              h = foldF32(foldF32(h, px), py);
            }
            break;
          case "text":
            h = mix(h, 6);
            h = foldF32(h, obj.shape.width);
            h = foldF32(h, obj.shape.height);
            h = foldStr(h, obj.shape.fontFamily);
            h = mix(h, obj.shape.pixelSize >>> 0);
            h = foldStr(h, obj.shape.text);
            break;
          default:
            throw new Error(`Unsupported shape ${obj.shape.kind}`);
        }
        h = foldProperties(h, obj.properties);
      }
    } else if (layer.kind === "imagelayer") {
      h = mix(h, 3);
      h = mix(h, layer.repeatX ? 1 : 0);
      h = mix(h, layer.repeatY ? 1 : 0);
      if (layer.image) {
        h = mix(h, 1);
        h = foldStr(h, layer.image.source);
        h = mix(h, layer.image.width >>> 0);
        h = mix(h, layer.image.height >>> 0);
      } else {
        h = mix(h, 0);
      }
    } else if (layer.kind === "group") {
      h = mix(h, 4);
      h = foldLayers(h, layer.layers, firstGids);
    }
  }
  return h;
}

function foldMapOracle(h, map) {
  const firstGids = map.tilesets.map((ts) => ts.firstgid);
  h = foldStr(h, map.version);
  h = mix(h, ORIENTATION_CODE[map.orientation]);
  h = mix(h, RENDERORDER_CODE[map.renderorder]);
  h = mix(h, map.width >>> 0);
  h = mix(h, map.height >>> 0);
  h = mix(h, map.tilewidth >>> 0);
  h = mix(h, map.tileheight >>> 0);
  h = mix(h, map.infinite ? 1 : 0);
  h = foldColorOpt(h, map.backgroundcolor);
  h = foldProperties(h, map.properties);

  h = mix(h, map.tilesets.length);
  for (const ts of map.tilesets) {
    h = foldStr(h, ts.name);
    h = mix(h, ts.tilewidth >>> 0);
    h = mix(h, ts.tileheight >>> 0);
    h = mix(h, ts.spacing >>> 0);
    h = mix(h, ts.margin >>> 0);
    h = mix(h, ts.tilecount >>> 0);
    h = mix(h, ts.columns >>> 0);
    if (ts.image) {
      h = mix(h, 1);
      h = foldStr(h, ts.image.source);
      h = mix(h, ts.image.width >>> 0);
      h = mix(h, ts.image.height >>> 0);
    } else {
      h = mix(h, 0);
    }
    h = foldProperties(h, ts.properties);
    // Explicit animated/collision/property tiles in ascending id order
    const explicit = [...ts.tiles].sort((a, b) => a.id - b.id);
    h = mix(h, explicit.length);
    for (const td of explicit) {
      h = mix(h, td.id >>> 0);
      if (td.animation) {
        h = mix(mix(h, 1), td.animation.length);
        for (const f of td.animation) {
          h = mix(mix(h, f.tileid >>> 0), f.duration >>> 0);
        }
      } else {
        h = mix(h, 0);
      }
      if (td.collision) {
        h = mix(mix(h, 1), td.collision.length);
      } else {
        h = mix(h, 0);
      }
      h = foldProperties(h, td.properties);
    }
  }

  h = foldLayers(h, map.layers, firstGids);
  return h;
}

// ---------------------------------------------------------------------------
// Canonical TMX 1.10 XML Serializer (100% readable by Tiled & tiled 0.16.1)
// ---------------------------------------------------------------------------

function escXml(s) {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function fmtHex2(n) {
  return (n & 0xff).toString(16).padStart(2, "0");
}

function fmtColor(c) {
  if (c.a === 255) return `#${fmtHex2(c.r)}${fmtHex2(c.g)}${fmtHex2(c.b)}`;
  return `#${fmtHex2(c.a)}${fmtHex2(c.r)}${fmtHex2(c.g)}${fmtHex2(c.b)}`;
}

function fmtNum(n) {
  return Number.isInteger(n) ? String(n) : String(Math.fround(n));
}

function serializePropEntry(tag, name, val, indent) {
  const pad = " ".repeat(indent);
  const nameAttr = name !== null ? ` name="${escXml(name)}"` : "";
  switch (val.kind) {
    case "string":
      return `${pad}<${tag}${nameAttr} value="${escXml(val.val)}"/>\n`;
    case "int":
      return `${pad}<${tag}${nameAttr} type="int" value="${val.val}"/>\n`;
    case "float":
      return `${pad}<${tag}${nameAttr} type="float" value="${fmtNum(val.val)}"/>\n`;
    case "bool":
      return `${pad}<${tag}${nameAttr} type="bool" value="${val.val ? "true" : "false"}"/>\n`;
    case "color":
      return `${pad}<${tag}${nameAttr} type="color" value="${fmtColor(val.val)}"/>\n`;
    case "file":
      return `${pad}<${tag}${nameAttr} type="file" value="${escXml(val.val)}"/>\n`;
    case "object":
      return `${pad}<${tag}${nameAttr} type="object" value="${val.val}"/>\n`;
    case "class": {
      const pt = val.propertyType ? ` propertytype="${escXml(val.propertyType)}"` : "";
      if (val.properties.length === 0) {
        return `${pad}<${tag}${nameAttr} type="class"${pt}/>\n`;
      }
      return (
        `${pad}<${tag}${nameAttr} type="class"${pt}>\n` +
        serializeProperties(val.properties, indent + 1) +
        `${pad}</${tag}>\n`
      );
    }
    case "list": {
      if (val.items.length === 0) return `${pad}<${tag}${nameAttr} type="list"/>\n`;
      let out = `${pad}<${tag}${nameAttr} type="list">\n`;
      for (const item of val.items) {
        out += serializePropEntry("item", null, item, indent + 1);
      }
      out += `${pad}</${tag}>\n`;
      return out;
    }
    default:
      throw new Error(`Unknown prop kind ${val.kind}`);
  }
}

function serializeProperties(props, indent) {
  if (props.length === 0) return "";
  const pad = " ".repeat(indent);
  let out = `${pad}<properties>\n`;
  for (const p of props) {
    out += serializePropEntry("property", p.name, p.value, indent + 1);
  }
  out += `${pad}</properties>\n`;
  return out;
}

function encodeTileGrid(gids, width, encoding, compression) {
  if (encoding === "csv") {
    const rows = [];
    for (let i = 0; i < gids.length; i += width) {
      rows.push(gids.slice(i, i + width).join(","));
    }
    return rows.join(",\n") + "\n";
  }
  const raw = Buffer.alloc(gids.length * 4);
  for (let i = 0; i < gids.length; i++) {
    raw.writeUInt32LE(gids[i] >>> 0, i * 4);
  }
  if (compression === "none") {
    return raw.toString("base64") + "\n";
  }
  if (compression === "zlib") {
    return deflateSync(raw, { level: 6 }).toString("base64") + "\n";
  }
  if (compression === "gzip") {
    return gzipSync(raw, { level: 6 }).toString("base64") + "\n";
  }
  throw new Error(`Unsupported compression ${compression}`);
}

function serializeObject(obj, indent) {
  const pad = " ".repeat(indent);
  let attrs = ` id="${obj.id}"`;
  if (obj.name) attrs += ` name="${escXml(obj.name)}"`;
  if (obj.userType) attrs += ` type="${escXml(obj.userType)}"`;
  if (obj.gid !== undefined) attrs += ` gid="${obj.gid >>> 0}"`;
  attrs += ` x="${fmtNum(obj.x)}" y="${fmtNum(obj.y)}"`;
  if (obj.shape.kind === "rect" || obj.shape.kind === "ellipse" || obj.shape.kind === "text") {
    if (obj.shape.width !== 0) attrs += ` width="${fmtNum(obj.shape.width)}"`;
    if (obj.shape.height !== 0) attrs += ` height="${fmtNum(obj.shape.height)}"`;
  }
  if (obj.rotation !== 0) attrs += ` rotation="${fmtNum(obj.rotation)}"`;
  if (!obj.visible) attrs += ` visible="0"`;

  const hasShape = obj.shape.kind !== "rect";
  if (!hasShape && obj.properties.length === 0) {
    return `${pad}<object${attrs}/>\n`;
  }
  let out = `${pad}<object${attrs}>\n`;
  out += serializeProperties(obj.properties, indent + 1);
  const p2 = " ".repeat(indent + 1);
  if (obj.shape.kind === "ellipse") {
    out += `${p2}<ellipse/>\n`;
  } else if (obj.shape.kind === "point") {
    out += `${p2}<point/>\n`;
  } else if (obj.shape.kind === "polygon") {
    const pts = obj.shape.points.map(([x, y]) => `${fmtNum(x)},${fmtNum(y)}`).join(" ");
    out += `${p2}<polygon points="${pts}"/>\n`;
  } else if (obj.shape.kind === "polyline") {
    const pts = obj.shape.points.map(([x, y]) => `${fmtNum(x)},${fmtNum(y)}`).join(" ");
    out += `${p2}<polyline points="${pts}"/>\n`;
  } else if (obj.shape.kind === "text") {
    out += `${p2}<text fontfamily="${escXml(obj.shape.fontFamily)}" pixelsize="${obj.shape.pixelSize}">${escXml(obj.shape.text)}</text>\n`;
  }
  out += `${pad}</object>\n`;
  return out;
}

function serializeLayer(layer, indent) {
  const pad = " ".repeat(indent);
  let common = ` id="${layer.id}" name="${escXml(layer.name)}"`;
  if (!layer.visible) common += ` visible="0"`;
  if (layer.opacity !== 1) common += ` opacity="${fmtNum(layer.opacity)}"`;
  if (layer.offsetX !== 0) common += ` offsetx="${fmtNum(layer.offsetX)}"`;
  if (layer.offsetY !== 0) common += ` offsety="${fmtNum(layer.offsetY)}"`;

  if (layer.kind === "tile_finite") {
    const compAttr = layer.compression !== "none" ? ` compression="${layer.compression}"` : "";
    let out = `${pad}<layer${common} width="${layer.width}" height="${layer.height}">\n`;
    out += serializeProperties(layer.properties, indent + 1);
    out += `${pad} <data encoding="${layer.encoding}"${compAttr}>\n`;
    out += encodeTileGrid(layer.gids, layer.width, layer.encoding, layer.compression);
    out += `${pad} </data>\n`;
    out += `${pad}</layer>\n`;
    return out;
  }
  if (layer.kind === "tile_infinite") {
    const compAttr = layer.compression !== "none" ? ` compression="${layer.compression}"` : "";
    let out = `${pad}<layer${common} width="${layer.width}" height="${layer.height}">\n`;
    out += serializeProperties(layer.properties, indent + 1);
    out += `${pad} <data encoding="${layer.encoding}"${compAttr}>\n`;
    for (const ch of layer.chunks) {
      out += `${pad}  <chunk x="${ch.x}" y="${ch.y}" width="${ch.width}" height="${ch.height}">\n`;
      out += encodeTileGrid(ch.gids, ch.width, layer.encoding, layer.compression);
      out += `${pad}  </chunk>\n`;
    }
    out += `${pad} </data>\n`;
    out += `${pad}</layer>\n`;
    return out;
  }
  if (layer.kind === "objectgroup") {
    let extra = "";
    if (layer.color) extra += ` color="${fmtColor(layer.color)}"`;
    if (layer.drawOrder !== "topdown") extra += ` draworder="${layer.drawOrder}"`;
    let out = `${pad}<objectgroup${common}${extra}>\n`;
    out += serializeProperties(layer.properties, indent + 1);
    for (const obj of layer.objects) {
      out += serializeObject(obj, indent + 1);
    }
    out += `${pad}</objectgroup>\n`;
    return out;
  }
  if (layer.kind === "imagelayer") {
    let extra = "";
    if (layer.repeatX) extra += ` repeatx="1"`;
    if (layer.repeatY) extra += ` repeaty="1"`;
    let out = `${pad}<imagelayer${common}${extra}>\n`;
    out += serializeProperties(layer.properties, indent + 1);
    if (layer.image) {
      out += `${pad} <image source="${escXml(layer.image.source)}" width="${layer.image.width}" height="${layer.image.height}"/>\n`;
    }
    out += `${pad}</imagelayer>\n`;
    return out;
  }
  if (layer.kind === "group") {
    let out = `${pad}<group${common}>\n`;
    out += serializeProperties(layer.properties, indent + 1);
    for (const child of layer.layers) {
      out += serializeLayer(child, indent + 1);
    }
    out += `${pad}</group>\n`;
    return out;
  }
  throw new Error(`Unknown layer kind ${layer.kind}`);
}

function serializeMap(map) {
  let attrs = ` version="${escXml(map.version)}" tiledversion="1.11.0" orientation="${map.orientation}" renderorder="${map.renderorder}"`;
  attrs += ` width="${map.width}" height="${map.height}" tilewidth="${map.tilewidth}" tileheight="${map.tileheight}"`;
  attrs += ` infinite="${map.infinite ? 1 : 0}"`;
  if (map.staggeraxis) attrs += ` staggeraxis="${map.staggeraxis}"`;
  if (map.staggerindex) attrs += ` staggerindex="${map.staggerindex}"`;
  if (map.backgroundcolor) attrs += ` backgroundcolor="${fmtColor(map.backgroundcolor)}"`;

  let out = `<?xml version="1.0" encoding="UTF-8"?>\n<map${attrs}>\n`;
  out += serializeProperties(map.properties, 1);
  for (const ts of map.tilesets) {
    let ta = ` firstgid="${ts.firstgid}" name="${escXml(ts.name)}" tilewidth="${ts.tilewidth}" tileheight="${ts.tileheight}"`;
    if (ts.spacing) ta += ` spacing="${ts.spacing}"`;
    if (ts.margin) ta += ` margin="${ts.margin}"`;
    ta += ` tilecount="${ts.tilecount}" columns="${ts.columns}"`;
    out += ` <tileset${ta}>\n`;
    out += serializeProperties(ts.properties, 2);
    if (ts.image) {
      out += `  <image source="${escXml(ts.image.source)}" width="${ts.image.width}" height="${ts.image.height}"/>\n`;
    }
    for (const td of ts.tiles) {
      out += `  <tile id="${td.id}">\n`;
      out += serializeProperties(td.properties, 3);
      if (td.collision) {
        out += `   <objectgroup draworder="index">\n`;
        for (const co of td.collision) {
          out += serializeObject(co, 4);
        }
        out += `   </objectgroup>\n`;
      }
      if (td.animation) {
        out += `   <animation>\n`;
        for (const fr of td.animation) {
          out += `    <frame tileid="${fr.tileid}" duration="${fr.duration}"/>\n`;
        }
        out += `   </animation>\n`;
      }
      out += `  </tile>\n`;
    }
    out += ` </tileset>\n`;
  }
  for (const layer of map.layers) {
    out += serializeLayer(layer, 1);
  }
  out += `</map>\n`;
  return Buffer.from(out, "utf8");
}

// ---------------------------------------------------------------------------
// Procedural Map Builders (6 Rich Realistic Maps)
// ---------------------------------------------------------------------------

function makeTileGrid(rng, w, h, firstGids, counts, densityPct, flipPct) {
  const gids = new Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = y * w + x;
      // Smooth spatial runs + structured patterns so zlib/gzip reflect real Tiled maps
      const region = ((x >> 2) + (y >> 2) * 3) % firstGids.length;
      if (rng.pick(100) >= densityPct) {
        gids[idx] = 0;
        continue;
      }
      const tsIdx = region;
      const localId = (rng.pick(4) === 0 ? rng.pick(counts[tsIdx]) : ((x >> 1) + (y >> 1)) % counts[tsIdx]);
      let raw = (firstGids[tsIdx] + localId) >>> 0;
      if (rng.pick(100) < flipPct) {
        const f = rng.pick(7) + 1;
        if (f & 1) raw = (raw | FLIP_H) >>> 0;
        if (f & 2) raw = (raw | FLIP_V) >>> 0;
        if (f & 4) raw = (raw | FLIP_D) >>> 0;
      }
      gids[idx] = raw;
    }
  }
  return gids;
}

function makeObjects(rng, baseId, count, firstGids, maxX, maxY) {
  const objs = [];
  for (let i = 0; i < count; i++) {
    const id = baseId + i;
    const x = (rng.pick(maxX) * 4) + (rng.pick(4) * 0.25);
    const y = (rng.pick(maxY) * 4) + (rng.pick(4) * 0.25);
    const rot = [0, 0, 0, 15, 45, 90, 180][rng.pick(7)];
    const kindIdx = i % 7;
    let shape;
    let gid = undefined;
    if (kindIdx === 0) {
      shape = { kind: "rect", width: 16 + rng.pick(4) * 8, height: 16 + rng.pick(4) * 8 };
    } else if (kindIdx === 1) {
      shape = { kind: "ellipse", width: 24 + rng.pick(3) * 8, height: 16 + rng.pick(3) * 8 };
    } else if (kindIdx === 2) {
      shape = { kind: "point" };
    } else if (kindIdx === 3) {
      shape = { kind: "polygon", points: [[0, 0], [32, 0], [40, 24], [8, 32], [-8, 16]] };
    } else if (kindIdx === 4) {
      shape = { kind: "polyline", points: [[0, 0], [16, -8], [32, 12], [64, 4]] };
    } else if (kindIdx === 5) {
      shape = {
        kind: "text",
        width: 96,
        height: 24,
        fontFamily: i % 2 === 0 ? "sans-serif" : "Monospace",
        pixelSize: 12 + (i % 4) * 2,
        text: `Zone #${id} & Marker`,
      };
    } else {
      shape = { kind: "rect", width: 32, height: 32 };
      const fg = firstGids[i % firstGids.length];
      gid = ((fg + (i % 12)) | (i % 2 === 0 ? FLIP_H : 0)) >>> 0;
    }
    const props = [
      { name: "weight", value: { kind: "float", val: 0.5 + (i % 5) * 0.25 } },
      { name: "active", value: { kind: "bool", val: i % 3 !== 0 } },
      { name: "tier", value: { kind: "int", val: (i % 9) - 2 } },
    ];
    if (i % 4 === 0) {
      props.push({ name: "tag", value: { kind: "string", val: `entity_${id}` } });
      props.push({ name: "tint", value: { kind: "color", val: { a: 255, r: (i * 29) & 0xff, g: 128, b: 64 } } });
    }
    objs.push({
      id,
      name: `obj_${id}`,
      userType: ["trigger", "npc", "loot", "waypoint"][i % 4],
      x,
      y,
      rotation: rot,
      visible: i % 9 !== 0,
      gid,
      shape,
      properties: props,
    });
  }
  return objs;
}

function buildMaps() {
  const rng = new Rng(0x1680_711e_d000_0001n);
  const maps = [];

  // Map 0: Orthogonal Overworld (64x48, CSV)
  {
    const firstGids = [1, 65];
    const counts = [64, 32];
    maps.push({
      version: "1.10",
      orientation: "orthogonal",
      renderorder: "right-down",
      width: 64,
      height: 48,
      tilewidth: 32,
      tileheight: 32,
      infinite: false,
      backgroundcolor: { a: 255, r: 0x1e, g: 0x29, b: 0x3b },
      properties: [
        { name: "biome", value: { kind: "string", val: "overworld & plains" } },
        { name: "difficulty", value: { kind: "int", val: 2 } },
        { name: "gravity", value: { kind: "float", val: 9.75 } },
        { name: "pvp", value: { kind: "bool", val: false } },
        { name: "ambient", value: { kind: "color", val: { a: 0xcc, r: 0x22, g: 0x44, b: 0x88 } } },
        { name: "music", value: { kind: "file", val: "audio/overworld.ogg" } },
        { name: "spawn_id", value: { kind: "object", val: 100 } },
        {
          name: "weather",
          value: {
            kind: "class",
            propertyType: "WeatherCfg",
            properties: [
              { name: "rain", value: { kind: "bool", val: true } },
              { name: "wind", value: { kind: "float", val: 1.25 } },
            ],
          },
        },
      ],
      tilesets: [
        {
          firstgid: 1,
          name: "overworld_tiles",
          tilewidth: 32,
          tileheight: 32,
          spacing: 1,
          margin: 2,
          tilecount: 64,
          columns: 8,
          image: { source: "overworld.png", width: 267, height: 267 },
          properties: [{ name: "atlas", value: { kind: "string", val: "primary" } }],
          tiles: [
            {
              id: 3,
              properties: [{ name: "liquid", value: { kind: "bool", val: true } }],
              animation: [
                { tileid: 3, duration: 120 },
                { tileid: 4, duration: 120 },
                { tileid: 5, duration: 120 },
              ],
              collision: null,
            },
            {
              id: 12,
              properties: [{ name: "solid", value: { kind: "bool", val: true } }],
              animation: null,
              collision: [
                {
                  id: 1, name: "box", userType: "", x: 0, y: 0, rotation: 0, visible: true,
                  shape: { kind: "rect", width: 32, height: 32 }, properties: [],
                },
              ],
            },
          ],
        },
        {
          firstgid: 65,
          name: "structures_tiles",
          tilewidth: 32,
          tileheight: 32,
          spacing: 0,
          margin: 0,
          tilecount: 32,
          columns: 8,
          image: { source: "structures.png", width: 256, height: 128 },
          properties: [],
          tiles: [],
        },
      ],
      layers: [
        {
          kind: "tile_finite", id: 1, name: "Ground", visible: true, opacity: 1.0, offsetX: 0, offsetY: 0,
          width: 64, height: 48, encoding: "csv", compression: "none",
          gids: makeTileGrid(rng, 64, 48, firstGids, counts, 92, 18),
          properties: [{ name: "z", value: { kind: "int", val: 0 } }],
        },
        {
          kind: "tile_finite", id: 2, name: "Decor", visible: true, opacity: 0.75, offsetX: 0, offsetY: -4,
          width: 64, height: 48, encoding: "csv", compression: "none",
          gids: makeTileGrid(rng, 64, 48, firstGids, counts, 35, 25),
          properties: [],
        },
        {
          kind: "objectgroup", id: 3, name: "WorldObjects", visible: true, opacity: 1.0, offsetX: 0, offsetY: 0,
          color: { a: 255, r: 0xf5, g: 0x9e, b: 0x0b }, drawOrder: "index",
          objects: makeObjects(rng, 100, 24, firstGids, 400, 300),
          properties: [{ name: "interactive", value: { kind: "bool", val: true } }],
        },
        {
          kind: "imagelayer", id: 4, name: "SkyBackdrop", visible: true, opacity: 0.5, offsetX: 0, offsetY: -16,
          repeatX: true, repeatY: false,
          image: { source: "sky_clouds.png", width: 1024, height: 512 },
          properties: [],
        },
      ],
    });
  }

  // Map 1: Dungeon Citadel (80x60, Base64 raw + nested GroupLayer)
  {
    const firstGids = [1, 49];
    const counts = [48, 32];
    maps.push({
      version: "1.10",
      orientation: "orthogonal",
      renderorder: "right-down",
      width: 80,
      height: 60,
      tilewidth: 16,
      tileheight: 16,
      infinite: false,
      backgroundcolor: { a: 255, r: 0x09, g: 0x0d, b: 0x16 },
      properties: [
        { name: "zone", value: { kind: "string", val: "citadel" } },
        { name: "floor", value: { kind: "int", val: -3 } },
      ],
      tilesets: [
        {
          firstgid: 1,
          name: "dungeon_stone",
          tilewidth: 16,
          tileheight: 16,
          spacing: 0,
          margin: 0,
          tilecount: 48,
          columns: 8,
          image: { source: "dungeon_stone.png", width: 128, height: 96 },
          properties: [],
          tiles: [],
        },
        {
          firstgid: 49,
          name: "dungeon_props",
          tilewidth: 16,
          tileheight: 16,
          spacing: 0,
          margin: 0,
          tilecount: 32,
          columns: 8,
          image: { source: "dungeon_props.png", width: 128, height: 64 },
          properties: [],
          tiles: [
            {
              id: 2,
              properties: [{ name: "light", value: { kind: "float", val: 4.5 } }],
              animation: [{ tileid: 2, duration: 100 }, { tileid: 3, duration: 100 }],
              collision: null,
            },
          ],
        },
      ],
      layers: [
        {
          kind: "tile_finite", id: 1, name: "Floor", visible: true, opacity: 1.0, offsetX: 0, offsetY: 0,
          width: 80, height: 60, encoding: "base64", compression: "none",
          gids: makeTileGrid(rng, 80, 60, firstGids, counts, 95, 12),
          properties: [],
        },
        {
          kind: "tile_finite", id: 2, name: "Walls", visible: true, opacity: 1.0, offsetX: 0, offsetY: 0,
          width: 80, height: 60, encoding: "base64", compression: "none",
          gids: makeTileGrid(rng, 80, 60, firstGids, counts, 45, 20),
          properties: [],
        },
        {
          kind: "group", id: 3, name: "DungeonSecrets", visible: true, opacity: 1.0, offsetX: 8, offsetY: 8,
          properties: [{ name: "hidden", value: { kind: "bool", val: true } }],
          layers: [
            {
              kind: "objectgroup", id: 4, name: "Traps", visible: true, opacity: 1.0, offsetX: 0, offsetY: 0,
              color: { a: 255, r: 0xef, g: 0x44, b: 0x44 }, drawOrder: "topdown",
              objects: makeObjects(rng, 200, 16, firstGids, 300, 220),
              properties: [],
            },
            {
              kind: "imagelayer", id: 5, name: "TorchGlow", visible: true, opacity: 0.25, offsetX: 4, offsetY: 4,
              repeatX: false, repeatY: false,
              image: { source: "glow_overlay.png", width: 512, height: 512 },
              properties: [],
            },
          ],
        },
      ],
    });
  }

  // Map 2: Isometric Kingdom (64x64, 3 Base64+Zlib layers)
  {
    const firstGids = [1, 33];
    const counts = [32, 32];
    maps.push({
      version: "1.10",
      orientation: "isometric",
      renderorder: "right-down",
      width: 64,
      height: 64,
      tilewidth: 64,
      tileheight: 32,
      infinite: false,
      backgroundcolor: { a: 255, r: 0x0f, g: 0x17, b: 0x2a },
      properties: [
        { name: "kingdom", value: { kind: "string", val: "Valoria" } },
        { name: "tax_rate", value: { kind: "float", val: 0.125 } },
      ],
      tilesets: [
        {
          firstgid: 1,
          name: "iso_terrain",
          tilewidth: 64,
          tileheight: 32,
          spacing: 0,
          margin: 0,
          tilecount: 32,
          columns: 8,
          image: { source: "iso_terrain.png", width: 512, height: 128 },
          properties: [],
          tiles: [],
        },
        {
          firstgid: 33,
          name: "iso_buildings",
          tilewidth: 64,
          tileheight: 64,
          spacing: 0,
          margin: 0,
          tilecount: 32,
          columns: 8,
          image: { source: "iso_buildings.png", width: 512, height: 256 },
          properties: [],
          tiles: [],
        },
      ],
      layers: [
        {
          kind: "tile_finite", id: 1, name: "Base", visible: true, opacity: 1.0, offsetX: 0, offsetY: 0,
          width: 64, height: 64, encoding: "base64", compression: "zlib",
          gids: makeTileGrid(rng, 64, 64, firstGids, counts, 90, 10),
          properties: [],
        },
        {
          kind: "tile_finite", id: 2, name: "Elevation", visible: true, opacity: 1.0, offsetX: 0, offsetY: -16,
          width: 64, height: 64, encoding: "base64", compression: "zlib",
          gids: makeTileGrid(rng, 64, 64, firstGids, counts, 55, 15),
          properties: [],
        },
        {
          kind: "tile_finite", id: 3, name: "Props", visible: true, opacity: 1.0, offsetX: 0, offsetY: -32,
          width: 64, height: 64, encoding: "base64", compression: "zlib",
          gids: makeTileGrid(rng, 64, 64, firstGids, counts, 30, 22),
          properties: [],
        },
        {
          kind: "objectgroup", id: 4, name: "Quests", visible: true, opacity: 1.0, offsetX: 0, offsetY: 0,
          color: { a: 255, r: 0x38, g: 0xbd, b: 0xf8 }, drawOrder: "topdown",
          objects: makeObjects(rng, 300, 18, firstGids, 400, 400),
          properties: [],
        },
      ],
    });
  }

  // Map 3: Staggered Canyon (64x48, mixed CSV + Base64+Zlib + 2-level nested GroupLayer)
  {
    const firstGids = [1];
    const counts = [64];
    maps.push({
      version: "1.10",
      orientation: "staggered",
      renderorder: "right-down",
      staggeraxis: "y",
      staggerindex: "odd",
      width: 64,
      height: 48,
      tilewidth: 64,
      tileheight: 32,
      infinite: false,
      backgroundcolor: null,
      properties: [{ name: "region", value: { kind: "string", val: "Red Canyon" } }],
      tilesets: [
        {
          firstgid: 1,
          name: "canyon_tiles",
          tilewidth: 64,
          tileheight: 32,
          spacing: 0,
          margin: 0,
          tilecount: 64,
          columns: 8,
          image: { source: "canyon.png", width: 512, height: 256 },
          properties: [],
          tiles: [],
        },
      ],
      layers: [
        {
          kind: "tile_finite", id: 1, name: "Terrain", visible: true, opacity: 1.0, offsetX: 0, offsetY: 0,
          width: 64, height: 48, encoding: "csv", compression: "none",
          gids: makeTileGrid(rng, 64, 48, firstGids, counts, 88, 14),
          properties: [],
        },
        {
          kind: "tile_finite", id: 2, name: "Bridges", visible: true, opacity: 1.0, offsetX: 0, offsetY: 0,
          width: 64, height: 48, encoding: "base64", compression: "zlib",
          gids: makeTileGrid(rng, 64, 48, firstGids, counts, 25, 20),
          properties: [],
        },
        {
          kind: "group", id: 3, name: "CanyonRegions", visible: true, opacity: 1.0, offsetX: 0, offsetY: 0,
          properties: [],
          layers: [
            {
              kind: "group", id: 4, name: "NorthRim", visible: true, opacity: 1.0, offsetX: 16, offsetY: -8,
              properties: [{ name: "windy", value: { kind: "bool", val: true } }],
              layers: [
                {
                  kind: "objectgroup", id: 5, name: "Lookouts", visible: true, opacity: 1.0, offsetX: 0, offsetY: 0,
                  color: null, drawOrder: "index",
                  objects: makeObjects(rng, 400, 12, firstGids, 250, 200),
                  properties: [],
                },
                {
                  kind: "imagelayer", id: 6, name: "DustHaze", visible: true, opacity: 0.5, offsetX: 0, offsetY: 0,
                  repeatX: true, repeatY: true,
                  image: { source: "dust.png", width: 256, height: 256 },
                  properties: [],
                },
              ],
            },
          ],
        },
      ],
    });
  }

  // Map 4: Infinite Frontier (infinite="1", 16x16 <chunk> layers in Base64+Zlib and CSV)
  {
    const firstGids = [1, 33];
    const counts = [32, 16];
    const chunkCoords = [[-16, -16], [0, -16], [16, -16], [-16, 0], [0, 0], [16, 0]];
    const biomeChunks = chunkCoords.map(([cx, cy]) => ({
      x: cx, y: cy, width: 16, height: 16,
      gids: makeTileGrid(rng, 16, 16, firstGids, counts, 85, 16),
    }));
    const canopyChunks = chunkCoords.slice(0, 4).map(([cx, cy]) => ({
      x: cx, y: cy, width: 16, height: 16,
      gids: makeTileGrid(rng, 16, 16, firstGids, counts, 40, 20),
    }));
    maps.push({
      version: "1.10",
      orientation: "orthogonal",
      renderorder: "right-down",
      width: 64,
      height: 64,
      tilewidth: 32,
      tileheight: 32,
      infinite: true,
      backgroundcolor: { a: 255, r: 0x06, g: 0x4e, b: 0x3b },
      properties: [
        { name: "endless", value: { kind: "bool", val: true } },
        { name: "seed", value: { kind: "int", val: 168001 } },
      ],
      tilesets: [
        {
          firstgid: 1,
          name: "frontier_ground",
          tilewidth: 32,
          tileheight: 32,
          spacing: 0,
          margin: 0,
          tilecount: 32,
          columns: 8,
          image: { source: "frontier_ground.png", width: 256, height: 128 },
          properties: [],
          tiles: [],
        },
        {
          firstgid: 33,
          name: "frontier_flora",
          tilewidth: 32,
          tileheight: 32,
          spacing: 0,
          margin: 0,
          tilecount: 16,
          columns: 4,
          image: { source: "frontier_flora.png", width: 128, height: 128 },
          properties: [],
          tiles: [],
        },
      ],
      layers: [
        {
          kind: "tile_infinite", id: 1, name: "Biome", visible: true, opacity: 1.0, offsetX: 0, offsetY: 0,
          width: 64, height: 64, encoding: "base64", compression: "zlib",
          chunks: biomeChunks,
          properties: [],
        },
        {
          kind: "tile_infinite", id: 2, name: "Canopy", visible: true, opacity: 0.75, offsetX: 0, offsetY: 0,
          width: 64, height: 64, encoding: "csv", compression: "none",
          chunks: canopyChunks,
          properties: [],
        },
        {
          kind: "objectgroup", id: 3, name: "CampMarkers", visible: true, opacity: 1.0, offsetX: 0, offsetY: 0,
          color: { a: 255, r: 0x10, g: 0xb9, b: 0x81 }, drawOrder: "topdown",
          objects: makeObjects(rng, 500, 12, firstGids, 200, 200),
          properties: [],
        },
      ],
    });
  }

  // Map 5: Arena Complex (48x48, Base64 raw + Base64+Gzip + ObjectGroups + GroupLayer)
  {
    const firstGids = [1, 33];
    const counts = [32, 32];
    maps.push({
      version: "1.10",
      orientation: "orthogonal",
      renderorder: "right-up",
      width: 48,
      height: 48,
      tilewidth: 32,
      tileheight: 32,
      infinite: false,
      backgroundcolor: { a: 255, r: 0x11, g: 0x18, b: 0x27 },
      properties: [
        { name: "arena_mode", value: { kind: "string", val: "capture" } },
        { name: "time_limit", value: { kind: "int", val: 300 } },
        {
          name: "rules",
          value: {
            kind: "class",
            propertyType: "ArenaRules",
            properties: [
              { name: "friendly_fire", value: { kind: "bool", val: false } },
              { name: "respawn_sec", value: { kind: "float", val: 3.5 } },
            ],
          },
        },
      ],
      tilesets: [
        {
          firstgid: 1,
          name: "arena_floor",
          tilewidth: 32,
          tileheight: 32,
          spacing: 0,
          margin: 0,
          tilecount: 32,
          columns: 8,
          image: { source: "arena_floor.png", width: 256, height: 128 },
          properties: [],
          tiles: [],
        },
        {
          firstgid: 33,
          name: "arena_hazards",
          tilewidth: 32,
          tileheight: 32,
          spacing: 0,
          margin: 0,
          tilecount: 32,
          columns: 8,
          image: { source: "arena_hazards.png", width: 256, height: 128 },
          properties: [],
          tiles: [
            {
              id: 0,
              properties: [{ name: "damage", value: { kind: "int", val: 25 } }],
              animation: [{ tileid: 0, duration: 80 }, { tileid: 1, duration: 80 }],
              collision: [
                {
                  id: 1, name: "spike", userType: "hazard", x: 4, y: 4, rotation: 0, visible: true,
                  shape: { kind: "rect", width: 24, height: 24 }, properties: [],
                },
              ],
            },
          ],
        },
      ],
      layers: [
        {
          kind: "tile_finite", id: 1, name: "ArenaFloor", visible: true, opacity: 1.0, offsetX: 0, offsetY: 0,
          width: 48, height: 48, encoding: "base64", compression: "none",
          gids: makeTileGrid(rng, 48, 48, firstGids, counts, 100, 15),
          properties: [],
        },
        {
          kind: "tile_finite", id: 2, name: "Hazards", visible: true, opacity: 1.0, offsetX: 0, offsetY: 0,
          width: 48, height: 48, encoding: "base64", compression: "gzip",
          gids: makeTileGrid(rng, 48, 48, firstGids, counts, 32, 20),
          properties: [],
        },
        {
          kind: "objectgroup", id: 3, name: "SpawnZones", visible: true, opacity: 1.0, offsetX: 0, offsetY: 0,
          color: { a: 255, r: 0x22, g: 0xc5, b: 0x5e }, drawOrder: "index",
          objects: makeObjects(rng, 600, 14, firstGids, 350, 350),
          properties: [],
        },
        {
          kind: "group", id: 4, name: "Broadcast", visible: true, opacity: 1.0, offsetX: 0, offsetY: 0,
          properties: [],
          layers: [
            {
              kind: "imagelayer", id: 5, name: "CrowdBanner", visible: true, opacity: 1.0, offsetX: 0, offsetY: 0,
              repeatX: true, repeatY: false,
              image: { source: "banner.png", width: 512, height: 64 },
              properties: [],
            },
            {
              kind: "objectgroup", id: 6, name: "CameraRails", visible: true, opacity: 1.0, offsetX: 0, offsetY: 0,
              color: null, drawOrder: "topdown",
              objects: makeObjects(rng, 650, 6, firstGids, 350, 350),
              properties: [],
            },
          ],
        },
      ],
    });
  }

  return maps;
}

// ---------------------------------------------------------------------------
// Emit fixture.bin & Compute Exact Oracle Checksum
// ---------------------------------------------------------------------------

const maps = buildMaps();
const parts = [];
let h = FNV_OFFSET;

const summary = [];
for (let i = 0; i < maps.length; i++) {
  const xml = serializeMap(maps[i]);
  const hdr = Buffer.alloc(4);
  hdr.writeUInt32BE(xml.length, 0);
  parts.push(hdr, xml);

  h = mix(h, xml.length);
  h = foldMapOracle(h, maps[i]);
  summary.push({ idx: i, orientation: maps[i].orientation, infinite: maps[i].infinite, bytes: xml.length });
}

h = mix(h, maps.length);
if (h === REJECTED) h ^= 1n;

const fixture = Buffer.concat(parts);
writeFileSync(OUT_PATH, fixture);

const sha256 = createHash("sha256").update(fixture).digest("hex");
console.log(JSON.stringify({
  out: OUT_PATH,
  total_bytes: fixture.length,
  total_kib: Number((fixture.length / 1024).toFixed(2)),
  sha256,
  oracle_checksum_hex: "0x" + h.toString(16).padStart(16, "0"),
  oracle_checksum_dec: h.toString(10),
  maps: summary,
}, null, 2));

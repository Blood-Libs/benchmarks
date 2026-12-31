#!/usr/bin/env node
// Deterministic Apache Cassandra / ScyllaDB CQL v4 binary wire fixture generator
// & independent JS FNV-1a 64-bit parity oracle for _bench/197-cql-wire.
//
// Produces 26 real CQL v4 response frames (~250 KiB):
//   - 1x SUPPORTED (0x06)
//   - 1x READY (0x02)
//   - 1x RESULT::SetKeyspace (0x08 / 0x0003)
//   - 1x RESULT::SchemaChange (0x08 / 0x0005)
//   - 1x EVENT (0x0C, STATUS_CHANGE UP)
//   - 1x ERROR (0x00, UNAVAILABLE 0x1000)
//   - 20x RESULT::Rows (0x08 / 0x0002): 120 rows/frame = 2,400 rows x 8 typed columns
//     (bigint, int, text, double, float, boolean, uuid, blob) with GLOBAL_TABLES_SPEC,
//     HAS_MORE_PAGES (pages 0..18), and periodic NULLs.
//
// Zero Math.random(), zero wall-clock timestamps — 100% bit-for-bit deterministic.

import { writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(__dirname, "fixture.bin");

// Deterministic xorshift64* PRNG
let rngState = 0x9e3779b97f4a7c15n;
function nextU64() {
  let x = rngState;
  x ^= x >> 12n;
  x ^= (x << 25n) & 0xffffffffffffffffn;
  x ^= x >> 27n;
  rngState = x;
  return (x * 0x2545f4914f6cdd1dn) & 0xffffffffffffffffn;
}
function nextU32() {
  return Number(nextU64() & 0xffffffffn);
}

// Low-level CQL wire writer
class WireBuf {
  constructor() {
    this.chunks = [];
  }
  pushByte(b) {
    this.chunks.push(Buffer.from([b & 0xff]));
  }
  pushU16(v) {
    const b = Buffer.allocUnsafe(2);
    b.writeUInt16BE(v & 0xffff, 0);
    this.chunks.push(b);
  }
  pushI16(v) {
    const b = Buffer.allocUnsafe(2);
    b.writeInt16BE(v, 0);
    this.chunks.push(b);
  }
  pushU32(v) {
    const b = Buffer.allocUnsafe(4);
    b.writeUInt32BE(v >>> 0, 0);
    this.chunks.push(b);
  }
  pushI32(v) {
    const b = Buffer.allocUnsafe(4);
    b.writeInt32BE(v | 0, 0);
    this.chunks.push(b);
  }
  pushI64(v) {
    const b = Buffer.allocUnsafe(8);
    b.writeBigInt64BE(BigInt.asIntN(64, v), 0);
    this.chunks.push(b);
  }
  pushF32(v) {
    const b = Buffer.allocUnsafe(4);
    b.writeFloatBE(v, 0);
    this.chunks.push(b);
  }
  pushF64(v) {
    const b = Buffer.allocUnsafe(8);
    b.writeDoubleBE(v, 0);
    this.chunks.push(b);
  }
  pushRaw(buf) {
    this.chunks.push(buf);
  }
  pushString(s) {
    const b = Buffer.from(s, "utf8");
    this.pushU16(b.length);
    this.chunks.push(b);
  }
  pushStringList(list) {
    this.pushU16(list.length);
    for (const s of list) this.pushString(s);
  }
  pushBytes(buf) {
    this.pushI32(buf.length);
    this.chunks.push(buf);
  }
  pushNull() {
    this.pushI32(-1);
  }
  toBuffer() {
    return Buffer.concat(this.chunks);
  }
}

function makeFrame(version, flags, stream, opcode, bodyBuf) {
  const hdr = Buffer.allocUnsafe(9);
  hdr[0] = version & 0xff;
  hdr[1] = flags & 0xff;
  hdr.writeInt16BE(stream, 2);
  hdr[4] = opcode & 0xff;
  hdr.writeUInt32BE(bodyBuf.length >>> 0, 5);
  return Buffer.concat([hdr, bodyBuf]);
}

// Column type IDs (CQL Native Protocol v4)
const TYPE_BIGINT = 0x0002;
const TYPE_BLOB = 0x0003;
const TYPE_BOOLEAN = 0x0004;
const TYPE_DOUBLE = 0x0007;
const TYPE_FLOAT = 0x0008;
const TYPE_INT = 0x0009;
const TYPE_UUID = 0x000c;
const TYPE_VARCHAR = 0x000d;

const REGIONS = [
  "us-east-1",
  "us-west-2",
  "eu-central-1",
  "eu-west-1",
  "ap-south-1",
  "sa-east-1",
  "ap-northeast-1",
  "ca-central-1",
];

const COLUMNS = [
  { name: "event_id", typeId: TYPE_BIGINT },
  { name: "shard_id", typeId: TYPE_INT },
  { name: "region_code", typeId: TYPE_VARCHAR },
  { name: "metric_value", typeId: TYPE_DOUBLE },
  { name: "confidence", typeId: TYPE_FLOAT },
  { name: "is_anomaly", typeId: TYPE_BOOLEAN },
  { name: "trace_uuid", typeId: TYPE_UUID },
  { name: "payload_digest", typeId: TYPE_BLOB },
];

function buildFixture() {
  const frames = [];

  // 1. SUPPORTED (0x06)
  {
    const b = new WireBuf();
    b.pushU16(3);
    b.pushString("CQL_VERSION");
    b.pushStringList(["3.4.5", "3.4.6"]);
    b.pushString("COMPRESSION");
    b.pushStringList(["lz4", "snappy"]);
    b.pushString("PROTOCOL_VERSIONS");
    b.pushStringList(["3/v3", "4/v4", "5/v5"]);
    frames.push(makeFrame(0x84, 0x00, 1, 0x06, b.toBuffer()));
  }

  // 2. READY (0x02)
  {
    frames.push(makeFrame(0x84, 0x00, 2, 0x02, Buffer.alloc(0)));
  }

  // 3. RESULT::SetKeyspace (0x08 / 0x0003)
  {
    const b = new WireBuf();
    b.pushI32(0x0003);
    b.pushString("telemetry");
    frames.push(makeFrame(0x84, 0x00, 3, 0x08, b.toBuffer()));
  }

  // 4. RESULT::SchemaChange (0x08 / 0x0005)
  {
    const b = new WireBuf();
    b.pushI32(0x0005);
    b.pushString("CREATED");
    b.pushString("TABLE");
    b.pushString("telemetry");
    b.pushString("sensor_readings");
    frames.push(makeFrame(0x84, 0x00, 4, 0x08, b.toBuffer()));
  }

  // 5. EVENT (0x0C, stream -1): STATUS_CHANGE UP 10.42.0.7:9042
  {
    const b = new WireBuf();
    b.pushString("STATUS_CHANGE");
    b.pushString("UP");
    b.pushByte(4);
    b.pushRaw(Buffer.from([10, 42, 0, 7]));
    b.pushI32(9042);
    frames.push(makeFrame(0x84, 0x00, -1, 0x0c, b.toBuffer()));
  }

  // 6. ERROR (0x00): UNAVAILABLE (0x1000) LOCAL_QUORUM required=2 alive=1
  {
    const b = new WireBuf();
    b.pushI32(0x1000);
    b.pushString("Cannot achieve consistency level LOCAL_QUORUM");
    b.pushU16(0x0006); // LocalQuorum
    b.pushI32(2);
    b.pushI32(1);
    frames.push(makeFrame(0x84, 0x00, 5, 0x00, b.toBuffer()));
  }

  // 7..26: 20x RESULT::Rows frames (120 rows/frame = 2,400 rows x 8 typed columns)
  const NUM_PAGES = 20;
  const ROWS_PER_PAGE = 120;
  let globalRow = 0;

  for (let page = 0; page < NUM_PAGES; page++) {
    const b = new WireBuf();
    b.pushI32(0x0002); // RESULT_KIND_ROWS
    const hasMorePages = page + 1 < NUM_PAGES;
    const metaFlags = 0x0001 | (hasMorePages ? 0x0002 : 0);
    b.pushI32(metaFlags);
    b.pushI32(COLUMNS.length);

    if (hasMorePages) {
      const ps = Buffer.allocUnsafe(16);
      ps.writeUInt32BE(0x50414745, 0); // "PAGE"
      ps.writeUInt32BE(page + 1, 4);
      ps.writeBigUInt64BE(nextU64(), 8);
      b.pushBytes(ps);
    }

    // GLOBAL_TABLES_SPEC: keyspace + table once
    b.pushString("telemetry");
    b.pushString("sensor_readings");
    for (const col of COLUMNS) {
      b.pushString(col.name);
      b.pushU16(col.typeId);
    }

    b.pushI32(ROWS_PER_PAGE);
    for (let r = 0; r < ROWS_PER_PAGE; r++) {
      const rowId = BigInt(1_000_000 + globalRow);
      const shardId = (globalRow * 7 + page * 3) & 0x3ff;

      // Col 0: bigint (event_id)
      b.pushI32(8);
      b.pushI64(rowId);

      // Col 1: int (shard_id)
      b.pushI32(4);
      b.pushI32(shardId);

      // Col 2: text (region_code) — periodic NULL every 11th row
      if (globalRow % 11 === 5) {
        b.pushNull();
      } else {
        const reg = REGIONS[globalRow % REGIONS.length] + "-" + String(globalRow % 100).padStart(2, "0");
        b.pushBytes(Buffer.from(reg, "utf8"));
      }

      // Col 3: double (metric_value)
      b.pushI32(8);
      const metric = ((nextU32() % 100000) - 50000) / 128.0;
      b.pushF64(metric);

      // Col 4: float (confidence) — periodic NULL every 17th row
      if (globalRow % 17 === 3) {
        b.pushNull();
      } else {
        b.pushI32(4);
        const conf = (nextU32() % 1000) / 1000.0;
        b.pushF32(conf);
      }

      // Col 5: boolean (is_anomaly)
      b.pushI32(1);
      b.pushByte((nextU32() & 7) === 0 ? 1 : 0);

      // Col 6: uuid (trace_uuid, 16B)
      const u = Buffer.allocUnsafe(16);
      u.writeBigUInt64BE(nextU64(), 0);
      u.writeBigUInt64BE(nextU64(), 8);
      u[6] = (u[6] & 0x0f) | 0x40; // v4
      u[8] = (u[8] & 0x3f) | 0x80; // RFC 4122 variant
      b.pushBytes(u);

      // Col 7: blob (payload_digest, 16..28B) — periodic NULL every 13th row
      if (globalRow % 13 === 7) {
        b.pushNull();
      } else {
        const blen = 16 + (globalRow % 13);
        const digest = Buffer.allocUnsafe(blen);
        for (let k = 0; k < blen; k++) {
          digest[k] = (globalRow * 31 + k * 17 + page * 13) & 0xff;
        }
        b.pushBytes(digest);
      }

      globalRow++;
    }

    frames.push(makeFrame(0x84, 0x00, 10 + page, 0x08, b.toBuffer()));
  }

  return Buffer.concat(frames);
}

// ---------------------------------------------------------------------------
// Independent JS Wire Oracle (exact FNV-1a 64-bit matching Blood & Rust)
// ---------------------------------------------------------------------------

const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const REJECTED = 0xdeadbeefdeadbeefn;
const MASK64 = 0xffffffffffffffffn;

function mix(h, v) {
  return ((h ^ BigInt(v)) * FNV_PRIME) & MASK64;
}

function foldBytes(h, buf) {
  h = mix(h, buf.length);
  for (let i = 0; i < buf.length; i++) {
    h = mix(h, buf[i]);
  }
  return h;
}

function oracleOneCall(data) {
  let pos = 0;
  let h = FNV_OFFSET;
  let frameCount = 0;
  let totalRows = 0;
  let totalCells = 0;

  while (pos < data.length) {
    if (data.length - pos < 9) return REJECTED;
    const rawVer = data[pos];
    if (rawVer !== 0x84) return REJECTED;
    const flags = data[pos + 1];
    const streamU16 = data.readUInt16BE(pos + 2);
    const opcode = data[pos + 4];
    const length = data.readUInt32BE(pos + 5);
    pos += 9;
    if (length > data.length - pos) return REJECTED;
    const body = data.subarray(pos, pos + length);
    pos += length;

    h = mix(h, rawVer);
    h = mix(h, flags);
    h = mix(h, streamU16);
    h = mix(h, opcode);
    h = mix(h, length);

    // Extensions (response)
    let p = 0;
    if (flags & 0x01) return REJECTED; // compressed unsupported in uncomp stream
    if (flags & 0x02) {
      h = mix(h, 1);
      h = foldBytes(h, body.subarray(p, p + 16));
      p += 16;
    } else {
      h = mix(h, 0);
    }
    if (flags & 0x08) {
      const wc = body.readUInt16BE(p);
      p += 2;
      h = mix(h, wc);
      for (let i = 0; i < wc; i++) {
        const wl = body.readUInt16BE(p);
        p += 2;
        h = foldBytes(h, body.subarray(p, p + wl));
        p += wl;
      }
    } else {
      h = mix(h, 0);
    }
    if (flags & 0x04) {
      const cc = body.readUInt16BE(p);
      p += 2;
      h = mix(h, cc);
      for (let i = 0; i < cc; i++) {
        const kl = body.readUInt16BE(p);
        p += 2 + kl;
        const vl = body.readInt32BE(p);
        p += 4 + vl;
      }
    } else {
      h = mix(h, 0);
    }

    const readStr = () => {
      const l = body.readUInt16BE(p);
      p += 2;
      const s = body.subarray(p, p + l);
      p += l;
      return s;
    };

    if (opcode === 0x02) {
      // READY
      h = mix(h, 0x0200);
    } else if (opcode === 0x06) {
      // SUPPORTED (order-independent over keys!)
      h = mix(h, 0x0600);
      const count = body.readUInt16BE(p);
      p += 2;
      h = mix(h, count);
      let accXor = 0n;
      let accSum = 0n;
      for (let i = 0; i < count; i++) {
        const k = readStr();
        const vc = body.readUInt16BE(p);
        p += 2;
        let eh = foldBytes(FNV_OFFSET, k);
        eh = mix(eh, vc);
        for (let j = 0; j < vc; j++) {
          const vs = readStr();
          eh = foldBytes(eh, vs);
        }
        accXor = (accXor ^ eh) & MASK64;
        accSum = (accSum + eh) & MASK64;
      }
      h = mix(h, accXor);
      h = mix(h, accSum);
    } else if (opcode === 0x00) {
      // ERROR
      h = mix(h, 0x0000);
      const code = body.readUInt32BE(p);
      p += 4;
      const msg = readStr();
      h = mix(h, code);
      h = foldBytes(h, msg);
      if (code === 0x1000) {
        const cons = body.readUInt16BE(p);
        p += 2;
        const req = body.readUInt32BE(p);
        p += 4;
        const alive = body.readUInt32BE(p);
        p += 4;
        h = mix(h, cons);
        h = mix(h, req);
        h = mix(h, alive);
      }
    } else if (opcode === 0x0c) {
      // EVENT
      h = mix(h, 0x0c00);
      const evType = readStr().toString("utf8");
      if (evType === "STATUS_CHANGE") {
        h = mix(h, 2);
        const sub = readStr().toString("utf8");
        h = mix(h, sub === "UP" ? 1 : 2);
        const ipLen = body[p++];
        const ipBytes = body.subarray(p, p + ipLen);
        p += ipLen;
        const port = body.readInt32BE(p);
        p += 4;
        h = foldBytes(h, ipBytes);
        h = mix(h, port);
      } else {
        return REJECTED;
      }
    } else if (opcode === 0x08) {
      // RESULT
      const kind = body.readInt32BE(p);
      p += 4;
      if (kind === 0x0001) {
        h = mix(h, 0x0801);
      } else if (kind === 0x0003) {
        h = mix(h, 0x0803);
        h = foldBytes(h, readStr());
      } else if (kind === 0x0005) {
        h = mix(h, 0x0805);
        const ct = readStr().toString("utf8");
        const tgt = readStr().toString("utf8");
        const ks = readStr();
        const ctId = ct === "CREATED" ? 1 : ct === "UPDATED" ? 2 : 3;
        const tgtId = tgt === "KEYSPACE" ? 1 : tgt === "TABLE" ? 2 : tgt === "TYPE" ? 3 : tgt === "FUNCTION" ? 4 : 5;
        h = mix(h, ctId);
        h = mix(h, tgtId);
        h = foldBytes(h, ks);
        if (tgtId >= 2) {
          h = foldBytes(h, readStr());
        }
      } else if (kind === 0x0002) {
        h = mix(h, 0x0802);
        const mflags = body.readInt32BE(p);
        p += 4;
        const colCount = body.readInt32BE(p);
        p += 4;
        if (mflags & 0x0002) {
          const pslen = body.readInt32BE(p);
          p += 4;
          const ps = body.subarray(p, p + pslen);
          p += pslen;
          h = mix(h, 1);
          h = foldBytes(h, ps);
        } else {
          h = mix(h, 0);
        }
        const hasGlobal = (mflags & 0x0001) !== 0;
        let gKs = null;
        let gTbl = null;
        if (hasGlobal) {
          gKs = readStr();
          gTbl = readStr();
        }
        h = mix(h, colCount);
        for (let c = 0; c < colCount; c++) {
          const ks = hasGlobal ? gKs : readStr();
          const tbl = hasGlobal ? gTbl : readStr();
          const cname = readStr();
          const tid = body.readUInt16BE(p);
          p += 2;
          h = foldBytes(h, ks);
          h = foldBytes(h, tbl);
          h = foldBytes(h, cname);
          h = mix(h, tid);
        }
        const rowCount = body.readInt32BE(p);
        p += 4;
        h = mix(h, rowCount);
        for (let r = 0; r < rowCount; r++) {
          for (let c = 0; c < colCount; c++) {
            const clen = body.readInt32BE(p);
            p += 4;
            if (clen < 0) {
              h = mix(h, 0);
            } else {
              h = mix(h, 1);
              h = foldBytes(h, body.subarray(p, p + clen));
              p += clen;
            }
            totalCells++;
          }
          totalRows++;
        }
      } else {
        return REJECTED;
      }
    } else {
      return REJECTED;
    }

    frameCount++;
  }

  if (frameCount === 0) return REJECTED;
  h = mix(h, frameCount);
  h = mix(h, totalRows);
  h = mix(h, totalCells);
  return h === REJECTED ? (h ^ 1n) : h;
}

const fixture = buildFixture();
writeFileSync(OUT_PATH, fixture);
const sha256 = createHash("sha256").update(fixture).digest("hex");
const checksum = oracleOneCall(fixture);
console.log(`fixture.bin: ${fixture.length} bytes (${(fixture.length / 1024).toFixed(2)} KiB)`);
console.log(`sha256:      ${sha256}`);
console.log(`checksum:    0x${checksum.toString(16).padStart(16, "0")} (${checksum.toString(10)})`);

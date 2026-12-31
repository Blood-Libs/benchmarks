#!/usr/bin/env node
// Deterministic Foxglove MCAP v0 fixture generator + independent wire oracle
// for benchmark 181-mcap-robotics (Blood mcap_robotics vs Rust mcap 0.26.0).
//
// Produces _bench/181-mcap-robotics/fixture.bin (~255 KiB):
//   - Header (profile="ros2", library="mcap-bench-gen/0.1.0")
//   - 4 Schemas (ROS2 PointCloud2, Imu, Odometry + Protobuf RobotTelemetry)
//   - 6 Channels (/lidar/points, /camera/imu, /odom, /tf, /diagnostics, /cmd_vel[schemaless])
//   - 8 uncompressed ("") Chunks with valid IEEE CRC-32 containing 1,200 sensor messages
//   - 48 MessageIndex records (6 channels x 8 chunks)
//   - 1 Attachment ("calibration/extrinsics.json") with valid IEEE CRC-32
//   - 2 Metadata records ("ros2_bag_metadata", "robot_hardware_info")
//   - DataEnd with valid data_section_crc
//   - Complete grouped Summary (Schemas, Channels, Statistics, ChunkIndexes,
//     AttachmentIndexes, MetadataIndexes) + 6 SummaryOffsets + Footer with summary_crc
//   - Leading and trailing "\x89MCAP0\r\n" magic bytes.

import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(__dirname, "fixture.bin");

const MAGIC = Buffer.from([0x89, 0x4d, 0x43, 0x41, 0x50, 0x30, 0x0d, 0x0a]);

const OP = {
  HEADER: 0x01,
  FOOTER: 0x02,
  SCHEMA: 0x03,
  CHANNEL: 0x04,
  MESSAGE: 0x05,
  CHUNK: 0x06,
  MESSAGE_INDEX: 0x07,
  CHUNK_INDEX: 0x08,
  ATTACHMENT: 0x09,
  ATTACHMENT_INDEX: 0x0a,
  STATISTICS: 0x0b,
  METADATA: 0x0c,
  METADATA_INDEX: 0x0d,
  SUMMARY_OFFSET: 0x0e,
  DATA_END: 0x0f,
};

// ---------------------------------------------------------------------------
// IEEE 802.3 CRC-32 (matches crc32fast::hash & mcap_robotics.crc32_ieee)
// ---------------------------------------------------------------------------

const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i >>> 0;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) !== 0 ? ((c >>> 1) ^ 0xedb88320) >>> 0 : (c >>> 1) >>> 0;
  }
  CRC_TABLE[i] = c;
}

function crc32(buf) {
  let c = 0xffffffff >>> 0;
  for (let i = 0; i < buf.length; i++) {
    c = ((c >>> 8) ^ CRC_TABLE[(c ^ buf[i]) & 0xff]) >>> 0;
  }
  return (c ^ 0xffffffff) >>> 0;
}

// ---------------------------------------------------------------------------
// Deterministic XorShift64* PRNG (no Math.random, no wall clock)
// ---------------------------------------------------------------------------

let rngState = 0x5a17_c0de_1810_2026n;
function nextU64() {
  let x = rngState;
  x ^= (x >> 12n) & 0xffff_ffff_ffff_ffffn;
  x ^= (x << 25n) & 0xffff_ffff_ffff_ffffn;
  x ^= (x >> 27n) & 0xffff_ffff_ffff_ffffn;
  rngState = x;
  return (x * 0x2545_f491_4f6c_dd1dn) & 0xffff_ffff_ffff_ffffn;
}

function fillDeterministicBytes(len, tag) {
  const buf = Buffer.allocUnsafe(len);
  let i = 0;
  while (i < len) {
    const v = nextU64() ^ BigInt(tag);
    for (let b = 0; b < 8 && i < len; b++, i++) {
      buf[i] = Number((v >> BigInt(b * 8)) & 0xffn);
    }
  }
  return buf;
}

// ---------------------------------------------------------------------------
// MCAP v0 Wire Builders
// ---------------------------------------------------------------------------

function u16le(v) {
  const b = Buffer.allocUnsafe(2);
  b.writeUInt16LE(v, 0);
  return b;
}
function u32le(v) {
  const b = Buffer.allocUnsafe(4);
  b.writeUInt32LE(v >>> 0, 0);
  return b;
}
function u64le(v) {
  const b = Buffer.allocUnsafe(8);
  b.writeBigUInt64LE(BigInt(v), 0);
  return b;
}
function mcapStr(s) {
  const sb = Buffer.from(s, "utf8");
  return Buffer.concat([u32le(sb.length), sb]);
}
function mcapBytesU32(buf) {
  return Buffer.concat([u32le(buf.length), buf]);
}
function mcapStringMap(entries) {
  // Sort lexicographically by UTF-8 key to match Rust BTreeMap<String, String>
  const sorted = [...entries].sort((a, b) =>
    Buffer.from(a[0], "utf8").compare(Buffer.from(b[0], "utf8"))
  );
  const parts = [];
  for (const [k, v] of sorted) {
    parts.push(mcapStr(k), mcapStr(v));
  }
  const inner = Buffer.concat(parts);
  return Buffer.concat([u32le(inner.length), inner]);
}
function mcapIntMapU16U64(entries) {
  const sorted = [...entries].sort((a, b) => a[0] - b[0]);
  const parts = [];
  for (const [k, v] of sorted) {
    parts.push(u16le(k), u64le(v));
  }
  const inner = Buffer.concat(parts);
  return Buffer.concat([u32le(inner.length), inner]);
}
function frameRecord(opcode, body) {
  return Buffer.concat([Buffer.from([opcode]), u64le(body.length), body]);
}

function encodeSchema(s) {
  return frameRecord(
    OP.SCHEMA,
    Buffer.concat([u16le(s.id), mcapStr(s.name), mcapStr(s.encoding), mcapBytesU32(s.data)])
  );
}

function encodeChannel(c) {
  return frameRecord(
    OP.CHANNEL,
    Buffer.concat([
      u16le(c.id),
      u16le(c.schema_id),
      mcapStr(c.topic),
      mcapStr(c.message_encoding),
      mcapStringMap(c.metadata),
    ])
  );
}

function encodeMessage(m) {
  return frameRecord(
    OP.MESSAGE,
    Buffer.concat([
      u16le(m.channel_id),
      u32le(m.sequence),
      u64le(m.log_time),
      u64le(m.publish_time),
      m.data,
    ])
  );
}

// ---------------------------------------------------------------------------
// Construct Canonical ROS2 / Foxglove Robotics MCAP v0 Fixture
// ---------------------------------------------------------------------------

function buildFixture() {
  const schemas = [
    {
      id: 1,
      name: "sensor_msgs/msg/PointCloud2",
      encoding: "ros2msg",
      data: Buffer.from(
        [
          "std_msgs/Header header",
          "uint32 height",
          "uint32 width",
          "PointField[] fields",
          "bool is_bigendian",
          "uint32 point_step",
          "uint32 row_step",
          "uint8[] data",
          "bool is_dense",
          "================================================================================",
          "MSG: sensor_msgs/PointField",
          "uint8 INT8=1",
          "uint8 FLOAT32=7",
          "string name",
          "uint32 offset",
          "uint8 datatype",
          "uint32 count",
        ].join("\n"),
        "utf8"
      ),
    },
    {
      id: 2,
      name: "sensor_msgs/msg/Imu",
      encoding: "ros2msg",
      data: Buffer.from(
        [
          "std_msgs/Header header",
          "geometry_msgs/Quaternion orientation",
          "float64[9] orientation_covariance",
          "geometry_msgs/Vector3 angular_velocity",
          "float64[9] angular_velocity_covariance",
          "geometry_msgs/Vector3 linear_acceleration",
          "float64[9] linear_acceleration_covariance",
        ].join("\n"),
        "utf8"
      ),
    },
    {
      id: 3,
      name: "nav_msgs/msg/Odometry",
      encoding: "ros2msg",
      data: Buffer.from(
        [
          "std_msgs/Header header",
          "string child_frame_id",
          "geometry_msgs/PoseWithCovariance pose",
          "geometry_msgs/TwistWithCovariance twist",
        ].join("\n"),
        "utf8"
      ),
    },
    {
      id: 4,
      name: "foxglove.RobotTelemetry",
      encoding: "protobuf",
      data: fillDeterministicBytes(256, 0x4040),
    },
  ];

  const channels = [
    {
      id: 1,
      schema_id: 1,
      topic: "/lidar/points",
      message_encoding: "cdr",
      metadata: [
        ["frame_id", "lidar_top"],
        ["offered_qos_profiles", "sensor_data"],
      ],
      payload_len: 360,
    },
    {
      id: 2,
      schema_id: 2,
      topic: "/camera/imu",
      message_encoding: "cdr",
      metadata: [
        ["frame_id", "imu_link"],
        ["rate_hz", "200"],
      ],
      payload_len: 128,
    },
    {
      id: 3,
      schema_id: 3,
      topic: "/odom",
      message_encoding: "cdr",
      metadata: [
        ["child_frame_id", "base_link"],
        ["frame_id", "odom"],
      ],
      payload_len: 192,
    },
    {
      id: 4,
      schema_id: 4,
      topic: "/tf",
      message_encoding: "protobuf",
      metadata: [
        ["durability", "volatile"],
        ["tree", "dynamic"],
      ],
      payload_len: 96,
    },
    {
      id: 5,
      schema_id: 4,
      topic: "/diagnostics",
      message_encoding: "protobuf",
      metadata: [
        ["level", "info"],
        ["node", "supervisor"],
      ],
      payload_len: 112,
    },
    {
      id: 6,
      schema_id: 0, // schemaless channel
      topic: "/cmd_vel",
      message_encoding: "cdr",
      metadata: [["frame_id", "base_link"]],
      payload_len: 64,
    },
  ];

  const parts = [];
  let cursor = 0n;
  function emit(buf) {
    parts.push(buf);
    cursor += BigInt(buf.length);
  }

  // 1. Leading magic + Header
  emit(MAGIC);
  emit(
    frameRecord(
      OP.HEADER,
      Buffer.concat([mcapStr("ros2"), mcapStr("mcap-bench-gen/0.1.0")])
    )
  );

  // 2. 8 uncompressed ("") Chunks x 150 messages = 1,200 messages total
  const NUM_CHUNKS = 8;
  const MSGS_PER_CHUNK = 150;
  const BASE_TIME = 1_735_600_000_000_000_000n;

  const chunkIndexes = [];
  const attachmentIndexes = [];
  const metadataIndexes = [];
  const channelCounts = new Map();
  for (const ch of channels) channelCounts.set(ch.id, 0n);

  let globalSeq = 0;
  let globalMinTime = null;
  let globalMaxTime = null;

  for (let ck = 0; ck < NUM_CHUNKS; ck++) {
    const innerParts = [];
    let innerOffset = 0n;

    // Emit Schemas & Channels inside Chunk 0 (canonical Foxglove writer layout)
    if (ck === 0) {
      for (const s of schemas) {
        const b = encodeSchema(s);
        innerParts.push(b);
        innerOffset += BigInt(b.length);
      }
      for (const c of channels) {
        const b = encodeChannel(c);
        innerParts.push(b);
        innerOffset += BigInt(b.length);
      }
    }

    const perChanRefs = new Map();
    let ckMinTime = null;
    let ckMaxTime = null;

    for (let m = 0; m < MSGS_PER_CHUNK; m++) {
      const ch = channels[(ck * 7 + m) % channels.length];
      const logTime =
        BASE_TIME + BigInt(globalSeq) * 2_500_000n + BigInt((m % 5) * 1000);
      const publishTime = logTime + BigInt(15_000 + (globalSeq % 17) * 500);
      const data = fillDeterministicBytes(ch.payload_len, globalSeq + 1);

      const rec = encodeMessage({
        channel_id: ch.id,
        sequence: globalSeq,
        log_time: logTime,
        publish_time: publishTime,
        data,
      });

      if (!perChanRefs.has(ch.id)) perChanRefs.set(ch.id, []);
      perChanRefs.get(ch.id).push([logTime, innerOffset]);

      innerParts.push(rec);
      innerOffset += BigInt(rec.length);

      if (ckMinTime === null || logTime < ckMinTime) ckMinTime = logTime;
      if (ckMaxTime === null || logTime > ckMaxTime) ckMaxTime = logTime;
      if (globalMinTime === null || logTime < globalMinTime) globalMinTime = logTime;
      if (globalMaxTime === null || logTime > globalMaxTime) globalMaxTime = logTime;

      channelCounts.set(ch.id, channelCounts.get(ch.id) + 1n);
      globalSeq++;
    }

    const chunkRecords = Buffer.concat(innerParts);
    const chunkCrc = crc32(chunkRecords);
    const chunkBody = Buffer.concat([
      u64le(ckMinTime),
      u64le(ckMaxTime),
      u64le(chunkRecords.length),
      u32le(chunkCrc),
      mcapStr(""), // uncompressed
      u64le(chunkRecords.length),
      chunkRecords,
    ]);
    const chunkStartOffset = cursor;
    const chunkFrame = frameRecord(OP.CHUNK, chunkBody);
    emit(chunkFrame);
    const chunkLength = BigInt(chunkFrame.length);

    // Emit MessageIndex per channel present in this chunk (sorted by channel_id)
    const miStart = cursor;
    const mioEntries = [];
    const sortedCids = [...perChanRefs.keys()].sort((a, b) => a - b);
    for (const cid of sortedCids) {
      const refs = perChanRefs.get(cid);
      const refBufs = [];
      for (const [lt, off] of refs) {
        refBufs.push(u64le(lt), u64le(off));
      }
      const arrBytes = Buffer.concat(refBufs);
      const miOffset = cursor;
      const miFrame = frameRecord(
        OP.MESSAGE_INDEX,
        Buffer.concat([u16le(cid), u32le(arrBytes.length), arrBytes])
      );
      emit(miFrame);
      mioEntries.push([cid, miOffset]);
    }
    const miLength = cursor - miStart;

    chunkIndexes.push({
      message_start_time: ckMinTime,
      message_end_time: ckMaxTime,
      chunk_start_offset: chunkStartOffset,
      chunk_length: chunkLength,
      message_index_offsets: mioEntries,
      message_index_length: miLength,
      compression: "",
      compressed_size: BigInt(chunkRecords.length),
      uncompressed_size: BigInt(chunkRecords.length),
    });

    // Interleave Attachment after Chunk 3
    if (ck === 3) {
      const calObj = {
        robot: "autonomous-rover-v4",
        rig: "velodyne-vlp32c-plus-imu",
        extrinsics: Array.from({ length: 16 }, (_, idx) => ({
          joint: `sensor_mount_${idx}`,
          translation_m: [0.125 * idx, -0.05 * idx, 1.42],
          rotation_quat: [0.0, 0.0, 0.70710678, 0.70710678],
        })),
      };
      const attData = Buffer.from(JSON.stringify(calObj), "utf8");
      const attLogTime = BASE_TIME + 1_500_000_000n;
      const attCreateTime = BASE_TIME - 3_600_000_000_000n;
      const attPrefix = Buffer.concat([
        u64le(attLogTime),
        u64le(attCreateTime),
        mcapStr("calibration/extrinsics.json"),
        mcapStr("application/json"),
        u64le(attData.length),
        attData,
      ]);
      const attCrc = crc32(attPrefix);
      const attOff = cursor;
      const attFrame = frameRecord(OP.ATTACHMENT, Buffer.concat([attPrefix, u32le(attCrc)]));
      emit(attFrame);
      attachmentIndexes.push({
        offset: attOff,
        length: BigInt(attFrame.length),
        log_time: attLogTime,
        create_time: attCreateTime,
        data_size: BigInt(attData.length),
        name: "calibration/extrinsics.json",
        media_type: "application/json",
      });
    }
  }

  // 3. Two Metadata records after all chunks
  const metaDefs = [
    [
      "ros2_bag_metadata",
      [
        ["distro", "jazzy"],
        ["qos_mode", "reliable_sensor"],
        ["recording_site", "test_track_b"],
      ],
    ],
    [
      "robot_hardware_info",
      [
        ["board_revision", "rev-4.2"],
        ["lidar_model", "VLP-32C"],
        ["serial", "ROVER-2026-0181"],
      ],
    ],
  ];
  for (const [mname, mentries] of metaDefs) {
    const mOff = cursor;
    const mFrame = frameRecord(OP.METADATA, Buffer.concat([mcapStr(mname), mcapStringMap(mentries)]));
    emit(mFrame);
    metadataIndexes.push({
      offset: mOff,
      length: BigInt(mFrame.length),
      name: mname,
    });
  }

  // 4. DataEnd with CRC-32 over all preceding bytes (0..data_end_offset)
  const dataSectionBytes = Buffer.concat(parts);
  const dataCrc = crc32(dataSectionBytes);
  emit(frameRecord(OP.DATA_END, u32le(dataCrc)));

  // 5. Summary Section (grouped by opcode, sorted IDs, matching mcap 0.26.0)
  const summaryStart = cursor;
  const summaryOffsets = [];

  // Group: Schema (0x03)
  {
    const gs = cursor;
    for (const s of schemas) emit(encodeSchema(s));
    summaryOffsets.push({ opcode: OP.SCHEMA, start: gs, length: cursor - gs });
  }
  // Group: Channel (0x04)
  {
    const gs = cursor;
    for (const c of channels) emit(encodeChannel(c));
    summaryOffsets.push({ opcode: OP.CHANNEL, start: gs, length: cursor - gs });
  }
  // Group: Statistics (0x0B)
  {
    const gs = cursor;
    const cmc = [...channelCounts.entries()];
    const statsBody = Buffer.concat([
      u64le(globalSeq),
      u16le(schemas.length),
      u32le(channels.length),
      u32le(attachmentIndexes.length),
      u32le(metadataIndexes.length),
      u32le(chunkIndexes.length),
      u64le(globalMinTime),
      u64le(globalMaxTime),
      mcapIntMapU16U64(cmc),
    ]);
    emit(frameRecord(OP.STATISTICS, statsBody));
    summaryOffsets.push({ opcode: OP.STATISTICS, start: gs, length: cursor - gs });
  }
  // Group: ChunkIndex (0x08)
  {
    const gs = cursor;
    for (const ci of chunkIndexes) {
      const ciBody = Buffer.concat([
        u64le(ci.message_start_time),
        u64le(ci.message_end_time),
        u64le(ci.chunk_start_offset),
        u64le(ci.chunk_length),
        mcapIntMapU16U64(ci.message_index_offsets),
        u64le(ci.message_index_length),
        mcapStr(ci.compression),
        u64le(ci.compressed_size),
        u64le(ci.uncompressed_size),
      ]);
      emit(frameRecord(OP.CHUNK_INDEX, ciBody));
    }
    summaryOffsets.push({ opcode: OP.CHUNK_INDEX, start: gs, length: cursor - gs });
  }
  // Group: AttachmentIndex (0x0A)
  {
    const gs = cursor;
    for (const ai of attachmentIndexes) {
      const aiBody = Buffer.concat([
        u64le(ai.offset),
        u64le(ai.length),
        u64le(ai.log_time),
        u64le(ai.create_time),
        u64le(ai.data_size),
        mcapStr(ai.name),
        mcapStr(ai.media_type),
      ]);
      emit(frameRecord(OP.ATTACHMENT_INDEX, aiBody));
    }
    summaryOffsets.push({ opcode: OP.ATTACHMENT_INDEX, start: gs, length: cursor - gs });
  }
  // Group: MetadataIndex (0x0D)
  {
    const gs = cursor;
    for (const mi of metadataIndexes) {
      const miBody = Buffer.concat([u64le(mi.offset), u64le(mi.length), mcapStr(mi.name)]);
      emit(frameRecord(OP.METADATA_INDEX, miBody));
    }
    summaryOffsets.push({ opcode: OP.METADATA_INDEX, start: gs, length: cursor - gs });
  }

  // 6. SummaryOffset Section (0x0E)
  const summaryOffsetStart = cursor;
  for (const so of summaryOffsets) {
    emit(
      frameRecord(
        OP.SUMMARY_OFFSET,
        Buffer.concat([Buffer.from([so.opcode]), u64le(so.start), u64le(so.length)])
      )
    );
  }

  // 7. Footer (0x02) + summary_crc covering [summaryStart .. footer_start + 25]
  emit(Buffer.from([OP.FOOTER]));
  emit(u64le(20));
  emit(u64le(summaryStart));
  emit(u64le(summaryOffsetStart));

  const soFar = Buffer.concat(parts);
  const summaryCrc = crc32(soFar.subarray(Number(summaryStart)));
  emit(u32le(summaryCrc));

  // 8. Trailing magic
  emit(MAGIC);

  return Buffer.concat(parts);
}

// ---------------------------------------------------------------------------
// Independent Wire Oracle (re-parses raw fixture.bin bytes from scratch)
// ---------------------------------------------------------------------------

const FNV_OFFSET = 0xcbf29ce484222325n;
const FNV_PRIME = 0x0100000001b3n;
const MASK64 = 0xffffffffffffffffn;
const REJECTED = 0xdeadbeefdeadbeefn;

function mix(h, v) {
  return ((h ^ (BigInt(v) & MASK64)) * FNV_PRIME) & MASK64;
}
function foldBytes(h, buf) {
  for (let i = 0; i < buf.length; i++) {
    h = ((h ^ BigInt(buf[i])) * FNV_PRIME) & MASK64;
  }
  return h;
}

function readStr(buf, pos) {
  const len = buf.readUInt32LE(pos);
  const start = pos + 4;
  return { bytes: buf.subarray(start, start + len), next: start + len };
}

function oracleOneCall(buf) {
  if (buf.length < 45) throw new Error("too short");
  if (!buf.subarray(0, 8).equals(MAGIC) || !buf.subarray(buf.length - 8).equals(MAGIC)) {
    throw new Error("bad magic");
  }
  const footerPos = buf.length - 8 - 29;
  if (buf[footerPos] !== OP.FOOTER || buf.readBigUInt64LE(footerPos + 1) !== 20n) {
    throw new Error("bad footer");
  }
  const summaryStart = Number(buf.readBigUInt64LE(footerPos + 9));
  const summaryOffsetStart = Number(buf.readBigUInt64LE(footerPos + 17));
  const summaryCrc = buf.readUInt32LE(footerPos + 25);
  if (summaryCrc !== 0 && crc32(buf.subarray(summaryStart, footerPos + 25)) !== summaryCrc) {
    throw new Error("bad summary_crc");
  }

  // Parse Summary section
  const summaryEnd = summaryOffsetStart !== 0 ? summaryOffsetStart : footerPos;
  let pos = summaryStart;
  let stats = null;
  const schemas = [];
  const channels = [];
  const chunkIndexes = [];
  const attIndexes = [];
  const metaIndexes = [];

  while (pos < summaryEnd) {
    const op = buf[pos];
    const len = Number(buf.readBigUInt64LE(pos + 1));
    const body = buf.subarray(pos + 9, pos + 9 + len);
    pos += 9 + len;

    if (op === OP.STATISTICS) {
      const cmcLen = body.readUInt32LE(42);
      const cmc = [];
      for (let off = 46; off < 46 + cmcLen; off += 10) {
        cmc.push([body.readUInt16LE(off), body.readBigUInt64LE(off + 2)]);
      }
      cmc.sort((a, b) => a[0] - b[0]);
      stats = {
        message_count: body.readBigUInt64LE(0),
        schema_count: body.readUInt16LE(8),
        channel_count: body.readUInt32LE(10),
        attachment_count: body.readUInt32LE(14),
        metadata_count: body.readUInt32LE(18),
        chunk_count: body.readUInt32LE(22),
        message_start_time: body.readBigUInt64LE(26),
        message_end_time: body.readBigUInt64LE(34),
        channel_message_counts: cmc,
      };
    } else if (op === OP.SCHEMA) {
      const id = body.readUInt16LE(0);
      const name = readStr(body, 2);
      const enc = readStr(body, name.next);
      const dlen = body.readUInt32LE(enc.next);
      const data = body.subarray(enc.next + 4, enc.next + 4 + dlen);
      schemas.push({ id, name: name.bytes, encoding: enc.bytes, data });
    } else if (op === OP.CHANNEL) {
      const id = body.readUInt16LE(0);
      const schema_id = body.readUInt16LE(2);
      const topic = readStr(body, 4);
      const enc = readStr(body, topic.next);
      const mlen = body.readUInt32LE(enc.next);
      const meta = [];
      let mp = enc.next + 4;
      const mend = mp + mlen;
      while (mp < mend) {
        const k = readStr(body, mp);
        const v = readStr(body, k.next);
        meta.push([k.bytes, v.bytes]);
        mp = v.next;
      }
      meta.sort((a, b) => a[0].compare(b[0]));
      channels.push({ id, schema_id, topic: topic.bytes, message_encoding: enc.bytes, metadata: meta });
    } else if (op === OP.CHUNK_INDEX) {
      const mst = body.readBigUInt64LE(0);
      const met = body.readBigUInt64LE(8);
      const cso = body.readBigUInt64LE(16);
      const clen = body.readBigUInt64LE(24);
      const miolen = body.readUInt32LE(32);
      const mio = [];
      for (let off = 36; off < 36 + miolen; off += 10) {
        mio.push([body.readUInt16LE(off), body.readBigUInt64LE(off + 2)]);
      }
      mio.sort((a, b) => a[0] - b[0]);
      const p2 = 36 + miolen;
      const milen = body.readBigUInt64LE(p2);
      const comp = readStr(body, p2 + 8);
      const csize = body.readBigUInt64LE(comp.next);
      const usize = body.readBigUInt64LE(comp.next + 8);
      chunkIndexes.push({
        message_start_time: mst,
        message_end_time: met,
        chunk_start_offset: cso,
        chunk_length: clen,
        message_index_offsets: mio,
        message_index_length: milen,
        compression: comp.bytes,
        compressed_size: csize,
        uncompressed_size: usize,
      });
    } else if (op === OP.ATTACHMENT_INDEX) {
      const name = readStr(body, 40);
      const mt = readStr(body, name.next);
      attIndexes.push({
        offset: body.readBigUInt64LE(0),
        length: body.readBigUInt64LE(8),
        log_time: body.readBigUInt64LE(16),
        create_time: body.readBigUInt64LE(24),
        data_size: body.readBigUInt64LE(32),
        name: name.bytes,
        media_type: mt.bytes,
      });
    } else if (op === OP.METADATA_INDEX) {
      const name = readStr(body, 16);
      metaIndexes.push({
        offset: body.readBigUInt64LE(0),
        length: body.readBigUInt64LE(8),
        name: name.bytes,
      });
    }
  }

  schemas.sort((a, b) => a.id - b.id);
  channels.sort((a, b) => a.id - b.id);
  const topicByCid = new Map(channels.map((c) => [c.id, c.topic]));

  // Fold Phase 1: Summary
  let h = FNV_OFFSET;
  h = mix(h, stats.message_count);
  h = mix(h, stats.schema_count);
  h = mix(h, stats.channel_count);
  h = mix(h, stats.attachment_count);
  h = mix(h, stats.metadata_count);
  h = mix(h, stats.chunk_count);
  h = mix(h, stats.message_start_time);
  h = mix(h, stats.message_end_time);
  for (const [cid, cnt] of stats.channel_message_counts) {
    h = mix(h, cid);
    h = mix(h, cnt);
  }
  h = mix(h, stats.channel_message_counts.length);

  for (const s of schemas) {
    h = mix(h, s.id);
    h = mix(h, s.name.length);
    h = foldBytes(h, s.name);
    h = mix(h, s.encoding.length);
    h = foldBytes(h, s.encoding);
    h = mix(h, s.data.length);
    h = foldBytes(h, s.data);
  }
  h = mix(h, schemas.length);

  for (const c of channels) {
    h = mix(h, c.id);
    h = mix(h, c.schema_id);
    h = mix(h, c.topic.length);
    h = foldBytes(h, c.topic);
    h = mix(h, c.message_encoding.length);
    h = foldBytes(h, c.message_encoding);
    for (const [k, v] of c.metadata) {
      h = mix(h, k.length);
      h = foldBytes(h, k);
      h = mix(h, v.length);
      h = foldBytes(h, v);
    }
    h = mix(h, c.metadata.length);
  }
  h = mix(h, channels.length);

  for (const ci of chunkIndexes) {
    h = mix(h, ci.message_start_time);
    h = mix(h, ci.message_end_time);
    h = mix(h, ci.chunk_start_offset);
    h = mix(h, ci.chunk_length);
    h = mix(h, ci.message_index_length);
    h = mix(h, ci.compression.length);
    h = foldBytes(h, ci.compression);
    h = mix(h, ci.compressed_size);
    h = mix(h, ci.uncompressed_size);
    for (const [cid, off] of ci.message_index_offsets) {
      h = mix(h, cid);
      h = mix(h, off);
    }
    h = mix(h, ci.message_index_offsets.length);
  }
  h = mix(h, chunkIndexes.length);

  for (const ai of attIndexes) {
    h = mix(h, ai.offset);
    h = mix(h, ai.length);
    h = mix(h, ai.log_time);
    h = mix(h, ai.create_time);
    h = mix(h, ai.data_size);
    h = mix(h, ai.name.length);
    h = foldBytes(h, ai.name);
    h = mix(h, ai.media_type.length);
    h = foldBytes(h, ai.media_type);
  }
  h = mix(h, attIndexes.length);

  for (const mi of metaIndexes) {
    h = mix(h, mi.offset);
    h = mix(h, mi.length);
    h = mix(h, mi.name.length);
    h = foldBytes(h, mi.name);
  }
  h = mix(h, metaIndexes.length);

  // Fold Phase 2: Stream all messages validating Chunk CRCs + DataEnd CRC
  let dpos = 8;
  let msgCount = 0n;
  while (dpos < summaryStart) {
    const op = buf[dpos];
    const len = Number(buf.readBigUInt64LE(dpos + 1));
    const body = buf.subarray(dpos + 9, dpos + 9 + len);
    const recStart = dpos;
    dpos += 9 + len;

    if (op === OP.DATA_END) {
      const savedDcrc = body.readUInt32LE(0);
      if (savedDcrc !== 0 && crc32(buf.subarray(0, recStart)) !== savedDcrc) {
        throw new Error("bad data_section_crc");
      }
      break;
    } else if (op === OP.CHUNK) {
      const ucrc = body.readUInt32LE(24);
      const comp = readStr(body, 28);
      if (comp.bytes.length !== 0) throw new Error("unexpected compression");
      const csize = Number(body.readBigUInt64LE(comp.next));
      const recs = body.subarray(comp.next + 8, comp.next + 8 + csize);
      if (ucrc !== 0 && crc32(recs) !== ucrc) throw new Error("bad chunk crc");
      let ip = 0;
      while (ip < recs.length) {
        const iop = recs[ip];
        const ilen = Number(recs.readBigUInt64LE(ip + 1));
        const ib = recs.subarray(ip + 9, ip + 9 + ilen);
        ip += 9 + ilen;
        if (iop === OP.MESSAGE) {
          const cid = ib.readUInt16LE(0);
          const seq = ib.readUInt32LE(2);
          const lt = ib.readBigUInt64LE(6);
          const pt = ib.readBigUInt64LE(14);
          const payload = ib.subarray(22);
          const topic = topicByCid.get(cid);
          if (!topic) throw new Error(`unknown channel ${cid}`);
          h = mix(h, cid);
          h = mix(h, topic.length);
          h = foldBytes(h, topic);
          h = mix(h, seq);
          h = mix(h, lt);
          h = mix(h, pt);
          h = mix(h, payload.length);
          h = foldBytes(h, payload);
          msgCount++;
        }
      }
    } else if (op === OP.MESSAGE) {
      const cid = body.readUInt16LE(0);
      const seq = body.readUInt32LE(2);
      const lt = body.readBigUInt64LE(6);
      const pt = body.readBigUInt64LE(14);
      const payload = body.subarray(22);
      const topic = topicByCid.get(cid);
      if (!topic) throw new Error(`unknown channel ${cid}`);
      h = mix(h, cid);
      h = mix(h, topic.length);
      h = foldBytes(h, topic);
      h = mix(h, seq);
      h = mix(h, lt);
      h = mix(h, pt);
      h = mix(h, payload.length);
      h = foldBytes(h, payload);
      msgCount++;
    }
  }

  if (msgCount === 0n || msgCount !== stats.message_count) {
    throw new Error(`msgCount mismatch: ${msgCount} vs ${stats.message_count}`);
  }
  h = mix(h, msgCount);
  if (h === REJECTED) h ^= 1n;
  return { checksum: h, msgCount: Number(msgCount), chunkCount: chunkIndexes.length };
}

const fixture = buildFixture();
writeFileSync(OUT_PATH, fixture);

const sha256 = createHash("sha256").update(fixture).digest("hex");
const { checksum, msgCount, chunkCount } = oracleOneCall(fixture);
console.log(`fixture: ${OUT_PATH}`);
console.log(`size:    ${fixture.length} bytes (${(fixture.length / 1024).toFixed(2)} KiB)`);
console.log(`sha256:  ${sha256}`);
console.log(`chunks:  ${chunkCount}, messages: ${msgCount}`);
console.log(`oracle:  0x${checksum.toString(16).padStart(16, "0")} (${checksum.toString(10)})`);

#!/usr/bin/env node
// Deterministic fixture generator and independent RFC 7252 CoAP wire oracle for 137-coap-wire.
// Produces 1,800 realistic IoT CoAP UDP datagrams (u16 BE length-prefixed, ~160-200 KiB total)
// exercising CON/NON/ACK/RST, Empty/GET/POST/PUT/DELETE/FETCH/PATCH/2.01/2.04/2.05/4.00/4.04/4.29/5.03,
// tokens 0..=8 B, repeatable UriPath/UriQuery, ContentFormat, Observe, Block1/Block2, MaxAge, ETag,
// Size1/Size2, IfMatch/IfNoneMatch, LocationPath/LocationQuery, ProxyUri/ProxyScheme, NoResponse,
// extended deltas 13 & 14, extended lengths 13, and JSON/CBOR/SenML/Link-Format/text/binary payloads.
import { writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(HERE, "fixture.bin");
const PACKET_COUNT = 1800;

// ---------------------------------------------------------------------------
// Deterministic PRNG (SplitMix64, zero Math.random / Date)
// ---------------------------------------------------------------------------
let rngState = 0x517cc1b727220a95n;
function nextU64() {
  rngState = (rngState + 0x9e3779b97f4a7c15n) & 0xffffffffffffffffn;
  let z = rngState;
  z = ((z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n) & 0xffffffffffffffffn;
  z = ((z ^ (z >> 27n)) * 0x94d049bb133111ebn) & 0xffffffffffffffffn;
  return (z ^ (z >> 31n)) & 0xffffffffffffffffn;
}
function nextU32() {
  return Number(nextU64() & 0xffffffffn);
}
function nextRange(max) {
  return nextU32() % max;
}
function nextBytes(len) {
  const out = Buffer.allocUnsafe(len);
  for (let i = 0; i < len; i++) {
    out[i] = nextU32() & 0xff;
  }
  return out;
}

// ---------------------------------------------------------------------------
// FNV-1a 64-bit wrapping hash (HARNESS.md specification)
// ---------------------------------------------------------------------------
const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const U64_MASK = 0xffffffffffffffffn;

function mix(h, v) {
  return ((h ^ (BigInt(v) & U64_MASK)) * FNV_PRIME) & U64_MASK;
}
function foldBytes(h, buf) {
  let acc = h;
  for (let i = 0; i < buf.length; i++) {
    acc = ((acc ^ BigInt(buf[i])) * FNV_PRIME) & U64_MASK;
  }
  return acc;
}

// ---------------------------------------------------------------------------
// Independent RFC 7252 Wire Encoder & Decoder
// ---------------------------------------------------------------------------
function encodeUint(v) {
  const n = v >>> 0;
  if (n === 0) return Buffer.alloc(0);
  if (n <= 0xff) return Buffer.from([n]);
  if (n <= 0xffff) return Buffer.from([(n >> 8) & 0xff, n & 0xff]);
  if (n <= 0xffffff) return Buffer.from([(n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff]);
  return Buffer.from([(n >>> 24) & 0xff, (n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff]);
}

function encodeBlock(num, more, szx) {
  const raw = ((num & 0xfffff) << 4) | (more ? 8 : 0) | (szx & 7);
  return encodeUint(raw >>> 0);
}

function encodeCoapPacket({ msgType, code, messageId, token, options, payload }) {
  if (token.length > 8) throw new Error("token > 8");
  const sorted = options
    .map((o, idx) => ({ number: o.number, value: o.value, idx }))
    .sort((a, b) => (a.number !== b.number ? a.number - b.number : a.idx - b.idx));

  const parts = [];
  const hdr = Buffer.allocUnsafe(4);
  hdr[0] = (1 << 6) | ((msgType & 3) << 4) | (token.length & 0x0f);
  hdr[1] = code & 0xff;
  hdr.writeUInt16BE(messageId & 0xffff, 2);
  parts.push(hdr);
  if (token.length > 0) parts.push(token);

  let lastNum = 0;
  for (const opt of sorted) {
    const delta = opt.number - lastNum;
    const len = opt.value.length;
    const optHdr = [];

    let dNib;
    if (delta <= 12) dNib = delta;
    else if (delta < 269) dNib = 13;
    else dNib = 14;

    let lNib;
    if (len <= 12) lNib = len;
    else if (len < 269) lNib = 13;
    else lNib = 14;

    optHdr.push((dNib << 4) | lNib);
    if (delta > 12 && delta < 269) {
      optHdr.push(delta - 13);
    } else if (delta >= 269) {
      const ext = delta - 269;
      optHdr.push((ext >> 8) & 0xff, ext & 0xff);
    }
    if (len > 12 && len < 269) {
      optHdr.push(len - 13);
    } else if (len >= 269) {
      const ext = len - 269;
      optHdr.push((ext >> 8) & 0xff, ext & 0xff);
    }

    parts.push(Buffer.from(optHdr));
    if (len > 0) parts.push(opt.value);
    lastNum = opt.number;
  }

  if (code !== 0 && payload.length > 0) {
    parts.push(Buffer.from([0xff]));
    parts.push(payload);
  }

  const pkt = Buffer.concat(parts);
  if (pkt.length > 1280) throw new Error(`packet > 1280 bytes: ${pkt.length}`);
  return pkt;
}

function decodeCoapPacket(buf) {
  if (buf.length < 4) throw new Error("short header");
  const b0 = buf[0];
  const version = (b0 >> 6) & 3;
  if (version !== 1) throw new Error("bad version");
  const msgType = (b0 >> 4) & 3;
  const tkl = b0 & 0x0f;
  if (tkl > 8 || 4 + tkl > buf.length) throw new Error("bad tkl");
  const code = buf[1];
  const messageId = buf.readUInt16BE(2);
  const token = buf.subarray(4, 4 + tkl);

  let pos = 4 + tkl;
  let lastNum = 0;
  const options = [];
  let payload = Buffer.alloc(0);

  while (pos < buf.length) {
    const ob = buf[pos];
    if (ob === 0xff) {
      pos += 1;
      if (pos >= buf.length) throw new Error("empty payload after 0xFF");
      payload = buf.subarray(pos);
      pos = buf.length;
      break;
    }
    pos += 1;
    let delta = (ob >> 4) & 0x0f;
    let len = ob & 0x0f;
    if (delta === 13) {
      delta = buf[pos] + 13;
      pos += 1;
    } else if (delta === 14) {
      delta = buf.readUInt16BE(pos) + 269;
      pos += 2;
    } else if (delta === 15) {
      throw new Error("reserved delta 15");
    }
    if (len === 13) {
      len = buf[pos] + 13;
      pos += 1;
    } else if (len === 14) {
      len = buf.readUInt16BE(pos) + 269;
      pos += 2;
    } else if (len === 15) {
      throw new Error("reserved len 15");
    }
    lastNum += delta;
    if (lastNum > 0xffff || pos + len > buf.length) throw new Error("option bounds");
    options.push({ number: lastNum, value: buf.subarray(pos, pos + len) });
    pos += len;
  }

  return { version, msgType, code, messageId, token, options, payload };
}

// ---------------------------------------------------------------------------
// Realistic IoT Corpus Generation
// ---------------------------------------------------------------------------
const HOSTS = ["gw-eu01.iot.local", "coap.edge.internal", "mesh-hub-04.lan", "farm.sensors.net"];
const SITES = ["eu-west", "us-east", "sa-east", "ap-south", "lab-01"];
const SENSORS = ["temp", "humidity", "pressure", "co2", "soil", "voltage", "flow", "lux"];
const UNITS = ["unit=c", "unit=pa", "unit=ppm", "unit=mv", "avg=60s", "fmt=compact"];

function buildPacket(i) {
  const kind = i % 20;
  const mid = (0x1000 + ((i * 37 + nextRange(997)) & 0xffff)) & 0xffff;

  // 1) Empty CON/ACK/RST (10%: kind 18, 19)
  if (kind === 18 || kind === 19) {
    const mt = kind === 18 ? 2 : nextRange(2) === 0 ? 3 : 0; // ACK, RST, or CON ping
    return encodeCoapPacket({
      msgType: mt,
      code: 0x00,
      messageId: mid,
      token: Buffer.alloc(0),
      options: [],
      payload: Buffer.alloc(0),
    });
  }

  // 2) Telemetry POST (25%: kind 0..4)
  if (kind <= 4) {
    const mt = kind % 2 === 0 ? 0 : 1; // CON or NON
    const tokLen = 4 + nextRange(5); // 4..8
    const sensor = SENSORS[nextRange(SENSORS.length)];
    const site = SITES[nextRange(SITES.length)];
    const nodeId = `node-${(i % 64).toString().padStart(2, "0")}`;
    const temp = (1800 + nextRange(1600)) / 100;
    const hum = 30 + nextRange(65);
    const bat = (320 + nextRange(100)) / 100;
    const isSenml = kind === 4;
    const bodyStr = isSenml
      ? `[{"bn":"urn:dev:mac:${nodeId}:","bt":${1735600000 + i},"n":"${sensor}","v":${temp.toFixed(2)}},{"n":"bat","u":"V","v":${bat.toFixed(2)}}]`
      : `{"dev":"${nodeId}","site":"${site}","sensor":"${sensor}","val":${temp.toFixed(2)},"rh":${hum},"bat":${bat.toFixed(2)},"seq":${i}}`;
    const payload = Buffer.from(bodyStr, "utf8");
    const opts = [
      { number: 3, value: Buffer.from(HOSTS[nextRange(HOSTS.length)], "utf8") }, // UriHost
      { number: 11, value: Buffer.from("api", "utf8") },
      { number: 11, value: Buffer.from("v1", "utf8") },
      { number: 11, value: Buffer.from(nodeId, "utf8") },
      { number: 11, value: Buffer.from(sensor, "utf8") },
      { number: 12, value: encodeUint(isSenml ? 110 : 50) }, // ContentFormat
      { number: 15, value: Buffer.from(`site=${site}`, "utf8") },
      { number: 15, value: Buffer.from(UNITS[nextRange(UNITS.length)], "utf8") },
      { number: 60, value: encodeUint(payload.length) }, // Size1
    ];
    if (mt === 1) {
      // Delta 13: 258 - 60 = 198 (13..=268)
      opts.push({ number: 258, value: encodeUint(26) }); // NoResponse
    }
    return encodeCoapPacket({
      msgType: mt,
      code: 0x02, // POST
      messageId: mid,
      token: nextBytes(tokLen),
      options: opts,
      payload,
    });
  }

  // 3) Sensor GET / Observe Subscribe / Block2 Fetch (15%: kind 5..7)
  if (kind <= 7) {
    const tokLen = nextRange(9); // 0..8
    const sensor = SENSORS[nextRange(SENSORS.length)];
    const opts = [];
    if (kind === 5) {
      opts.push({ number: 1, value: nextBytes(4) }); // IfMatch
    } else {
      opts.push({ number: 4, value: nextBytes(4) }); // ETag
    }
    if (kind !== 7) {
      opts.push({ number: 6, value: encodeUint(kind === 5 ? 0 : 1) }); // Observe Register/Deregister
    }
    opts.push({ number: 7, value: encodeUint(5683) }); // UriPort
    opts.push({ number: 11, value: Buffer.from("sensors", "utf8") });
    opts.push({ number: 11, value: Buffer.from(`zone-${i % 12}`, "utf8") });
    opts.push({ number: 11, value: Buffer.from(sensor, "utf8") });
    opts.push({ number: 15, value: Buffer.from(`limit=${10 + nextRange(50)}`, "utf8") });
    opts.push({ number: 17, value: encodeUint(kind === 6 ? 60 : 50) }); // Accept
    opts.push({ number: 23, value: encodeBlock(nextRange(16), false, nextRange(7)) }); // Block2
    if (kind === 7) {
      // Delta 14: 292 - 23 = 269 (exact boundary of 2-byte extended delta 14!)
      opts.push({ number: 292, value: nextBytes(4) }); // RequestTag
    }
    return encodeCoapPacket({
      msgType: 0, // CON
      code: 0x01, // GET
      messageId: mid,
      token: nextBytes(tokLen),
      options: opts,
      payload: Buffer.alloc(0),
    });
  }

  // 4) Observe Notification & 2.05 Content Response (25%: kind 8..12)
  if (kind <= 12) {
    const mt = kind === 8 ? 2 : kind === 9 ? 1 : 0; // ACK, NON, CON
    const tokLen = 2 + nextRange(7); // 2..8
    const isCbor = kind === 10 || kind === 11;
    const cf = kind === 10 ? 60 : kind === 11 ? 112 : kind === 12 ? 0 : 50;
    const obsSeq = (i * 193 + nextRange(4096)) & 0xffffff;
    const payload = isCbor
      ? nextBytes(48 + nextRange(72))
      : cf === 0
      ? Buffer.from(`ok;seq=${obsSeq};temp=${(20 + nextRange(150) / 10).toFixed(1)}C;status=nominal`, "utf8")
      : Buffer.from(
          `{"id":${i},"obs":${obsSeq},"readings":[${nextRange(100)},${nextRange(100)},${nextRange(100)},${nextRange(100)}],"ok":true}`,
          "utf8"
        );
    const opts = [
      { number: 4, value: nextBytes(2 + nextRange(5)) }, // ETag
      { number: 6, value: encodeUint(obsSeq) }, // Observe (1..3B uint)
      { number: 12, value: encodeUint(cf) }, // ContentFormat
      { number: 14, value: encodeUint(30 + nextRange(3600)) }, // MaxAge
      { number: 23, value: encodeBlock(nextRange(256), kind === 11, nextRange(7)) }, // Block2
      { number: 28, value: encodeUint(payload.length * (1 + nextRange(8))) }, // Size2
    ];
    if (kind === 12) {
      // Delta 14: 600 - 28 = 572 (2-byte extended delta 14!)
      opts.push({ number: 600, value: Buffer.from(`trace-${i}`, "utf8") });
    }
    return encodeCoapPacket({
      msgType: mt,
      code: 0x45, // 2.05 Content
      messageId: mid,
      token: nextBytes(tokLen),
      options: opts,
      payload,
    });
  }

  // 5) Block-Wise PUT / 2.01 Created / 2.04 Changed (15%: kind 13..15)
  if (kind <= 15) {
    const isReq = kind !== 15;
    const code = kind === 13 ? 0x03 : kind === 14 ? 0x41 : 0x44; // PUT, 2.01 Created, 2.04 Changed
    const tokLen = 4 + nextRange(5);
    const opts = [];
    if (kind === 13) {
      opts.push({ number: 5, value: Buffer.alloc(0) }); // IfNoneMatch (0-byte option)
      opts.push({ number: 11, value: Buffer.from("firmware", "utf8") });
      opts.push({ number: 11, value: Buffer.from("v2.4.1", "utf8") });
      opts.push({ number: 12, value: encodeUint(42) }); // OctetStream
      opts.push({ number: 27, value: encodeBlock(nextRange(512), true, 3 + nextRange(4)) }); // Block1
      opts.push({ number: 60, value: encodeUint(65536) }); // Size1
      // Delta 13: 258 - 60 = 198, then Delta 14: 540 - 258 = 282
      opts.push({ number: 258, value: encodeUint(0) }); // NoResponse
      opts.push({ number: 540, value: nextBytes(6) });
    } else {
      opts.push({ number: 8, value: Buffer.from("resources", "utf8") }); // LocationPath
      opts.push({ number: 8, value: Buffer.from(`item-${i}`, "utf8") });
      opts.push({ number: 12, value: encodeUint(50) });
      opts.push({ number: 20, value: Buffer.from(`rev=${i % 99}`, "utf8") }); // LocationQuery
      opts.push({ number: 27, value: encodeBlock(nextRange(64), false, 4) }); // Block1 echo
    }
    const payload = isReq ? nextBytes(64 + nextRange(64)) : Buffer.from(`{"stored":true,"id":${i}}`, "utf8");
    return encodeCoapPacket({
      msgType: kind === 13 ? 0 : 2,
      code,
      messageId: mid,
      token: nextBytes(tokLen),
      options: opts,
      payload,
    });
  }

  // 6) Proxy / Discovery / DELETE / FETCH / PATCH / Error Responses (10%: kind 16, 17)
  if (kind === 16) {
    const methodCodes = [0x04, 0x05, 0x06]; // DELETE, FETCH, PATCH
    const code = methodCodes[nextRange(methodCodes.length)];
    const tokLen = 3 + nextRange(6);
    const proxyUrl = `coap://edge-gw-${i % 16}.iot.local:5683/sensors/batch/${i}?mode=fast`;
    // proxyUrl length ~62 bytes => exercises extended option length 13!
    const opts = [
      { number: 12, value: encodeUint(50) },
      { number: 35, value: Buffer.from(proxyUrl, "utf8") }, // ProxyUri (len 13!)
      { number: 39, value: Buffer.from("coap", "utf8") }, // ProxyScheme
    ];
    const payload = code === 0x04 ? Buffer.alloc(0) : Buffer.from(`{"op":"replace","k":"rate","v":${10 + (i % 50)}}`, "utf8");
    return encodeCoapPacket({
      msgType: 0,
      code,
      messageId: mid,
      token: nextBytes(tokLen),
      options: opts,
      payload,
    });
  }

  // kind === 17: Discovery Link-Format or 4.04 / 4.00 / 4.29 / 5.03 response
  const isDiscovery = i % 34 === 17;
  const errCodes = [0x80, 0x84, 0x9d, 0xa3]; // 4.00, 4.04, 4.29, 5.03
  const code = isDiscovery ? 0x45 : errCodes[nextRange(errCodes.length)];
  const tokLen = 1 + nextRange(8);
  const opts = [
    { number: 12, value: encodeUint(isDiscovery ? 40 : 0) }, // LinkFormat or TextPlain
    { number: 14, value: encodeUint(isDiscovery ? 300 : 10) }, // MaxAge
  ];
  const payload = isDiscovery
    ? Buffer.from(
        `</sensors/temp>;rt="temperature-c";if="sensor";ct=50;obs,</sensors/hum>;rt="humidity";ct=60,</fw>;rt="ota";sz=65536`,
        "utf8"
      )
    : Buffer.from(`err:code=0x${code.toString(16)};pkt=${i};retry_after=5`, "utf8");
  return encodeCoapPacket({
    msgType: 2, // ACK
    code,
    messageId: mid,
    token: nextBytes(tokLen),
    options: opts,
    payload,
  });
}

// ---------------------------------------------------------------------------
// Generate fixture.bin & compute independent JS oracle FNV-1a checksum
// ---------------------------------------------------------------------------
const framedChunks = [];
let totalRawWire = 0;
let totalOptions = 0;
let totalReencodedPackets = 0;
let totalReencodedBytes = 0;
let delta13Count = 0;
let delta14Count = 0;

let h = FNV_OFFSET;

for (let i = 0; i < PACKET_COUNT; i++) {
  const pktBytes = buildPacket(i);
  totalRawWire += pktBytes.length;

  const prefix = Buffer.allocUnsafe(2);
  prefix.writeUInt16BE(pktBytes.length, 0);
  framedChunks.push(prefix, pktBytes);

  // Independent decode & fold (exact kernel contract)
  const dec = decodeCoapPacket(pktBytes);
  h = mix(h, dec.version);
  h = mix(h, dec.msgType);
  h = mix(h, dec.code);
  h = mix(h, dec.messageId);
  h = mix(h, dec.token.length);
  h = foldBytes(h, dec.token);

  let lastNum = 0;
  for (const opt of dec.options) {
    const d = opt.number - lastNum;
    if (d >= 13 && d < 269) delta13Count++;
    else if (d >= 269) delta14Count++;
    lastNum = opt.number;
    totalOptions++;
    h = mix(h, opt.number);
    h = mix(h, opt.value.length);
    h = foldBytes(h, opt.value);
  }
  h = mix(h, dec.options.length);
  h = mix(h, dec.payload.length);
  h = foldBytes(h, dec.payload);

  // Re-serialize every 4th packet and fold encoded wire length + bytes
  if ((i & 3) === 0) {
    const reenc = encodeCoapPacket(dec);
    if (!reenc.equals(pktBytes)) {
      throw new Error(`round-trip mismatch at packet ${i}`);
    }
    totalReencodedPackets++;
    totalReencodedBytes += reenc.length;
    h = mix(h, reenc.length);
    h = foldBytes(h, reenc);
  }
}

h = mix(h, PACKET_COUNT);

const fixture = Buffer.concat(framedChunks);
writeFileSync(OUT_PATH, fixture);
const sha256 = createHash("sha256").update(fixture).digest("hex");

console.log(`fixture_path=${OUT_PATH}`);
console.log(`fixture_bytes=${fixture.length}`);
console.log(`fixture_sha256=${sha256}`);
console.log(`packets=${PACKET_COUNT} raw_wire_bytes=${totalRawWire} options=${totalOptions}`);
console.log(`delta13_opts=${delta13Count} delta14_opts=${delta14Count}`);
console.log(`reencoded_packets=${totalReencodedPackets} reencoded_bytes=${totalReencodedBytes}`);
console.log(`oracle_checksum_hex=0x${h.toString(16).padStart(16, "0")}`);
console.log(`oracle_checksum_dec=${h.toString(10)}`);

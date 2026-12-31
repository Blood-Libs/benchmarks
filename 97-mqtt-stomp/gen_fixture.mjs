#!/usr/bin/env node
// Deterministic OASIS MQTT v3.1.1 binary packet stream generator for 97-mqtt-stomp.
// Format: continuous concatenated MQTT v3.1.1 (Protocol Level 4) wire packets.
// Covers all 14 MQTT v3.1.1 Control Packet types:
//   CONNECT (with optional Will & Login), CONNACK, PUBLISH (QoS 0/1/2 with 1-byte and
//   2-byte varint remaining lengths), PUBACK, PUBREC, PUBREL, PUBCOMP, SUBSCRIBE
//   (multi-filter with + and # wildcards), SUBACK, UNSUBSCRIBE, UNSUBACK,
//   PINGREQ, PINGRESP, DISCONNECT.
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

const rng = mulberry32(0x97311001);
const randInt = (lo, hi) => lo + Math.floor(rng() * (hi - lo + 1));
const pick = (arr) => arr[Math.floor(rng() * arr.length)];

function encodeVarint(val) {
  const out = [];
  let x = val;
  do {
    let b = x & 0x7f;
    x >>>= 7;
    if (x > 0) b |= 0x80;
    out.push(b);
  } while (x > 0);
  return Buffer.from(out);
}

function u16be(v) {
  const b = Buffer.alloc(2);
  b.writeUInt16BE(v, 0);
  return b;
}

function mqttStr(s) {
  const raw = Buffer.from(s, 'utf8');
  return Buffer.concat([u16be(raw.length), raw]);
}

function mqttBin(buf) {
  return Buffer.concat([u16be(buf.length), buf]);
}

function frame(typeCode, flags, body) {
  const first = Buffer.from([((typeCode & 0x0f) << 4) | (flags & 0x0f)]);
  return Buffer.concat([first, encodeVarint(body.length), body]);
}

const REGIONS = ['sa-east-1', 'us-east-1', 'eu-west-1', 'ap-south-1', 'us-west-2'];
const DEVICES = ['gateway', 'inverter', 'thermostat', 'meter', 'tracker', 'plc', 'relay', 'camera'];
const METRICS = ['temp', 'voltage', 'humidity', 'rpm', 'pressure', 'power', 'status', 'heartbeat'];
const USERS = ['iot-ingest', 'edge-agent', 'broker-bridge', 'fleet-sync', 'telemetry-gw'];

function makePayload(len) {
  const buf = Buffer.alloc(len);
  const mode = randInt(0, 1);
  if (mode === 0) {
    // Realistic JSON telemetry payload padded/trimmed to target length
    const base = `{"dev":"${pick(DEVICES)}-${randInt(100, 999)}","reg":"${pick(REGIONS)}","ts":${1700000000 + randInt(0, 999999)},"val":${(randInt(100, 9999) / 100).toFixed(2)},"seq":${randInt(1, 65000)},"pad":"`;
    const b0 = Buffer.from(base, 'utf8');
    for (let i = 0; i < len; i++) {
      if (i < b0.length) buf[i] = b0[i];
      else if (i === len - 2) buf[i] = 0x22; // '"'
      else if (i === len - 1) buf[i] = 0x7d; // '}'
      else buf[i] = 97 + ((i * 7 + randInt(0, 25)) % 26);
    }
  } else {
    // Binary sensor frame (arbitrary bytes 0x00..0xFF)
    for (let i = 0; i < len; i++) {
      buf[i] = randInt(0, 255);
    }
  }
  return buf;
}

const packets = [];
let nextPkid = 1;
const allocPkid = () => {
  const id = nextPkid;
  nextPkid = nextPkid >= 65535 ? 1 : nextPkid + 1;
  return id;
};

const counts = new Array(15).fill(0);

function pushPkt(typeCode, buf) {
  packets.push(buf);
  counts[typeCode] += 1;
}

// Generate 1250 packets covering all 14 MQTT v3.1.1 packet types in realistic sessions
const N_PACKETS = 1250;
for (let i = 0; i < N_PACKETS; i++) {
  const r = i % 25;
  if (r === 0) {
    // CONNECT (1)
    const clean = (i & 1) === 0;
    const keepAlive = pick([15, 30, 60, 120, 300]);
    const hasWill = i % 50 === 0;
    const hasLogin = i % 75 !== 0;
    const willQos = pick([0, 1, 2]);
    const willRetain = (i & 2) !== 0;
    let flags = 0;
    if (clean) flags |= 0x02;
    if (hasWill) flags |= 0x04 | (willQos << 3) | (willRetain ? 0x20 : 0);
    if (hasLogin) flags |= 0xc0; // both username and password present
    const parts = [
      mqttStr('MQTT'),
      Buffer.from([4, flags]),
      u16be(keepAlive),
      mqttStr(`client-${pick(REGIONS)}-${i}`),
    ];
    if (hasWill) {
      parts.push(mqttStr(`lwt/${pick(REGIONS)}/${pick(DEVICES)}-${i}`));
      parts.push(mqttBin(Buffer.from(`offline:${i}`, 'utf8')));
    }
    if (hasLogin) {
      parts.push(mqttStr(pick(USERS)));
      parts.push(mqttStr(`tok_${(i * 7919) % 100000}_v4`));
    }
    pushPkt(1, frame(1, 0, Buffer.concat(parts)));
  } else if (r === 1) {
    // CONNACK (2)
    const code = i % 125 === 1 ? pick([1, 2, 3, 4, 5]) : 0;
    const sp = code === 0 && (i & 2) !== 0 ? 1 : 0;
    pushPkt(2, frame(2, 0, Buffer.from([sp, code])));
  } else if (r === 2) {
    // SUBSCRIBE (8, flags = 0x02)
    const pkid = allocPkid();
    const nSubs = randInt(1, 4);
    const parts = [u16be(pkid)];
    for (let s = 0; s < nSubs; s++) {
      const filt =
        s % 3 === 0
          ? `fleet/${pick(REGIONS)}/+/${pick(METRICS)}`
          : s % 3 === 1
            ? `devices/${pick(DEVICES)}/#`
            : `alerts/${pick(REGIONS)}/${pick(DEVICES)}/${pick(METRICS)}`;
      parts.push(mqttStr(filt));
      parts.push(Buffer.from([randInt(0, 2)]));
    }
    pushPkt(8, frame(8, 0x02, Buffer.concat(parts)));
  } else if (r === 3) {
    // SUBACK (9)
    const pkid = allocPkid();
    const nCodes = randInt(1, 4);
    const codes = [];
    for (let c = 0; c < nCodes; c++) {
      codes.push(pick([0x00, 0x01, 0x02, 0x80]));
    }
    pushPkt(9, frame(9, 0, Buffer.concat([u16be(pkid), Buffer.from(codes)])));
  } else if (r === 4 || r === 8 || r === 12 || r === 16 || r === 20 || r === 5 || r === 6 || r === 9 || r === 10 || r === 13 || r === 14 || r === 17 || r === 18 || r === 21) {
    // PUBLISH (3) — ~56% of stream, varied QoS 0/1/2 and payload lengths (16..384 B, incl. 2-byte varint!)
    const qos = r % 3;
    const dup = qos > 0 && randInt(0, 4) === 0;
    const retain = randInt(0, 3) === 0;
    const flags = (dup ? 0x08 : 0) | (qos << 1) | (retain ? 0x01 : 0);
    const topic = `fleet/${pick(REGIONS)}/${pick(DEVICES)}-${randInt(10, 999)}/${pick(METRICS)}`;
    const payloadLen = i % 5 === 0 ? randInt(140, 380) : randInt(24, 120);
    const parts = [mqttStr(topic)];
    if (qos > 0) parts.push(u16be(allocPkid()));
    parts.push(makePayload(payloadLen));
    pushPkt(3, frame(3, flags, Buffer.concat(parts)));
  } else if (r === 7) {
    // PUBACK (4)
    pushPkt(4, frame(4, 0, u16be(allocPkid())));
  } else if (r === 11) {
    // PUBREC (5)
    pushPkt(5, frame(5, 0, u16be(allocPkid())));
  } else if (r === 15) {
    // PUBREL (6, flags = 0x02)
    pushPkt(6, frame(6, 0x02, u16be(allocPkid())));
  } else if (r === 19) {
    // PUBCOMP (7)
    pushPkt(7, frame(7, 0, u16be(allocPkid())));
  } else if (r === 22) {
    // UNSUBSCRIBE (10, flags = 0x02)
    const pkid = allocPkid();
    const nFilts = randInt(1, 3);
    const parts = [u16be(pkid)];
    for (let u = 0; u < nFilts; u++) {
      parts.push(mqttStr(`fleet/${pick(REGIONS)}/${pick(DEVICES)}/+`));
    }
    pushPkt(10, frame(10, 0x02, Buffer.concat(parts)));
  } else if (r === 23) {
    // UNSUBACK (11)
    pushPkt(11, frame(11, 0, u16be(allocPkid())));
  } else {
    // r === 24: rotate PINGREQ (12), PINGRESP (13), DISCONNECT (14)
    const t = [12, 13, 14][(Math.floor(i / 25)) % 3];
    pushPkt(t, frame(t, 0, Buffer.alloc(0)));
  }
}

const out = Buffer.concat(packets);
writeFileSync(OUT_PATH, out);
const sha = createHash('sha256').update(out).digest('hex');
console.log(
  `97-mqtt-stomp fixture.bin: ${out.length} bytes (${packets.length} MQTT v3.1.1 packets, publish=${counts[3]}), sha256=${sha}`
);

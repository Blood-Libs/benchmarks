#!/usr/bin/env node
// Deterministic fixture generator for benchmark `330-multiaddr`.
// Zero `Math.random()`, zero timestamps: Mulberry32 PRNG seeded at `0x330a11ad`.
// Generates `_bench/330-multiaddr/fixture.bin` with:
//   - 1,200 realistic valid IPFS / libp2p / Filecoin / Ethereum Consensus multiaddresses
//   - 200 malformed text multiaddresses (strictly rejected by multiaddr 0.19.1)
//   - 200 malformed binary wire buffers (strictly rejected by multiaddr 0.19.1)

import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(__dirname, "fixture.bin");

// Mulberry32 deterministic PRNG
function makeRng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0);
  };
}

const rng = makeRng(0x330a11ad);
const nextInt = (max) => rng() % max;
const pick = (arr) => arr[nextInt(arr.length)];

// Exact Base58BTC encoder (for deterministic SHA2-256 `Qm...` & Ed25519 `12D3KooW...` PeerIds)
const B58_ALPHA = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
function encodeBase58Btc(bytes) {
  let zeros = 0;
  while (zeros < bytes.length && bytes[zeros] === 0) zeros++;
  const digits = [];
  for (let i = zeros; i < bytes.length; i++) {
    let carry = bytes[i];
    for (let j = 0; j < digits.length; j++) {
      carry += digits[j] * 256;
      digits[j] = carry % 58;
      carry = Math.floor(carry / 58);
    }
    while (carry > 0) {
      digits.push(carry % 58);
      carry = Math.floor(carry / 58);
    }
  }
  let out = "1".repeat(zeros);
  for (let k = digits.length - 1; k >= 0; k--) out += B58_ALPHA[digits[k]];
  return out;
}

// Exact lowercase Base32 (RFC 4648, no padding) for Onion / Onion3 / Garlic32
const B32_ALPHA = "abcdefghijklmnopqrstuvwxyz234567";
function encodeBase32Lower(bytes) {
  let out = "";
  let bits = 0;
  let acc = 0;
  for (const b of bytes) {
    acc = (acc << 8) | b;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += B32_ALPHA[(acc >>> bits) & 31];
    }
  }
  if (bits > 0) {
    out += B32_ALPHA[(acc << (5 - bits)) & 31];
  }
  return out;
}

// Exact Base64Url unpadded (Multibase `u...` for `/certhash`)
const B64U_ALPHA = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
function encodeBase64UrlNoPad(bytes) {
  let out = "";
  let i = 0;
  while (i + 3 <= bytes.length) {
    const v = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
    out += B64U_ALPHA[(v >>> 18) & 63];
    out += B64U_ALPHA[(v >>> 12) & 63];
    out += B64U_ALPHA[(v >>> 6) & 63];
    out += B64U_ALPHA[v & 63];
    i += 3;
  }
  const rem = bytes.length - i;
  if (rem === 1) {
    const v = bytes[i];
    out += B64U_ALPHA[(v >>> 2) & 63];
    out += B64U_ALPHA[(v & 3) << 4];
  } else if (rem === 2) {
    const v = (bytes[i] << 8) | bytes[i + 1];
    out += B64U_ALPHA[(v >>> 10) & 63];
    out += B64U_ALPHA[(v >>> 4) & 63];
    out += B64U_ALPHA[(v & 15) << 2];
  }
  return out;
}

function randBytes(len) {
  const out = new Uint8Array(len);
  for (let i = 0; i < len; i++) out[i] = rng() & 0xff;
  return out;
}

// Generate deterministic SHA2-256 (`Qm...`, 34 bytes: 0x12 0x20 + 32B) and
// Ed25519 Identity (`12D3KooW...`, 38 bytes: 0x00 0x24 0x08 0x01 0x12 0x20 + 32B) PeerIds
function makeSha256PeerId() {
  const raw = new Uint8Array(34);
  raw[0] = 0x12;
  raw[1] = 0x20;
  raw.set(randBytes(32), 2);
  return encodeBase58Btc(raw);
}

function makeEd25519PeerId() {
  const raw = new Uint8Array(38);
  raw[0] = 0x00;
  raw[1] = 0x24;
  raw[2] = 0x08;
  raw[3] = 0x01;
  raw[4] = 0x12;
  raw[5] = 0x20;
  raw.set(randBytes(32), 6);
  return encodeBase58Btc(raw);
}

function makePeerId() {
  return nextInt(2) === 0 ? makeSha256PeerId() : makeEd25519PeerId();
}

function makeCerthash() {
  const raw = new Uint8Array(34);
  raw[0] = 0x12;
  raw[1] = 0x20;
  raw.set(randBytes(32), 2);
  // Exercise Base64Url (`u`), Base32Lower (`b`), Base16Lower (`f`), and Base58Btc (`z`)
  const m = nextInt(4);
  if (m === 0 || m === 1) return "u" + encodeBase64UrlNoPad(raw);
  if (m === 2) return "b" + encodeBase32Lower(raw);
  let hex = "f";
  for (const b of raw) hex += b.toString(16).padStart(2, "0");
  return hex;
}

function makeIpv4() {
  const a = [10, 127, 172, 192, 147, 104, 34, 52, 138, 198][nextInt(10)];
  return `${a}.${nextInt(256)}.${nextInt(256)}.${nextInt(255) + 1}`;
}

function makeIpv6() {
  const kind = nextInt(5);
  if (kind === 0) return `2001:db8:${nextInt(0xffff).toString(16)}::${(nextInt(0xfffe) + 1).toString(16)}`;
  if (kind === 1) return `2604:1380:${nextInt(0xffff).toString(16)}:${nextInt(0xffff).toString(16)}::${(nextInt(0xfffe) + 1).toString(16)}`;
  if (kind === 2) return `fe80::${nextInt(0xffff).toString(16)}:${nextInt(0xffff).toString(16)}:${nextInt(0xffff).toString(16)}:${(nextInt(0xfffe) + 1).toString(16)}`;
  if (kind === 3) return `::ffff:${makeIpv4()}`;
  const segs = [];
  for (let i = 0; i < 8; i++) segs.push((nextInt(0xfffe) + 1).toString(16));
  return segs.join(":");
}

const DNS_HOSTS = [
  "bootstrap.libp2p.io",
  "sjc-1.bootstrap.libp2p.io",
  "ny5.bootstrap.libp2p.io",
  "ams-2.bootstrap.libp2p.io",
  "node.ipfs.io",
  "gateway.ipfs.dweb.link",
  "bootnode.mainnet.filecoin.io",
  "consensus.beacon.ethereum.org",
  "relay.polkadot.network",
  "p2p.celestia-arabica.org",
];

const HTTP_PATHS = [
  "api%2Fv0%2Fblock%2Fget",
  "eth%2Fv1%2Fbeacon%2Fheaders",
  "ipfs%2Fdag%2Fstat",
  "routing%2Fv1%2Fproviders",
  "a%2520space%2Fitem",
  "healthz",
];

const ZONES = ["eth0", "wlan0", "en0", "wg0", "lo0"];
const UNIX_SOCKS = ["ipfs.sock", "libp2p-ipc0", "beacon.sock", "relay0"];

// Build 1,200 realistic valid records
const VALID_COUNT = 1200;
const validRecords = [];

for (let i = 0; i < VALID_COUNT; i++) {
  const family = i % 10;
  const port = 1024 + nextInt(60000);
  const pushPort = 1 + nextInt(65535);
  let text = "";
  let matchingSuffix = "";

  if (family === 0) {
    // IPv4 + UDP + QUIC-v1 + P2P
    const pid = makePeerId();
    text = `/ip4/${makeIpv4()}/udp/${port}/quic-v1/p2p/${pid}`;
    matchingSuffix = `/quic-v1/p2p/${pid}`;
  } else if (family === 1) {
    // IPv6 + TCP + Noise / TLS + P2P
    const pid = makePeerId();
    const sec = nextInt(2) === 0 ? "noise" : "tls";
    text = `/ip6/${makeIpv6()}/tcp/${port}/${sec}/p2p/${pid}`;
    matchingSuffix = `/${sec}/p2p/${pid}`;
  } else if (family === 2) {
    // WebTransport + Certhash + P2P
    const ch = makeCerthash();
    const pid = makePeerId();
    const net = nextInt(2) === 0 ? `/ip4/${makeIpv4()}` : `/ip6/${makeIpv6()}`;
    text = `${net}/udp/${port}/quic-v1/webtransport/certhash/${ch}/p2p/${pid}`;
    matchingSuffix = `/p2p/${pid}`;
  } else if (family === 3) {
    // WebRTC-Direct + Certhash + P2P
    const ch = makeCerthash();
    const pid = makePeerId();
    text = `/ip4/${makeIpv4()}/udp/${port}/webrtc-direct/certhash/${ch}/p2p/${pid}`;
    matchingSuffix = `/webrtc-direct/certhash/${ch}/p2p/${pid}`;
  } else if (family === 4) {
    // DNS4 / DNS6 / DNSADDR + TCP + TLS + WS / WSS / SNI + P2P
    const host = pick(DNS_HOSTS);
    const pid = makePeerId();
    const dnsTag = pick(["dns", "dns4", "dns6", "dnsaddr"]);
    if (nextInt(2) === 0) {
      text = `/${dnsTag}/${host}/tcp/${port}/tls/sni/${host}/ws/p2p/${pid}`;
      matchingSuffix = `/ws/p2p/${pid}`;
    } else {
      text = `/${dnsTag}/${host}/tcp/${port}/wss/p2p/${pid}`;
      matchingSuffix = `/wss/p2p/${pid}`;
    }
  } else if (family === 5) {
    // HTTP + HTTP-Path (percent-encoded) + TLS
    const hp = pick(HTTP_PATHS);
    const host = pick(DNS_HOSTS);
    text = `/dns4/${host}/tcp/${port}/tls/http/http-path/${hp}`;
    matchingSuffix = `/http/http-path/${hp}`;
  } else if (family === 6) {
    // Relay p2p-circuit
    const relayPid = makePeerId();
    const targetPid = makePeerId();
    const prefix = nextInt(2) === 0
      ? `/dnsaddr/${pick(DNS_HOSTS)}`
      : `/ip4/${makeIpv4()}/tcp/${port}`;
    text = `${prefix}/p2p/${relayPid}/p2p-circuit/p2p/${targetPid}`;
    matchingSuffix = `/p2p-circuit/p2p/${targetPid}`;
  } else if (family === 7) {
    // Onion3 / Onion v2 + P2P
    const pid = makePeerId();
    if (nextInt(3) !== 0) {
      const o3 = encodeBase32Lower(randBytes(35));
      text = `/onion3/${o3}:${port}/p2p/${pid}`;
    } else {
      const o2 = encodeBase32Lower(randBytes(10));
      text = `/onion/${o2}:${port}/p2p/${pid}`;
    }
    matchingSuffix = `/p2p/${pid}`;
  } else if (family === 8) {
    // IPv6 + ip6zone + TCP + x-parity-ws / IPFS alias
    const pid = makePeerId();
    const z = pick(ZONES);
    if (nextInt(2) === 0) {
      text = `/ip6/fe80::${(nextInt(0xfffe) + 1).toString(16)}/ip6zone/${z}/tcp/${port}/ipfs/${pid}`;
      matchingSuffix = `/p2p/${pid}`;
    } else {
      text = `/ip4/${makeIpv4()}/tcp/${port}/x-parity-ws/%2Fws%2Fv1/p2p/${pid}`;
      matchingSuffix = `/p2p/${pid}`;
    }
  } else {
    // Memory / Unix / DCCP / SCTP / UTP / IPCIDR / Garlic32
    const sub = nextInt(5);
    if (sub === 0) {
      const mport = (rng() >>> 0) + 1;
      const pid = makePeerId();
      text = `/memory/${mport}/p2p/${pid}`;
      matchingSuffix = `/p2p/${pid}`;
    } else if (sub === 1) {
      const sock = pick(UNIX_SOCKS);
      text = `/unix/${sock}/http`;
      matchingSuffix = `/http`;
    } else if (sub === 2) {
      text = `/ip4/${makeIpv4()}/ipcidr/${8 + nextInt(24)}/dccp/${port}`;
      matchingSuffix = `/dccp/${port}`;
    } else if (sub === 3) {
      text = `/ip4/${makeIpv4()}/udp/${port}/utp/sctp/${1024 + nextInt(40000)}`;
      matchingSuffix = `/ip4/127.0.0.1`; // intentionally non-matching
    } else {
      const g32 = encodeBase32Lower(randBytes(32)); // 52 chars
      text = `/garlic32/${g32}/tcp/${port}`;
      matchingSuffix = `/tcp/${port}`;
    }
  }

  // Alternate matching vs non-matching suffix every 3rd record
  const suffix = (i % 3 === 2) ? `/udp/${(port % 5000) + 1}/quic` : matchingSuffix;
  validRecords.push({
    text: Buffer.from(text, "utf8"),
    suffix: Buffer.from(suffix, "utf8"),
    pushPort,
  });
}

// Build 200 malformed text multiaddresses (unambiguously invalid in multiaddr 0.19.1)
const BAD_TEXT_POOL = [
  "ip4/127.0.0.1",
  "/",
  "/ip4/127.0.0.1/",
  "/ip4",
  "/ip4/::1",
  "/ip4/256.0.0.1",
  "/ip4/01.2.3.4",
  "/ip4/not.an.ip",
  "/ip6",
  "/ip6/:::",
  "/ip6/1:2:3:4:5:6:7::8",
  "/ip6/fe80::1%eth0",
  "/ip6/fe80::1/ip6zone",
  "/tcp",
  "/tcp/65536",
  "/tcp/-1",
  "/tcp/notaport",
  "/udp",
  "/udp/70000",
  "/sctp",
  "/dccp/99999",
  "/memory/notanumber",
  "/ipcidr/256",
  "/unknown/1.2.3.4",
  "/ip4/127.0.0.1/quic-v99",
  "/p2p-circuit/50",
  "/udp/1234/utp/1234",
  "/udp/1234/udt/1234",
  "/ip4/127.0.0.1/p2p",
  "/ip4/127.0.0.1/p2p/tcp",
  "/ip4/127.0.0.1/p2p/0InvalidBase58Zero",
  "/ip4/127.0.0.1/p2p/OInvalidBase58CapO",
  "/ip4/127.0.0.1/udp/1234/webrtc-direct/certhash",
  "/ip4/127.0.0.1/udp/1234/webrtc-direct/certhash/b2uaraocy6yrdblb4sfptaddgimjmmp",
  "/ip4/127.0.0.1/udp/1234/webtransport/certhash/?badprefix",
  "/onion/9imaq4ygg2iegci7:80",
  "/onion/aaimaq4ygg2iegci:0",
  "/onion/aaimaq4ygg2iegci:-1",
  "/onion/aaimaq4ygg2iegci",
  "/onion3/9ww6ybal4bd7szmgncyruucpgfkqahzddi37ktceo3ah7ngmcopnpyyd:80",
  "/onion3/vww6ybal4bd7szmgncyruucpgfkqahzddi37ktceo3ah7ngmcopnpyyd:0",
  "/onion3/vww6ybal4bd7szmgncyruucpgfkqahzddi37ktceo3ah7ngmcopnpyyd",
  "/garlic64/jT~short",
  "/garlic32/566niximlxdzpanmn4qouucvua3k7neniwss47li5r6ugoertzu",
  "/garlic32/566niximlxdzpanmn4qouucvua3k7neniwss47li5r6ugoertzu77",
  "/garlic32/566niximlxdzpanmn4qouucvua3k7neniwss47li5r6ugoertzu@",
  "/tcp/1234/http/http-path/a/b",
  "/tcp/1234/http/http-path/%FF%FE",
  "/ip4/127.0.0.1/tcp/80/x-parity-ws/%C0%AF",
  "/ip4/127.0.0.1/tcp/80/x-parity-wss",
];

const BAD_TEXT_COUNT = 200;
const badTextRecords = [];
for (let i = 0; i < BAD_TEXT_COUNT; i++) {
  const base = BAD_TEXT_POOL[i % BAD_TEXT_POOL.length];
  badTextRecords.push(Buffer.from(base, "utf8"));
}

// Build 200 malformed binary wire buffers (unambiguously invalid in multiaddr 0.19.1)
const BAD_BIN_POOL = [
  Uint8Array.from([1, 2, 3, 4]),                                    // unknown proto id 1
  Uint8Array.from([0x7f]),                                          // unknown proto id 127
  Uint8Array.from([0x84, 0x00, 127, 0, 0, 1]),                      // non-minimal varint proto id (4)
  Uint8Array.from([53, 0x81, 0x00, 0x61]),                          // non-minimal varint len (1)
  Uint8Array.from([0xa5]),                                          // truncated varint
  Uint8Array.from([0x80, 0x80, 0x80, 0x80, 0x10]),                  // u32 varint overflow
  Uint8Array.from([4, 127, 0, 0]),                                  // truncated ip4 (3B)
  Uint8Array.from([41, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]),  // truncated ip6 (14B)
  Uint8Array.from([6, 0x04]),                                       // truncated tcp (1B)
  Uint8Array.from([0x91, 0x02, 0x1f]),                              // truncated udp (1B)
  Uint8Array.from([0x89, 0x06, 0, 0, 0, 0, 0, 0, 1]),               // truncated memory (7B)
  Uint8Array.from([0xbc, 0x03, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 0]),   // truncated onion (11B)
  Uint8Array.from([0xbd, 0x03, 1, 2, 3, 4, 5, 6, 7, 8]),            // truncated onion3 (8B)
  Uint8Array.from([43]),                                            // truncated ipcidr (0B)
  Uint8Array.from([54, 10, 0x61, 0x62, 0x63]),                      // dns4 len > remaining
  Uint8Array.from([54, 2, 0xff, 0xfe]),                             // invalid UTF-8 in dns4
  Uint8Array.from([0xe1, 0x03, 2, 0xc0, 0xaf]),                     // invalid UTF-8 in http-path
  Uint8Array.from([0xa2, 0x25, 1, 0x80]),                           // invalid UTF-8 in x-parity-ws
  Uint8Array.from([0xd2, 0x03, 4, 0x12, 0x20, 0xaa, 0xbb]),         // truncated multihash in certhash
  Uint8Array.from([0xd2, 0x03, 3, 0x12, 0x41, 0xaa]),               // multihash digest size 65 > 64
  Uint8Array.from([0xa5, 0x03, 4, 0x12, 0x20, 0x11, 0x22]),         // truncated peerid multihash
  Uint8Array.from([0xa5, 0x03, 0]),                                 // empty peerid
  Uint8Array.from([4, 127, 0, 0, 1, 0x7f]),                         // valid ip4 + unknown trailing byte
  Uint8Array.from([4, 127, 0, 0, 1, 6, 0x04]),                      // valid ip4 + truncated tcp
  Uint8Array.from([0xc1, 0x03, 3, 0x61, 0xff, 0x62]),               // invalid UTF-8 in sni
];

const BAD_BIN_COUNT = 200;
const badBinRecords = [];
for (let i = 0; i < BAD_BIN_COUNT; i++) {
  badBinRecords.push(Buffer.from(BAD_BIN_POOL[i % BAD_BIN_POOL.length]));
}

// Serialize binary fixture:
// Header (20B): "MA19" + valid_count(u32 LE) + bad_text_count(u32 LE) + bad_bin_count(u32 LE) + 0(u32 LE)
const chunks = [];
const hdr = Buffer.alloc(20);
hdr.write("MA19", 0, "ascii");
hdr.writeUInt32LE(VALID_COUNT, 4);
hdr.writeUInt32LE(BAD_TEXT_COUNT, 8);
hdr.writeUInt32LE(BAD_BIN_COUNT, 12);
hdr.writeUInt32LE(0, 16);
chunks.push(hdr);

for (const rec of validRecords) {
  const meta = Buffer.alloc(2);
  meta.writeUInt16LE(rec.text.length, 0);
  chunks.push(meta, rec.text);
  const meta2 = Buffer.alloc(2);
  meta2.writeUInt16LE(rec.suffix.length, 0);
  chunks.push(meta2, rec.suffix);
  const p = Buffer.alloc(2);
  p.writeUInt16LE(rec.pushPort, 0);
  chunks.push(p);
}

for (const rec of badTextRecords) {
  const meta = Buffer.alloc(2);
  meta.writeUInt16LE(rec.length, 0);
  chunks.push(meta, rec);
}

for (const rec of badBinRecords) {
  const meta = Buffer.alloc(2);
  meta.writeUInt16LE(rec.length, 0);
  chunks.push(meta, rec);
}

const finalBuf = Buffer.concat(chunks);
writeFileSync(OUT_PATH, finalBuf);
console.log(`wrote ${OUT_PATH} (${finalBuf.length} bytes: ${VALID_COUNT} valid, ${BAD_TEXT_COUNT} bad_text, ${BAD_BIN_COUNT} bad_bin)`);

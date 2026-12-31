#!/usr/bin/env node
// Deterministic RFC 8866 WebRTC SDP benchmark fixture generator for 98-sip-sdp.
// Format: NUL-separated (0x00) UTF-8 RFC 8866 SDP descriptions with CRLF (\r\n) endings
// (no trailing NUL). Covers session headers (v/o/s/c/b/t), BUNDLE grouping, DTLS sha-256
// fingerprints, ICE ufrag/pwd, multiple audio/video/application media sections, rtpmap,
// fmtp, ICE host/srflx/relay candidates (IPv4 & canonical IPv6), SSRC attributes,
// rtcp-mux, mid, setup roles, and media directions.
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

const rng = mulberry32(0x985d9001);
const randInt = (lo, hi) => lo + Math.floor(rng() * (hi - lo + 1));
const pick = (arr) => arr[Math.floor(rng() * arr.length)];

const HEX = '0123456789ABCDEF';
function makeSha256Fingerprint() {
  const parts = [];
  for (let i = 0; i < 32; i++) {
    const b = randInt(0, 255);
    parts.push(HEX[(b >> 4) & 0x0f] + HEX[b & 0x0f]);
  }
  return parts.join(':');
}

const ALNUM = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
function randToken(len) {
  let s = '';
  for (let i = 0; i < len; i++) {
    s += ALNUM[randInt(0, ALNUM.length - 1)];
  }
  return s;
}

function randIpv4(net) {
  return `${net}.${randInt(1, 254)}.${randInt(1, 254)}`;
}

function randIpv6() {
  const a = randInt(0x1000, 0x9fff).toString(16);
  const b = randInt(0x1000, 0x9fff).toString(16);
  const c = randInt(1, 0xfffe).toString(16);
  return `2001:db8:${a}:${b}::${c}`;
}

const SETUPS = ['actpass', 'active', 'passive'];
const DIRS = ['sendrecv', 'sendonly', 'recvonly'];
const SESSIONS = [
  'WebRTC SFU Bridge',
  'Broadcast Ingest Session',
  'Peer Mesh Room',
  'Low Latency Voice Call',
  '-',
];

const N_DOCS = 64;
const docs = [];
let totalMedia = 0;

for (let d = 0; d < N_DOCS; d++) {
  const hasData = d % 2 === 0;
  const user = d % 4 === 0 ? '-' : `rtc-user-${100 + d}`;
  const sessId = `${3890000000 + d * 137 + randInt(1, 99)}`;
  const sessVer = 2 + (d % 15);
  const origIp = d % 3 === 0 ? randIpv6() : randIpv4('10.42');
  const origAddrType = d % 3 === 0 ? 'IP6' : 'IP4';
  const sessName = `${pick(SESSIONS)}${d % 5 === 4 ? '' : ' ' + (d + 1)}`;
  const ufrag = randToken(8);
  const pwd = randToken(24);
  const fp = makeSha256Fingerprint();
  const setup = SETUPS[d % SETUPS.length];
  const bundleMids = hasData ? '0 1 2' : '0 1';

  const lines = [
    'v=0',
    `o=${user} ${sessId} ${sessVer} IN ${origAddrType} ${origIp}`,
    `s=${sessName}`,
    `c=IN IP4 ${randIpv4('198.51')}`,
    `b=AS:${pick([512, 1024, 2048, 4096])}`,
    d % 3 === 0 ? 't=0 0' : `t=${3910000000 + d * 600} ${3910003600 + d * 600}`,
    `a=group:BUNDLE ${bundleMids}`,
    `a=ice-ufrag:${ufrag}`,
    `a=ice-pwd:${pwd}`,
    `a=fingerprint:sha-256 ${fp}`,
    `a=msid-semantic: WMS stream-${d + 1}`,
  ];

  // Media 0: Audio
  const audioPort = d % 3 === 0 ? 9 : randInt(20000, 58000);
  const audioSsrc = (100000000 + d * 7919 + randInt(1, 999)) >>> 0;
  lines.push(`m=audio ${audioPort} UDP/TLS/RTP/SAVPF 111 103 9 0 8`);
  lines.push('c=IN IP4 0.0.0.0');
  lines.push('a=mid:0');
  lines.push(`a=${DIRS[d % DIRS.length]}`);
  lines.push('a=rtcp-mux');
  lines.push(`a=setup:${setup}`);
  lines.push('a=rtpmap:111 opus/48000/2');
  lines.push('a=fmtp:111 minptime=10;useinbandfec=1');
  lines.push('a=rtpmap:103 ISAC/16000');
  lines.push('a=rtpmap:9 G722/8000');
  lines.push('a=rtpmap:0 PCMU/8000');
  lines.push('a=rtpmap:8 PCMA/8000');
  lines.push(`a=candidate:${1000 + d * 10 + 1} 1 udp 2122260223 ${randIpv4('192.0')} ${randInt(40000, 62000)} typ host generation 0`);
  lines.push(`a=candidate:${1000 + d * 10 + 2} 1 udp 1686052607 ${randIpv4('203.0')} ${randInt(40000, 62000)} typ srflx raddr ${randIpv4('10.0')} rport ${randInt(30000, 39999)} generation 0`);
  lines.push(`a=ssrc:${audioSsrc} cname:peer-${d + 1}@rtc.example.org`);
  lines.push(`a=ssrc:${audioSsrc} msid:stream-${d + 1} audio-${d + 1}`);
  totalMedia += 1;

  // Media 1: Video
  const videoPort = d % 3 === 0 ? 9 : randInt(20000, 58000);
  const videoSsrc = (200000000 + d * 104729 + randInt(1, 999)) >>> 0;
  const rtxSsrc = (videoSsrc + 1001) >>> 0;
  lines.push(`m=video ${videoPort} UDP/TLS/RTP/SAVPF 96 97 98 99 100`);
  lines.push('c=IN IP4 0.0.0.0');
  lines.push(`b=AS:${pick([1500, 2500, 4000])}`);
  lines.push('a=mid:1');
  lines.push(`a=${DIRS[(d + 1) % DIRS.length]}`);
  lines.push('a=rtcp-mux');
  lines.push(`a=setup:${setup}`);
  lines.push('a=rtpmap:96 VP8/90000');
  lines.push('a=rtpmap:97 rtx/90000');
  lines.push('a=fmtp:97 apt=96');
  lines.push('a=rtpmap:98 VP9/90000');
  lines.push('a=fmtp:98 profile-id=0');
  lines.push('a=rtpmap:99 H264/90000');
  lines.push('a=fmtp:99 level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42e01f');
  lines.push('a=rtpmap:100 rtx/90000');
  lines.push('a=fmtp:100 apt=99');
  lines.push(`a=candidate:${2000 + d * 10 + 1} 1 udp 2122194687 ${randIpv6()} ${randInt(40000, 62000)} typ host generation 0`);
  lines.push(`a=candidate:${2000 + d * 10 + 2} 1 udp 41885439 ${randIpv4('198.51')} ${randInt(40000, 62000)} typ relay raddr ${randIpv4('203.0')} rport ${randInt(30000, 39999)} generation 0`);
  lines.push(`a=ssrc:${videoSsrc} cname:peer-${d + 1}@rtc.example.org`);
  lines.push(`a=ssrc:${videoSsrc} msid:stream-${d + 1} video-${d + 1}`);
  lines.push(`a=ssrc:${rtxSsrc} cname:peer-${d + 1}@rtc.example.org`);
  totalMedia += 1;

  // Optional Media 2: DataChannel
  if (hasData) {
    lines.push('m=application 9 UDP/DTLS/SCTP webrtc-datachannel');
    lines.push('c=IN IP4 0.0.0.0');
    lines.push('a=mid:2');
    lines.push(`a=setup:${setup}`);
    lines.push('a=sctp-port:5000');
    lines.push('a=max-message-size:262144');
    totalMedia += 1;
  }

  docs.push(lines.join('\r\n') + '\r\n');
}

const out = Buffer.from(docs.join('\0'), 'utf8');
writeFileSync(OUT_PATH, out);
const sha = createHash('sha256').update(out).digest('hex');
console.log(
  `98-sip-sdp fixture.bin: ${out.length} bytes (${docs.length} RFC 8866 WebRTC SDP docs, ${totalMedia} media sections), sha256=${sha}`
);

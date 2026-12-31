#!/usr/bin/env node
// Deterministic RTSP 1.0 & 2.0 + Interleaved Binary `$` RTP/RTCP stream generator
// and independent FNV-1a 64-bit wire parity oracle for 159-rtsp-wire.

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_PATH = path.join(__dirname, "fixture.bin");

const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const MASK64 = 0xffffffffffffffffn;

// Deterministic xorshift64* PRNG (no Math.random, no Date.now)
let prngState = 0x9e3779b97f4a7c15n;
function nextU64() {
  let x = prngState;
  x ^= x >> 12n;
  x ^= (x << 25n) & MASK64;
  x ^= x >> 27n;
  prngState = x;
  return (x * 0x2545f4914f6cdd1dn) & MASK64;
}
function nextInt(maxExclusive) {
  return Number(nextU64() % BigInt(maxExclusive));
}

function cmpAsciiLower(a, b) {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    let ca = a.charCodeAt(i);
    let cb = b.charCodeAt(i);
    if (ca >= 65 && ca <= 90) ca += 32;
    if (cb >= 65 && cb <= 90) cb += 32;
    if (ca !== cb) return ca - cb;
  }
  return a.length - b.length;
}

function buildTextMessage(startLine, headersIn, bodyBuf) {
  const hdrs = headersIn.map(([k, v]) => [k, v]);
  if (bodyBuf && bodyBuf.length > 0) {
    hdrs.push(["Content-Length", String(bodyBuf.length)]);
  }
  hdrs.sort((a, b) => cmpAsciiLower(a[0], b[0]));
  for (let i = 1; i < hdrs.length; i++) {
    if (cmpAsciiLower(hdrs[i - 1][0], hdrs[i][0]) === 0) {
      throw new Error(`duplicate header in fixture: ${hdrs[i][0]}`);
    }
  }
  let text = startLine + "\r\n";
  for (const [k, v] of hdrs) {
    text += `${k}: ${v}\r\n`;
  }
  text += "\r\n";
  const headBuf = Buffer.from(text, "utf8");
  return bodyBuf && bodyBuf.length > 0 ? Buffer.concat([headBuf, bodyBuf]) : headBuf;
}

function buildInterleavedData(channelId, payload) {
  if (payload.length > 65535) {
    throw new Error("payload > 65535");
  }
  const frame = Buffer.allocUnsafe(4 + payload.length);
  frame[0] = 0x24; // '$'
  frame[1] = channelId & 0xff;
  frame.writeUInt16BE(payload.length, 2);
  payload.copy(frame, 4);
  return frame;
}

function makeRtpPayload(ch, seq, ts, ssrc, totalLen) {
  const buf = Buffer.allocUnsafe(totalLen);
  if ((ch & 1) === 0) {
    // RTP v2 header (12 bytes) + deterministic H.264/H.265/AAC payload bytes
    buf[0] = 0x80; // V=2, P=0, X=0, CC=0
    buf[1] = ch === 0 ? 0xe0 : 0x61;
    buf.writeUInt16BE(seq & 0xffff, 2);
    buf.writeUInt32BE(ts >>> 0, 4);
    buf.writeUInt32BE(ssrc >>> 0, 8);
    for (let i = 12; i < totalLen; i++) {
      buf[i] = Number(nextU64() & 0xffn);
    }
  } else {
    // RTCP SR/RR header + deterministic report payload
    buf[0] = 0x81; // V=2, P=0, RC=1
    buf[1] = 200; // PT=200 (SR)
    buf.writeUInt16BE(((totalLen >>> 2) - 1) & 0xffff, 2);
    buf.writeUInt32BE(ssrc >>> 0, 4);
    for (let i = 8; i < totalLen; i++) {
      buf[i] = Number(nextU64() & 0xffn);
    }
  }
  return buf;
}

function makeSdpBody(camIdx, host, pathBase, ssrcVidHex, ssrcAudHex) {
  const ssrcVidDec = parseInt(ssrcVidHex, 16);
  const ssrcAudDec = parseInt(ssrcAudHex, 16);
  const lines = [
    "v=0",
    `o=- ${100000000 + camIdx * 7919} ${camIdx + 1} IN IP4 10.42.0.${10 + camIdx}`,
    `s=ONVIF Profile S/T/M Multi-Track Camera ${camIdx} Stream`,
    `i=H.264 High@L4.1 + H.265 Substream + AAC-LC Audio + ONVIF Analytics Metadata (cam${camIdx})`,
    `u=https://nvr.edge.local/streams/cam${camIdx}/info`,
    `e=ops@nvr.edge.local`,
    `c=IN IP4 0.0.0.0`,
    "b=AS:6144",
    "t=0 0",
    "a=tool:BloodRtspMediaServer 0.1.0 (RFC 2326 / RFC 7826)",
    "a=type:broadcast",
    "a=control:*",
    "a=range:npt=0.000-",
    "a=etag:cam-sdp-v2-20261231",
    "a=x-qt-text-nam:ONVIF Main + Sub + Audio + Analytics",
    "a=x-qt-text-inf:3840x2160@30fps CBR 4Mbps / 1280x720@15fps 1Mbps",
    "m=video 0 RTP/AVP 96",
    "c=IN IP4 0.0.0.0",
    "b=AS:4096",
    "a=rtpmap:96 H264/90000",
    "a=fmtp:96 packetization-mode=1;profile-level-id=640028;sprop-parameter-sets=Z2QAKKzZQHgCJ+XARAAADAAEAAAMAw8YMZY=,aOvjyyLA;max-mbps=245760;max-fs=8192",
    "a=framesize:96 1920-1080",
    "a=framerate:30.0",
    "a=rtcp-fb:96 nack pli",
    "a=rtcp-fb:96 ccm fir",
    `a=ssrc:${ssrcVidDec} cname:cam${camIdx}-main@${host}`,
    `a=ssrc:${ssrcVidDec} mslabel:cam${camIdx}-main`,
    `a=control:${pathBase}/trackID=0`,
    "a=recvonly",
    "m=video 0 RTP/AVP 98",
    "c=IN IP4 0.0.0.0",
    "b=AS:1024",
    "a=rtpmap:98 H265/90000",
    "a=fmtp:98 profile-space=0;profile-id=1;tier-flag=0;level-id=93;sprop-vps=QAEMAf//AWAAAAMAgAAAAwAAAwB4rAk=;sprop-sps=QgEBAWAAAAMAgAAAAwAAAwB4oAPAgBDlja5J;sprop-pps=RAHAc8GJ",
    "a=framesize:98 1280-720",
    "a=framerate:15.0",
    `a=control:${pathBase}/trackID=1`,
    "a=recvonly",
    "m=audio 0 RTP/AVP 97",
    "c=IN IP4 0.0.0.0",
    "b=AS:128",
    "a=rtpmap:97 mpeg4-generic/48000/2",
    "a=fmtp:97 streamtype=5;profile-level-id=1;mode=AAC-hbr;sizelength=13;indexlength=3;indexdeltalength=3;config=1190",
    `a=ssrc:${ssrcAudDec} cname:cam${camIdx}-audio@${host}`,
    `a=control:${pathBase}/trackID=2`,
    "a=recvonly",
    "m=application 0 RTP/AVP 107",
    "c=IN IP4 0.0.0.0",
    "b=AS:64",
    "a=rtpmap:107 vnd.onvif.metadata/90000",
    "a=fmtp:107 analytics=true;ptz=true;events=motion,linecross,tamper",
    `a=control:${pathBase}/trackID=3`,
    "a=recvonly",
    "",
  ];
  return Buffer.from(lines.join("\r\n"), "utf8");
}

function generateFixture() {
  const chunks = [];
  let reqCount = 0;
  let respCount = 0;
  let dataCount = 0;

  const SESSIONS = 15;
  const DATA_PER_SESSION = 20; // 15 * 20 = 300 interleaved binary `$` frames

  for (let s = 0; s < SESSIONS; s++) {
    const isV2 = s % 2 === 1;
    const ver = isV2 ? "RTSP/2.0" : "RTSP/1.0";
    const host = `cam${String(s).padStart(2, "0")}.edge.local:554`;
    const baseUri = `rtsp://${host}/live/ch${s}/main`;
    const vidUri = `${baseUri}/trackID=0`;
    const audUri = `${baseUri}/trackID=2`;
    const sessId = `SESS${String(100000 + s * 4129)}A${s}B`;
    const ssrcVid = (0x1a2b3c40 + s * 0x10101).toString(16).toUpperCase().padStart(8, "0");
    const ssrcAud = (0x5e6f7080 + s * 0x20203).toString(16).toUpperCase().padStart(8, "0");
    const dateHdr = `Thu, 31 Dec 2026 05:${String(10 + s).padStart(2, "0")}:15 GMT`;
    const serverHdr = isV2 ? "BloodNVR/2.0 (RTSP/2.0; ONVIF-Profile-T)" : "GStreamer-RTSP/1.24 (ONVIF-Profile-S)";
    const uaHdr = isV2 ? "EdgeGateway/2.4 (WebRTC-RTSP-Bridge)" : "FFmpeg-Lavf/61.7.100 (RTSP-Client)";
    const viaHdr = `2.0 proxy-edge-${s % 4}.local:8554`;
    let cseq = 1;

    // 1. OPTIONS + 200 OK
    chunks.push(
      buildTextMessage(
        `OPTIONS ${s % 3 === 0 ? "*" : baseUri} ${ver}`,
        [
          ["CSeq", String(cseq)],
          ["Supported", "play.basic, play.scale, setup.rtp.rtcp.mux"],
          ["User-Agent", uaHdr],
          ["Via", viaHdr],
        ],
        null
      )
    );
    reqCount++;
    chunks.push(
      buildTextMessage(
        `${ver} 200 OK`,
        [
          ["CSeq", String(cseq++)],
          ["Date", dateHdr],
          [
            "Public",
            isV2
              ? "OPTIONS, DESCRIBE, SETUP, PLAY, PAUSE, GET_PARAMETER, SET_PARAMETER, PLAY_NOTIFY, REDIRECT, TEARDOWN"
              : "OPTIONS, DESCRIBE, ANNOUNCE, SETUP, PLAY, PAUSE, RECORD, GET_PARAMETER, SET_PARAMETER, TEARDOWN",
          ],
          ["Server", serverHdr],
          ["Supported", "play.basic, play.scale, setup.rtp.rtcp.mux"],
        ],
        null
      )
    );
    respCount++;

    // 2. DESCRIBE + 200 OK with full multi-track SDP body
    chunks.push(
      buildTextMessage(
        `DESCRIBE ${baseUri} ${ver}`,
        [
          ["Accept", "application/sdp"],
          ["Accept-Language", "en-US, pt-BR"],
          ["CSeq", String(cseq)],
          ["User-Agent", uaHdr],
          ["Via", viaHdr],
        ],
        null
      )
    );
    reqCount++;
    const sdp = makeSdpBody(s, host, baseUri, ssrcVid, ssrcAud);
    chunks.push(
      buildTextMessage(
        `${ver} 200 OK`,
        [
          ["Cache-Control", "no-cache, must-revalidate"],
          ["Content-Base", `${baseUri}/`],
          ["Content-Type", "application/sdp"],
          ["CSeq", String(cseq++)],
          ["Date", dateHdr],
          ["Server", serverHdr],
        ],
        sdp
      )
    );
    respCount++;

    // 3. SETUP video (TCP interleaved 0-1) + 200 OK
    chunks.push(
      buildTextMessage(
        `SETUP ${vidUri} ${ver}`,
        [
          ["CSeq", String(cseq)],
          ["Transport", "RTP/AVP/TCP;unicast;interleaved=0-1"],
          ["User-Agent", uaHdr],
        ],
        null
      )
    );
    reqCount++;
    chunks.push(
      buildTextMessage(
        `${ver} 200 OK`,
        [
          ["Accept-Ranges", "npt, clock"],
          ["CSeq", String(cseq++)],
          ["Date", dateHdr],
          ["Media-Properties", "No-Seeking, Time-Progressing, Time-Duration=0.0"],
          ["Server", serverHdr],
          ["Session", `${sessId};timeout=60`],
          ["Transport", `RTP/AVP/TCP;unicast;interleaved=0-1;ssrc=${ssrcVid};mode="PLAY"`],
        ],
        null
      )
    );
    respCount++;

    // 4. SETUP audio (UDP unicast or TCP interleaved 2-3) + 200 OK
    const useUdp = s % 2 === 0;
    const cPort0 = 5000 + s * 10;
    const sPort0 = 6000 + s * 10;
    chunks.push(
      buildTextMessage(
        `SETUP ${audUri} ${ver}`,
        [
          ["CSeq", String(cseq)],
          ["Session", sessId],
          [
            "Transport",
            useUdp
              ? `RTP/AVP/UDP;unicast;client_port=${cPort0}-${cPort0 + 1}`
              : "RTP/AVP/TCP;unicast;interleaved=2-3",
          ],
          ["User-Agent", uaHdr],
        ],
        null
      )
    );
    reqCount++;
    chunks.push(
      buildTextMessage(
        `${ver} 200 OK`,
        [
          ["CSeq", String(cseq++)],
          ["Date", dateHdr],
          ["Server", serverHdr],
          ["Session", `${sessId};timeout=60`],
          [
            "Transport",
            useUdp
              ? `RTP/AVP/UDP;unicast;client_port=${cPort0}-${cPort0 + 1};server_port=${sPort0}-${sPort0 + 1};ssrc=${ssrcAud};mode="PLAY"`
              : `RTP/AVP/TCP;unicast;interleaved=2-3;ssrc=${ssrcAud};mode="PLAY"`,
          ],
        ],
        null
      )
    );
    respCount++;

    // 5. PLAY + 200 OK with Range & RTP-Info
    chunks.push(
      buildTextMessage(
        `PLAY ${baseUri} ${ver}`,
        [
          ["CSeq", String(cseq)],
          ["Range", s % 3 === 0 ? "npt=0.000-" : "npt=0.000-3600.000"],
          ["Scale", "1.0"],
          ["Session", sessId],
          ["User-Agent", uaHdr],
        ],
        null
      )
    );
    reqCount++;
    chunks.push(
      buildTextMessage(
        `${ver} 200 OK`,
        [
          ["CSeq", String(cseq++)],
          ["Date", dateHdr],
          ["Range", s % 3 === 0 ? "npt=0.000-" : "npt=0.000-3600.000"],
          [
            "RTP-Info",
            `url=${vidUri};seq=${1000 + s * 100};rtptime=${90000 + s * 3000}, url=${audUri};seq=${2000 + s * 100};rtptime=${48000 + s * 1600}`,
          ],
          ["Server", serverHdr],
          ["Session", `${sessId};timeout=60`],
        ],
        null
      )
    );
    respCount++;

    // 6. First burst of 13 interleaved binary `$` RTP/RTCP packets (channels 0..3, payloads 64..512 B)
    let vidSeq = 1000 + s * 100;
    let audSeq = 2000 + s * 100;
    for (let k = 0; k < 13; k++) {
      const ch = k % 6 === 5 ? (k % 2 === 0 ? 1 : 3) : k % 4 === 3 ? 2 : 0;
      const plen =
        ch === 0
          ? 432 + nextInt(81) // 432..512 B video RTP NAL unit
          : ch === 2
            ? 256 + nextInt(161) // 256..416 B audio RTP AAC frame
            : 64 + nextInt(65); // 64..128 B RTCP SR/RR report
      const seq = ch < 2 ? vidSeq++ : audSeq++;
      const ts = 90000 + k * 3000 + s * 1000;
      const ssrc = ch < 2 ? 0x1a2b3c40 + s * 0x10101 : 0x5e6f7080 + s * 0x20203;
      chunks.push(buildInterleavedData(ch, makeRtpPayload(ch, seq, ts, ssrc, plen)));
      dataCount++;
    }

    // 7. GET_PARAMETER keepalive + 200 OK
    chunks.push(
      buildTextMessage(
        `GET_PARAMETER ${baseUri} ${ver}`,
        [
          ["Content-Type", "text/parameters"],
          ["CSeq", String(cseq)],
          ["Session", sessId],
          ["User-Agent", uaHdr],
        ],
        Buffer.from("packets_received\r\njitter_ms\r\nbitrate_kbps\r\npacket_loss_pct\r\n", "utf8")
      )
    );
    reqCount++;
    chunks.push(
      buildTextMessage(
        `${ver} 200 OK`,
        [
          ["Content-Type", "text/parameters"],
          ["CSeq", String(cseq++)],
          ["Date", dateHdr],
          ["Server", serverHdr],
          ["Session", `${sessId};timeout=60`],
        ],
        Buffer.from(
          `packets_received: ${1500 + s * 42}\r\njitter_ms: 1.84\r\nbitrate_kbps: ${3820 + s * 15}\r\npacket_loss_pct: 0.00\r\n`,
          "utf8"
        )
      )
    );
    respCount++;

    // 8. SET_PARAMETER + 200 OK
    chunks.push(
      buildTextMessage(
        `SET_PARAMETER ${baseUri} ${ver}`,
        [
          ["Content-Type", "text/parameters"],
          ["CSeq", String(cseq)],
          ["Session", sessId],
          ["User-Agent", uaHdr],
        ],
        Buffer.from(`keyframe_interval_ms: 2000\r\ntarget_bitrate_kbps: ${4096 - s * 64}\r\n`, "utf8")
      )
    );
    reqCount++;
    chunks.push(
      buildTextMessage(
        `${ver} 200 OK`,
        [
          ["CSeq", String(cseq++)],
          ["Date", dateHdr],
          ["Server", serverHdr],
          ["Session", `${sessId};timeout=60`],
        ],
        null
      )
    );
    respCount++;

    // 9. Second burst of 8 interleaved binary `$` RTP/RTCP packets
    for (let k = 0; k < DATA_PER_SESSION - 13; k++) {
      const ch = k % 4;
      const plen =
        ch === 0
          ? 440 + nextInt(73) // 440..512 B
          : ch === 2
            ? 256 + nextInt(160) // 256..415 B
            : 64 + nextInt(97); // 64..160 B
      const seq = ch < 2 ? vidSeq++ : audSeq++;
      const ts = 140000 + k * 3000 + s * 1000;
      const ssrc = ch < 2 ? 0x1a2b3c40 + s * 0x10101 : 0x5e6f7080 + s * 0x20203;
      chunks.push(buildInterleavedData(ch, makeRtpPayload(ch, seq, ts, ssrc, plen)));
      dataCount++;
    }

    // 10. PAUSE + 200 OK
    chunks.push(
      buildTextMessage(
        `PAUSE ${baseUri} ${ver}`,
        [
          ["CSeq", String(cseq)],
          ["Session", sessId],
          ["User-Agent", uaHdr],
        ],
        null
      )
    );
    reqCount++;
    chunks.push(
      buildTextMessage(
        `${ver} 200 OK`,
        [
          ["CSeq", String(cseq++)],
          ["Date", dateHdr],
          ["Range", `npt=${12 + s}.500-3600.000`],
          ["Server", serverHdr],
          ["Session", `${sessId};timeout=60`],
        ],
        null
      )
    );
    respCount++;

    // 11. Method coverage: RTSP 2.0 PLAY_NOTIFY / REDIRECT, RTSP 1.0 ANNOUNCE (SDP) / RECORD
    if (isV2 && s % 4 === 1) {
      chunks.push(
        buildTextMessage(
          `PLAY_NOTIFY ${baseUri} ${ver}`,
          [
            ["CSeq", String(cseq)],
            ["Date", dateHdr],
            ["Notify-Reason", "scale-change"],
            ["Range", `npt=${12 + s}.500-3600.000`],
            ["Scale", "1.0"],
            ["Session", sessId],
          ],
          null
        )
      );
      reqCount++;
      chunks.push(
        buildTextMessage(
          `${ver} 200 OK`,
          [
            ["CSeq", String(cseq++)],
            ["Date", dateHdr],
            ["Session", sessId],
            ["User-Agent", uaHdr],
          ],
          null
        )
      );
      respCount++;
    } else if (isV2) {
      chunks.push(
        buildTextMessage(
          `REDIRECT ${baseUri} ${ver}`,
          [
            ["CSeq", String(cseq)],
            ["Date", dateHdr],
            ["Location", `rtsp://backup.edge.local:554/live/ch${s}/main`],
            ["Session", sessId],
            ["Terminate-Reason", "Session-Timeout"],
          ],
          null
        )
      );
      reqCount++;
      chunks.push(
        buildTextMessage(
          `${ver} 200 OK`,
          [
            ["CSeq", String(cseq++)],
            ["Date", dateHdr],
            ["Session", sessId],
            ["User-Agent", uaHdr],
          ],
          null
        )
      );
      respCount++;
    } else if (s % 4 === 0) {
      chunks.push(
        buildTextMessage(
          `ANNOUNCE ${baseUri} ${ver}`,
          [
            ["Content-Type", "application/sdp"],
            ["CSeq", String(cseq)],
            ["Session", sessId],
            ["User-Agent", uaHdr],
          ],
          sdp
        )
      );
      reqCount++;
      chunks.push(
        buildTextMessage(
          `${ver} 200 OK`,
          [
            ["CSeq", String(cseq++)],
            ["Date", dateHdr],
            ["Server", serverHdr],
            ["Session", `${sessId};timeout=60`],
          ],
          null
        )
      );
      respCount++;
    } else {
      chunks.push(
        buildTextMessage(
          `RECORD ${baseUri} ${ver}`,
          [
            ["CSeq", String(cseq)],
            ["Range", "npt=0.000-"],
            ["Session", sessId],
            ["User-Agent", uaHdr],
          ],
          null
        )
      );
      reqCount++;
      chunks.push(
        buildTextMessage(
          `${ver} 200 OK`,
          [
            ["CSeq", String(cseq++)],
            ["Date", dateHdr],
            ["Server", serverHdr],
            ["Session", `${sessId};timeout=60`],
          ],
          null
        )
      );
      respCount++;
    }

    // 12. TEARDOWN + 200 OK
    chunks.push(
      buildTextMessage(
        `TEARDOWN ${baseUri} ${ver}`,
        [
          ["CSeq", String(cseq)],
          ["Session", sessId],
          ["User-Agent", uaHdr],
        ],
        null
      )
    );
    reqCount++;
    chunks.push(
      buildTextMessage(
        `${ver} 200 OK`,
        [
          ["CSeq", String(cseq++)],
          ["Date", dateHdr],
          ["Server", serverHdr],
          ["Session", sessId],
        ],
        null
      )
    );
    respCount++;
  }

  return {
    buf: Buffer.concat(chunks),
    reqCount,
    respCount,
    dataCount,
    totalCount: reqCount + respCount + dataCount,
  };
}

// Independent wire-level JS FNV-1a oracle matching both Blood and Rust kernels bit-for-bit
function mix(h, v) {
  return ((h ^ BigInt(v)) * FNV_PRIME) & MASK64;
}
function foldBytes(h, buf, start, end) {
  for (let i = start; i < end; i++) {
    h = ((h ^ BigInt(buf[i])) * FNV_PRIME) & MASK64;
  }
  return h;
}
function foldBytesLower(h, buf, start, end) {
  for (let i = start; i < end; i++) {
    let b = buf[i];
    if (b >= 65 && b <= 90) b += 32;
    h = ((h ^ BigInt(b)) * FNV_PRIME) & MASK64;
  }
  return h;
}

function oracleOneCall(data) {
  let pos = 0;
  const n = data.length;
  let h = FNV_OFFSET;
  let count = 0;

  while (pos < n) {
    if (data[pos] === 0x24) {
      const ch = data[pos + 1];
      const plen = data.readUInt16BE(pos + 2);
      const payStart = pos + 4;
      const payEnd = payStart + plen;
      h = mix(h, 3n);
      h = mix(h, ch);
      h = mix(h, plen);
      h = foldBytes(h, data, payStart, payEnd);
      pos = payEnd;
      count++;
      continue;
    }

    const lineEnd = data.indexOf("\r\n", pos);
    if (lineEnd < 0) throw new Error("oracle: missing CRLF");
    const line = data.subarray(pos, lineEnd).toString("utf8");
    const hdrsEnd = data.indexOf("\r\n\r\n", lineEnd + 2);
    if (hdrsEnd < 0) throw new Error("oracle: missing header terminator");
    const hdrBlock = data.subarray(lineEnd + 2, hdrsEnd).toString("utf8");
    const lines = hdrBlock.length > 0 ? hdrBlock.split("\r\n") : [];

    let contentLen = 0;
    const parsedHeaders = [];
    for (const hl of lines) {
      const colon = hl.indexOf(":");
      const name = hl.slice(0, colon);
      const val = hl.slice(colon + 1).trim();
      if (name.toLowerCase() === "content-length") {
        contentLen = parseInt(val, 10);
      }
      parsedHeaders.push([Buffer.from(name, "utf8"), Buffer.from(val, "utf8")]);
    }

    const bodyStart = hdrsEnd + 4;
    const bodyEnd = bodyStart + contentLen;

    if (line.startsWith("RTSP/")) {
      const ver = line.startsWith("RTSP/2.0") ? 2n : 1n;
      const status = parseInt(line.slice(9, 12), 10);
      const reason = Buffer.from(line.slice(13), "utf8");
      h = mix(h, 2n);
      h = mix(h, ver);
      h = mix(h, status);
      h = mix(h, reason.length);
      h = foldBytes(h, reason, 0, reason.length);
    } else {
      const sp1 = line.indexOf(" ");
      const sp2 = line.indexOf(" ", sp1 + 1);
      const method = Buffer.from(line.slice(0, sp1), "utf8");
      const uri = Buffer.from(line.slice(sp1 + 1, sp2), "utf8");
      const ver = line.slice(sp2 + 1) === "RTSP/2.0" ? 2n : 1n;
      h = mix(h, 1n);
      h = mix(h, ver);
      h = mix(h, method.length);
      h = foldBytes(h, method, 0, method.length);
      h = mix(h, uri.length);
      h = foldBytes(h, uri, 0, uri.length);
    }

    for (const [nb, vb] of parsedHeaders) {
      h = mix(h, nb.length);
      h = foldBytesLower(h, nb, 0, nb.length);
      h = mix(h, vb.length);
      h = foldBytes(h, vb, 0, vb.length);
    }
    h = mix(h, parsedHeaders.length);
    h = mix(h, contentLen);
    h = foldBytes(h, data, bodyStart, bodyEnd);

    pos = bodyEnd;
    count++;
  }

  return { checksum: mix(h, count), count };
}

const gen = generateFixture();
fs.writeFileSync(OUT_PATH, gen.buf);
const sha256 = crypto.createHash("sha256").update(gen.buf).digest("hex");
const oracle = oracleOneCall(gen.buf);
if (oracle.count !== gen.totalCount) {
  throw new Error(`count mismatch: ${oracle.count} vs ${gen.totalCount}`);
}

console.log(`fixture:  ${OUT_PATH}`);
console.log(`bytes:    ${gen.buf.length}`);
console.log(`messages: ${gen.totalCount} (requests=${gen.reqCount}, responses=${gen.respCount}, data=${gen.dataCount})`);
console.log(`sha256:   ${sha256}`);
console.log(`checksum: 0x${oracle.checksum.toString(16).padStart(16, "0")} (${oracle.checksum.toString(10)})`);

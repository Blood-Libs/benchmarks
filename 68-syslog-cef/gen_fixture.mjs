#!/usr/bin/env node
// Deterministic fixture generator + independent pure-JS RFC 5424 & RFC 3164 Syslog oracle
// for 68-syslog-cef benchmark (~166 KB, 800 lines: 480 RFC 5424 + 320 RFC 3164).
//
// Zero Math.random(), zero wall-clock reads: 100% deterministic.

import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const MASK64 = (1n << 64n) - 1n;

function mix64(h, v) {
  return ((h ^ v) * FNV_PRIME) & MASK64;
}

function foldBytes64(h0, buf) {
  let h = h0;
  for (let i = 0; i < buf.length; i++) {
    h = ((h ^ BigInt(buf[i])) * FNV_PRIME) & MASK64;
  }
  return h;
}

function foldStr64(h0, s) {
  const buf = Buffer.from(s, "utf8");
  return foldBytes64(mix64(h0, BigInt(buf.length)), buf);
}

function foldOptStr64(h0, opt) {
  if (opt === null || opt === undefined) return mix64(h0, 0n);
  return foldStr64(mix64(h0, 1n), opt);
}

function escapeSdVal(s) {
  return s.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\]/g, "\\]");
}

function unescapeSdVal(s) {
  let out = "";
  for (let i = 0; i < s.length; i++) {
    if (s[i] === "\\" && i + 1 < s.length) {
      const nxt = s[i + 1];
      if (nxt === '"' || nxt === "\\" || nxt === "]") {
        out += nxt;
        i++;
        continue;
      }
    }
    out += s[i];
  }
  return out;
}

// ============================================================================
// 1. Independent Pure-JS Syslog RFC 5424 + RFC 3164 Parser Oracle
// ============================================================================

function parseSyslogLineOracle(line) {
  const priM = line.match(/^<(\d{1,3})>/);
  if (!priM) throw new Error(`bad PRI: ${line}`);
  const pri = Number(priM[1]);
  if (pri > 191) throw new Error(`PRI > 191: ${line}`);
  const fac = Math.floor(pri / 8);
  const sev = pri % 8;
  let pos = priM[0].length;

  // Detect RFC 5424: VERSION SP (TIMESTAMP|'-')
  const verM = line.slice(pos).match(/^([1-9]\d{0,2}) (?:- |\d{4}-)/);
  if (verM) {
    const version = Number(verM[1]);
    pos += verM[1].length + 1;

    const readTok = () => {
      const sp = line.indexOf(" ", pos);
      if (sp < 0) {
        const tok = line.slice(pos);
        pos = line.length;
        return tok;
      }
      const tok = line.slice(pos, sp);
      pos = sp + 1;
      return tok;
    };

    const ts = readTok();
    if (ts !== "-" && !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/.test(ts)) {
      throw new Error(`bad 5424 ts: ${ts}`);
    }
    const hostTok = readTok();
    const appTok = readTok();
    const procTok = readTok();
    const msgIdTok = readTok();

    const hostname = hostTok === "-" ? null : hostTok;
    const appname = appTok === "-" ? null : appTok;
    const procid = procTok === "-" ? null : procTok;
    const msgid = msgIdTok === "-" ? null : msgIdTok;

    const sdElems = [];
    if (line[pos] === "-") {
      pos += 1;
    } else if (line[pos] === "[") {
      while (pos < line.length && line[pos] === "[") {
        pos += 1;
        let idEnd = pos;
        while (idEnd < line.length && line[idEnd] !== " " && line[idEnd] !== "]") idEnd++;
        const id = line.slice(pos, idEnd);
        pos = idEnd;
        const params = [];
        while (pos < line.length && line[pos] === " ") {
          pos += 1;
          const eq = line.indexOf("=", pos);
          const pname = line.slice(pos, eq);
          pos = eq + 1;
          if (line[pos] !== '"') throw new Error(`expected quote in SD: ${line}`);
          pos += 1;
          const vstart = pos;
          while (pos < line.length) {
            if (line[pos] === "\\") {
              pos += 2;
            } else if (line[pos] === '"') {
              break;
            } else {
              pos += 1;
            }
          }
          const rawVal = line.slice(vstart, pos);
          pos += 1; // closing '"'
          params.push([pname, unescapeSdVal(rawVal)]);
        }
        if (line[pos] !== "]") throw new Error(`expected ']' in SD at ${pos}: ${line}`);
        pos += 1;
        sdElems.push({ id, params });
      }
    } else {
      throw new Error(`bad SD at ${pos}: ${line}`);
    }

    let msg = "";
    if (pos < line.length) {
      if (line[pos] !== " ") throw new Error(`expected SP before msg: ${line}`);
      msg = line.slice(pos + 1);
    }

    return { proto: 5424, version, fac, sev, hostname, appname, procid, msgid, sdElems, msg };
  }

  // RFC 3164: MMM DD HH:MM:SS HOST TAG[PID]: MSG
  const r3164 = line
    .slice(pos)
    .match(/^(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) (?: [1-9]|[0-3]\d) \d{2}:\d{2}:\d{2} (\S+) ([^\s:\[]+)(?:\[([^\]]+)\])?: (.*)$/);
  if (!r3164) throw new Error(`bad 3164 line: ${line}`);
  return {
    proto: 3164,
    version: 0,
    fac,
    sev,
    hostname: r3164[2],
    appname: r3164[3],
    procid: r3164[4] ?? null,
    msgid: null,
    sdElems: [],
    msg: r3164[5],
  };
}

// ============================================================================
// 2. Deterministic Dataset Generation (800 lines, ~166 KB)
// ============================================================================

function generateLines() {
  const hosts = [
    "edge-gw-01.prod.internal",
    "api-west-04.example.com",
    "db-primary-02.dc1.local",
    "k8s-node-17.eu-central.internal",
    "fw-core-03.net.example.org",
    "auth-broker-09.sec.local",
    "10.24.18.77",
    "192.168.140.12",
    "mail-relay-02.example.net",
    "storage-ceph-05.internal",
  ];
  const apps5424 = [
    "evntslog", "sshd", "nginx", "postgres", "envoy",
    "kube-apiserver", "systemd", "haproxy", "auditd", "firewalld",
  ];
  const apps3164 = [
    "sshd", "su", "sudo", "nginx", "postfix/qmgr",
    "systemd-logind", "cron", "kernel", "rsyslogd", "haproxy",
  ];
  const msgids = ["ID47", "TCPIN", "AUTHFAIL", "AUDIT01", "TLSERR", "RATELIM", "HEALTH", "SYNC09", "-"];
  const tzOffsets = ["Z", "+00:00", "-03:00", "+05:30", "-07:00", "+09:00", "-05:00", "+02:00"];
  const months3164 = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const messages = [
    "Connection accepted from client peer 198.51.100.42:54120 TLSv1.3 cipher=TLS_AES_256_GCM_SHA384",
    "Authentication succeeded for operator svc-deploy via publickey ed25519 fingerprint SHA256:9f86d081",
    "Upstream pool backend-v2 latency exceeded threshold p99=184ms active_conns=412 queue_depth=19",
    "Firewall policy drop src=203.0.113.88 dst=10.24.18.77 dport=443 proto=TCP rule=geo-rate-limit",
    "Checkpoint complete wrote 482 buffers (2.9%) 0 WAL file(s) added 2 removed 1 recycled sync=0.041s",
    "Session opened for user backup-agent by cron(uid=0) on tty=none namespace=ops",
    "Certificate renewal scheduled for api.example.com issuer=LetsEncrypt remaining_days=14",
    "Rate limiter triggered bucket=tenant-42 tokens_remaining=0 retry_after_ms=250",
    "Health probe passed subsystem=storage_engine status=green disk_free_pct=64.2",
    "Graceful reload finished workers=8 config_sha=7b3e91a0 duration_ms=37",
  ];

  const lines = [];

  for (let idx = 0; idx < 800; idx++) {
    const fac = idx % 24;
    const sev = (idx * 5 + Math.floor(idx / 24)) % 8;
    const pri = fac * 8 + sev;
    const host = hosts[idx % hosts.length];
    const msgBase = messages[(idx * 3 + Math.floor(idx / 10)) % messages.length];

    if (idx % 5 < 3) {
      // 600 RFC 5424 lines
      const month = String((idx % 12) + 1).padStart(2, "0");
      const day = String((idx % 28) + 1).padStart(2, "0");
      const hh = String((idx * 7) % 24).padStart(2, "0");
      const mm = String((idx * 13) % 60).padStart(2, "0");
      const ss = String((idx * 19) % 60).padStart(2, "0");
      const fracMode = idx % 4;
      const frac =
        fracMode === 0
          ? ""
          : fracMode === 1
            ? `.${String((idx * 137) % 1000).padStart(3, "0")}`
            : fracMode === 2
              ? `.${String((idx * 104729) % 1000000).padStart(6, "0")}`
              : `.${String((idx * 17) % 1000).padStart(3, "0")}`;
      const tz = tzOffsets[idx % tzOffsets.length];
      const ts = idx % 25 === 0 ? "-" : `2026-${month}-${day}T${hh}:${mm}:${ss}${frac}${tz}`;

      const hostField = idx % 31 === 0 ? "-" : host;
      const appField = idx % 29 === 0 ? "-" : apps5424[idx % apps5424.length];
      const procField =
        idx % 11 === 0
          ? "-"
          : idx % 3 === 0
            ? `worker-${(idx % 9) + 1}`
            : String(1000 + ((idx * 37) % 50000));
      const msgidField = msgids[idx % msgids.length];

      // Structured data: 0 (NILVALUE '-'), 1, 2, or 3 elements with escapes and empty values
      let sd = "-";
      const sdKind = idx % 5;
      if (sdKind === 1) {
        const val = escapeSdVal(`req "${idx}" path \\var\\log [v${idx % 4}]`);
        sd = `[exampleSDID@32473 iut="${(idx % 5) + 1}" eventSource="Application" detail="${val}"]`;
      } else if (sdKind === 2) {
        sd = `[origin@32473 ip="10.24.${idx % 250}.${(idx * 3) % 250}" enterpriseId="32473" software="blood-gw"][meta@32473 sequenceId="${idx + 1}" sysUpTime="${idx * 120}"]`;
      } else if (sdKind === 3) {
        const escNote = escapeSdVal(`user "ops-${idx % 20}" role [admin] dir \\etc\\cfg`);
        sd = `[timeQuality tzKnown="1" isSynced="1" syncAccuracy="5000"][sec@41058 actor="svc-${idx % 12}" note="${escNote}" empty=""][trace@41058 spanId="sp-${idx.toString(16)}"]`;
      } else if (sdKind === 4) {
        sd = `[metrics@32473 latencyMs="${(idx * 11) % 500}" statusCode="${idx % 2 === 0 ? 200 : 503}"][emptySD@32473]`;
      }

      const omitMsg = idx % 17 === 0;
      const line = omitMsg
        ? `<${pri}>1 ${ts} ${hostField} ${appField} ${procField} ${msgidField} ${sd}`
        : `<${pri}>1 ${ts} ${hostField} ${appField} ${procField} ${msgidField} ${sd} ${msgBase} seq=${idx}`;
      lines.push(line);
    } else {
      // 400 RFC 3164 lines
      const mon = months3164[idx % 12];
      const dayNum = (idx % 28) + 1;
      const dayStr = dayNum < 10 ? ` ${dayNum}` : String(dayNum);
      const hh = String((idx * 5) % 24).padStart(2, "0");
      const mm = String((idx * 11) % 60).padStart(2, "0");
      const ss = String((idx * 23) % 60).padStart(2, "0");
      const app = apps3164[idx % apps3164.length];
      const withPid = idx % 3 !== 0;
      const pidPart = withPid
        ? idx % 9 === 0
          ? `[thr-${(idx % 8) + 1}]`
          : `[${200 + ((idx * 53) % 60000)}]`
        : "";
      const line = `<${pri}>${mon} ${dayStr} ${hh}:${mm}:${ss} ${host} ${app}${pidPart}: ${msgBase} event_id=${idx}`;
      lines.push(line);
    }
  }

  return lines;
}

function computeOracleChecksum(lines) {
  let h = FNV_OFFSET;
  let count5424 = 0n;
  let count3164 = 0n;
  let totalSdElems = 0n;
  let totalSdParams = 0n;
  let totalMsgBytes = 0n;

  for (const line of lines) {
    const m = parseSyslogLineOracle(line);
    if (m.proto === 5424) {
      count5424 += 1n;
      h = mix64(h, 5424n);
      h = mix64(h, BigInt(m.version));
    } else {
      count3164 += 1n;
      h = mix64(h, 3164n);
      h = mix64(h, 0n);
    }
    h = mix64(h, BigInt(m.fac));
    h = mix64(h, BigInt(m.sev));
    h = foldOptStr64(h, m.hostname);
    h = foldOptStr64(h, m.appname);
    h = foldOptStr64(h, m.procid);
    h = foldOptStr64(h, m.msgid);

    totalSdElems += BigInt(m.sdElems.length);
    h = mix64(h, BigInt(m.sdElems.length));
    for (const el of m.sdElems) {
      h = foldStr64(h, el.id);
      totalSdParams += BigInt(el.params.length);
      h = mix64(h, BigInt(el.params.length));
      for (const [k, v] of el.params) {
        h = foldStr64(h, k);
        h = foldStr64(h, v);
      }
    }

    const mb = Buffer.from(m.msg, "utf8");
    totalMsgBytes += BigInt(mb.length);
    h = foldStr64(h, m.msg);
  }

  h = mix64(h, count5424);
  h = mix64(h, count3164);
  h = mix64(h, totalSdElems);
  h = mix64(h, totalSdParams);
  h = mix64(h, totalMsgBytes);

  return {
    h,
    count5424: Number(count5424),
    count3164: Number(count3164),
    totalSdElems: Number(totalSdElems),
    totalSdParams: Number(totalSdParams),
    totalMsgBytes: Number(totalMsgBytes),
  };
}

function main() {
  const lines = generateLines();
  const payload = Buffer.from(lines.join("\n"), "utf8");
  const stats = computeOracleChecksum(lines);

  const outPath = path.join(__dirname, "fixture.bin");
  fs.writeFileSync(outPath, payload);
  const sha = createHash("sha256").update(payload).digest("hex");

  console.log(
    JSON.stringify(
      {
        fixture: outPath,
        bytes: payload.length,
        lines: lines.length,
        count_5424: stats.count5424,
        count_3164: stats.count3164,
        total_sd_elems: stats.totalSdElems,
        total_sd_params: stats.totalSdParams,
        total_msg_bytes: stats.totalMsgBytes,
        sha256: sha,
        oracle_checksum_hex: "0x" + stats.h.toString(16).padStart(16, "0"),
        oracle_checksum_u64: stats.h.toString(10),
      },
      null,
      2,
    ),
  );
}

main();

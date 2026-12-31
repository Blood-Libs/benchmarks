#!/usr/bin/env node
// Deterministic generator for _bench/113-imap-smtp-wire/fixture.bin
// Produces a continuous RFC 3501 IMAP4rev1 server response wire stream (800 responses, ~145 KiB)
// strictly valid for both Blood `imap_smtp_wire` and Rust `imap-codec 2.0.0-alpha.10` (`default-features = false`).
// Also computes an independent FNV-1a 64-bit reference oracle checksum for bit-for-bit parity verification.

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_PATH = path.join(__dirname, "fixture.bin");

// Deterministic Mulberry32 PRNG (no Math.random, no wall-clock).
function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0);
  };
}

const rng = mulberry32(0x1131_4a9f);
function pick(arr) {
  return arr[rng() % arr.length];
}
function randInt(lo, hi) {
  return lo + (rng() % (hi - lo + 1));
}

// ---------------------------------------------------------------------------
// FNV-1a 64-bit independent oracle (matches HARNESS.md / kernel.blood / kernel.rs)
// ---------------------------------------------------------------------------
const MASK64 = (1n << 64n) - 1n;
const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;

function mix(h, v) {
  return ((h ^ BigInt(v)) * FNV_PRIME) & MASK64;
}
function foldBytes(h, buf) {
  const b = typeof buf === "string" ? Buffer.from(buf, "utf8") : buf;
  let acc = mix(h, b.length);
  for (let i = 0; i < b.length; i++) {
    acc = ((acc ^ BigInt(b[i])) * FNV_PRIME) & MASK64;
  }
  return acc;
}
function foldNString(h, s) {
  if (s === null || s === undefined) return mix(h, 0);
  return foldBytes(mix(h, 1), s);
}
function foldMailbox(h, name) {
  if (name.toUpperCase() === "INBOX") {
    return foldBytes(mix(h, 1), "INBOX");
  }
  return foldBytes(mix(h, 2), name);
}
function foldFlag(h, f) {
  switch (f) {
    case "\\Answered": return mix(h, 1);
    case "\\Deleted": return mix(h, 2);
    case "\\Draft": return mix(h, 3);
    case "\\Flagged": return mix(h, 4);
    case "\\Seen": return mix(h, 5);
    case "\\Recent": return mix(h, 6);
    case "\\*": return mix(h, 7);
    default:
      if (f.startsWith("\\")) return foldBytes(mix(h, 8), f.slice(1));
      return foldBytes(mix(h, 9), f);
  }
}
function foldMbxAttr(h, a) {
  const low = a.toLowerCase();
  if (low === "\\noinferiors") return foldBytes(mix(h, 1), "Noinferiors");
  if (low === "\\noselect") return foldBytes(mix(h, 2), "Noselect");
  if (low === "\\marked") return foldBytes(mix(h, 3), "Marked");
  if (low === "\\unmarked") return foldBytes(mix(h, 4), "Unmarked");
  return foldBytes(mix(h, 5), a.slice(1));
}
function foldCode(h, code) {
  if (!code) return mix(h, 0);
  let acc = mix(h, 1);
  switch (code.kind) {
    case "ALERT": return mix(acc, 1);
    case "BADCHARSET":
      acc = mix(mix(acc, 2), code.allowed.length);
      for (const cs of code.allowed) acc = foldBytes(acc, cs);
      return acc;
    case "CAPABILITY":
      acc = mix(mix(acc, 3), code.caps.length);
      for (const c of code.caps) acc = foldBytes(acc, c);
      return acc;
    case "PARSE": return mix(acc, 4);
    case "PERMANENTFLAGS":
      acc = mix(mix(acc, 5), code.flags.length);
      for (const f of code.flags) acc = foldFlag(acc, f);
      return acc;
    case "READ-ONLY": return mix(acc, 6);
    case "READ-WRITE": return mix(acc, 7);
    case "TRYCREATE": return mix(acc, 8);
    case "UIDNEXT": return mix(mix(acc, 9), code.v);
    case "UIDVALIDITY": return mix(mix(acc, 10), code.v);
    case "UNSEEN": return mix(mix(acc, 11), code.v);
    case "APPENDUID": return mix(mix(mix(acc, 12), code.uv), code.uid);
    case "COPYUID": {
      acc = mix(mix(acc, 13), code.uv);
      acc = mix(acc, code.src.length);
      for (const e of code.src) {
        acc = e.length === 1 ? mix(mix(acc, 1), e[0]) : mix(mix(mix(acc, 2), e[0]), e[1]);
      }
      acc = mix(acc, code.dst.length);
      for (const e of code.dst) {
        acc = e.length === 1 ? mix(mix(acc, 1), e[0]) : mix(mix(mix(acc, 2), e[0]), e[1]);
      }
      return acc;
    }
    case "OVERQUOTA": return mix(acc, 16);
    case "TOOBIG": return mix(acc, 17);
    default: throw new Error(`unknown code ${code.kind}`);
  }
}
function foldAddrList(h, addrs) {
  let acc = mix(h, addrs.length);
  for (const a of addrs) {
    acc = foldNString(acc, a.name);
    acc = foldNString(acc, a.adl);
    acc = foldNString(acc, a.mailbox);
    acc = foldNString(acc, a.host);
  }
  return acc;
}
function foldEnvelope(h, env) {
  let acc = foldNString(h, env.date);
  acc = foldNString(acc, env.subject);
  acc = foldAddrList(acc, env.from);
  acc = foldAddrList(acc, env.sender);
  acc = foldAddrList(acc, env.replyTo);
  acc = foldAddrList(acc, env.to);
  acc = foldAddrList(acc, env.cc);
  acc = foldAddrList(acc, env.bcc);
  acc = foldNString(acc, env.inReplyTo);
  acc = foldNString(acc, env.messageId);
  return acc;
}
function foldBodyStructure(h, bs) {
  if (bs.multi) {
    let acc = mix(mix(h, 2), bs.parts.length);
    for (const p of bs.parts) acc = foldBodyStructure(acc, p);
    acc = foldBytes(acc, bs.subtype);
    if (bs.extParams !== null) {
      acc = mix(mix(acc, 1), bs.extParams.length);
      for (const [k, v] of bs.extParams) {
        acc = foldBytes(foldBytes(acc, k), v);
      }
    } else {
      acc = mix(acc, 0);
    }
    return acc;
  }
  let acc = mix(h, 1);
  if (bs.specific === "TEXT") {
    acc = mix(foldBytes(mix(acc, 2), bs.subtype), bs.lines);
  } else {
    acc = foldBytes(foldBytes(mix(acc, 1), bs.mediaType), bs.subtype);
  }
  acc = mix(acc, bs.params.length);
  for (const [k, v] of bs.params) {
    acc = foldBytes(foldBytes(acc, k), v);
  }
  acc = foldNString(acc, bs.id);
  acc = foldNString(acc, bs.desc);
  acc = foldBytes(acc, bs.enc);
  acc = mix(acc, bs.octets);
  if (bs.hasExt) {
    acc = foldNString(mix(acc, 1), bs.md5);
  } else {
    acc = mix(acc, 0);
  }
  return acc;
}

// ---------------------------------------------------------------------------
// Realistic IMAP vocabulary
// ---------------------------------------------------------------------------
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const TZ_LIST = [
  { str: "+0000", secs: 0 },
  { str: "-0800", secs: -28800 },
  { str: "-0500", secs: -18000 },
  { str: "+0100", secs: 3600 },
  { str: "+0200", secs: 7200 },
  { str: "+0530", secs: 19800 },
  { str: "+0900", secs: 32400 },
];
const NAMES = [
  ["Alice Silva", "alice", "example.com"],
  ["Bob Chen", "bob", "corp.org"],
  ["Carol Mendes", "carol", "mail.dev"],
  ["David Park", "dpark", "acme.io"],
  ["Elena Rossi", "elena", "cloud.net"],
  ["Frank Miller", "fmiller", "ops.example.org"],
];
const SUBJECTS = [
  "Quarterly Engineering Metrics & Latency Review",
  "Re: Production Deployment Schedule for Q4",
  "Invoice #2026-8841 Attached (PDF)",
  "Weekly Digest: Storage & Mail Cluster Telemetry",
  "Action Required: TLS Certificate Rotation Notice",
  "Fwd: Architecture RFC for Zero-Copy Wire Codecs",
];
const MAILBOXES = [
  { wire: "INBOX", name: "INBOX" },
  { wire: "\"Sent Items\"", name: "Sent Items" },
  { wire: "Archive/2026", name: "Archive/2026" },
  { wire: "Drafts", name: "Drafts" },
  { wire: "Trash", name: "Trash" },
  { wire: "\"Work/Alerts\"", name: "Work/Alerts" },
];
const CAP_SETS = [
  ["IMAP4REV1", "AUTH=PLAIN", "IDLE", "LITERAL+", "MOVE", "UIDPLUS"],
  ["IMAP4REV1", "AUTH=PLAIN", "AUTH=LOGIN", "IDLE", "ENABLE", "LITERAL+", "MOVE", "UIDPLUS", "UNSELECT", "SASL-IR"],
  ["IMAP4REV1", "AUTH=XOAUTH2", "IDLE", "LITERAL-", "MOVE", "UIDPLUS", "BINARY", "LIST-EXTENDED"],
];

function fmtDate(idx) {
  const year = 2022 + (idx % 5);
  const monthIdx = (idx * 3 + randInt(0, 11)) % 12;
  const day = randInt(1, 28);
  const hour = randInt(0, 23);
  const min = randInt(0, 59);
  const sec = randInt(0, 59);
  const tz = pick(TZ_LIST);
  const dayStr = day < 10 ? (idx % 2 === 0 ? ` ${day}` : `0${day}`) : `${day}`;
  const hh = String(hour).padStart(2, "0");
  const mm = String(min).padStart(2, "0");
  const ss = String(sec).padStart(2, "0");
  return {
    wire: `"${dayStr}-${MONTHS[monthIdx]}-${year} ${hh}:${mm}:${ss} ${tz.str}"`,
    year,
    month: monthIdx + 1,
    day,
    hour,
    minute: min,
    second: sec,
    tzSecs: tz.secs,
  };
}

function fmtAddrWire(a) {
  const q = (v) => (v === null ? "NIL" : `"${v}"`);
  return `(${q(a.name)} ${q(a.adl)} ${q(a.mailbox)} ${q(a.host)})`;
}
function fmtAddrListWire(list) {
  if (list.length === 0) return "NIL";
  return `(${list.map(fmtAddrWire).join("")})`;
}

const chunks = [];
let oracleH = FNV_OFFSET;
let respCount = 0;

function emit(str) {
  chunks.push(Buffer.from(str, "utf8"));
  respCount += 1;
}

// Build 800 realistic IMAP4rev1 server responses in session order.
for (let i = 0; i < 800; i++) {
  const bucket = i % 40;

  if (bucket === 0 || bucket === 20 || bucket === 35) {
    // Untagged status (* OK / * NO / * BAD / * BYE) — 60 total
    const variant = Math.floor(i / 40) % 6;
    if (variant === 0) {
      const caps = pick(CAP_SETS);
      const text = `IMAP4rev1 server ready session=${i}`;
      emit(`* OK [CAPABILITY ${caps.join(" ")}] ${text}\r\n`);
      oracleH = mix(oracleH, 2);
      oracleH = mix(oracleH, 1); // Ok
      oracleH = foldCode(oracleH, { kind: "CAPABILITY", caps });
      oracleH = foldBytes(oracleH, text);
    } else if (variant === 1) {
      const uv = 100000 + i * 17;
      const text = "UIDs valid";
      emit(`* OK [UIDVALIDITY ${uv}] ${text}\r\n`);
      oracleH = mix(oracleH, 2);
      oracleH = mix(oracleH, 1);
      oracleH = foldCode(oracleH, { kind: "UIDVALIDITY", v: uv });
      oracleH = foldBytes(oracleH, text);
    } else if (variant === 2) {
      const un = 5000 + i * 13;
      const text = "Predicted next UID";
      emit(`* OK [UIDNEXT ${un}] ${text}\r\n`);
      oracleH = mix(oracleH, 2);
      oracleH = mix(oracleH, 1);
      oracleH = foldCode(oracleH, { kind: "UIDNEXT", v: un });
      oracleH = foldBytes(oracleH, text);
    } else if (variant === 3) {
      const flags = ["\\Answered", "\\Flagged", "\\Deleted", "\\Seen", "\\Draft", "\\*"];
      const text = "Flags permitted.";
      emit(`* OK [PERMANENTFLAGS (${flags.join(" ")})] ${text}\r\n`);
      oracleH = mix(oracleH, 2);
      oracleH = mix(oracleH, 1);
      oracleH = foldCode(oracleH, { kind: "PERMANENTFLAGS", flags });
      oracleH = foldBytes(oracleH, text);
    } else if (variant === 4) {
      const text = "Mailbox does not exist";
      emit(`* NO [TRYCREATE] ${text}\r\n`);
      oracleH = mix(oracleH, 2);
      oracleH = mix(oracleH, 2); // No
      oracleH = foldCode(oracleH, { kind: "TRYCREATE" });
      oracleH = foldBytes(oracleH, text);
    } else {
      const text = "Closing idle connection";
      emit(`* BYE [ALERT] ${text}\r\n`);
      oracleH = mix(oracleH, 2);
      oracleH = mix(oracleH, 4); // Bye
      oracleH = foldCode(oracleH, { kind: "ALERT" });
      oracleH = foldBytes(oracleH, text);
    }
  } else if (bucket === 1) {
    // * CAPABILITY — 20 total
    const caps = pick(CAP_SETS);
    emit(`* CAPABILITY ${caps.join(" ")}\r\n`);
    oracleH = mix(mix(mix(oracleH, 4), 1), caps.length);
    for (const c of caps) oracleH = foldBytes(oracleH, c);
  } else if (bucket === 2 || bucket === 12 || bucket === 25) {
    // * LIST / * LSUB — 60 total
    const isLsub = bucket === 25 && (i % 2 === 1);
    const mbx = pick(MAILBOXES);
    const attrs = mbx.name === "INBOX"
      ? ["\\Marked", "\\HasNoChildren"]
      : mbx.name === "Sent Items"
      ? ["\\HasNoChildren", "\\Sent"]
      : mbx.name === "Trash"
      ? ["\\Unmarked", "\\Trash"]
      : ["\\Noselect", "\\HasChildren"];
    const delim = mbx.name === "Drafts" ? null : "/";
    const delimWire = delim === null ? "NIL" : `"${delim}"`;
    emit(`* ${isLsub ? "LSUB" : "LIST"} (${attrs.join(" ")}) ${delimWire} ${mbx.wire}\r\n`);
    oracleH = mix(mix(oracleH, 4), isLsub ? 3 : 2);
    oracleH = mix(oracleH, attrs.length);
    for (const a of attrs) oracleH = foldMbxAttr(oracleH, a);
    oracleH = delim === null ? mix(oracleH, 0) : mix(mix(oracleH, 1), delim.charCodeAt(0));
    oracleH = foldMailbox(oracleH, mbx.name);
  } else if (bucket === 3 || bucket === 18 || (bucket === 32 && i < 400)) {
    // * STATUS — 50 total
    const mbx = pick(MAILBOXES);
    const msgs = randInt(10, 5000);
    const recent = randInt(0, 20);
    const uidnext = 10000 + i * 7;
    const uidval = 900001 + (i % 17);
    const unseen = randInt(0, msgs);
    emit(`* STATUS ${mbx.wire} (MESSAGES ${msgs} RECENT ${recent} UIDNEXT ${uidnext} UIDVALIDITY ${uidval} UNSEEN ${unseen})\r\n`);
    oracleH = mix(mix(oracleH, 4), 4);
    oracleH = foldMailbox(oracleH, mbx.name);
    oracleH = mix(oracleH, 5);
    oracleH = mix(mix(oracleH, 1), msgs);
    oracleH = mix(mix(oracleH, 2), recent);
    oracleH = mix(mix(oracleH, 3), uidnext);
    oracleH = mix(mix(oracleH, 4), uidval);
    oracleH = mix(mix(oracleH, 5), unseen);
  } else if (bucket === 4 || (bucket === 28 && i < 400)) {
    // * FLAGS — 30 total
    const flags = ["\\Answered", "\\Flagged", "\\Deleted", "\\Seen", "\\Draft", "$Forwarded"];
    emit(`* FLAGS (${flags.join(" ")})\r\n`);
    oracleH = mix(mix(mix(oracleH, 4), 6), flags.length);
    for (const f of flags) oracleH = foldFlag(oracleH, f);
  } else if (bucket === 5 || bucket === 15 || bucket === 26 || bucket === 34 || (bucket === 38 && i < 400)) {
    // * n EXISTS / RECENT / EXPUNGE — 90 total
    const kind = i % 3;
    const num = randInt(1, 2500);
    if (kind === 0) {
      emit(`* ${num} EXISTS\r\n`);
      oracleH = mix(mix(mix(oracleH, 4), 7), num);
    } else if (kind === 1) {
      emit(`* ${num} RECENT\r\n`);
      oracleH = mix(mix(mix(oracleH, 4), 8), num);
    } else {
      emit(`* ${num} EXPUNGE\r\n`);
      oracleH = mix(mix(mix(oracleH, 4), 9), num);
    }
  } else if (bucket === 6 || bucket === 22 || (bucket === 36 && i < 400)) {
    // * SEARCH — 50 total
    const count = i % 10 === 0 ? 0 : randInt(4, 14);
    const ids = [];
    let cur = randInt(1, 20);
    for (let k = 0; k < count; k++) {
      cur += randInt(1, 45);
      ids.push(cur);
    }
    emit(ids.length === 0 ? "* SEARCH\r\n" : `* SEARCH ${ids.join(" ")}\r\n`);
    oracleH = mix(mix(mix(oracleH, 4), 5), ids.length);
    for (const id of ids) oracleH = mix(oracleH, id);
  } else if (bucket === 7 || (bucket === 39 && i < 400)) {
    // Command Continuation Requests — 30 total
    if (i % 3 === 0) {
      const payload = Buffer.from(`SASL-challenge-${String(i).padStart(4, "0")}`, "utf8");
      const b64 = payload.toString("base64");
      emit(`+ ${b64}\r\n`);
      oracleH = foldBytes(mix(mix(oracleH, 3), 2), payload);
    } else if (i % 3 === 1) {
      const text = "Ready for additional command text";
      emit(`+ ${text}\r\n`);
      oracleH = foldBytes(foldCode(mix(mix(oracleH, 3), 1), null), text);
    } else {
      const text = "Proceed with literal octets";
      emit(`+ [ALERT] ${text}\r\n`);
      oracleH = foldBytes(foldCode(mix(mix(oracleH, 3), 1), { kind: "ALERT" }), text);
    }
  } else if (bucket >= 8 && bucket <= 11 || bucket === 19 || bucket === 29 || (bucket === 37 && i < 400)) {
    // Tagged completions — 130 total
    const tag = `A${String(i + 1).padStart(4, "0")}`;
    const v = i % 6;
    if (v === 0) {
      const text = "SELECT completed";
      emit(`${tag} OK [READ-WRITE] ${text}\r\n`);
      oracleH = foldBytes(foldCode(mix(foldBytes(mix(oracleH, 1), tag), 1), { kind: "READ-WRITE" }), text);
    } else if (v === 1) {
      const text = "EXAMINE completed";
      emit(`${tag} OK [READ-ONLY] ${text}\r\n`);
      oracleH = foldBytes(foldCode(mix(foldBytes(mix(oracleH, 1), tag), 1), { kind: "READ-ONLY" }), text);
    } else if (v === 2) {
      const uv = 38505;
      const uid = 1000 + i;
      const text = "APPEND completed";
      emit(`${tag} OK [APPENDUID ${uv} ${uid}] ${text}\r\n`);
      oracleH = foldBytes(foldCode(mix(foldBytes(mix(oracleH, 1), tag), 1), { kind: "APPENDUID", uv, uid }), text);
    } else if (v === 3) {
      const uv = 38505;
      const s1 = 10 + (i % 50);
      const s2 = s1 + 4;
      const d1 = 200 + (i % 50);
      const d2 = d1 + 4;
      const text = "COPY completed";
      emit(`${tag} OK [COPYUID ${uv} ${s1}:${s2} ${d1}:${d2}] ${text}\r\n`);
      oracleH = foldBytes(
        foldCode(mix(foldBytes(mix(oracleH, 1), tag), 1), { kind: "COPYUID", uv, src: [[s1, s2]], dst: [[d1, d2]] }),
        text,
      );
    } else if (v === 4) {
      const text = "Mailbox quota exceeded";
      emit(`${tag} NO [OVERQUOTA] ${text}\r\n`);
      oracleH = foldBytes(foldCode(mix(foldBytes(mix(oracleH, 1), tag), 2), { kind: "OVERQUOTA" }), text);
    } else {
      const text = "FETCH completed in 0.002 secs";
      emit(`${tag} OK ${text}\r\n`);
      oracleH = foldBytes(foldCode(mix(foldBytes(mix(oracleH, 1), tag), 1), null), text);
    }
  } else {
    // * n FETCH (...) — 280 total
    const seq = (i % 500) + 1;
    const uid = 50000 + i * 3;
    const size = randInt(512, 98304);
    const dt = fmtDate(i);
    const flPool = [
      ["\\Seen"],
      ["\\Seen", "\\Flagged"],
      ["\\Seen", "\\Answered", "$Important"],
      ["\\Recent", "\\Draft"],
      [],
    ];
    const flags = pick(flPool);
    const mode = i % 3;

    if (mode === 0) {
      // Metadata-only FETCH (UID, FLAGS, RFC822.SIZE, INTERNALDATE)
      emit(`* ${seq} FETCH (UID ${uid} FLAGS (${flags.join(" ")}) RFC822.SIZE ${size} INTERNALDATE ${dt.wire})\r\n`);
      oracleH = mix(mix(mix(mix(oracleH, 4), 10), seq), 4);
      // 1. UID
      oracleH = mix(mix(oracleH, 2), uid);
      // 2. FLAGS
      oracleH = mix(mix(oracleH, 1), flags.length);
      for (const f of flags) oracleH = foldFlag(oracleH, f);
      // 3. RFC822.SIZE
      oracleH = mix(mix(oracleH, 3), size);
      // 4. INTERNALDATE
      oracleH = mix(mix(mix(mix(mix(mix(mix(mix(oracleH, 4), dt.year), dt.month), dt.day), dt.hour), dt.minute), dt.second), dt.tzSecs + 86400);
    } else if (mode === 1) {
      // Full ENVELOPE + BODY[HEADER] literal FETCH
      const senderP = pick(NAMES);
      const to1 = pick(NAMES);
      const to2 = pick(NAMES);
      const subj = `${pick(SUBJECTS)} #${i}`;
      const envDate = `Wed, ${String(dt.day).padStart(2, "0")} ${MONTHS[dt.month - 1]} ${dt.year} 10:20:30 +0000`;
      const msgId = `<msg-${uid}@mail.example.com>`;
      const inReply = i % 2 === 0 ? `<prev-${uid - 3}@mail.example.com>` : null;
      const fromAddr = { name: senderP[0], adl: null, mailbox: senderP[1], host: senderP[2] };
      const toList = [
        { name: to1[0], adl: null, mailbox: to1[1], host: to1[2] },
        { name: to2[0], adl: null, mailbox: to2[1], host: to2[2] },
      ];
      const env = {
        date: envDate,
        subject: subj,
        from: [fromAddr],
        sender: [fromAddr],
        replyTo: [fromAddr],
        to: toList,
        cc: [],
        bcc: [],
        inReplyTo: inReply,
        messageId: msgId,
      };
      const envWire = `("${env.date}" "${env.subject}" ${fmtAddrListWire(env.from)} ${fmtAddrListWire(env.sender)} ${fmtAddrListWire(env.replyTo)} ${fmtAddrListWire(env.to)} NIL NIL ${inReply === null ? "NIL" : `"${inReply}"`} "${msgId}")`;
      const hdrText = `From: ${senderP[0]} <${senderP[1]}@${senderP[2]}>\r\nTo: ${to1[0]} <${to1[1]}@${to1[2]}>\r\nSubject: ${subj}\r\nMessage-ID: ${msgId}\r\nMIME-Version: 1.0\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n`;
      const hdrLen = Buffer.byteLength(hdrText, "utf8");

      emit(`* ${seq} FETCH (UID ${uid} FLAGS (${flags.join(" ")}) RFC822.SIZE ${size} INTERNALDATE ${dt.wire} ENVELOPE ${envWire} BODY[HEADER] {${hdrLen}}\r\n${hdrText})\r\n`);
      oracleH = mix(mix(mix(mix(oracleH, 4), 10), seq), 6);
      oracleH = mix(mix(oracleH, 2), uid);
      oracleH = mix(mix(oracleH, 1), flags.length);
      for (const f of flags) oracleH = foldFlag(oracleH, f);
      oracleH = mix(mix(oracleH, 3), size);
      oracleH = mix(mix(mix(mix(mix(mix(mix(mix(oracleH, 4), dt.year), dt.month), dt.day), dt.hour), dt.minute), dt.second), dt.tzSecs + 86400);
      oracleH = foldEnvelope(mix(oracleH, 5), env);
      // BODY[HEADER] (section tag=2, part=[], origin=None, data=hdrText)
      oracleH = mix(mix(oracleH, 8), 2);
      oracleH = mix(oracleH, 0); // part len 0
      oracleH = mix(oracleH, 0); // origin None
      oracleH = foldNString(oracleH, hdrText);
    } else {
      // Full multipart BODYSTRUCTURE + BODY[1.TEXT]<0> literal FETCH
      const plainBytes = randInt(120, 2400);
      const plainLines = randInt(4, 60);
      const htmlBytes = randInt(400, 8000);
      const htmlLines = randInt(12, 140);
      const pdfBytes = randInt(4096, 65536);
      const altBoundary = `alt-b${i}`;
      const mixBoundary = `mix-b${i}`;
      const bsObj = {
        multi: true,
        subtype: "MIXED",
        extParams: [["BOUNDARY", mixBoundary]],
        parts: [
          {
            multi: true,
            subtype: "ALTERNATIVE",
            extParams: [["BOUNDARY", altBoundary]],
            parts: [
              {
                multi: false,
                specific: "TEXT",
                subtype: "PLAIN",
                lines: plainLines,
                params: [["CHARSET", "UTF-8"]],
                id: null,
                desc: null,
                enc: "7BIT",
                octets: plainBytes,
                hasExt: true,
                md5: null,
              },
              {
                multi: false,
                specific: "TEXT",
                subtype: "HTML",
                lines: htmlLines,
                params: [["CHARSET", "UTF-8"]],
                id: null,
                desc: null,
                enc: "QUOTED-PRINTABLE",
                octets: htmlBytes,
                hasExt: true,
                md5: null,
              },
            ],
          },
          {
            multi: false,
            specific: "BASIC",
            mediaType: "APPLICATION",
            subtype: "PDF",
            params: [["NAME", `report-${i}.pdf`]],
            id: null,
            desc: "Quarterly Attachment",
            enc: "BASE64",
            octets: pdfBytes,
            hasExt: true,
            md5: null,
          },
        ],
      };
      const bsWire = `((("TEXT" "PLAIN" ("CHARSET" "UTF-8") NIL NIL "7BIT" ${plainBytes} ${plainLines} NIL NIL NIL NIL)("TEXT" "HTML" ("CHARSET" "UTF-8") NIL NIL "QUOTED-PRINTABLE" ${htmlBytes} ${htmlLines} NIL NIL NIL NIL) "ALTERNATIVE" ("BOUNDARY" "${altBoundary}") NIL NIL NIL)("APPLICATION" "PDF" ("NAME" "report-${i}.pdf") NIL "Quarterly Attachment" "BASE64" ${pdfBytes} NIL ("ATTACHMENT" ("FILENAME" "report-${i}.pdf")) NIL NIL) "MIXED" ("BOUNDARY" "${mixBoundary}") NIL NIL NIL)`;
      const bodyText = `Hello team,\r\nPlease review report-${i}.pdf attached for batch ${uid}.\r\nMetrics p50=0.42ms p99=1.18ms.\r\nRegards,\r\nMail Pipeline\r\n`;
      const bodyLen = Buffer.byteLength(bodyText, "utf8");

      emit(`* ${seq} FETCH (UID ${uid} FLAGS (${flags.join(" ")}) RFC822.SIZE ${size} BODYSTRUCTURE ${bsWire} BODY[1.TEXT]<0> {${bodyLen}}\r\n${bodyText})\r\n`);
      oracleH = mix(mix(mix(mix(oracleH, 4), 10), seq), 5);
      oracleH = mix(mix(oracleH, 2), uid);
      oracleH = mix(mix(oracleH, 1), flags.length);
      for (const f of flags) oracleH = foldFlag(oracleH, f);
      oracleH = mix(mix(oracleH, 3), size);
      oracleH = foldBodyStructure(mix(oracleH, 7), bsObj);
      // BODY[1.TEXT]<0> (section tag=5, part=[1], origin=Some(0), data=bodyText)
      oracleH = mix(mix(oracleH, 8), 5);
      oracleH = mix(mix(oracleH, 1), 1); // part [1]
      oracleH = mix(mix(oracleH, 1), 0); // origin Some(0)
      oracleH = foldNString(oracleH, bodyText);
    }
  }
}

oracleH = mix(oracleH, respCount);

const fixture = Buffer.concat(chunks);
fs.writeFileSync(OUT_PATH, fixture);

const sha256 = crypto.createHash("sha256").update(fixture).digest("hex");
console.log(`wrote ${OUT_PATH}`);
console.log(`responses=${respCount} bytes=${fixture.length} sha256=${sha256}`);
console.log(`oracle_checksum_hex=0x${oracleH.toString(16).padStart(16, "0")} dec=${oracleH.toString(10)}`);

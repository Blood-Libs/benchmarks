#!/usr/bin/env node
// Deterministic RFC 4506 XDR + RFC 5531 ONC RPC v2 / NFSv3 / RPCBIND benchmark
// fixture generator and independent FNV-1a 64-bit wire oracle for 212-xdr-rpc.
//
// Produces `fixture.bin`: RFC 5531 §11 Record-Marked TCP stream of 1,400 ONC RPC v2
// messages (~238 KiB), including ~15% multi-fragment records (2..3 TCP fragments),
// CALL + AUTH_SYS + NFSv3 LOOKUP/SETATTR payloads, REPLY MSG_ACCEPTED::SUCCESS
// (NFSv3 Fattr3 + entries & RPCBIND rpcb dumps), PROG_MISMATCH, RPC_MISMATCH,
// and MSG_DENIED::AUTH_ERROR across all 15 RFC 5531 auth_stat codes.

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_PATH = path.join(__dirname, "fixture.bin");

// Deterministic SplitMix64 PRNG (BigInt)
let prngState = 0x5844525f52504332n; // "XDR_RPC2"
const MASK64 = 0xffffffffffffffffn;

function nextU64() {
  prngState = (prngState + 0x9e3779b97f4a7c15n) & MASK64;
  let z = prngState;
  z = ((z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n) & MASK64;
  z = ((z ^ (z >> 27n)) * 0x94d049bb133111ebn) & MASK64;
  return (z ^ (z >> 31n)) & MASK64;
}

function nextU32() {
  return Number(nextU64() & 0xffffffffn) >>> 0;
}

function nextRange(max) {
  return Number(nextU64() % BigInt(max));
}

// XDR byte builder
class XdrBuf {
  constructor() {
    this.chunks = [];
    this.len = 0;
  }
  u32(v) {
    const b = Buffer.allocUnsafe(4);
    b.writeUInt32BE(v >>> 0, 0);
    this.chunks.push(b);
    this.len += 4;
  }
  u64(vBig) {
    const b = Buffer.allocUnsafe(8);
    b.writeBigUInt64BE(BigInt.asUintN(64, vBig), 0);
    this.chunks.push(b);
    this.len += 8;
  }
  bool(v) {
    this.u32(v ? 1 : 0);
  }
  f32(v) {
    const b = Buffer.allocUnsafe(4);
    b.writeFloatBE(v, 0);
    this.chunks.push(b);
    this.len += 4;
  }
  f64(v) {
    const b = Buffer.allocUnsafe(8);
    b.writeDoubleBE(v, 0);
    this.chunks.push(b);
    this.len += 8;
  }
  raw(buf) {
    this.chunks.push(buf);
    this.len += buf.length;
  }
  fixedOpaque(buf) {
    this.chunks.push(buf);
    const pad = (4 - (buf.length & 3)) & 3;
    if (pad > 0) {
      this.chunks.push(Buffer.alloc(pad));
    }
    this.len += buf.length + pad;
  }
  varOpaque(buf) {
    this.u32(buf.length);
    this.fixedOpaque(buf);
  }
  str(s) {
    this.varOpaque(Buffer.from(s, "utf8"));
  }
  toBuffer() {
    return Buffer.concat(this.chunks, this.len);
  }
}

const HOSTNAMES = [
  "nfs-edge-01",
  "k8s-worker-07.prod",
  "storage-gw-3",
  "app-node-19",
  "compute-rack-b4",
  "db-replica-2",
  "ci-runner-x86",
  "backup-vault-09",
];

const FILENAMES = [
  "index.dat",
  "wal-000042.seg",
  "manifest.json",
  "checkpoint.bin",
  "shard_07_meta.xdr",
  "a",
  "ab",
  "abc",
  "abcd",
  "snapshot-2026-12-31.tar",
  "config.toml",
  "metrics-hourly.parquet",
];

const TAGS = [
  "hot",
  "tier0",
  "replicated",
  "compressed",
  "nfs3",
  "readonly",
  "archive-v2",
  "crc32c",
];

const NETIDS = ["tcp", "tcp6", "udp", "udp6", "local"];
const OWNERS = ["superuser", "root", "rpcuser", "nfsd"];

function randomBytes(len) {
  const b = Buffer.allocUnsafe(len);
  for (let i = 0; i < len; i++) {
    b[i] = nextRange(256);
  }
  return b;
}

function writeAuthSys(x, idx) {
  const inner = new XdrBuf();
  inner.u32(0x10000000 + idx * 7);
  inner.str(HOSTNAMES[nextRange(HOSTNAMES.length)]);
  inner.u32(1000 + nextRange(500));
  inner.u32(100 + nextRange(50));
  const gcount = 1 + nextRange(7); // 1..=7 gids
  inner.u32(gcount);
  for (let i = 0; i < gcount; i++) {
    inner.u32(10 + i * 17 + nextRange(100));
  }
  const body = inner.toBuffer();
  x.u32(1); // AUTH_SYS
  x.varOpaque(body);
}

function writeAuthNone(x) {
  x.u32(0); // AUTH_NONE
  x.u32(0); // empty body
}

function writeAuthShort(x) {
  x.u32(2); // AUTH_SHORT
  x.varOpaque(randomBytes(8));
}

function writeFattr3(x) {
  x.u32(1 + nextRange(7)); // ftype 1..=7
  x.u32([0o644, 0o755, 0o600, 0o640, 0o775][nextRange(5)]);
  x.u32(1 + nextRange(16)); // nlink
  x.u32(nextRange(2000)); // uid
  x.u32(nextRange(2000)); // gid
  const size = BigInt(nextRange(10_000_000)) * 512n;
  x.u64(size);
  x.u64(size + 4096n);
  x.u32(nextRange(16)); // specdata1
  x.u32(nextRange(256)); // specdata2
  x.u64(0x0001000000000000n | BigInt(nextRange(65536))); // fsid
  x.u64(100_000n + BigInt(nextU32())); // fileid
  const baseSec = 1_767_100_000 + nextRange(100_000);
  x.u32(baseSec);
  x.u32(nextRange(1_000_000_000));
  x.u32(baseSec + nextRange(60));
  x.u32(nextRange(1_000_000_000));
  x.u32(baseSec + nextRange(120));
  x.u32(nextRange(1_000_000_000));
}

function writePostOpAttr(x, forceSome = false) {
  const present = forceSome || nextRange(4) !== 0;
  x.bool(present);
  if (present) {
    writeFattr3(x);
  }
}

function writeSattr3(x) {
  // mode
  if (nextRange(2) === 1) {
    x.bool(true);
    x.u32([0o644, 0o755, 0o640][nextRange(3)]);
  } else {
    x.bool(false);
  }
  // uid
  if (nextRange(2) === 1) {
    x.bool(true);
    x.u32(1000 + nextRange(100));
  } else {
    x.bool(false);
  }
  // gid
  if (nextRange(2) === 1) {
    x.bool(true);
    x.u32(100 + nextRange(50));
  } else {
    x.bool(false);
  }
  // size
  if (nextRange(2) === 1) {
    x.bool(true);
    x.u64(BigInt(nextRange(65536)) * 64n);
  } else {
    x.bool(false);
  }
  // atime: TimeHow (0, 1, or 2 + nfstime3)
  const ahow = nextRange(3);
  x.u32(ahow);
  if (ahow === 2) {
    x.u32(1_767_168_000 + nextRange(10_000));
    x.u32(nextRange(1_000_000_000));
  }
  // mtime: TimeHow
  const mhow = nextRange(3);
  x.u32(mhow);
  if (mhow === 2) {
    x.u32(1_767_168_000 + nextRange(10_000));
    x.u32(nextRange(1_000_000_000));
  }
}

function makeCallLookup(xid, idx) {
  const x = new XdrBuf();
  x.u32(xid);
  x.u32(0); // CALL
  x.u32(2); // rpcvers
  x.u32(100003); // NFS
  x.u32(3); // v3
  x.u32(3); // proc LOOKUP
  writeAuthSys(x, idx);
  writeAuthNone(x);
  // args
  const fhLen = 16 + nextRange(21); // 16..=36 (exercises all mod-4 paddings!)
  x.varOpaque(randomBytes(fhLen));
  x.str(FILENAMES[nextRange(FILENAMES.length)]);
  x.fixedOpaque(randomBytes(8));
  x.u64(1_767_168_000_000_000_000n + BigInt(idx) * 1000n + BigInt(nextRange(999)));
  // Exact dyadic f64 (quarter-millisecond steps -> identical IEEE 754 bits everywhere)
  x.f64((1 + nextRange(4096)) * 0.25);
  x.bool((idx & 1) === 0);
  return x.toBuffer();
}

function makeCallSetattr(xid, idx) {
  const x = new XdrBuf();
  x.u32(xid);
  x.u32(0); // CALL
  x.u32(2); // rpcvers
  x.u32(100003); // NFS
  x.u32(3); // v3
  x.u32(2); // proc SETATTR
  writeAuthSys(x, idx);
  writeAuthNone(x);
  // args
  const fhLen = 12 + nextRange(17);
  x.varOpaque(randomBytes(fhLen));
  writeSattr3(x);
  x.f32((nextRange(1024) - 512) * 0.125); // exact dyadic f32
  const tcnt = 1 + nextRange(3);
  x.u32(tcnt);
  for (let i = 0; i < tcnt; i++) {
    x.str(TAGS[(idx + i + nextRange(TAGS.length)) % TAGS.length]);
  }
  return x.toBuffer();
}

function makeReplyNfsSuccess(xid, idx) {
  const x = new XdrBuf();
  x.u32(xid);
  x.u32(1); // REPLY
  x.u32(0); // MSG_ACCEPTED
  if (idx % 4 === 0) {
    writeAuthShort(x);
  } else {
    writeAuthNone(x);
  }
  x.u32(0); // ACCEPT_SUCCESS
  // results: kind = 0 (NFSv3 stat + entries)
  x.u32(0);
  writePostOpAttr(x, true);
  x.fixedOpaque(randomBytes(8));
  const ecnt = 1 + (idx % 2); // 1 or 2 entries
  x.u32(ecnt);
  for (let i = 0; i < ecnt; i++) {
    x.u64(500_000n + BigInt(idx * 10 + i));
    x.str(FILENAMES[(idx + i + nextRange(FILENAMES.length)) % FILENAMES.length]);
    x.u64(BigInt((i + 1) * 4096));
    writePostOpAttr(x, false);
  }
  x.bool((idx % 3) === 0);
  return x.toBuffer();
}

function makeReplyRpcbindSuccess(xid, idx) {
  const x = new XdrBuf();
  x.u32(xid);
  x.u32(1); // REPLY
  x.u32(0); // MSG_ACCEPTED
  writeAuthNone(x);
  x.u32(0); // ACCEPT_SUCCESS
  // results: kind = 1 (RPCBIND rpcb array + load f64)
  x.u32(1);
  const rcnt = 1 + (idx % 3); // 1..=3 entries
  x.u32(rcnt);
  for (let i = 0; i < rcnt; i++) {
    x.u32([100000, 100003, 100005, 100021, 100024][(idx + i) % 5]);
    x.u32(2 + ((idx + i) % 3));
    x.str(NETIDS[(idx + i) % NETIDS.length]);
    x.str(`10.0.${(idx + i) & 255}.${1 + (i * 11)}.8.1`);
    x.str(OWNERS[(idx + i) % OWNERS.length]);
  }
  x.f64((1 + nextRange(256)) * 0.0625);
  return x.toBuffer();
}

function makeReplyProgMismatch(xid, idx) {
  const x = new XdrBuf();
  x.u32(xid);
  x.u32(1); // REPLY
  x.u32(0); // MSG_ACCEPTED
  writeAuthNone(x);
  x.u32(2); // PROG_MISMATCH
  x.u32(2 + (idx % 2));
  x.u32(4);
  return x.toBuffer();
}

function makeReplyDenied(xid, idx) {
  const x = new XdrBuf();
  x.u32(xid);
  x.u32(1); // REPLY
  x.u32(1); // MSG_DENIED
  if (idx < 80) {
    x.u32(1); // AUTH_ERROR
    x.u32(idx % 15); // cycles all 15 RFC 5531 auth_stat codes 0..=14
  } else {
    x.u32(0); // RPC_MISMATCH
    x.u32(2);
    x.u32(2);
  }
  return x.toBuffer();
}

function frameRecord(payload, splitMulti) {
  if (!splitMulti || payload.length < 40) {
    const hdr = Buffer.allocUnsafe(4);
    hdr.writeUInt32BE((0x80000000 | payload.length) >>> 0, 0);
    return Buffer.concat([hdr, payload]);
  }
  // Split into 2 or 3 RFC 5531 §11 fragments
  const parts = [];
  const cuts = payload.length >= 120 ? 3 : 2;
  let off = 0;
  for (let c = 0; c < cuts; c++) {
    const isLast = c === cuts - 1;
    const end = isLast ? payload.length : off + Math.floor((payload.length - off) / (cuts - c));
    const chunk = payload.subarray(off, end);
    const hdr = Buffer.allocUnsafe(4);
    hdr.writeUInt32BE(((isLast ? 0x80000000 : 0) | chunk.length) >>> 0, 0);
    parts.push(hdr, chunk);
    off = end;
  }
  return Buffer.concat(parts);
}

// Build 1,400 realistic messages
const messages = [];
let xidSeq = 0x10000001;
for (let i = 0; i < 380; i++) messages.push(makeCallLookup(xidSeq++, i));
for (let i = 0; i < 240; i++) messages.push(makeCallSetattr(xidSeq++, i));
for (let i = 0; i < 420; i++) messages.push(makeReplyNfsSuccess(xidSeq++, i));
for (let i = 0; i < 140; i++) messages.push(makeReplyRpcbindSuccess(xidSeq++, i));
for (let i = 0; i < 110; i++) messages.push(makeReplyProgMismatch(xidSeq++, i));
for (let i = 0; i < 110; i++) messages.push(makeReplyDenied(xidSeq++, i));

// Deterministic Fisher-Yates shuffle
for (let i = messages.length - 1; i > 0; i--) {
  const j = nextRange(i + 1);
  const tmp = messages[i];
  messages[i] = messages[j];
  messages[j] = tmp;
}

// Frame into RFC 5531 §11 record-marked TCP stream (~15% multi-fragment)
const framedChunks = [];
let multiFragRecords = 0;
let totalFragments = 0;
let maxRecordLen = 0;
for (let i = 0; i < messages.length; i++) {
  const m = messages[i];
  if (m.length > maxRecordLen) maxRecordLen = m.length;
  const split = i % 7 === 0 && m.length >= 40;
  if (split) {
    multiFragRecords++;
    totalFragments += m.length >= 120 ? 3 : 2;
  } else {
    totalFragments += 1;
  }
  framedChunks.push(frameRecord(m, split));
}

const fixture = Buffer.concat(framedChunks);

// ---------------------------------------------------------------------------
// Independent FNV-1a 64-bit Wire Oracle
// ---------------------------------------------------------------------------

const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const REJECTED = 0xdeadbeefdeadbeefn;

function mix(h, vBig) {
  return ((h ^ BigInt.asUintN(64, vBig)) * FNV_PRIME) & MASK64;
}

function foldLenBytes(h, buf) {
  let acc = mix(h, BigInt(buf.length));
  for (let i = 0; i < buf.length; i++) {
    acc = ((acc ^ BigInt(buf[i])) * FNV_PRIME) & MASK64;
  }
  return acc;
}

class XdrOracleReader {
  constructor(buf) {
    this.buf = buf;
    this.pos = 0;
  }
  remaining() {
    return this.buf.length - this.pos;
  }
  u32() {
    if (this.remaining() < 4) throw new Error("trunc u32");
    const v = this.buf.readUInt32BE(this.pos);
    this.pos += 4;
    return v;
  }
  u64() {
    if (this.remaining() < 8) throw new Error("trunc u64");
    const v = this.buf.readBigUInt64BE(this.pos);
    this.pos += 8;
    return v;
  }
  bool() {
    const v = this.u32();
    if (v !== 0 && v !== 1) throw new Error(`bad bool ${v}`);
    return v === 1;
  }
  fixedOpaque(len) {
    const pad = (4 - (len & 3)) & 3;
    if (this.remaining() < len + pad) throw new Error("trunc fixed");
    const slice = this.buf.subarray(this.pos, this.pos + len);
    for (let i = 0; i < pad; i++) {
      if (this.buf[this.pos + len + i] !== 0) throw new Error("nonzero pad");
    }
    this.pos += len + pad;
    return slice;
  }
  varOpaque(max) {
    const len = this.u32();
    if (len > max) throw new Error(`opaque > ${max}`);
    return this.fixedOpaque(len);
  }
  strBytes(max) {
    const b = this.varOpaque(max);
    // verify valid utf8
    new TextDecoder("utf-8", { fatal: true }).decode(b);
    return b;
  }
}

function foldPostOpAttr(h, r) {
  const present = r.bool();
  h = mix(h, present ? 1n : 0n);
  if (present) {
    const ftype = r.u32();
    if (ftype < 1 || ftype > 7) throw new Error("bad ftype");
    h = mix(h, BigInt(ftype));
    h = mix(h, BigInt(r.u32())); // mode
    h = mix(h, BigInt(r.u32())); // nlink
    h = mix(h, BigInt(r.u32())); // uid
    h = mix(h, BigInt(r.u32())); // gid
    h = mix(h, r.u64()); // size
    h = mix(h, r.u64()); // used
    h = mix(h, BigInt(r.u32())); // specdata1
    h = mix(h, BigInt(r.u32())); // specdata2
    h = mix(h, r.u64()); // fsid
    h = mix(h, r.u64()); // fileid
    h = mix(h, BigInt(r.u32())); // atime.s
    h = mix(h, BigInt(r.u32())); // atime.ns
    h = mix(h, BigInt(r.u32())); // mtime.s
    h = mix(h, BigInt(r.u32())); // mtime.ns
    h = mix(h, BigInt(r.u32())); // ctime.s
    h = mix(h, BigInt(r.u32())); // ctime.ns
  }
  return h;
}

function foldSattr3(h, r) {
  for (let i = 0; i < 3; i++) {
    const has = r.bool();
    h = mix(h, has ? 1n : 0n);
    if (has) h = mix(h, BigInt(r.u32()));
  }
  const hasSize = r.bool();
  h = mix(h, hasSize ? 1n : 0n);
  if (hasSize) h = mix(h, r.u64());
  for (let i = 0; i < 2; i++) {
    const how = r.u32();
    if (how > 2) throw new Error("bad timehow");
    h = mix(h, BigInt(how));
    if (how === 2) {
      h = mix(h, BigInt(r.u32()));
      h = mix(h, BigInt(r.u32()));
    }
  }
  return h;
}

function oracleOneCall(data) {
  let pos = 0;
  let h = FNV_OFFSET;
  let msgCount = 0n;
  let callCount = 0n;
  let replyCount = 0n;

  while (pos < data.length) {
    // Reassemble RFC 5531 §11 record
    const frags = [];
    while (true) {
      if (data.length - pos < 4) return REJECTED;
      const word = data.readUInt32BE(pos);
      pos += 4;
      const last = (word & 0x80000000) !== 0;
      const flen = word & 0x7fffffff;
      if (flen > data.length - pos) return REJECTED;
      frags.push(data.subarray(pos, pos + flen));
      pos += flen;
      if (last) break;
    }
    const rec = frags.length === 1 ? frags[0] : Buffer.concat(frags);
    const r = new XdrOracleReader(rec);

    const xid = r.u32();
    h = mix(h, BigInt(xid));
    const mtype = r.u32();
    h = mix(h, BigInt(mtype));

    if (mtype === 0) {
      callCount++;
      const rpcvers = r.u32();
      if (rpcvers !== 2) return REJECTED;
      const prog = r.u32();
      const vers = r.u32();
      const proc = r.u32();
      h = mix(h, BigInt(rpcvers));
      h = mix(h, BigInt(prog));
      h = mix(h, BigInt(vers));
      h = mix(h, BigInt(proc));

      const credFlavor = r.u32();
      const credBody = r.varOpaque(400);
      h = mix(h, BigInt(credFlavor));
      if (credFlavor === 1) {
        const ar = new XdrOracleReader(credBody);
        h = mix(h, BigInt(ar.u32())); // stamp
        h = foldLenBytes(h, ar.strBytes(255)); // machinename
        h = mix(h, BigInt(ar.u32())); // uid
        h = mix(h, BigInt(ar.u32())); // gid
        const gcnt = ar.u32();
        if (gcnt > 16) return REJECTED;
        h = mix(h, BigInt(gcnt));
        for (let i = 0; i < gcnt; i++) {
          h = mix(h, BigInt(ar.u32()));
        }
        if (ar.remaining() !== 0) return REJECTED;
      } else {
        h = foldLenBytes(h, credBody);
      }

      const verfFlavor = r.u32();
      const verfBody = r.varOpaque(400);
      h = mix(h, BigInt(verfFlavor));
      h = foldLenBytes(h, verfBody);

      if (proc === 3) {
        h = foldLenBytes(h, r.varOpaque(64));
        h = foldLenBytes(h, r.strBytes(255));
        h = foldLenBytes(h, r.fixedOpaque(8));
        h = mix(h, r.u64());
        h = mix(h, r.u64()); // IEEE 754 f64 bits BE
        h = mix(h, r.bool() ? 1n : 0n);
      } else if (proc === 2) {
        h = foldLenBytes(h, r.varOpaque(64));
        h = foldSattr3(h, r);
        h = mix(h, BigInt(r.u32())); // IEEE 754 f32 bits BE
        const tcnt = r.u32();
        if (tcnt > 16) return REJECTED;
        h = mix(h, BigInt(tcnt));
        for (let i = 0; i < tcnt; i++) {
          h = foldLenBytes(h, r.strBytes(64));
        }
      } else {
        return REJECTED;
      }
      if (r.remaining() !== 0) return REJECTED;
    } else if (mtype === 1) {
      replyCount++;
      const rstat = r.u32();
      h = mix(h, BigInt(rstat));
      if (rstat === 0) {
        const verfFlavor = r.u32();
        const verfBody = r.varOpaque(400);
        h = mix(h, BigInt(verfFlavor));
        h = foldLenBytes(h, verfBody);
        const astat = r.u32();
        h = mix(h, BigInt(astat));
        if (astat === 0) {
          const kind = r.u32();
          h = mix(h, BigInt(kind));
          if (kind === 0) {
            h = foldPostOpAttr(h, r);
            h = foldLenBytes(h, r.fixedOpaque(8));
            const ecnt = r.u32();
            if (ecnt > 16) return REJECTED;
            h = mix(h, BigInt(ecnt));
            for (let i = 0; i < ecnt; i++) {
              h = mix(h, r.u64());
              h = foldLenBytes(h, r.strBytes(255));
              h = mix(h, r.u64());
              h = foldPostOpAttr(h, r);
            }
            h = mix(h, r.bool() ? 1n : 0n);
          } else if (kind === 1) {
            const rcnt = r.u32();
            if (rcnt > 16) return REJECTED;
            h = mix(h, BigInt(rcnt));
            for (let i = 0; i < rcnt; i++) {
              h = mix(h, BigInt(r.u32()));
              h = mix(h, BigInt(r.u32()));
              h = foldLenBytes(h, r.strBytes(64));
              h = foldLenBytes(h, r.strBytes(128));
              h = foldLenBytes(h, r.strBytes(64));
            }
            h = mix(h, r.u64()); // IEEE 754 f64 bits BE
          } else {
            return REJECTED;
          }
          if (r.remaining() !== 0) return REJECTED;
        } else if (astat === 2) {
          h = mix(h, BigInt(r.u32()));
          h = mix(h, BigInt(r.u32()));
          if (r.remaining() !== 0) return REJECTED;
        } else if (astat <= 5) {
          if (r.remaining() !== 0) return REJECTED;
        } else {
          return REJECTED;
        }
      } else if (rstat === 1) {
        const jstat = r.u32();
        h = mix(h, BigInt(jstat));
        if (jstat === 0) {
          h = mix(h, BigInt(r.u32()));
          h = mix(h, BigInt(r.u32()));
        } else if (jstat === 1) {
          const ast = r.u32();
          if (ast > 14) return REJECTED;
          h = mix(h, BigInt(ast));
        } else {
          return REJECTED;
        }
        if (r.remaining() !== 0) return REJECTED;
      } else {
        return REJECTED;
      }
    } else {
      return REJECTED;
    }

    msgCount++;
  }

  if (msgCount === 0n) return REJECTED;
  h = mix(h, msgCount);
  h = mix(h, callCount);
  h = mix(h, replyCount);
  return h === REJECTED ? (h ^ 1n) : h;
}

fs.writeFileSync(OUT_PATH, fixture);
const sha256 = crypto.createHash("sha256").update(fixture).digest("hex");
const checksum = oracleOneCall(fixture);

console.log(`fixture: ${OUT_PATH}`);
console.log(`bytes:   ${fixture.length} (${(fixture.length / 1024).toFixed(2)} KiB)`);
console.log(`sha256:  ${sha256}`);
console.log(`msgs:    ${messages.length} (multi-frag records: ${multiFragRecords}, total frags: ${totalFragments}, max rec: ${maxRecordLen} B)`);
console.log(`fnv1a64: 0x${checksum.toString(16).padStart(16, "0")} (${checksum.toString(10)})`);

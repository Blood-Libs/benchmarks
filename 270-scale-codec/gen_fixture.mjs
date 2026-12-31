#!/usr/bin/env node
// Deterministic Polkadot / Substrate SCALE v3 benchmark fixture generator
// Generates `_bench/270-scale-codec/fixture.bin` (800 SignedExtrinsicBatch records,
// ~245 KiB) and computes the independent FNV-1a 64-bit wire oracle checksum.

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_PATH = path.join(__dirname, "fixture.bin");

const MASK64 = 0xffff_ffff_ffff_ffffn;
const MASK128 = (1n << 128n) - 1n;
const FNV_PRIME = 0x0100_0000_01b3n;
const FNV_OFFSET = 0xcbf2_9ce4_8422_2325n;
const REJECTED = 0xdead_beef_dead_beefn;

// Deterministic SplitMix64 PRNG (zero Math.random, zero Date/time)
let rngState = 0x5ca1_e300_2700_2026n;
function nextU64() {
  rngState = (rngState + 0x9e37_79b9_7f4a_7c15n) & MASK64;
  let z = rngState;
  z = ((z ^ (z >> 30n)) * 0xbf58_476d_1ce4_e5b9n) & MASK64;
  z = ((z ^ (z >> 27n)) * 0x94d0_49bb_1331_11ebn) & MASK64;
  return (z ^ (z >> 31n)) & MASK64;
}

function nextU32() {
  return Number(nextU64() & 0xffff_ffffn);
}

function nextRange(max) {
  return Number(nextU64() % BigInt(max));
}

// ---------------------------------------------------------------------------
// Canonical SCALE v3 Encoder (JS reference)
// ---------------------------------------------------------------------------

class ScaleBuf {
  constructor() {
    this.chunks = [];
  }

  pushU8(v) {
    this.chunks.push(v & 0xff);
  }

  pushBool(b) {
    this.pushU8(b ? 1 : 0);
  }

  pushOptionBool(v) {
    // 0 = None, 1 = Some(true), 2 = Some(false)
    if (v === null) this.pushU8(0);
    else if (v === true) this.pushU8(1);
    else this.pushU8(2);
  }

  pushU16Le(v) {
    this.pushU8(v & 0xff);
    this.pushU8((v >>> 8) & 0xff);
  }

  pushU32Le(v) {
    this.pushU8(v & 0xff);
    this.pushU8((v >>> 8) & 0xff);
    this.pushU8((v >>> 16) & 0xff);
    this.pushU8((v >>> 24) & 0xff);
  }

  pushU64Le(v) {
    let x = BigInt(v) & MASK64;
    for (let i = 0; i < 8; i++) {
      this.pushU8(Number(x & 0xffn));
      x >>= 8n;
    }
  }

  pushCompactBigInt(v) {
    const x = BigInt(v);
    if (x < 0n || x > MASK128) throw new Error(`compact out of range: ${x}`);
    if (x <= 63n) {
      this.pushU8(Number(x << 2n));
    } else if (x <= 16383n) {
      this.pushU16Le(Number((x << 2n) | 1n));
    } else if (x <= 1073741823n) {
      this.pushU32Le(Number((x << 2n) | 2n));
    } else {
      let bytes = [];
      let rem = x;
      while (rem > 0n) {
        bytes.push(Number(rem & 0xffn));
        rem >>= 8n;
      }
      if (bytes.length < 4) {
        while (bytes.length < 4) bytes.push(0);
      }
      const prefix = ((bytes.length - 4) << 2) | 3;
      this.pushU8(prefix);
      for (const b of bytes) this.pushU8(b);
    }
  }

  pushFixedBytes(arr) {
    for (let i = 0; i < arr.length; i++) this.pushU8(arr[i]);
  }

  pushBytes(arr) {
    this.pushCompactBigInt(arr.length);
    this.pushFixedBytes(arr);
  }

  pushStr(s) {
    const utf8 = Buffer.from(s, "utf8");
    this.pushBytes(utf8);
  }

  toUint8Array() {
    return Uint8Array.from(this.chunks);
  }
}

// ---------------------------------------------------------------------------
// Realistic Substrate / Polkadot Data Pools
// ---------------------------------------------------------------------------

const RUNTIME_SPECS = [
  "polkadot-1003000",
  "kusama-1003001",
  "asset-hub-polkadot-1002007",
  "bridge-hub-polkadot-1002004",
  "collectives-polkadot-1002006",
  "acala-2270",
  "moonbeam-3301",
  "astar-129",
  "hydradx-284",
  "bifrost-998",
  "interlay-1025000",
  "phala-1270",
];

const REMARK_POOL = [
  "Treasury proposal #1142 milestone settlement",
  "OpenGov Referendum #892 — aprovado ✓",
  "Validator era #1648 payout €412.75 → pool",
  "XCM v4 teleport Polkadot ↔ AssetHub 日本語",
  "Parachain coretime renewal cycle #48",
  "Staking nomination pool #17 compound",
  "Runtime upgrade v1.3.0 — zero-downtime",
  "Cross-chain bridge checkpoint #90412 ✓",
  "Governance fellowship rank-3 attestation",
  "Hydration omnipoool DCA order #7712",
];

// Carefully exercises all 4 SCALE Compact modes and all big-int byte widths (4..16 bytes)
function pickCompactU32(idx) {
  switch (idx % 10) {
    case 0: return idx % 64; // 1B
    case 1: return 63; // 1B max
    case 2: return 64 + (nextU32() % 16320); // 2B
    case 3: return 16383; // 2B max
    case 4: return 16384 + (nextU32() % 50000000); // 4B
    case 5: return 1073741823; // 4B max
    case 6: return 1073741824 + (nextU32() % 500000000); // 5B big-int
    case 7: return 0xffff_ffff; // u32::MAX (5B)
    default: return 22_000_000 + idx * 17; // realistic Polkadot block height (4B)
  }
}

function pickCompactU64(idx) {
  switch (idx % 12) {
    case 0: return BigInt(idx % 64); // 1B
    case 1: return 64n + BigInt(nextRange(16320)); // 2B
    case 2: return 16384n + BigInt(nextRange(1000000)); // 4B
    case 3: return 1073741824n + BigInt(nextRange(1000000)); // 5B (4B payload)
    case 4: return (1n << 32n) + BigInt(nextU32()); // 6B (5B payload)
    case 5: return 1_735_650_000_000n + BigInt(idx * 6000); // 7B (6B ms timestamp)
    case 6: return (1n << 48n) + (nextU64() & 0xffff_ffff_ffffn); // 8B (7B payload)
    case 7: return (1n << 56n) + (nextU64() & 0x00ff_ffff_ffff_ffffn); // 9B (8B payload)
    case 8: return MASK64; // u64::MAX (9B)
    default: return 1_735_680_000_000n + BigInt(idx * 6000) + BigInt(nextRange(999)); // 7B ms
  }
}

function pickCompactU128(idx) {
  switch (idx % 16) {
    case 0: return 0n; // 1B
    case 1: return 63n; // 1B
    case 2: return 64n + BigInt(nextRange(16000)); // 2B
    case 3: return 16384n + BigInt(nextRange(10000000)); // 4B
    case 4: return 1_073_741_824n + BigInt(nextRange(1000000)); // 5B
    case 5: return 10_000_000_000n * BigInt(1 + nextRange(500)); // 6B (DOT Planck)
    case 6: return (1n << 40n) + (nextU64() & 0xff_ffff_ffffn); // 7B
    case 7: return (1n << 48n) + (nextU64() & 0xffff_ffff_ffffn); // 8B
    case 8: return (1n << 56n) + (nextU64() & 0x00ff_ffff_ffff_ffffn); // 9B
    case 9: return (1n << 64n) | nextU64(); // 10B (9B payload)
    case 10: return ((1n << 72n) | ((nextU64() & 0xffn) << 64n) | nextU64()) & MASK128; // 11B
    case 11: return ((1n << 80n) | ((nextU64() & 0xffffn) << 64n) | nextU64()) & MASK128; // 12B
    case 12: return ((1n << 96n) | ((nextU64() & 0xffff_ffffn) << 64n) | nextU64()) & MASK128; // 14B
    case 13: return ((1n << 112n) | ((nextU64() & 0xffff_ffff_ffffn) << 64n) | nextU64()) & MASK128; // 16B
    case 14: return ((1n << 120n) | ((nextU64() & 0x7fff_ffff_ffff_ffffn) << 64n) | nextU64()) & MASK128; // 17B
    case 15: return MASK128; // u128::MAX (17B)
    default: return 1_450_000_000_000_000_000n;
  }
}

function makeHash32() {
  const out = new Uint8Array(32);
  for (let i = 0; i < 4; i++) {
    let w = nextU64();
    for (let b = 0; b < 8; b++) {
      out[i * 8 + b] = Number(w & 0xffn);
      w >>= 8n;
    }
  }
  return out;
}

function pickOptionBool(k) {
  const m = k % 3;
  if (m === 0) return null;
  if (m === 1) return true;
  return false;
}

function generateRecord(recIdx) {
  const block_number = pickCompactU32(recIdx);
  const parent_hash = makeHash32();
  const timestamp = pickCompactU64(recIdx);
  const total_issuance = pickCompactU128(recIdx + 3);
  const is_finalized = pickOptionBool(recIdx);
  const dispatch_outcome =
    recIdx % 5 === 0
      ? { ok: false, err: 100 + (nextU32() % 4000) }
      : { ok: true, val: (nextU64() & 0x00ff_ffff_ffff_ffffn) + 10_000n };
  const runtime_spec = RUNTIME_SPECS[recIdx % RUNTIME_SPECS.length];

  const numCalls = 5 + (recIdx % 2); // 5 or 6 calls per record (avg 5.5)
  const calls = [];
  for (let c = 0; c < numCalls; c++) {
    const variant = (recIdx + c) % 5;
    if (variant === 0) {
      calls.push({
        kind: 0, // BalancesTransfer
        dest: makeHash32(),
        value: pickCompactU128(recIdx * 7 + c),
        keep_alive: ((recIdx + c) & 1) === 0,
      });
    } else if (variant === 1) {
      calls.push({
        kind: 1, // StakingBond
        controller: makeHash32(),
        amount: pickCompactU128(recIdx * 11 + c + 5),
        payee_tag: (recIdx + c) % 5,
      });
    } else if (variant === 2) {
      const nTags = 3 + (nextRange(5)); // 3..7 u32 tags
      const tags = [];
      for (let t = 0; t < nTags; t++) tags.push(nextU32());
      const pLen = 12 + nextRange(25); // 12..36 bytes
      const payload = new Uint8Array(pLen);
      for (let p = 0; p < pLen; p++) payload[p] = nextRange(256);
      calls.push({
        kind: 2, // UtilityBatch
        tags,
        payload,
      });
    } else if (variant === 3) {
      const baseNote = REMARK_POOL[(recIdx + c) % REMARK_POOL.length];
      calls.push({
        kind: 3, // SystemRemark
        note: `${baseNote} [${recIdx}:${c}]`,
        flags: pickOptionBool(recIdx + c + 1),
      });
    } else {
      calls.push({
        kind: 4, // GovernanceVote
        poll_index: pickCompactU32(recIdx * 3 + c + 2),
        aye: ((recIdx + c) % 3) !== 0,
        conviction: (recIdx + c) % 7,
        balance: pickCompactU128(recIdx * 5 + c + 9),
      });
    }
  }

  return {
    block_number,
    parent_hash,
    timestamp,
    total_issuance,
    is_finalized,
    dispatch_outcome,
    runtime_spec,
    calls,
  };
}

function encodeRecord(rec) {
  const b = new ScaleBuf();
  b.pushCompactBigInt(rec.block_number);
  b.pushFixedBytes(rec.parent_hash);
  b.pushCompactBigInt(rec.timestamp);
  b.pushCompactBigInt(rec.total_issuance);
  b.pushOptionBool(rec.is_finalized);
  if (rec.dispatch_outcome.ok) {
    b.pushU8(0);
    b.pushU64Le(rec.dispatch_outcome.val);
  } else {
    b.pushU8(1);
    b.pushU16Le(rec.dispatch_outcome.err);
  }
  b.pushStr(rec.runtime_spec);
  b.pushCompactBigInt(rec.calls.length);
  for (const call of rec.calls) {
    b.pushU8(call.kind);
    if (call.kind === 0) {
      b.pushFixedBytes(call.dest);
      b.pushCompactBigInt(call.value);
      b.pushBool(call.keep_alive);
    } else if (call.kind === 1) {
      b.pushFixedBytes(call.controller);
      b.pushCompactBigInt(call.amount);
      b.pushU8(call.payee_tag);
    } else if (call.kind === 2) {
      b.pushCompactBigInt(call.tags.length);
      for (const tg of call.tags) b.pushU32Le(tg);
      b.pushBytes(call.payload);
    } else if (call.kind === 3) {
      b.pushStr(call.note);
      b.pushOptionBool(call.flags);
    } else if (call.kind === 4) {
      b.pushCompactBigInt(call.poll_index);
      b.pushBool(call.aye);
      b.pushU8(call.conviction);
      b.pushCompactBigInt(call.balance);
    }
  }
  return b.toUint8Array();
}

// ---------------------------------------------------------------------------
// Independent FNV-1a 64-bit Wire Oracle (mirrors Blood & Rust `one_call`)
// ---------------------------------------------------------------------------

function mix(h, v) {
  return ((h ^ (BigInt(v) & MASK64)) * FNV_PRIME) & MASK64;
}

function foldBytes(h, bytes) {
  for (let i = 0; i < bytes.length; i++) {
    h = ((h ^ BigInt(bytes[i])) * FNV_PRIME) & MASK64;
  }
  return h;
}

function optionBoolCode(v) {
  if (v === null) return 0n;
  return v ? 1n : 2n;
}

function decodeCompactAt(buf, pos) {
  const b0 = buf[pos];
  const mode = b0 & 3;
  if (mode === 0) {
    return { val: BigInt(b0 >>> 2), next: pos + 1 };
  } else if (mode === 1) {
    const raw = buf[pos] | (buf[pos + 1] << 8);
    const val = BigInt(raw >>> 2);
    if (val <= 63n) throw new Error("non-canonical 2B");
    return { val, next: pos + 2 };
  } else if (mode === 2) {
    const raw =
      (buf[pos] | (buf[pos + 1] << 8) | (buf[pos + 2] << 16) | (buf[pos + 3] << 24)) >>> 0;
    const val = BigInt(raw >>> 2);
    if (val <= 16383n) throw new Error("non-canonical 4B");
    return { val, next: pos + 4 };
  } else {
    const n = (b0 >>> 2) + 4;
    let val = 0n;
    for (let i = 0; i < n; i++) {
      val |= BigInt(buf[pos + 1 + i]) << BigInt(i * 8);
    }
    if (n === 4 && val <= 1073741823n) throw new Error("non-canonical big 4B");
    if (n > 4 && buf[pos + n] === 0) throw new Error("non-canonical big MSB 0");
    return { val, next: pos + 1 + n };
  }
}

function oracleOneCall(data) {
  if (data.length === 0) return REJECTED;
  let pos = 0;
  const cntDec = decodeCompactAt(data, pos);
  pos = cntDec.next;
  const recordCount = Number(cntDec.val);
  if (recordCount === 0) return REJECTED;

  let h = FNV_OFFSET;
  h = mix(h, BigInt(recordCount));
  let totalCalls = 0n;
  let totalEncodedBytes = 0n;

  for (let r = 0; r < recordCount; r++) {
    const lenDec = decodeCompactAt(data, pos);
    pos = lenDec.next;
    const recLen = Number(lenDec.val);
    const recBytes = data.subarray(pos, pos + recLen);
    pos += recLen;

    // Parse record independently
    let p = 0;
    const bn = decodeCompactAt(recBytes, p); p = bn.next;
    const parentHash = recBytes.subarray(p, p + 32); p += 32;
    const ts = decodeCompactAt(recBytes, p); p = ts.next;
    const iss = decodeCompactAt(recBytes, p); p = iss.next;
    const finByte = recBytes[p++];
    if (finByte > 2) throw new Error("bad OptionBool");
    const finVal = finByte === 0 ? null : finByte === 1;
    const resTag = recBytes[p++];
    let resVal = 0n;
    if (resTag === 0) {
      for (let i = 0; i < 8; i++) resVal |= BigInt(recBytes[p++]) << BigInt(i * 8);
    } else if (resTag === 1) {
      resVal = BigInt(recBytes[p] | (recBytes[p + 1] << 8));
      p += 2;
    } else {
      throw new Error("bad Result tag");
    }
    const specLenDec = decodeCompactAt(recBytes, p); p = specLenDec.next;
    const specLen = Number(specLenDec.val);
    const specBytes = recBytes.subarray(p, p + specLen); p += specLen;

    const callsLenDec = decodeCompactAt(recBytes, p); p = callsLenDec.next;
    const nCalls = Number(callsLenDec.val);

    h = mix(h, bn.val);
    h = foldBytes(h, parentHash);
    h = mix(h, ts.val);
    h = mix(h, iss.val & MASK64);
    h = mix(h, (iss.val >> 64n) & MASK64);
    h = mix(h, optionBoolCode(finVal));
    if (resTag === 0) {
      h = mix(h, 0n);
      h = mix(h, resVal);
    } else {
      h = mix(h, 1n);
      h = mix(h, resVal);
    }
    h = mix(h, BigInt(specBytes.length));
    h = foldBytes(h, specBytes);
    h = mix(h, BigInt(nCalls));
    totalCalls += BigInt(nCalls);

    const calls = [];
    for (let c = 0; c < nCalls; c++) {
      const tag = recBytes[p++];
      if (tag === 0) {
        const dest = recBytes.subarray(p, p + 32); p += 32;
        const val = decodeCompactAt(recBytes, p); p = val.next;
        const ka = recBytes[p++];
        if (ka > 1) throw new Error("bad bool");
        h = mix(h, 0n);
        h = foldBytes(h, dest);
        h = mix(h, val.val & MASK64);
        h = mix(h, (val.val >> 64n) & MASK64);
        h = mix(h, BigInt(ka));
        calls.push({ kind: 0, dest, value: val.val, keep_alive: ka === 1 });
      } else if (tag === 1) {
        const ctrl = recBytes.subarray(p, p + 32); p += 32;
        const amt = decodeCompactAt(recBytes, p); p = amt.next;
        const payee = recBytes[p++];
        h = mix(h, 1n);
        h = foldBytes(h, ctrl);
        h = mix(h, amt.val & MASK64);
        h = mix(h, (amt.val >> 64n) & MASK64);
        h = mix(h, BigInt(payee));
        calls.push({ kind: 1, controller: ctrl, amount: amt.val, payee_tag: payee });
      } else if (tag === 2) {
        const ntDec = decodeCompactAt(recBytes, p); p = ntDec.next;
        const nt = Number(ntDec.val);
        const tags = [];
        h = mix(h, 2n);
        h = mix(h, BigInt(nt));
        for (let t = 0; t < nt; t++) {
          const tv =
            (recBytes[p] | (recBytes[p + 1] << 8) | (recBytes[p + 2] << 16) | (recBytes[p + 3] << 24)) >>> 0;
          p += 4;
          tags.push(tv);
          h = mix(h, BigInt(tv));
        }
        const plDec = decodeCompactAt(recBytes, p); p = plDec.next;
        const pl = Number(plDec.val);
        const payload = recBytes.subarray(p, p + pl); p += pl;
        h = mix(h, BigInt(pl));
        h = foldBytes(h, payload);
        calls.push({ kind: 2, tags, payload });
      } else if (tag === 3) {
        const nlDec = decodeCompactAt(recBytes, p); p = nlDec.next;
        const nl = Number(nlDec.val);
        const noteBytes = recBytes.subarray(p, p + nl); p += nl;
        const flByte = recBytes[p++];
        if (flByte > 2) throw new Error("bad flags OptionBool");
        const flVal = flByte === 0 ? null : flByte === 1;
        h = mix(h, 3n);
        h = mix(h, BigInt(nl));
        h = foldBytes(h, noteBytes);
        h = mix(h, optionBoolCode(flVal));
        calls.push({ kind: 3, note: Buffer.from(noteBytes).toString("utf8"), flags: flVal });
      } else if (tag === 4) {
        const pi = decodeCompactAt(recBytes, p); p = pi.next;
        const aye = recBytes[p++];
        if (aye > 1) throw new Error("bad aye bool");
        const conv = recBytes[p++];
        const bal = decodeCompactAt(recBytes, p); p = bal.next;
        h = mix(h, 4n);
        h = mix(h, pi.val);
        h = mix(h, BigInt(aye));
        h = mix(h, BigInt(conv));
        h = mix(h, bal.val & MASK64);
        h = mix(h, (bal.val >> 64n) & MASK64);
        calls.push({ kind: 4, poll_index: Number(pi.val), aye: aye === 1, conviction: conv, balance: bal.val });
      } else {
        throw new Error(`unknown tag ${tag}`);
      }
    }
    if (p !== recBytes.length) throw new Error(`trailing bytes in record ${r}`);

    // Re-encode and verify byte-for-byte identity
    const reencoded = encodeRecord({
      block_number: Number(bn.val),
      parent_hash: parentHash,
      timestamp: ts.val,
      total_issuance: iss.val,
      is_finalized: finVal,
      dispatch_outcome: resTag === 0 ? { ok: true, val: resVal } : { ok: false, err: Number(resVal) },
      runtime_spec: Buffer.from(specBytes).toString("utf8"),
      calls,
    });
    if (reencoded.length !== recBytes.length) throw new Error("reencode length mismatch");
    for (let i = 0; i < reencoded.length; i++) {
      if (reencoded[i] !== recBytes[i]) throw new Error("reencode byte mismatch");
    }
    totalEncodedBytes += BigInt(reencoded.length);
    h = mix(h, BigInt(reencoded.length));
    h = foldBytes(h, reencoded);
  }

  if (pos !== data.length) throw new Error("trailing bytes in outer stream");
  h = mix(h, totalCalls);
  h = mix(h, totalEncodedBytes);
  return h === REJECTED ? (h ^ 1n) : h;
}

// ---------------------------------------------------------------------------
// Generate 800-record Fixture & Print Summary
// ---------------------------------------------------------------------------

const RECORD_COUNT = 800;
const outer = new ScaleBuf();
outer.pushCompactBigInt(RECORD_COUNT);

let maxRecLen = 0;
let minRecLen = Infinity;
let totalCalls = 0;
for (let i = 0; i < RECORD_COUNT; i++) {
  const rec = generateRecord(i);
  totalCalls += rec.calls.length;
  const enc = encodeRecord(rec);
  if (enc.length > maxRecLen) maxRecLen = enc.length;
  if (enc.length < minRecLen) minRecLen = enc.length;
  outer.pushBytes(enc);
}

const fixture = outer.toUint8Array();
if (maxRecLen > 1024) {
  throw new Error(`record exceeded 1024B stack budget: ${maxRecLen}`);
}

fs.writeFileSync(OUT_PATH, fixture);
const sha256 = crypto.createHash("sha256").update(fixture).digest("hex");
const checksum = oracleOneCall(fixture);

console.log(`Generated ${OUT_PATH}`);
console.log(`  records:     ${RECORD_COUNT}`);
console.log(`  total_calls: ${totalCalls}`);
console.log(`  rec_len:     min=${minRecLen} B, max=${maxRecLen} B`);
console.log(`  size:        ${fixture.length} bytes (${(fixture.length / 1024).toFixed(2)} KiB)`);
console.log(`  sha256:      ${sha256}`);
console.log(`  oracle_hex:  0x${checksum.toString(16).padStart(16, "0")}`);
console.log(`  oracle_dec:  ${checksum.toString(10)}`);

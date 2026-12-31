#!/usr/bin/env node
// Deterministic Borsh 1.0 benchmark fixture generator & independent FNV-1a oracle
// Generates 800 composite SignedBlockChunk records (~250 KiB) in Borsh 1.0 wire format.
// Zero Math.random(), zero wall-clock timestamps -> 100% bit-identical across runs.

import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(__dirname, 'fixture.bin');

const RECORD_COUNT = 800;
const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const MASK64 = 0xffffffffffffffffn;
const REJECTED = 0xdeadbeefdeadbeefn;

// Deterministic SplitMix64 PRNG (fixed seed)
let rngState = 0x2670_b045_4c0d_ec01n;
function nextU64() {
  rngState = (rngState + 0x9e3779b97f4a7c15n) & MASK64;
  let z = rngState;
  z = ((z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n) & MASK64;
  z = ((z ^ (z >> 27n)) * 0x94d049bb133111ebn) & MASK64;
  return (z ^ (z >> 31n)) & MASK64;
}
function nextU32() {
  return Number(nextU64() & 0xffffffffn);
}
function pick(arr) {
  return arr[nextU32() % arr.length];
}

const PRODUCERS = [
  'validator-01.mainnet.near',
  'aurora-sequencer.poolv1.near',
  'pagoda-archive-eu-west.near',
  'figment-staking-core.near',
  'staked-us-east-04.near',
  'chorus-one-são-paulo.near',
  'kiln-tokyo-日本-07.near',
  'everstake-alpha-node.near',
];

const ACCOUNTS = [
  'alice.near',
  'bob.near',
  'treasury.dao.near',
  'ref-finance-v2.near',
  'burrow-main.near',
  'meta-pool-liquid.near',
  'wrap.near',
  'sweat-economy-vault.near',
  'usuário-brasil.near',
  'relayer-東京.near',
];

const METHODS = [
  'ft_transfer_call',
  'swap_exact_input',
  'storage_deposit',
  'deposit_and_stake',
  'nft_mint_batch',
  'oracle_report_prices',
  'submit_light_client_proof',
  'claim_staking_rewards',
];

const MEMOS = [
  'epoch-reward-settlement',
  'liquidity-rebalance-pool-42',
  'cross-shard-receipt-São-Paulo',
  'bridge-fee-refund-🚀',
  'validator-commission-payout',
];

const METRIC_KEYS = [
  'exec_us',
  'gas_burnt_tgas',
  'receipt_count',
  'state_delta_bytes',
  'proof_verify_us',
  'mempool_skew_ms',
];

// Clean exact finite f64 values (no NaN, includes negative, -0.0, +0.0, fractions)
const FEE_RATIOS = [
  0.000125,
  0.0025,
  0.015625,
  0.0,
  -0.0,
  -0.0625,
  0.125,
  0.3333333333333333,
  1.5,
  -12.75,
  0.0000152587890625,
  42.0625,
];

class BorshBuf {
  constructor() {
    this.chunks = [];
    this.len = 0;
  }
  pushBytes(u8) {
    this.chunks.push(u8);
    this.len += u8.length;
  }
  writeU8(v) {
    this.pushBytes(Uint8Array.of(v & 0xff));
  }
  writeU32(v) {
    const b = new Uint8Array(4);
    new DataView(b.buffer).setUint32(0, v >>> 0, true);
    this.pushBytes(b);
  }
  writeU64(v) {
    const b = new Uint8Array(8);
    new DataView(b.buffer).setBigUint64(0, BigInt.asUintN(64, v), true);
    this.pushBytes(b);
  }
  writeI64(v) {
    const b = new Uint8Array(8);
    new DataView(b.buffer).setBigInt64(0, BigInt.asIntN(64, v), true);
    this.pushBytes(b);
  }
  writeU128(lo, hi) {
    const b = new Uint8Array(16);
    const dv = new DataView(b.buffer);
    dv.setBigUint64(0, BigInt.asUintN(64, lo), true);
    dv.setBigUint64(8, BigInt.asUintN(64, hi), true);
    this.pushBytes(b);
  }
  writeF64(v) {
    const b = new Uint8Array(8);
    new DataView(b.buffer).setFloat64(0, v, true);
    this.pushBytes(b);
  }
  writeFixed(u8) {
    this.pushBytes(u8);
  }
  writeVecBytes(u8) {
    this.writeU32(u8.length);
    this.pushBytes(u8);
  }
  writeStr(s) {
    const utf8 = Buffer.from(s, 'utf8');
    this.writeVecBytes(utf8);
  }
  toUint8Array() {
    const out = new Uint8Array(this.len);
    let off = 0;
    for (const c of this.chunks) {
      out.set(c, off);
      off += c.length;
    }
    return out;
  }
}

function makeFixed32() {
  const b = new Uint8Array(32);
  const dv = new DataView(b.buffer);
  for (let i = 0; i < 4; i++) {
    dv.setBigUint64(i * 8, nextU64(), true);
  }
  return b;
}

function makeBytes(len) {
  const b = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    b[i] = nextU32() & 0xff;
  }
  return b;
}

function encodeRecord(rec) {
  const w = new BorshBuf();
  w.writeU64(rec.height);
  w.writeFixed(rec.blockHash);
  w.writeI64(rec.timestamp);
  w.writeStr(rec.producerId);
  if (rec.gasPrice === null) {
    w.writeU8(0);
  } else {
    w.writeU8(1);
    w.writeU128(rec.gasPrice.lo, rec.gasPrice.hi);
  }
  w.writeF64(rec.feeRatio);
  w.writeU32(rec.actions.length);
  for (const act of rec.actions) {
    w.writeU8(act.tag);
    if (act.tag === 0) {
      w.writeStr(act.to);
      w.writeU128(act.amount.lo, act.amount.hi);
      if (act.memo === null) {
        w.writeU8(0);
      } else {
        w.writeU8(1);
        w.writeStr(act.memo);
      }
    } else if (act.tag === 1) {
      w.writeStr(act.method);
      w.writeVecBytes(act.args);
      w.writeU64(act.gas);
      w.writeU128(act.deposit.lo, act.deposit.hi);
    } else if (act.tag === 2) {
      w.writeU128(act.amount.lo, act.amount.hi);
      w.writeFixed(act.pubkey);
    } else if (act.tag === 3) {
      w.writeStr(act.name);
      w.writeU64(act.initBalance);
    } else if (act.tag === 4) {
      w.writeStr(act.beneficiary);
    } else {
      throw new Error(`unexpected tag ${act.tag}`);
    }
  }
  w.writeU32(rec.metrics.length);
  for (const [k, v] of rec.metrics) {
    w.writeStr(k);
    w.writeI64(v);
  }
  return w.toUint8Array();
}

function generateRecords() {
  const records = [];
  for (let i = 0; i < RECORD_COUNT; i++) {
    const height = 130_000_000n + BigInt(i) * 3n + (nextU64() & 7n);
    const blockHash = makeFixed32();
    const rawTs = 1_735_689_600_000n + BigInt(i) * 1_150n - BigInt(nextU32() % 400);
    const timestamp = (i % 19 === 0) ? -rawTs : rawTs;
    const producerId = `${pick(PRODUCERS)}#${i % 16}`;
    const gasPrice = (i % 4 === 0)
      ? null
      : { lo: nextU64(), hi: (nextU64() & 0xffffn) + 1n };
    const feeRatio = FEE_RATIOS[(i + nextU32()) % FEE_RATIOS.length];

    const actionCount = 2 + (i % 3); // 2, 3, or 4 actions
    const actions = [];
    for (let a = 0; a < actionCount; a++) {
      const tag = (i * 3 + a) % 5;
      if (tag === 0) {
        const memo = (nextU32() % 3 === 0) ? null : `${pick(MEMOS)}:${i}-${a}`;
        actions.push({
          tag: 0,
          to: pick(ACCOUNTS),
          amount: { lo: nextU64(), hi: nextU64() & 0xffn },
          memo,
        });
      } else if (tag === 1) {
        const argsLen = 8 + (nextU32() % 33); // 8..40 bytes
        actions.push({
          tag: 1,
          method: pick(METHODS),
          args: makeBytes(argsLen),
          gas: 5_000_000_000_000n + (nextU64() % 295_000_000_000_000n),
          deposit: { lo: nextU64() & 0xffffffffffffn, hi: (a % 2 === 0) ? 0n : 7n },
        });
      } else if (tag === 2) {
        actions.push({
          tag: 2,
          amount: { lo: nextU64(), hi: (nextU64() & 0xfffn) + 1n },
          pubkey: makeFixed32(),
        });
      } else if (tag === 3) {
        actions.push({
          tag: 3,
          name: `sub-${i}-${a}.${pick(ACCOUNTS)}`,
          initBalance: 1_000_000n + (nextU64() % 900_000_000n),
        });
      } else {
        actions.push({
          tag: 4,
          beneficiary: pick(ACCOUNTS),
        });
      }
    }

    const metricCount = 2 + ((i + 1) % 3); // 2, 3, or 4 metrics
    const metrics = [];
    for (let m = 0; m < metricCount; m++) {
      const k = METRIC_KEYS[(i + m) % METRIC_KEYS.length];
      const rawV = BigInt(nextU32() % 100_000) - 25_000n;
      metrics.push([k, rawV]);
    }

    records.push({
      height,
      blockHash,
      timestamp,
      producerId,
      gasPrice,
      feeRatio,
      actions,
      metrics,
    });
  }
  return records;
}

// Independent FNV-1a 64-bit oracle matching Blood & Rust kernels bit-for-bit
function mix(h, v) {
  return ((h ^ BigInt.asUintN(64, v)) * FNV_PRIME) & MASK64;
}
function foldBytes(h, bytes) {
  let acc = h;
  for (let i = 0; i < bytes.length; i++) {
    acc = ((acc ^ BigInt(bytes[i])) * FNV_PRIME) & MASK64;
  }
  return acc;
}

function oracleOneCall(stream) {
  if (stream.length < 4) return REJECTED;
  const dv = new DataView(stream.buffer, stream.byteOffset, stream.byteLength);
  const recCount = dv.getUint32(0, true);
  if (recCount === 0) return REJECTED;
  let pos = 4;
  let h = FNV_OFFSET;
  const td = new TextDecoder('utf-8', { fatal: true });

  for (let r = 0; r < recCount; r++) {
    if (stream.length - pos < 4) return REJECTED;
    const recLen = dv.getUint32(pos, true);
    pos += 4;
    if (recLen === 0 || recLen > stream.length - pos) return REJECTED;
    const recBytes = stream.subarray(pos, pos + recLen);
    pos += recLen;

    // Decode from recBytes
    const rdv = new DataView(recBytes.buffer, recBytes.byteOffset, recBytes.byteLength);
    let p = 0;
    const readU8 = () => { const v = recBytes[p]; p += 1; return v; };
    const readU32 = () => { const v = rdv.getUint32(p, true); p += 4; return v; };
    const readU64 = () => { const v = rdv.getBigUint64(p, true); p += 8; return v; };
    const readI64 = () => { const v = rdv.getBigInt64(p, true); p += 8; return v; };
    const readU128 = () => {
      const lo = rdv.getBigUint64(p, true);
      const hi = rdv.getBigUint64(p + 8, true);
      p += 16;
      return { lo, hi };
    };
    const readF64Bits = () => {
      const bits = rdv.getBigUint64(p, true);
      const f = rdv.getFloat64(p, true);
      p += 8;
      if (Number.isNaN(f)) throw new Error('NaN');
      return { f, bits };
    };
    const readFixed = (n) => { const s = recBytes.subarray(p, p + n); p += n; return s; };
    const readBytes = () => { const n = readU32(); const s = recBytes.subarray(p, p + n); p += n; return s; };
    const readStrBytes = () => { const b = readBytes(); td.decode(b); return b; };

    const height = readU64();
    const blockHash = readFixed(32);
    const timestamp = readI64();
    const producerBytes = readStrBytes();
    const gpTag = readU8();
    const gasPrice = gpTag === 1 ? readU128() : (gpTag === 0 ? null : (() => { throw new Error('bad opt'); })());
    const fee = readF64Bits();

    h = mix(h, height);
    h = foldBytes(h, blockHash);
    h = mix(h, BigInt.asUintN(64, timestamp));
    h = mix(h, BigInt(producerBytes.length));
    h = foldBytes(h, producerBytes);
    if (gasPrice === null) {
      h = mix(h, 0n);
    } else {
      h = mix(h, 1n);
      h = mix(h, gasPrice.lo);
      h = mix(h, gasPrice.hi);
    }
    h = mix(h, fee.bits);

    const nAct = readU32();
    h = mix(h, BigInt(nAct));
    const actions = [];
    for (let ai = 0; ai < nAct; ai++) {
      const tag = readU8();
      h = mix(h, BigInt(tag));
      if (tag === 0) {
        const to = readStrBytes();
        const amount = readU128();
        const mTag = readU8();
        const memo = mTag === 1 ? readStrBytes() : (mTag === 0 ? null : (() => { throw new Error('bad opt'); })());
        h = mix(h, BigInt(to.length));
        h = foldBytes(h, to);
        h = mix(h, amount.lo);
        h = mix(h, amount.hi);
        if (memo === null) {
          h = mix(h, 0n);
        } else {
          h = mix(h, 1n);
          h = mix(h, BigInt(memo.length));
          h = foldBytes(h, memo);
        }
        actions.push({ tag: 0, to: td.decode(to), amount, memo: memo === null ? null : td.decode(memo) });
      } else if (tag === 1) {
        const method = readStrBytes();
        const args = readBytes();
        const gas = readU64();
        const deposit = readU128();
        h = mix(h, BigInt(method.length));
        h = foldBytes(h, method);
        h = mix(h, BigInt(args.length));
        h = foldBytes(h, args);
        h = mix(h, gas);
        h = mix(h, deposit.lo);
        h = mix(h, deposit.hi);
        actions.push({ tag: 1, method: td.decode(method), args, gas, deposit });
      } else if (tag === 2) {
        const amount = readU128();
        const pubkey = readFixed(32);
        h = mix(h, amount.lo);
        h = mix(h, amount.hi);
        h = foldBytes(h, pubkey);
        actions.push({ tag: 2, amount, pubkey });
      } else if (tag === 3) {
        const name = readStrBytes();
        const initBalance = readU64();
        h = mix(h, BigInt(name.length));
        h = foldBytes(h, name);
        h = mix(h, initBalance);
        actions.push({ tag: 3, name: td.decode(name), initBalance });
      } else if (tag === 4) {
        const beneficiary = readStrBytes();
        h = mix(h, BigInt(beneficiary.length));
        h = foldBytes(h, beneficiary);
        actions.push({ tag: 4, beneficiary: td.decode(beneficiary) });
      } else {
        return REJECTED;
      }
    }

    const nMet = readU32();
    h = mix(h, BigInt(nMet));
    const metrics = [];
    for (let mi = 0; mi < nMet; mi++) {
      const k = readStrBytes();
      const v = readI64();
      h = mix(h, BigInt(k.length));
      h = foldBytes(h, k);
      h = mix(h, BigInt.asUintN(64, v));
      metrics.push([td.decode(k), v]);
    }

    if (p !== recBytes.length) return REJECTED;

    // Re-encode and verify byte-for-byte identity
    const reencoded = encodeRecord({
      height,
      blockHash,
      timestamp,
      producerId: td.decode(producerBytes),
      gasPrice,
      feeRatio: fee.f,
      actions,
      metrics,
    });
    if (reencoded.length !== recBytes.length) return REJECTED;
    for (let i = 0; i < reencoded.length; i++) {
      if (reencoded[i] !== recBytes[i]) return REJECTED;
    }
    h = mix(h, BigInt(reencoded.length));
    h = foldBytes(h, reencoded);
  }

  if (pos !== stream.length) return REJECTED;
  h = mix(h, BigInt(recCount));
  return h === REJECTED ? (h ^ 1n) : h;
}

const records = generateRecords();
const streamBuf = new BorshBuf();
streamBuf.writeU32(records.length);
let maxRecLen = 0;
for (const rec of records) {
  const wire = encodeRecord(rec);
  if (wire.length > maxRecLen) maxRecLen = wire.length;
  streamBuf.writeU32(wire.length);
  streamBuf.writeFixed(wire);
}
const fixture = streamBuf.toUint8Array();
writeFileSync(OUT_PATH, fixture);

const sha256 = createHash('sha256').update(fixture).digest('hex');
const checksum = oracleOneCall(fixture);
if (checksum === REJECTED) {
  console.error('Oracle returned REJECTED!');
  process.exit(1);
}
console.log(`fixture.bin written: ${fixture.length} bytes (${(fixture.length / 1024).toFixed(2)} KiB)`);
console.log(`records=${records.length} max_rec_len=${maxRecLen}`);
console.log(`sha256=${sha256}`);
console.log(`oracle_fnv1a_hex=0x${checksum.toString(16).padStart(16, '0')}`);
console.log(`oracle_fnv1a_dec=${checksum.toString(10)}`);

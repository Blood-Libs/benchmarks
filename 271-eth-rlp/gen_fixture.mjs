#!/usr/bin/env node
// Deterministic generator + independent canonical RLP decode/re-encode oracle
// for the 271-eth-rlp benchmark fixture (700 Ethereum BlockHeader + EIP-1559
// Transaction + EIP-2930 AccessList RLP envelopes, ~250 KiB).

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_PATH = path.join(__dirname, "fixture.bin");

// ---------------------------------------------------------------------------
// Deterministic PRNG (SplitMix64 via BigInt — zero Math.random / Date)
// ---------------------------------------------------------------------------
const MASK64 = 0xffffffffffffffffn;
let rngState = 0x271e_7401_9a3c_5b7dn;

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

function nextBytes(len) {
  const out = new Uint8Array(len);
  let i = 0;
  while (i < len) {
    let w = nextU64();
    for (let k = 0; k < 8 && i < len; k++) {
      out[i++] = Number(w & 0xffn);
      w >>= 8n;
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Canonical Ethereum Yellow Paper Appendix B RLP Encoder
// ---------------------------------------------------------------------------
function u64ToMinBeBytes(v) {
  if (v === 0n) return new Uint8Array(0);
  const bytes = [];
  let x = v;
  while (x > 0n) {
    bytes.push(Number(x & 0xffn));
    x >>= 8n;
  }
  bytes.reverse();
  return new Uint8Array(bytes);
}

function concatBytes(parts) {
  let total = 0;
  for (const p of parts) total += p.length;
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

function rlpEncodeHeader(payloadLen, isList) {
  if (payloadLen < 56) {
    return new Uint8Array([(isList ? 0xc0 : 0x80) + payloadLen]);
  }
  const lenBe = u64ToMinBeBytes(BigInt(payloadLen));
  const out = new Uint8Array(1 + lenBe.length);
  out[0] = (isList ? 0xf7 : 0xb7) + lenBe.length;
  out.set(lenBe, 1);
  return out;
}

function rlpEncodeBytes(bytes) {
  if (bytes.length === 1 && bytes[0] < 0x80) {
    return new Uint8Array([bytes[0]]);
  }
  return concatBytes([rlpEncodeHeader(bytes.length, false), bytes]);
}

function rlpEncodeUint(v) {
  return rlpEncodeBytes(u64ToMinBeBytes(BigInt(v)));
}

function rlpEncodeList(encodedItems) {
  const payload = concatBytes(encodedItems);
  return concatBytes([rlpEncodeHeader(payload.length, true), payload]);
}

function encodeAccessItem(item) {
  return rlpEncodeList([
    rlpEncodeBytes(item.address),
    rlpEncodeList(item.storageKeys.map((k) => rlpEncodeBytes(k))),
  ]);
}

function encodeTx(tx) {
  return rlpEncodeList([
    rlpEncodeUint(tx.chainId),
    rlpEncodeUint(tx.nonce),
    rlpEncodeUint(tx.maxPriorityFee),
    rlpEncodeUint(tx.maxFee),
    rlpEncodeUint(tx.gasLimit),
    rlpEncodeBytes(tx.to),
    rlpEncodeUint(tx.value),
    rlpEncodeBytes(tx.input),
    rlpEncodeList(tx.accessList.map(encodeAccessItem)),
  ]);
}

function encodeHeader(hdr) {
  return rlpEncodeList([
    rlpEncodeBytes(hdr.parentHash),
    rlpEncodeBytes(hdr.ommersHash),
    rlpEncodeBytes(hdr.beneficiary),
    rlpEncodeBytes(hdr.stateRoot),
    rlpEncodeBytes(hdr.txRoot),
    rlpEncodeBytes(hdr.receiptsRoot),
    rlpEncodeUint(hdr.number),
    rlpEncodeUint(hdr.gasLimit),
    rlpEncodeUint(hdr.gasUsed),
    rlpEncodeUint(hdr.timestamp),
    rlpEncodeBytes(hdr.extraData),
    rlpEncodeUint(hdr.baseFee),
  ]);
}

function encodeEnvelope(env) {
  return rlpEncodeList([
    encodeHeader(env.header),
    rlpEncodeList(env.txs.map(encodeTx)),
  ]);
}

// ---------------------------------------------------------------------------
// Realistic Ethereum Fixture Synthesis (700 Block Envelopes, ~255 KiB)
// ---------------------------------------------------------------------------
const CHAIN_IDS = [1n, 10n, 137n, 8453n, 42161n];
const EXTRA_TAGS = [
  new Uint8Array(0), // 0x80 empty
  new Uint8Array([0x2a]), // single byte < 0x80
  new Uint8Array([0x80]), // single byte >= 0x80 (0x81 0x80)
  new TextEncoder().encode("geth/v1.14.11/linux"),
  new TextEncoder().encode("reth/v1.1.0-mainnet"),
  new TextEncoder().encode("besu-24.10.0-builder"),
  new TextEncoder().encode("nethermind-flashbots-0x01"),
];
const NUM_ENVELOPES = 700;

const encodedEnvelopes = [];
let totalTxs = 0;
let totalAlItems = 0;
let totalSlots = 0;

for (let i = 0; i < NUM_ENVELOPES; i++) {
  const extraData =
    i % 35 === 0
      ? nextBytes(60) // >55B long string (0xB8 0x3C)
      : EXTRA_TAGS[i % EXTRA_TAGS.length];

  const baseFee =
    i % 19 === 0
      ? 0n
      : i % 17 === 0
      ? BigInt((i % 120) + 1)
      : 12_000_000_000n + BigInt(nextU32()) * 16n;

  const header = {
    parentHash: nextBytes(32),
    ommersHash: nextBytes(32),
    beneficiary: nextBytes(20),
    stateRoot: nextBytes(32),
    txRoot: nextBytes(32),
    receiptsRoot: nextBytes(32),
    number: 21_450_000n + BigInt(i),
    gasLimit: 30_000_000n,
    gasUsed: 21_000n + BigInt(nextU32() % 29_500_000),
    timestamp: 1_735_689_600n + BigInt(i * 12),
    extraData,
    baseFee,
  };

  // Cycle 1, 1, 2, 1, 2 -> avg 1.4 txs/envelope (980 txs total)
  const txCount = i % 5 === 2 || i % 5 === 4 ? 2 : 1;
  const txs = [];
  for (let t = 0; t < txCount; t++) {
    totalTxs++;
    const idx = i * 3 + t;
    const nonce =
      idx % 11 === 0
        ? 0n
        : idx % 7 === 0
        ? BigInt((idx % 125) + 1)
        : idx % 5 === 0
        ? BigInt(128 + (idx % 128))
        : BigInt(nextU32());

    const maxPriorityFee =
      idx % 9 === 0 ? 0n : 1_000_000_000n + BigInt(nextU32() % 5_000_000_000);
    const maxFee = baseFee + maxPriorityFee + 5_000_000_000n;

    // Cover zero, small (<128), u64, and >u64::MAX u128 wei values!
    let value;
    if (idx % 6 === 0) {
      value = 0n;
    } else if (idx % 6 === 1) {
      value = BigInt((idx % 120) + 1);
    } else if (idx % 6 === 2) {
      value = (1n << 64n) * BigInt((idx % 9) + 1) + nextU64();
    } else {
      value = BigInt(nextU32()) * 1_000_000_000_000n;
    }

    // Cover empty, 1B <0x80, 1B >=0x80, 4B selector, 36B/60B calldata, and occasional 260B (0xB9)
    let input;
    const kind = idx % 14;
    if (kind === 0) {
      input = new Uint8Array(0);
    } else if (kind === 1) {
      input = new Uint8Array([0x42]);
    } else if (kind === 2) {
      input = new Uint8Array([0xa5]);
    } else if (kind === 3 || kind === 4 || kind === 5) {
      input = nextBytes(4);
    } else if (kind === 13 && i % 25 === 0) {
      input = nextBytes(260); // exercises 2-byte long string length (0xB9 0x01 0x04) + long list (0xF9)
    } else if (kind >= 10) {
      input = nextBytes(60); // exercises 1-byte long string length (0xB8 0x3C)
    } else {
      input = nextBytes(28);
    }

    // Access list: 0, 1, or 2 items, each with 0..2 storage keys
    const alCount = idx % 4 === 0 || idx % 4 === 1 ? 0 : idx % 4 === 3 ? 2 : 1;
    const accessList = [];
    for (let a = 0; a < alCount; a++) {
      totalAlItems++;
      const kCount = (idx + a) % 3; // 0, 1, or 2 keys
      const storageKeys = [];
      for (let k = 0; k < kCount; k++) {
        totalSlots++;
        storageKeys.push(nextBytes(32));
      }
      accessList.push({
        address: nextBytes(20),
        storageKeys,
      });
    }

    txs.push({
      chainId: CHAIN_IDS[idx % CHAIN_IDS.length],
      nonce,
      maxPriorityFee,
      maxFee,
      gasLimit: 21_000n + BigInt((nextU32() % 400_000)),
      to: nextBytes(20),
      value,
      input,
      accessList,
    });
  }

  encodedEnvelopes.push(encodeEnvelope({ header, txs }));
}

const fixture = concatBytes(encodedEnvelopes);
fs.writeFileSync(OUT_PATH, fixture);
const sha256 = crypto.createHash("sha256").update(fixture).digest("hex");

// ---------------------------------------------------------------------------
// Independent Canonical RLP Decoder + Re-Encoder + FNV-1a 64-bit Oracle
// ---------------------------------------------------------------------------
const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const REJECTED = 0xdeadbeefdeadbeefn;

function mix(h, v) {
  return ((h ^ (v & MASK64)) * FNV_PRIME) & MASK64;
}

function mixU128(h, v) {
  h = mix(h, (v >> 64n) & MASK64);
  return mix(h, v & MASK64);
}

function foldBytes(h, bytes) {
  for (let i = 0; i < bytes.length; i++) {
    h = ((h ^ BigInt(bytes[i])) * FNV_PRIME) & MASK64;
  }
  return h;
}

function decodeHeader(buf, st) {
  if (st.pos >= buf.length) throw new Error("InputTooShort");
  const b = buf[st.pos];
  if (b < 0x80) {
    return { list: false, payloadLength: 1 };
  }
  if (b <= 0xb7) {
    st.pos += 1;
    const plen = b - 0x80;
    if (plen === 1) {
      if (st.pos >= buf.length) throw new Error("InputTooShort");
      if (buf[st.pos] < 0x80) throw new Error("NonCanonicalSingleByte");
    }
    if (buf.length - st.pos < plen) throw new Error("InputTooShort");
    return { list: false, payloadLength: plen };
  }
  if (b >= 0xc0 && b <= 0xf7) {
    st.pos += 1;
    const plen = b - 0xc0;
    if (buf.length - st.pos < plen) throw new Error("InputTooShort");
    return { list: true, payloadLength: plen };
  }
  st.pos += 1;
  const list = b >= 0xf8;
  const lol = b - (list ? 0xf7 : 0xb7);
  if (buf.length - st.pos < lol) throw new Error("InputTooShort");
  if (buf[st.pos] === 0) throw new Error("LeadingZero");
  let plen = 0;
  for (let i = 0; i < lol; i++) plen = plen * 256 + buf[st.pos++];
  if (plen < 56) throw new Error("NonCanonicalSize");
  if (buf.length - st.pos < plen) throw new Error("InputTooShort");
  return { list, payloadLength: plen };
}

function readBytes(buf, st) {
  const hdr = decodeHeader(buf, st);
  if (hdr.list) throw new Error("UnexpectedList");
  const sl = buf.subarray(st.pos, st.pos + hdr.payloadLength);
  st.pos += hdr.payloadLength;
  return sl;
}

function readFixed(buf, st, n) {
  const sl = readBytes(buf, st);
  if (sl.length !== n) throw new Error("UnexpectedLength");
  return sl;
}

function readUint(buf, st, maxBytes) {
  const sl = readBytes(buf, st);
  if (sl.length > maxBytes) throw new Error("Overflow");
  if (sl.length === 0) return 0n;
  if (sl[0] === 0) throw new Error("LeadingZero");
  let v = 0n;
  for (let i = 0; i < sl.length; i++) v = (v << 8n) | BigInt(sl[i]);
  return v;
}

function enterList(buf, st) {
  const hdr = decodeHeader(buf, st);
  if (!hdr.list) throw new Error("UnexpectedString");
  const sub = buf.subarray(st.pos, st.pos + hdr.payloadLength);
  st.pos += hdr.payloadLength;
  return { buf: sub, st: { pos: 0 } };
}

function oracleOneCall(data) {
  if (data.length === 0) return REJECTED;
  let h = FNV_OFFSET;
  let envCount = 0n;
  let txCount = 0n;
  let alItemCount = 0n;
  let slotCount = 0n;

  const root = { pos: 0 };
  while (root.pos < data.length) {
    const start = root.pos;
    const envList = enterList(data, root);
    const origSlice = data.subarray(start, root.pos);
    envCount += 1n;

    const hdrList = enterList(envList.buf, envList.st);
    const hdr = {
      parentHash: readFixed(hdrList.buf, hdrList.st, 32),
      ommersHash: readFixed(hdrList.buf, hdrList.st, 32),
      beneficiary: readFixed(hdrList.buf, hdrList.st, 20),
      stateRoot: readFixed(hdrList.buf, hdrList.st, 32),
      txRoot: readFixed(hdrList.buf, hdrList.st, 32),
      receiptsRoot: readFixed(hdrList.buf, hdrList.st, 32),
      number: readUint(hdrList.buf, hdrList.st, 8),
      gasLimit: readUint(hdrList.buf, hdrList.st, 8),
      gasUsed: readUint(hdrList.buf, hdrList.st, 8),
      timestamp: readUint(hdrList.buf, hdrList.st, 8),
      extraData: readBytes(hdrList.buf, hdrList.st),
      baseFee: readUint(hdrList.buf, hdrList.st, 16),
    };
    if (hdrList.st.pos !== hdrList.buf.length) throw new Error("HeaderListLengthMismatch");

    h = foldBytes(h, hdr.parentHash);
    h = foldBytes(h, hdr.ommersHash);
    h = foldBytes(h, hdr.beneficiary);
    h = foldBytes(h, hdr.stateRoot);
    h = foldBytes(h, hdr.txRoot);
    h = foldBytes(h, hdr.receiptsRoot);
    h = mix(h, hdr.number);
    h = mix(h, hdr.gasLimit);
    h = mix(h, hdr.gasUsed);
    h = mix(h, hdr.timestamp);
    h = mix(h, BigInt(hdr.extraData.length));
    h = foldBytes(h, hdr.extraData);
    h = mixU128(h, hdr.baseFee);

    const txsList = enterList(envList.buf, envList.st);
    if (envList.st.pos !== envList.buf.length) throw new Error("EnvListLengthMismatch");

    const txs = [];
    while (txsList.st.pos < txsList.buf.length) {
      const txList = enterList(txsList.buf, txsList.st);
      const tx = {
        chainId: readUint(txList.buf, txList.st, 8),
        nonce: readUint(txList.buf, txList.st, 8),
        maxPriorityFee: readUint(txList.buf, txList.st, 16),
        maxFee: readUint(txList.buf, txList.st, 16),
        gasLimit: readUint(txList.buf, txList.st, 8),
        to: readFixed(txList.buf, txList.st, 20),
        value: readUint(txList.buf, txList.st, 16),
        input: readBytes(txList.buf, txList.st),
        accessList: [],
      };
      const alList = enterList(txList.buf, txList.st);
      while (alList.st.pos < alList.buf.length) {
        const itemList = enterList(alList.buf, alList.st);
        const address = readFixed(itemList.buf, itemList.st, 20);
        const keysList = enterList(itemList.buf, itemList.st);
        const storageKeys = [];
        while (keysList.st.pos < keysList.buf.length) {
          storageKeys.push(readFixed(keysList.buf, keysList.st, 32));
        }
        if (itemList.st.pos !== itemList.buf.length) throw new Error("AlItemListLengthMismatch");
        tx.accessList.push({ address, storageKeys });
      }
      if (txList.st.pos !== txList.buf.length) throw new Error("TxListLengthMismatch");
      txs.push(tx);
    }

    h = mix(h, BigInt(txs.length));
    for (const tx of txs) {
      txCount += 1n;
      h = mix(h, tx.chainId);
      h = mix(h, tx.nonce);
      h = mixU128(h, tx.maxPriorityFee);
      h = mixU128(h, tx.maxFee);
      h = mix(h, tx.gasLimit);
      h = foldBytes(h, tx.to);
      h = mixU128(h, tx.value);
      h = mix(h, BigInt(tx.input.length));
      h = foldBytes(h, tx.input);
      h = mix(h, BigInt(tx.accessList.length));
      for (const item of tx.accessList) {
        alItemCount += 1n;
        h = foldBytes(h, item.address);
        h = mix(h, BigInt(item.storageKeys.length));
        for (const key of item.storageKeys) {
          slotCount += 1n;
          h = foldBytes(h, key);
        }
      }
    }

    const reencoded = encodeEnvelope({ header: hdr, txs });
    if (reencoded.length !== origSlice.length) throw new Error("ReencodeLenMismatch");
    for (let k = 0; k < reencoded.length; k++) {
      if (reencoded[k] !== origSlice[k]) throw new Error("ReencodeByteMismatch");
    }
    h = mix(h, BigInt(reencoded.length));
    h = foldBytes(h, reencoded);
  }

  if (envCount === 0n) return REJECTED;
  h = mix(h, envCount);
  h = mix(h, txCount);
  h = mix(h, alItemCount);
  h = mix(h, slotCount);
  return h === REJECTED ? (h ^ 1n) : h;
}

const checksum = oracleOneCall(fixture);
console.log(
  JSON.stringify(
    {
      bytes: fixture.length,
      kib: Number((fixture.length / 1024).toFixed(2)),
      sha256,
      envelopes: NUM_ENVELOPES,
      txs: totalTxs,
      access_list_items: totalAlItems,
      storage_keys: totalSlots,
      checksum_hex: "0x" + checksum.toString(16).padStart(16, "0"),
      checksum_dec: checksum.toString(10),
    },
    null,
    2
  )
);

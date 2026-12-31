#!/usr/bin/env node
// Deterministic fixture generator and independent Ethereum Contract ABI + legacy
// Keccak-256 oracle for the 289-eth-abi benchmark pair (Blood eth_abi vs Rust ethabi 18.0.0).
//
// Produces `fixture.bin` (~220-260 KiB, 600 realistic Ethereum mainnet DeFi/ERC
// calldata records across all 6 contract call profiles & all 10 Solidity ABI ParamTypes),
// self-verifies Keccak-256 against canonical Ethereum vectors, and prints the exact
// 64-bit FNV-1a parity checksum.

import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(HERE, "fixture.bin");

// ---------------------------------------------------------------------------
// Pure-JS Legacy Ethereum Keccak-256 (0x01 domain separator, NOT NIST 0x06)
// ---------------------------------------------------------------------------

const MASK64 = 0xffffffffffffffffn;

const KECCAK_RC = [
  0x0000000000000001n, 0x0000000000008082n, 0x800000000000808an, 0x8000000080008000n,
  0x000000000000808bn, 0x0000000080000001n, 0x8000000080008081n, 0x8000000000008009n,
  0x000000000000008an, 0x0000000000000088n, 0x0000000080008009n, 0x000000008000000an,
  0x000000008000808bn, 0x800000000000008bn, 0x8000000000008089n, 0x8000000000008003n,
  0x8000000000008002n, 0x8000000000000080n, 0x000000000000800an, 0x800000008000000an,
  0x8000000080008081n, 0x8000000000008080n, 0x0000000080000001n, 0x8000000080008008n,
];

const KECCAK_ROT = [
   0,  1, 62, 28, 27,
  36, 44,  6, 55, 20,
   3, 10, 43, 25, 39,
  41, 45, 15, 21,  8,
  18,  2, 61, 56, 14,
];

function rotl64(x, s) {
  if (s === 0) return x;
  const shift = BigInt(s);
  return ((x << shift) | (x >> (64n - shift))) & MASK64;
}

function keccakF1600(st) {
  const bc = new Array(5);
  const b = new Array(25);
  for (let round = 0; round < 24; round++) {
    // Theta
    for (let x = 0; x < 5; x++) {
      bc[x] = st[x] ^ st[x + 5] ^ st[x + 10] ^ st[x + 15] ^ st[x + 20];
    }
    for (let x = 0; x < 5; x++) {
      const t = bc[(x + 4) % 5] ^ rotl64(bc[(x + 1) % 5], 1);
      for (let y = 0; y < 25; y += 5) {
        st[x + y] = (st[x + y] ^ t) & MASK64;
      }
    }
    // Rho and Pi
    for (let y = 0; y < 5; y++) {
      for (let x = 0; x < 5; x++) {
        const idx = x + 5 * y;
        const nx = y;
        const ny = (2 * x + 3 * y) % 5;
        b[nx + 5 * ny] = rotl64(st[idx], KECCAK_ROT[idx]);
      }
    }
    // Chi
    for (let y = 0; y < 25; y += 5) {
      for (let x = 0; x < 5; x++) {
        st[x + y] = (b[x + y] ^ ((~b[((x + 1) % 5) + y] & MASK64) & b[((x + 2) % 5) + y])) & MASK64;
      }
    }
    // Iota
    st[0] = (st[0] ^ KECCAK_RC[round]) & MASK64;
  }
}

function keccak256(input) {
  const msg = typeof input === "string" ? Buffer.from(input, "utf8") : input;
  const rate = 136;
  const st = new Array(25).fill(0n);

  let off = 0;
  while (off + rate <= msg.length) {
    for (let i = 0; i < 17; i++) {
      st[i] ^= msg.readBigUInt64LE(off + i * 8);
    }
    keccakF1600(st);
    off += rate;
  }

  const block = Buffer.alloc(rate, 0);
  msg.copy(block, 0, off);
  block[msg.length - off] ^= 0x01; // Legacy Ethereum Keccak padding
  block[rate - 1] ^= 0x80;

  for (let i = 0; i < 17; i++) {
    st[i] ^= block.readBigUInt64LE(i * 8);
  }
  keccakF1600(st);

  const out = Buffer.alloc(32);
  for (let i = 0; i < 4; i++) {
    out.writeBigUInt64LE(st[i], i * 8);
  }
  return out;
}

// Self-verify Keccak-256 against canonical Ethereum vectors before generating anything
function assertEqHex(label, buf, expectedHex) {
  const got = buf.toString("hex");
  if (got !== expectedHex) {
    throw new Error(`Keccak-256 self-check failed for ${label}: got ${got}, expected ${expectedHex}`);
  }
}

assertEqHex("empty", keccak256(Buffer.alloc(0)), "c5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470");
assertEqHex("abc", keccak256("abc"), "4e03657aea45a94fc7d47ba826c8d667c0d1e6e33a64a036ec44f58fa12d6c45");
assertEqHex("transfer", keccak256("transfer(address,uint256)").subarray(0, 4), "a9059cbb");
assertEqHex(
  "Transfer",
  keccak256("Transfer(address,address,uint256)"),
  "ddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef",
);
assertEqHex("safeTransferFrom", keccak256("safeTransferFrom(address,address,uint256,bytes)").subarray(0, 4), "b88d4fde");
assertEqHex(
  "exactInputSingle",
  keccak256("exactInputSingle((address,address,uint24,address,uint256,uint256,uint256,uint160))").subarray(0, 4),
  "414bf389",
);
assertEqHex("multicall", keccak256("multicall(uint256,bytes[])").subarray(0, 4), "5ae401dc");

// ---------------------------------------------------------------------------
// Deterministic Mulberry32 PRNG (fixed seed, zero external entropy)
// ---------------------------------------------------------------------------

function makeRng(seed) {
  let state = seed >>> 0;
  return function nextU32() {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0);
  };
}

function nextBytes(rng, len) {
  const out = Buffer.alloc(len);
  let i = 0;
  while (i + 4 <= len) {
    out.writeUInt32LE(rng(), i);
    i += 4;
  }
  while (i < len) {
    out[i] = rng() & 0xff;
    i += 1;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Independent Ethereum Contract ABI Binary Encoder Helpers
// ---------------------------------------------------------------------------

function pad32Len(n) {
  const rem = n & 31;
  return rem === 0 ? n : n + (32 - rem);
}

function wordFromU64(v) {
  const b = Buffer.alloc(32, 0);
  b.writeBigUInt64BE(BigInt(v), 24);
  return b;
}

function wordFromAddress(addr20) {
  if (addr20.length !== 20) throw new Error("bad address len");
  const b = Buffer.alloc(32, 0);
  addr20.copy(b, 12);
  return b;
}

function wordFromBool(v) {
  const b = Buffer.alloc(32, 0);
  b[31] = v ? 1 : 0;
  return b;
}

function wordFromFixedBytes(raw) {
  if (raw.length === 0 || raw.length > 32) throw new Error("bad fixed bytes len");
  const b = Buffer.alloc(32, 0);
  raw.copy(b, 0);
  return b;
}

function wordFromSignedBigInt(val) {
  // Exact 256-bit two's complement big-endian encoding
  const two256 = 1n << 256n;
  let u = val < 0n ? two256 + val : val;
  if (u < 0n || u >= two256) throw new Error(`int256 out of range: ${val}`);
  const b = Buffer.alloc(32, 0);
  for (let i = 31; i >= 0; i--) {
    b[i] = Number(u & 0xffn);
    u >>= 8n;
  }
  return b;
}

function encodeDynamicBytesBody(raw) {
  const padded = pad32Len(raw.length);
  const out = Buffer.alloc(32 + padded, 0);
  out.writeBigUInt64BE(BigInt(raw.length), 24);
  raw.copy(out, 32);
  return out;
}

// Generic head+tail assembler for an ordered list of items `{ dynamic: bool, buf: Buffer }`
function encodeTupleItems(items) {
  let headsLen = 0;
  for (const it of items) {
    headsLen += it.dynamic ? 32 : it.buf.length;
  }
  const heads = [];
  const tails = [];
  let tailOff = headsLen;
  for (const it of items) {
    if (it.dynamic) {
      heads.push(wordFromU64(tailOff));
      tails.push(it.buf);
      tailOff += it.buf.length;
    } else {
      heads.push(it.buf);
    }
  }
  return Buffer.concat([...heads, ...tails]);
}

// ---------------------------------------------------------------------------
// FNV-1a 64-bit Parity Fold (identical across Blood, Rust, and JS oracle)
// ---------------------------------------------------------------------------

const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const REJECTED = 0xdeadbeefdeadbeefn;

function mix(h, v) {
  return ((h ^ BigInt(v)) * FNV_PRIME) & MASK64;
}

function foldBytes(h0, buf) {
  let h = h0;
  for (let i = 0; i < buf.length; i++) {
    h = ((h ^ BigInt(buf[i])) * FNV_PRIME) & MASK64;
  }
  return h;
}

function foldLenBytes(h, buf) {
  return foldBytes(mix(h, buf.length), buf);
}

// ---------------------------------------------------------------------------
// Canonical Selectors & Event Topic0 for the 6 Contract Call Profiles
// ---------------------------------------------------------------------------

const SEL_TRANSFER = keccak256("transfer(address,uint256)").subarray(0, 4);
const TOPIC0_TRANSFER = keccak256("Transfer(address,address,uint256)");
const SEL_SAFE_TRANSFER_FROM = keccak256("safeTransferFrom(address,address,uint256,bytes)").subarray(0, 4);
const SEL_EXACT_INPUT_SINGLE = keccak256(
  "exactInputSingle((address,address,uint24,address,uint256,uint256,uint256,uint160))",
).subarray(0, 4);
const SEL_MULTICALL = keccak256("multicall(uint256,bytes[])").subarray(0, 4);
const SEL_BATCH_ORDER = keccak256("batchOrder(string,(address,int256,bytes32,bool)[],bytes16,bytes)").subarray(0, 4);
const SEL_SETTLE_VAULT = keccak256(
  "settleVault((address,string,uint256[3],int24,bytes4),string[2],uint256[])",
).subarray(0, 4);

// ---------------------------------------------------------------------------
// Curated Strings & Value Generators
// ---------------------------------------------------------------------------

const UTF8_MEMOS = [
  "",
  "swap",
  "Uniswap V3 — ETH/USDC 0.05%",
  "São Paulo Desk — €100,000 settlement batch #42",
  "arb: WETH->WBTC->USDC via Curve+UniV3 (slippage<=5bps)",
  "limit-order-0123456789abcdef0123456789abcdef-exact-word-cross",
  "日本語テスト: EVM ABI UTF-8 string encoding",
  "vault-rebalance-epoch-9981",
];

const FEE_TIERS = [100n, 500n, 3000n, 10000n];

function genU256Word(rng, bucket) {
  if (bucket === 0) return Buffer.alloc(32, 0);
  if (bucket === 1) return wordFromU64(1n);
  if (bucket === 2) return Buffer.alloc(32, 0xff); // U256::MAX
  if (bucket === 3) {
    // Realistic ERC-20 18-decimal token amount (1..100,000 tokens * 10^18)
    const tokens = BigInt(1 + (rng() % 100_000));
    const dust = BigInt(rng());
    const val = tokens * 10n ** 18n + dust;
    return wordFromSignedBigInt(val);
  }
  return nextBytes(rng, 32);
}

function genI256Word(rng, idx) {
  const mode = idx % 8;
  if (mode === 0) return wordFromSignedBigInt(0n);
  if (mode === 1) return wordFromSignedBigInt(-1n);
  if (mode === 2) return wordFromSignedBigInt(-1000000000000000000n); // -1e18
  if (mode === 3) return wordFromSignedBigInt(1000000000000000000n); // +1e18
  if (mode === 4) return wordFromSignedBigInt(-(1n << 255n)); // I256::MIN
  if (mode === 5) return wordFromSignedBigInt((1n << 255n) - 1n); // I256::MAX
  if (mode === 6) return wordFromSignedBigInt(-BigInt(1 + (rng() % 50_000_000)));
  // Full random 256-bit two's complement word (half negative, half positive)
  return nextBytes(rng, 32);
}

function genInt24Word(rng, idx) {
  // Uniswap V3 tick range: [-887272, +887272], plus int24 min/max bounds [-8388608, +8388607]
  const mode = idx % 6;
  if (mode === 0) return wordFromSignedBigInt(0n);
  if (mode === 1) return wordFromSignedBigInt(-1n);
  if (mode === 2) return wordFromSignedBigInt(-887272n);
  if (mode === 3) return wordFromSignedBigInt(887272n);
  if (mode === 4) return wordFromSignedBigInt(-8388608n);
  const raw = (rng() % 1_774_545) - 887_272;
  return wordFromSignedBigInt(BigInt(raw));
}

function genUint160Word(rng, idx) {
  const b = Buffer.alloc(32, 0);
  if (idx % 5 !== 0) {
    nextBytes(rng, 20).copy(b, 12);
  }
  return b;
}

function genDynamicString(rng, idx) {
  if (idx < UTF8_MEMOS.length) {
    return Buffer.from(UTF8_MEMOS[idx], "utf8");
  }
  const choice = rng() % 10;
  if (choice === 0) return Buffer.alloc(0);
  if (choice < 4) return Buffer.from(UTF8_MEMOS[rng() % UTF8_MEMOS.length], "utf8");
  const len = 5 + (rng() % 56);
  const alphabet = "abcdefghijklmnopqrstuvwxyz0123456789-_/: ";
  let s = "";
  for (let i = 0; i < len; i++) {
    s += alphabet[rng() % alphabet.length];
  }
  return Buffer.from(s, "utf8");
}

// ---------------------------------------------------------------------------
// 6 Profile Record Generators (return { kind, calldata, fold(h) })
// ---------------------------------------------------------------------------

function makeProfile0(rng, seq) {
  // transfer(address,uint256) + Transfer event topic0
  const to = nextBytes(rng, 20);
  const amount = genU256Word(rng, seq < 4 ? seq : 3 + (rng() % 2));
  const args = encodeTupleItems([
    { dynamic: false, buf: wordFromAddress(to) },
    { dynamic: false, buf: amount },
  ]);
  const calldata = Buffer.concat([SEL_TRANSFER, args]);
  return {
    kind: 0,
    calldata,
    fold(h) {
      h = mix(h, 0);
      h = foldBytes(h, SEL_TRANSFER);
      h = foldBytes(h, TOPIC0_TRANSFER);
      h = foldBytes(h, to);
      h = foldBytes(h, amount);
      h = mix(h, calldata.length);
      return h;
    },
  };
}

function makeProfile1(rng, seq) {
  // safeTransferFrom(address,address,uint256,bytes)
  const from = nextBytes(rng, 20);
  const to = nextBytes(rng, 20);
  const tokenId = genU256Word(rng, seq === 0 ? 0 : 3 + (rng() % 2));
  const payLens = [0, 4, 17, 32, 33, 65, 128];
  const plen = seq < payLens.length ? payLens[seq] : (rng() % 110);
  const payload = nextBytes(rng, plen);
  const args = encodeTupleItems([
    { dynamic: false, buf: wordFromAddress(from) },
    { dynamic: false, buf: wordFromAddress(to) },
    { dynamic: false, buf: tokenId },
    { dynamic: true, buf: encodeDynamicBytesBody(payload) },
  ]);
  const calldata = Buffer.concat([SEL_SAFE_TRANSFER_FROM, args]);
  return {
    kind: 1,
    calldata,
    fold(h) {
      h = mix(h, 1);
      h = foldBytes(h, SEL_SAFE_TRANSFER_FROM);
      h = foldBytes(h, from);
      h = foldBytes(h, to);
      h = foldBytes(h, tokenId);
      h = foldLenBytes(h, payload);
      h = mix(h, calldata.length);
      return h;
    },
  };
}

function makeProfile2(rng, seq) {
  // exactInputSingle((address,address,uint24,address,uint256,uint256,uint256,uint160))
  const tokenIn = nextBytes(rng, 20);
  const tokenOut = nextBytes(rng, 20);
  const fee = wordFromU64(FEE_TIERS[(seq + rng()) % FEE_TIERS.length]);
  const recipient = nextBytes(rng, 20);
  const deadline = wordFromU64(1_750_000_000n + BigInt(seq * 12 + (rng() % 600)));
  const amountIn = genU256Word(rng, 3);
  const amountOutMin = genU256Word(rng, seq === 0 ? 0 : 3);
  const sqrtLimit = genUint160Word(rng, seq);
  const args = Buffer.concat([
    wordFromAddress(tokenIn),
    wordFromAddress(tokenOut),
    fee,
    wordFromAddress(recipient),
    deadline,
    amountIn,
    amountOutMin,
    sqrtLimit,
  ]);
  const calldata = Buffer.concat([SEL_EXACT_INPUT_SINGLE, args]);
  return {
    kind: 2,
    calldata,
    fold(h) {
      h = mix(h, 2);
      h = foldBytes(h, SEL_EXACT_INPUT_SINGLE);
      h = foldBytes(h, tokenIn);
      h = foldBytes(h, tokenOut);
      h = foldBytes(h, fee);
      h = foldBytes(h, recipient);
      h = foldBytes(h, deadline);
      h = foldBytes(h, amountIn);
      h = foldBytes(h, amountOutMin);
      h = foldBytes(h, sqrtLimit);
      h = mix(h, calldata.length);
      return h;
    },
  };
}

function makeProfile3(rng, seq) {
  // multicall(uint256,bytes[])
  const deadline = wordFromU64(1_760_000_000n + BigInt(seq * 30));
  const nCalls = seq === 0 ? 0 : seq === 1 ? 1 : seq === 2 ? 6 : 1 + (rng() % 5);
  const calls = [];
  for (let c = 0; c < nCalls; c++) {
    const clen = (seq === 2 && c === 0) ? 0 : (seq === 2 && c === 1) ? 32 : 4 + (rng() % 120);
    calls.push(nextBytes(rng, clen));
  }
  const arrBody = Buffer.concat([
    wordFromU64(calls.length),
    encodeTupleItems(calls.map((cb) => ({ dynamic: true, buf: encodeDynamicBytesBody(cb) }))),
  ]);
  const args = encodeTupleItems([
    { dynamic: false, buf: deadline },
    { dynamic: true, buf: arrBody },
  ]);
  const calldata = Buffer.concat([SEL_MULTICALL, args]);
  return {
    kind: 3,
    calldata,
    fold(h) {
      h = mix(h, 3);
      h = foldBytes(h, SEL_MULTICALL);
      h = foldBytes(h, deadline);
      h = mix(h, calls.length);
      for (const cb of calls) {
        h = foldLenBytes(h, cb);
      }
      h = mix(h, calldata.length);
      return h;
    },
  };
}

function makeProfile4(rng, seq) {
  // batchOrder(string,(address,int256,bytes32,bool)[],bytes16,bytes)
  const memo = genDynamicString(rng, seq);
  const nOrders = seq === 0 ? 0 : seq === 1 ? 5 : 1 + (rng() % 4);
  const orders = [];
  const orderBufs = [wordFromU64(nOrders)];
  for (let k = 0; k < nOrders; k++) {
    const maker = nextBytes(rng, 20);
    const delta = genI256Word(rng, seq * 5 + k);
    const hash32 = nextBytes(rng, 32);
    const isBuy = ((rng() + k) & 1) === 1;
    orders.push({ maker, delta, hash32, isBuy });
    orderBufs.push(wordFromAddress(maker), delta, hash32, wordFromBool(isBuy));
  }
  const tag16 = nextBytes(rng, 16);
  const sigLen = seq === 0 ? 0 : seq === 1 ? 65 : (rng() % 97);
  const sig = nextBytes(rng, sigLen);

  const args = encodeTupleItems([
    { dynamic: true, buf: encodeDynamicBytesBody(memo) },
    { dynamic: true, buf: Buffer.concat(orderBufs) },
    { dynamic: false, buf: wordFromFixedBytes(tag16) },
    { dynamic: true, buf: encodeDynamicBytesBody(sig) },
  ]);
  const calldata = Buffer.concat([SEL_BATCH_ORDER, args]);
  return {
    kind: 4,
    calldata,
    fold(h) {
      h = mix(h, 4);
      h = foldBytes(h, SEL_BATCH_ORDER);
      h = foldLenBytes(h, memo);
      h = mix(h, orders.length);
      for (const o of orders) {
        h = foldBytes(h, o.maker);
        h = foldBytes(h, o.delta);
        h = foldBytes(h, o.hash32);
        h = mix(h, o.isBuy ? 1 : 0);
      }
      h = foldLenBytes(h, tag16);
      h = foldLenBytes(h, sig);
      h = mix(h, calldata.length);
      return h;
    },
  };
}

function makeProfile5(rng, seq) {
  // settleVault((address,string,uint256[3],int24,bytes4),string[2],uint256[])
  const vault = nextBytes(rng, 20);
  const label = genDynamicString(rng, seq + 2);
  const res0 = genU256Word(rng, 3);
  const res1 = genU256Word(rng, seq === 0 ? 0 : 4);
  const res2 = genU256Word(rng, seq === 0 ? 2 : 3);
  const tick = genInt24Word(rng, seq);
  const code4 = nextBytes(rng, 4);

  const note0 = genDynamicString(rng, seq === 0 ? 0 : seq + 3);
  const note1 = genDynamicString(rng, seq === 0 ? 6 : seq + 5);

  const nAmts = seq === 0 ? 0 : seq === 1 ? 6 : 1 + (rng() % 5);
  const amts = [];
  for (let k = 0; k < nAmts; k++) {
    amts.push(genU256Word(rng, (seq + k) % 5));
  }

  // Dynamic tuple (address, string, uint256[3], int24, bytes4)
  const vaultTupleBuf = encodeTupleItems([
    { dynamic: false, buf: wordFromAddress(vault) },
    { dynamic: true, buf: encodeDynamicBytesBody(label) },
    { dynamic: false, buf: Buffer.concat([res0, res1, res2]) },
    { dynamic: false, buf: tick },
    { dynamic: false, buf: wordFromFixedBytes(code4) },
  ]);

  // Dynamic FixedArray string[2] (no length word, 2 offset slots + 2 tails)
  const notesBuf = encodeTupleItems([
    { dynamic: true, buf: encodeDynamicBytesBody(note0) },
    { dynamic: true, buf: encodeDynamicBytesBody(note1) },
  ]);

  // Dynamic Array uint256[]
  const amtsBuf = Buffer.concat([wordFromU64(amts.length), ...amts]);

  const args = encodeTupleItems([
    { dynamic: true, buf: vaultTupleBuf },
    { dynamic: true, buf: notesBuf },
    { dynamic: true, buf: amtsBuf },
  ]);
  const calldata = Buffer.concat([SEL_SETTLE_VAULT, args]);
  return {
    kind: 5,
    calldata,
    fold(h) {
      h = mix(h, 5);
      h = foldBytes(h, SEL_SETTLE_VAULT);
      h = foldBytes(h, vault);
      h = foldLenBytes(h, label);
      h = foldBytes(h, res0);
      h = foldBytes(h, res1);
      h = foldBytes(h, res2);
      h = foldBytes(h, tick);
      h = foldLenBytes(h, code4);
      h = foldLenBytes(h, note0);
      h = foldLenBytes(h, note1);
      h = mix(h, amts.length);
      for (const a of amts) {
        h = foldBytes(h, a);
      }
      h = mix(h, calldata.length);
      return h;
    },
  };
}

// ---------------------------------------------------------------------------
// Generate 600 Records (100 of each of the 6 Contract Call Profiles)
// ---------------------------------------------------------------------------

const COUNT = 600;
const rng = makeRng(0x41424931); // "ABI1"

const header = Buffer.alloc(16, 0);
header.write("ABI1", 0, 4, "ascii");
header.writeUInt32LE(COUNT, 4);
header.writeUInt32LE(0, 8);
header.writeUInt32LE(0, 12);

const parts = [header];
let h = FNV_OFFSET;
let minRec = Infinity;
let maxRec = 0;
const kindCounts = [0, 0, 0, 0, 0, 0];

for (let i = 0; i < COUNT; i++) {
  const kind = i % 6;
  const seq = Math.floor(i / 6);
  kindCounts[kind] += 1;

  let rec;
  if (kind === 0) rec = makeProfile0(rng, seq);
  else if (kind === 1) rec = makeProfile1(rng, seq);
  else if (kind === 2) rec = makeProfile2(rng, seq);
  else if (kind === 3) rec = makeProfile3(rng, seq);
  else if (kind === 4) rec = makeProfile4(rng, seq);
  else rec = makeProfile5(rng, seq);

  if (rec.calldata.length > 4096) {
    throw new Error(`record ${i} kind=${kind} exceeded 4096B buffer: ${rec.calldata.length}`);
  }
  if (rec.calldata.length < minRec) minRec = rec.calldata.length;
  if (rec.calldata.length > maxRec) maxRec = rec.calldata.length;

  const recHdr = Buffer.alloc(5);
  recHdr[0] = rec.kind;
  recHdr.writeUInt32LE(rec.calldata.length, 1);
  parts.push(recHdr, rec.calldata);

  h = rec.fold(h);
}

h = mix(h, COUNT);
if (h === REJECTED) h = h ^ 1n;

const fixture = Buffer.concat(parts);
writeFileSync(OUT_PATH, fixture);

const sha = createHash("sha256").update(fixture).digest("hex");
console.log(`fixture_bytes=${fixture.length} (${(fixture.length / 1024).toFixed(2)} KiB)`);
console.log(`records=${COUNT} kinds=${kindCounts.join(",")} min_rec=${minRec} max_rec=${maxRec}`);
console.log(`selectors:`);
console.log(`  0 transfer         = 0x${SEL_TRANSFER.toString("hex")}`);
console.log(`  1 safeTransferFrom = 0x${SEL_SAFE_TRANSFER_FROM.toString("hex")}`);
console.log(`  2 exactInputSingle = 0x${SEL_EXACT_INPUT_SINGLE.toString("hex")}`);
console.log(`  3 multicall        = 0x${SEL_MULTICALL.toString("hex")}`);
console.log(`  4 batchOrder       = 0x${SEL_BATCH_ORDER.toString("hex")}`);
console.log(`  5 settleVault      = 0x${SEL_SETTLE_VAULT.toString("hex")}`);
console.log(`fixture_sha256=${sha}`);
console.log(`oracle_fnv1a_hex=0x${h.toString(16).padStart(16, "0")}`);
console.log(`oracle_fnv1a_dec=${h.toString(10)}`);

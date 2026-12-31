#!/usr/bin/env node
// Deterministic generator + independent JS BigInt oracle for 313-num-bigint benchmark fixture.
// Outputs fixture.bin in the same directory and prints SHA-256 + exact 64-bit FNV-1a checksum.

import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const MASK64 = (1n << 64n) - 1n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const FNV_PRIME = 0x0100000001b3n;
const REJECTED = 0xdeadbeefdeadbeefn;

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0);
  };
}

function randBytes(rng, len, setMsb = true, setLsb = false) {
  const buf = Buffer.alloc(len);
  for (let i = 0; i < len; i += 4) {
    const w = rng();
    for (let j = 0; j < 4 && i + j < len; j++) {
      buf[i + j] = (w >>> (j * 8)) & 0xff;
    }
  }
  if (len > 0 && setMsb) buf[len - 1] |= 0x80; // LE MSB
  if (len > 0 && setLsb) buf[0] |= 0x01; // LE LSB odd
  return buf;
}

function randBigUintBE(rng, bytesLen, odd = false, evenShift = 0) {
  const buf = Buffer.alloc(bytesLen);
  for (let i = 0; i < bytesLen; i += 4) {
    const w = rng();
    for (let j = 0; j < 4 && i + j < bytesLen; j++) {
      buf[i + j] = (w >>> (j * 8)) & 0xff;
    }
  }
  if (bytesLen > 0) {
    buf[0] |= 0x80;
    if (odd) buf[bytesLen - 1] |= 0x01;
    if (evenShift > 0) {
      let rem = evenShift;
      let idx = bytesLen - 1;
      while (rem >= 8 && idx >= 0) {
        buf[idx] = 0;
        rem -= 8;
        idx--;
      }
      if (rem > 0 && idx >= 0) {
        buf[idx] &= (~((1 << rem) - 1)) & 0xff;
        buf[idx] |= (1 << rem) & 0xff;
      }
    }
  }
  return buf;
}

// --- BigInt <-> byte conversions matching num-bigint 0.5.1 ---
function fromBytesLE(buf) {
  let v = 0n;
  for (let i = buf.length - 1; i >= 0; i--) v = (v << 8n) | BigInt(buf[i]);
  return v;
}
function fromBytesBE(buf) {
  let v = 0n;
  for (let i = 0; i < buf.length; i++) v = (v << 8n) | BigInt(buf[i]);
  return v;
}
function toBytesBE(n) {
  if (n === 0n) return Buffer.from([0]);
  let hex = n.toString(16);
  if (hex.length % 2 === 1) hex = "0" + hex;
  return Buffer.from(hex, "hex");
}
function toBytesLE(n) {
  const be = toBytesBE(n);
  be.reverse();
  return be;
}
function fromSignedBytesBE(buf) {
  if (buf.length === 0) return 0n;
  const u = fromBytesBE(buf);
  if ((buf[0] & 0x80) !== 0) {
    return u - (1n << BigInt(buf.length * 8));
  }
  return u;
}
function toSignedBytesBE(n) {
  if (n === 0n) return Buffer.from([0]);
  if (n > 0n) {
    const b = toBytesBE(n);
    if ((b[0] & 0x80) !== 0) return Buffer.concat([Buffer.from([0]), b]);
    return b;
  }
  // Negative two's complement minimal BE
  let bits = (-n - 1n).toString(2);
  let byteLen = Math.floor(bits.length / 8) + 1;
  if (-n === 1n) byteLen = 1;
  // Exact minimal byte length where top bit is 1 and removing top byte would change value
  let k = 1;
  while (n < -(1n << BigInt(k * 8 - 1))) k++;
  const mod = 1n << BigInt(k * 8);
  const raw = toBytesBE(mod + n);
  if (raw.length < k) {
    return Buffer.concat([Buffer.alloc(k - raw.length, 0xff), raw]);
  }
  return raw;
}
function toSignedBytesLE(n) {
  const be = toSignedBytesBE(n);
  be.reverse();
  return be;
}

// --- Number-theoretic helpers for JS oracle ---
function modPow(base, exp, mod) {
  if (mod === 1n) return 0n;
  let res = 1n;
  let b = base % mod;
  let e = exp;
  while (e > 0n) {
    if ((e & 1n) !== 0n) res = (res * b) % mod;
    e >>= 1n;
    if (e > 0n) b = (b * b) % mod;
  }
  return res;
}
function bigGcd(a, b) {
  let x = a < 0n ? -a : a;
  let y = b < 0n ? -b : b;
  while (y !== 0n) {
    const t = x % y;
    x = y;
    y = t;
  }
  return x;
}
function bigSqrt(n) {
  if (n < 2n) return n;
  const bitLen = BigInt(n.toString(2).length);
  let x = 1n << ((bitLen + 1n) >> 1n);
  while (true) {
    const y = (x + n / x) >> 1n;
    if (y >= x) return x;
    x = y;
  }
}

function mix(h, v) {
  return ((h ^ BigInt(v)) * FNV_PRIME) & MASK64;
}
function foldBytes(h, buf) {
  let acc = h;
  for (let i = 0; i < buf.length; i++) {
    acc = ((acc ^ BigInt(buf[i])) * FNV_PRIME) & MASK64;
  }
  return acc;
}
function foldLenBytes(h, buf) {
  return foldBytes(mix(h, buf.length), buf);
}

// --- Record encoder ---
function encField(buf) {
  const hdr = Buffer.alloc(2);
  hdr.writeUInt16LE(buf.length, 0);
  return Buffer.concat([hdr, buf]);
}
function encRec(op, fields) {
  return Buffer.concat([Buffer.from([op]), ...fields.map(encField)]);
}

// --- Independent oracle evaluating a "BINT" bundle ---
export function evalOracle(data) {
  if (data.length < 16 || data.subarray(0, 4).toString("ascii") !== "BINT") {
    return { checksum: REJECTED, ops: 0, outBytes: 0 };
  }
  const count = data.readUInt32LE(4);
  const expectedOps = data.readUInt32LE(8);
  const expectedOut = data.readUInt32LE(12);
  let pos = 16;
  let h = FNV_OFFSET;
  let ops = 0;
  let outBytes = 0;

  const readField = () => {
    const len = data.readUInt16LE(pos);
    pos += 2;
    const slice = data.subarray(pos, pos + len);
    pos += len;
    return slice;
  };

  for (let i = 0; i < count; i++) {
    const op = data[pos++];
    h = mix(h, op);
    if (op === 0) {
      const a = fromBytesLE(readField());
      const b = fromBytesLE(readField());
      const pLE = toBytesLE(a * b);
      const sLE = toBytesLE(a * a);
      h = foldLenBytes(h, pLE);
      h = foldLenBytes(h, sLE);
      outBytes += pLE.length + sLE.length;
    } else if (op === 1) {
      const a = fromBytesLE(readField());
      const b = fromBytesLE(readField());
      const q = a / b;
      const r = a % b;
      const qBE = toBytesBE(q);
      const rLE = toBytesLE(r);
      h = foldLenBytes(h, qBE);
      h = foldLenBytes(h, rLE);
      outBytes += qBE.length + rLE.length;
    } else if (op === 2) {
      const base = fromBytesBE(readField());
      const exp = fromBytesBE(readField());
      const mod = fromBytesBE(readField());
      const outBE = toBytesBE(modPow(base, exp, mod));
      h = foldLenBytes(h, outBE);
      outBytes += outBE.length;
    } else if (op === 3) {
      const a = fromBytesBE(readField());
      const b = fromBytesBE(readField());
      const gLE = toBytesLE(bigGcd(a, b));
      const sBE = toBytesBE(bigSqrt(a));
      h = foldLenBytes(h, gLE);
      h = foldLenBytes(h, sBE);
      outBytes += gLE.length + sBE.length;
    } else if (op === 4) {
      const decStr = readField().toString("ascii");
      const hexStr = readField().toString("ascii");
      const d = BigInt(decStr);
      const x = BigInt("0x" + hexStr);
      const sumHex = Buffer.from((d + x).toString(16), "ascii");
      const prodDec = Buffer.from((d * x).toString(10), "ascii");
      h = foldLenBytes(h, sumHex);
      h = foldLenBytes(h, prodDec);
      outBytes += sumHex.length + prodDec.length;
    } else if (op === 5) {
      const x = fromSignedBytesBE(readField());
      const y = fromSignedBytesBE(readField());
      const sLE = toSignedBytesLE(x + y);
      const pBE = toSignedBytesBE(x * y);
      const q = x / y; // JS BigInt / and % are truncating toward zero (matches num-bigint div_rem!)
      const r = x % y;
      const qLE = toSignedBytesLE(q);
      const rBE = toSignedBytesBE(r);
      const bxLE = toSignedBytesLE((x & y) ^ (~y));
      h = foldLenBytes(h, sLE);
      h = foldLenBytes(h, pBE);
      h = foldLenBytes(h, qLE);
      h = foldLenBytes(h, rBE);
      h = foldLenBytes(h, bxLE);
      outBytes += sLE.length + pBE.length + qLE.length + rBE.length + bxLE.length;
    } else {
      return { checksum: REJECTED, ops, outBytes };
    }
    ops++;
  }
  if (pos !== data.length || (expectedOps !== 0 && (ops !== expectedOps || outBytes !== expectedOut))) {
    return { checksum: REJECTED, ops, outBytes };
  }
  h = mix(h, ops);
  h = mix(h, outBytes);
  if (h === REJECTED) h ^= 1n;
  return { checksum: h, ops, outBytes };
}

function buildBundle(records) {
  const body = Buffer.concat(records);
  const placeholder = Buffer.alloc(16);
  placeholder.write("BINT", 0, "ascii");
  placeholder.writeUInt32LE(records.length, 4);
  placeholder.writeUInt32LE(0, 8);
  placeholder.writeUInt32LE(0, 12);
  const pass1 = evalOracle(Buffer.concat([placeholder, body]));
  const hdr = Buffer.alloc(16);
  hdr.write("BINT", 0, "ascii");
  hdr.writeUInt32LE(records.length, 4);
  hdr.writeUInt32LE(pass1.ops, 8);
  hdr.writeUInt32LE(pass1.outBytes, 12);
  const full = Buffer.concat([hdr, body]);
  const verify = evalOracle(full);
  return { buf: full, ...verify };
}

function generateFixture() {
  const rng = mulberry32(0x3130cafe);
  const records = [];

  // 1. MUL_KARATSUBA (10 records: 256, 512, 1024, 2048, 3072, 4096 bits)
  for (const [ba, bb] of [
    [32, 32], [64, 64], [128, 128], [192, 192],
    [256, 256], [256, 256], [384, 256], [384, 384],
    [512, 512], [512, 512],
  ]) {
    records.push(encRec(0, [randBytes(rng, ba), randBytes(rng, bb)]));
  }

  // 2. DIV_REM_KNUTH (10 records: 512..4096 bits divided by 192..1024 bits)
  for (const [ba, bb] of [
    [64, 24], [128, 48], [128, 64], [256, 64], [256, 128],
    [384, 96], [384, 160], [512, 128], [512, 200], [512, 256],
  ]) {
    records.push(encRec(1, [randBytes(rng, ba), randBytes(rng, bb, true, true)]));
  }

  // 3. MODPOW_RSA (8 records: 256/512/1024-bit odd RSA & even CRT moduli)
  const modSpecs = [
    { bytes: 32, expBytes: 32, odd: true, shift: 0 },
    { bytes: 32, expBytes: 32, odd: false, shift: 24 },
    { bytes: 64, expBytes: 3, odd: true, shift: 0 },   // e ~ 2^16..2^24 RSA public
    { bytes: 64, expBytes: 64, odd: true, shift: 0 },  // 512-bit full exponent
    { bytes: 64, expBytes: 48, odd: false, shift: 65 }, // 512-bit even CRT (>1 limb 2^k)
    { bytes: 128, expBytes: 3, odd: true, shift: 0 },  // 1024-bit RSA public
    { bytes: 128, expBytes: 64, odd: true, shift: 0 }, // 1024-bit 512-bit exp
    { bytes: 128, expBytes: 128, odd: true, shift: 0 },// 1024-bit full RSA private
  ];
  for (const sp of modSpecs) {
    const base = randBigUintBE(rng, sp.bytes, false, 0);
    const exp = randBigUintBE(rng, sp.expBytes, true, 0);
    const mod = randBigUintBE(rng, sp.bytes, sp.odd, sp.shift);
    records.push(encRec(2, [base, exp, mod]));
  }

  // 4. GCD_SQRT (8 records: 256..2048 bits, mix of shared-factor and coprime)
  for (let i = 0; i < 8; i++) {
    const sz = [32, 64, 96, 128, 128, 192, 256, 256][i];
    if (i % 2 === 0) {
      const f = fromBytesBE(randBigUintBE(rng, Math.max(16, sz >> 2), true, 0));
      const a = fromBytesBE(randBigUintBE(rng, sz - (sz >> 2), false, 0)) * f;
      const b = fromBytesBE(randBigUintBE(rng, sz - (sz >> 2), false, 0)) * f;
      records.push(encRec(3, [toBytesBE(a), toBytesBE(b)]));
    } else {
      records.push(encRec(3, [randBigUintBE(rng, sz, true, 0), randBigUintBE(rng, sz, true, 0)]));
    }
  }

  // 5. RADIX_ROUNDTRIP (6 records: 256..1024-bit decimal & hex strings)
  for (const sz of [32, 48, 64, 80, 96, 128]) {
    const a = fromBytesBE(randBigUintBE(rng, sz, false, 0));
    const b = fromBytesBE(randBigUintBE(rng, sz, false, 0));
    records.push(encRec(4, [Buffer.from(a.toString(10), "ascii"), Buffer.from(b.toString(16), "ascii")]));
  }

  // 6. SIGNED_TWOS_COMPLEMENT (6 records: 256..1024-bit all sign quadrants)
  const signPairs = [[1n, 1n], [1n, -1n], [-1n, 1n], [-1n, -1n], [-1n, 1n], [1n, -1n]];
  const signedSizes = [32, 48, 64, 80, 96, 128];
  for (let i = 0; i < 6; i++) {
    const [sx, sy] = signPairs[i];
    const x = sx * fromBytesBE(randBigUintBE(rng, signedSizes[i], false, 0));
    const y = sy * fromBytesBE(randBigUintBE(rng, Math.max(16, signedSizes[i] >> 1), true, 0));
    records.push(encRec(5, [toSignedBytesBE(x), toSignedBytesBE(y)]));
  }

  return buildBundle(records);
}

// Also compute a tiny 6-record smoke fixture (1 per op) for Blood VM unit parity check!
function generateSmoke() {
  const recs = [
    // op 0: MUL
    encRec(0, [toBytesLE(0x123456789abcdef01122334455667788n), toBytesLE(0xfedcba98765432109988776655443322n)]),
    // op 1: DIV_REM
    encRec(1, [toBytesLE((1n << 160n) + 0xdeadbeefcafebaben), toBytesLE(0x123456789abcdef1n)]),
    // op 2: MODPOW (even CRT modulus!)
    encRec(2, [toBytesBE(0x77777777777777777777n), toBytesBE(12345n), toBytesBE((1n << 72n) * 97n)]),
    // op 3: GCD_SQRT
    encRec(3, [toBytesBE(123456789012345678901234567890n), toBytesBE(987654321098765432109876543210n)]),
    // op 4: RADIX
    encRec(4, [Buffer.from("987654321098765432109876543210", "ascii"), Buffer.from("deadbeefcafebabe0123456789abcdef", "ascii")]),
    // op 5: SIGNED
    encRec(5, [toSignedBytesBE(-0x80000000000000000000000000000001n), toSignedBytesBE(0x123456789abcdef01n)]),
  ];
  return buildBundle(recs);
}

const here = dirname(fileURLToPath(import.meta.url));
const outPath = join(here, "fixture.bin");
const mainRes = generateFixture();
writeFileSync(outPath, mainRes.buf);
const sha = createHash("sha256").update(mainRes.buf).digest("hex");
console.log(`fixture.bin: ${mainRes.buf.length} bytes, ops=${mainRes.ops}, out_bytes=${mainRes.outBytes}`);
console.log(`SHA-256: ${sha}`);
console.log(`Oracle checksum: 0x${mainRes.checksum.toString(16).padStart(16, "0")} (${mainRes.checksum.toString(10)})`);

const smoke = generateSmoke();
console.log(`smoke: ${smoke.buf.length} bytes, ops=${smoke.ops}, out_bytes=${smoke.outBytes}`);
console.log(`Smoke checksum: 0x${smoke.checksum.toString(16).padStart(16, "0")} (${smoke.checksum.toString(10)})`);
console.log(`Smoke hex: ${smoke.buf.toString("hex")}`);

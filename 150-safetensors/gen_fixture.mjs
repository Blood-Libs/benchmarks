#!/usr/bin/env node
// Deterministic fixture generator and independent wire-format oracle for 150-safetensors.
// Generates 6 length-prefixed (u32 BE) realistic LLM checkpoint .safetensors shards
// (~240 KiB total, 240 tensors across 32 transformer layers + embeddings/norms/masks)
// mixing F32, F16, BF16, F8_E4M3, I32, U8, and BOOL, with alphabetically sorted tensor
// names and deterministic payloads. Zero Math.random(), zero Date.now().

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_PATH = path.join(__dirname, "fixture.bin");

const FNV_PRIME = 0x0100000001b3n;
const FNV_OFFSET = 0xcbf29ce484222325n;
const MASK64 = 0xffffffffffffffffn;
const REJECTED = 0xdeadbeefdeadbeefn;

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

// Deterministic SplitMix64 PRNG
function makeRng(seed) {
  let s = BigInt(seed) & MASK64;
  return () => {
    s = (s + 0x9e3779b97f4a7c15n) & MASK64;
    let z = s;
    z = ((z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n) & MASK64;
    z = ((z ^ (z >> 27n)) * 0x94d049bb133111ebn) & MASK64;
    return (z ^ (z >> 31n)) & MASK64;
  };
}

const DTYPE_INFO = {
  BOOL: { bits: 8, tag: 0 },
  F4: { bits: 4, tag: 1 },
  F6_E2M3: { bits: 6, tag: 2 },
  F6_E3M2: { bits: 6, tag: 3 },
  U8: { bits: 8, tag: 4 },
  I8: { bits: 8, tag: 5 },
  F8_E5M2: { bits: 8, tag: 6 },
  F8_E4M3: { bits: 8, tag: 7 },
  F8_E8M0: { bits: 8, tag: 8 },
  F8_E4M3FNUZ: { bits: 8, tag: 9 },
  F8_E5M2FNUZ: { bits: 8, tag: 10 },
  I16: { bits: 16, tag: 11 },
  U16: { bits: 16, tag: 12 },
  F16: { bits: 16, tag: 13 },
  BF16: { bits: 16, tag: 14 },
  I32: { bits: 32, tag: 15 },
  U32: { bits: 32, tag: 16 },
  F32: { bits: 32, tag: 17 },
  C64: { bits: 64, tag: 18 },
  F64: { bits: 64, tag: 19 },
  I64: { bits: 64, tag: 20 },
  U64: { bits: 64, tag: 21 },
};

function byteLen(dtype, shape) {
  let n = 1;
  for (const d of shape) n *= d;
  const bits = n * DTYPE_INFO[dtype].bits;
  if (bits % 8 !== 0) throw new Error(`Misaligned ${dtype} shape=${shape}`);
  return bits / 8;
}

function makePayload(rng, dtype, shape) {
  const len = byteLen(dtype, shape);
  const buf = Buffer.alloc(len);
  let i = 0;
  while (i < len) {
    const r = rng();
    for (let k = 0; k < 8 && i < len; k++, i++) {
      let b = Number((r >> BigInt(k * 8)) & 0xffn);
      if (dtype === "BOOL") b = b & 1;
      buf[i] = b;
    }
  }
  return buf;
}

function buildSafetensorsShard(tensors, metadata) {
  // Sort tensor names alphabetically by UTF-8 byte order (matching UTF-8 lexicographic cmp)
  const sorted = [...tensors].sort((a, b) =>
    Buffer.compare(Buffer.from(a.name, "utf8"), Buffer.from(b.name, "utf8"))
  );

  // Assign contiguous offsets starting at 0 in sorted name order
  const headerObj = {};
  if (metadata && Object.keys(metadata).length > 0) {
    const sortedMeta = {};
    for (const k of Object.keys(metadata).sort((a, b) =>
      Buffer.compare(Buffer.from(a, "utf8"), Buffer.from(b, "utf8"))
    )) {
      sortedMeta[k] = metadata[k];
    }
    headerObj.__metadata__ = sortedMeta;
  }

  let offset = 0;
  const payloads = [];
  for (const t of sorted) {
    const len = t.data.length;
    headerObj[t.name] = {
      dtype: t.dtype,
      shape: t.shape,
      data_offsets: [offset, offset + len],
    };
    offset += len;
    payloads.push(t.data);
  }

  let headerBytes = Buffer.from(JSON.stringify(headerObj), "utf8");
  const rem = headerBytes.length % 8;
  const pad = rem === 0 ? 0 : 8 - rem;
  if (pad > 0) {
    headerBytes = Buffer.concat([headerBytes, Buffer.alloc(pad, 0x20)]);
  }

  const lenBuf = Buffer.alloc(8);
  lenBuf.writeBigUInt64LE(BigInt(headerBytes.length), 0);
  return Buffer.concat([lenBuf, headerBytes, ...payloads]);
}

function buildShardSpecs(rng) {
  const shards = [];
  // 6 shards covering 32 Transformer layers (layers 0..31) + embeddings/norms/lm_head/quant scales.
  // Each shard has exactly 40 tensors -> 240 tensors total, ~240 KiB overall.
  const layerRanges = [
    [0, 5],   // shard 0: layers 0..4 + model.embed_tokens
    [5, 10],  // shard 1: layers 5..9
    [10, 16], // shard 2: layers 10..15
    [16, 21], // shard 3: layers 16..20
    [21, 27], // shard 4: layers 21..26
    [27, 32], // shard 5: layers 27..31 + model.norm + lm_head
  ];

  // Exactly 40 tensors per shard across realistic LLM parameter templates
  for (let s = 0; s < 6; s++) {
    const [lStart, lEnd] = layerRanges[s];
    const tensors = [];
    const add = (name, dtype, shape) => {
      tensors.push({ name, dtype, shape, data: makePayload(rng, dtype, shape) });
    };

    if (s === 0) {
      add("model.embed_tokens.weight", "BF16", [24, 24]);
      add("model.embed_tokens.scale", "F32", [32]);
      add("model.rotary_emb.inv_freq", "F32", [32]);
      add("model.vocab_mask", "BOOL", [128]);
      add("model.token_type_ids", "I32", [32]);
    }
    if (s === 5) {
      add("lm_head.weight", "F16", [24, 24]);
      add("lm_head.scale", "F32", [32]);
      add("model.norm.weight", "F32", [64]);
      add("model.norm.bias", "F32", [64]);
      add("model.output_quant.zero_point", "U8", [64]);
    }

    // Per-layer projections (6..7 tensors per layer to hit exactly 40 per shard, ~240 KiB total)
    const numLayers = lEnd - lStart;
    const perLayerTemplates = [
      { suffix: "self_attn.q_proj.weight", dtype: "BF16", shape: [24, 24] },
      { suffix: "self_attn.k_proj.weight", dtype: "F16", shape: [24, 20] },
      { suffix: "self_attn.v_proj.weight", dtype: "F16", shape: [24, 20] },
      { suffix: "self_attn.o_proj.weight", dtype: "F8_E4M3", shape: [32, 24] },
      { suffix: "mlp.gate_proj.weight", dtype: "BF16", shape: [24, 24] },
      { suffix: "mlp.up_proj.weight", dtype: "F8_E4M3", shape: [32, 24] },
      { suffix: "mlp.down_proj.weight", dtype: "F32", shape: [16, 12] },
      { suffix: "input_layernorm.weight", dtype: "F32", shape: [64] },
      { suffix: "post_attention_layernorm.weight", dtype: "F32", shape: [64] },
      { suffix: "self_attn.q_proj.weight_scale_inv", dtype: "F32", shape: [8, 4] },
      { suffix: "mlp.gate_proj.quant_state", dtype: "U8", shape: [64] },
      { suffix: "self_attn.causal_mask", dtype: "BOOL", shape: [16, 16] },
      { suffix: "mlp.router_indices", dtype: "I32", shape: [32] },
    ];

    // Fill layers so each shard reaches exactly 40 tensors
    const targetPerShard = 40;
    const remaining = targetPerShard - tensors.length;
    const basePerLayer = Math.floor(remaining / numLayers);
    let extra = remaining % numLayers;

    for (let l = lStart; l < lEnd; l++) {
      const kCount = basePerLayer + (extra > 0 ? 1 : 0);
      if (extra > 0) extra--;
      const layerPrefix = `model.layers.${l}`;
      for (let k = 0; k < kCount; k++) {
        const tpl = perLayerTemplates[k % perLayerTemplates.length];
        // Vary dtype slightly across layers to keep broad dtype coverage in every shard
        let dt = tpl.dtype;
        let shp = tpl.shape;
        if (k === 6 && l % 3 === 1) {
          dt = "U8";
          shp = [32, 16];
        } else if (k === 6 && l % 3 === 2) {
          dt = "I32";
          shp = [16, 8];
        } else if (k === 7 && l % 4 === 3) {
          dt = "BOOL";
          shp = [16, 8];
        }
        add(`${layerPrefix}.${tpl.suffix}`, dt, shp);
      }
    }

    if (tensors.length !== targetPerShard) {
      throw new Error(`Shard ${s} expected ${targetPerShard} tensors, got ${tensors.length}`);
    }

    const metadata = {
      architecture: "LlamaForCausalLM",
      dtype: "mixed_bf16_f16_fp8_f32",
      format: "pt",
      quantization: "fp8_e4m3_blockwise",
      shard: `${s + 1}_of_6`,
      version: "0.8.0",
    };

    shards.push(buildSafetensorsShard(tensors, metadata));
  }

  return shards;
}

// Independent JS wire oracle implementing the exact one_call(data) fold
function oracleOneCall(data) {
  let pos = 0;
  let h = FNV_OFFSET;
  let shardCount = 0;
  let totalTensors = 0;

  while (pos < data.length) {
    if (data.length - pos < 4) return REJECTED;
    const shardLen = data.readUInt32BE(pos);
    pos += 4;
    if (shardLen === 0 || shardLen > data.length - pos) return REJECTED;
    const shard = data.subarray(pos, pos + shardLen);
    pos += shardLen;

    if (shard.length < 8) return REJECTED;
    const headerLen = Number(shard.readBigUInt64LE(0));
    if (headerLen === 0 || headerLen > 100_000_000 || 8 + headerLen > shard.length) {
      return REJECTED;
    }
    const headerBytes = shard.subarray(8, 8 + headerLen);
    if (headerBytes[0] !== 0x7b) return REJECTED;
    const headerObj = JSON.parse(headerBytes.toString("utf8"));
    const dataSection = shard.subarray(8 + headerLen);

    const entries = [];
    for (const [k, v] of Object.entries(headerObj)) {
      if (k === "__metadata__") continue;
      entries.push([k, v]);
    }
    if (entries.length === 0) return REJECTED;

    // Validate exact contiguity
    const byOff = [...entries].sort((a, b) => {
      const [as, ae] = a[1].data_offsets;
      const [bs, be] = b[1].data_offsets;
      return as !== bs ? as - bs : ae - be;
    });
    let cursor = 0;
    for (const [, info] of byOff) {
      const [s, e] = info.data_offsets;
      if (s !== cursor || e < s) return REJECTED;
      if (e - s !== byteLen(info.dtype, info.shape)) return REJECTED;
      cursor = e;
    }
    if (cursor !== dataSection.length) return REJECTED;

    // Sort names lexicographically by UTF-8 bytes
    entries.sort((a, b) =>
      Buffer.compare(Buffer.from(a[0], "utf8"), Buffer.from(b[0], "utf8"))
    );

    h = mix(h, entries.length);
    for (const [name, info] of entries) {
      const nameBytes = Buffer.from(name, "utf8");
      h = mix(h, nameBytes.length);
      h = foldBytes(h, nameBytes);
      h = mix(h, DTYPE_INFO[info.dtype].tag);
      h = mix(h, info.shape.length);
      for (const dim of info.shape) {
        h = mix(h, dim);
      }
      const [s, e] = info.data_offsets;
      const slice = dataSection.subarray(s, e);
      const blen = slice.length;
      h = mix(h, blen);
      if (blen <= 32) {
        h = foldBytes(h, slice);
      } else {
        h = foldBytes(h, slice.subarray(0, 16));
        h = foldBytes(h, slice.subarray(blen - 16, blen));
        for (let idx = 16; idx < blen - 16; idx += 16) {
          h = mix(h, slice[idx]);
        }
      }
      totalTensors++;
    }
    shardCount++;
  }

  if (shardCount === 0 || pos !== data.length) return REJECTED;
  h = mix(h, shardCount);
  h = mix(h, totalTensors);
  return h;
}

const rng = makeRng(0x5afe_7e15_0150_2026n);
const shards = buildShardSpecs(rng);
const parts = [];
for (const sh of shards) {
  const prefix = Buffer.alloc(4);
  prefix.writeUInt32BE(sh.length, 0);
  parts.push(prefix, sh);
}
const fixture = Buffer.concat(parts);
fs.writeFileSync(OUT_PATH, fixture);

const sha256 = crypto.createHash("sha256").update(fixture).digest("hex");
const checksum = oracleOneCall(fixture);
console.log(`Wrote ${OUT_PATH}`);
console.log(`Bytes:    ${fixture.length} (${(fixture.length / 1024).toFixed(2)} KiB)`);
console.log(`Shards:   ${shards.length} (${shards.map((s) => s.length).join(", ")} B)`);
console.log(`SHA-256:  ${sha256}`);
console.log(`Checksum: 0x${checksum.toString(16).padStart(16, "0")} (${checksum.toString(10)})`);

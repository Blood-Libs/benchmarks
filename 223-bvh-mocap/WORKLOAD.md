# 223-bvh-mocap Benchmark Workload (Biovision Hierarchy `.bvh` 3D Motion Capture Parsing)

## Libraries Compared
- **Blood:** `bvh_mocap` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) —
  single-pass zero-allocation streaming parser (`bvh_mocap.BvhStream` +
  `bvh_mocap.FrameCursor`) backed by Clinger's exact `f64` ASCII float scanner
  (`float_fast.blood`), streaming all 26 joints, 5 `End Site`s, 81 channels, and
  38,880 motion scalars with **0 heap allocations** across the entire `one_call`
  over the 253.96 KiB `fixture.bin` (proven by `@budget(max_heap_allocs: 0)` in
  the Blood BIR VM).
- **Rust:** `bvh_anim` `0.4.0` (`burtonageo/bvh_anim`, MIT, ~46.7K downloads on
  crates.io, `default-features = false` keeping optional C-API features `ffi`,
  `bindings`, and `ctests` disabled) — `bvh_anim::from_bytes(data)` traversing
  every `Joint`/`JointData` (`is_root`, `parent_index`, `name`, `offset`,
  `channels`, `end_site`), `num_frames`, `num_channels`, `frame_time`, and every
  `Frame` (`frame.as_slice()` -> `&[f32]`) in `bvh.frames()`.

## Fixture (`fixture.bin`)
Deterministic dense humanoid Biovision Hierarchy (`.bvh`) motion capture file
(**260,058 bytes / 253.96 KiB**, SHA-256
`3a20b410cb8fd9bea527b244feb1be4172c72efceaf99a74ca60d3951a655b3d`, verified 2×
identical via `gen_fixture.mjs` using a fixed-seed Mulberry32 PRNG):

- **Skeleton (`HIERARCHY`):** 26 realistic humanoid joints (`Hips` root + spine/neck/head,
  left/right collar-shoulder-elbow-forearm-wrist-hand, left/right hip-knee-ankle-toe)
  with **5 terminal `End Site`s** (`Head`, `LeftHand`, `RightHand`, `LeftToe`, `RightToe`).
- **Channels:** `6` channels on `Hips` (`Xposition Yposition Zposition Zrotation Xrotation Yrotation`)
  + `3` rotational channels (`Zrotation Xrotation Yrotation`) on each of the 25 child joints
  = **81 channels/frame**.
- **Motion (`MOTION`):** **480 frames** at 120 Hz (`Frame Time: 0.0083333`) totaling
  **38,880 ASCII float motion values**.
- **Exact Float Parity:** Every `OFFSET`, `End Site` offset, and motion channel value is
  an exact multiple of `0.125` (`1/8`), which is represented with zero rounding error in
  both IEEE-754 `f32` (used by `bvh_anim 0.4.0`) and `f64` (used by `bvh_mocap`).

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`,
`REJECTED = 0xdeadbeefdeadbeef`.
Tags: `TAG_JOINT = 0x11`, `TAG_CHAN = 0x22`, `TAG_ENDSITE = 0x33`, `TAG_MOTION = 0x44`.
Quantizer: `q8(v) = ((v * 8.0).round() as i64) as u64` (two's-complement bit-preserving wrap).

1. Parse the `.bvh` byte buffer; return `REJECTED` on any parse error or empty hierarchy.
2. For each joint in hierarchy pre-order:
   - `h = mix(h, TAG_JOINT)`
   - `h = mix(h, is_root ? 1 : 0)`
   - `h = mix(h, parent_index.map(|p| p + 1).unwrap_or(0))`
   - `h = mix(h, name.len())`; `h = fold_bytes(h, name)`
   - `h = mix(mix(mix(h, q8(offset.x)), q8(offset.y)), q8(offset.z))`
   - `h = mix(h, channels.len())`
   - For each channel `ch`:
     - `h = mix(mix(mix(h, TAG_CHAN), chan_code(ch.channel_type)), ch.motion_index)`
   - If `end_site` is present:
     - `h = mix(mix(mix(mix(h, TAG_ENDSITE), q8(es.x)), q8(es.y)), q8(es.z))`
   - Else:
     - `h = mix(h, 0)`
3. Fold `MOTION` header & values:
   - `h = mix(mix(mix(h, TAG_MOTION), num_frames), num_channels)`
   - `h = mix(h, ft_us)` where `ft_us = round(frame_time * 1e6)` (`8333` for `0.0083333`)
   - For each frame `0..num_frames` and each channel `0..num_channels`:
     - `h = mix(h, q8(val))`
4. Finalize:
   - Verify `value_count == num_frames * num_channels` and `total_channels == num_channels`.
   - `h = mix(mix(h, joint_count), value_count)` (flip bit 0 if `h == REJECTED`).

Independent literal `bvh_anim 0.4.0` JS oracle and full-fixture Blood BIR VM
(`@budget(max_heap_allocs: 0)`) verified checksum (`one_call(fixture.bin)`):
- Hex: `0xdcea9c274cbf02fc`
- Dec: `15918707525499683580`

## WASM32 Compatibility (`0` Host Imports)
- **Blood `bvh_mocap`:** `caps: []`, `0 unsafe`, zero external dependencies — compiles
  freestanding to `wasm32-unknown-unknown` with **0 host imports**.
- **Rust `bvh_anim 0.4.0` (`default-features = false`):** Optional C-API features
  (`ffi`, `bindings`, `ctests` -> `cfile`, `libc`, `cbindgen`, `cc`) are disabled by
  default; `build.rs` compiles to an empty `fn main() {}`. All active dependencies
  (`bstr 0.1`, `lexical 2.1`, `mint 0.5`, `num-traits 0.2`, `smallvec 0.6`) are pure
  Rust, and `bvh_anim::from_bytes` runs solely over `std::io::Cursor<&[u8]>` with zero
  OS/FS/clock/RNG syscalls -> compiles freestanding to `wasm32-unknown-unknown` with
  **0 host imports**.
- **Note on upstream crates.io `0.4.0` vs GitHub `master`:** crates.io `0.4.0`
  (commit `33ad55f0898d9d81d5226e7e0a8276bee6be7d6a`) exposes `joint.data()` (`JointData`
  with `mint::Vector3<f32>` offsets) and `bvh.num_frames()`, whereas repository `master`
  (`295a50ec70f55ef1335bafe97cf75cdd95d9029e`, still version `0.4.0` unpublished) made
  `JointData` `pub(crate)` and replaced `mint::Vector3` with `[f32; 3]`. This benchmark
  pins the published crates.io `bvh_anim = "0.4.0"` release and targets its exact public API.

# Benchmark Workload — `325-chacha20poly1305` (`chacha20poly1305` vs `chacha20poly1305 0.11.0`)

## What It Measures

End-to-end authenticated encryption and decryption throughput + packet-setup
latency across realistic TLS, WireGuard, and encrypted-storage packet sizes for
**both** **`ChaCha20Poly1305`** (RFC 8439, 96-bit nonce) and
**`XChaCha20Poly1305`** (draft-irtf-cfrg-xchacha, 192-bit nonce via HChaCha20):

Each `one_call(fixture.bin)` executes **244 AEAD packet round-trips** (~2.00 MiB
encrypted + ~2.00 MiB decrypted = **~4.00 MiB** total AEAD throughput, plus **41
tampered-input rejection checks**):

| Packet Profile | Size | `ChaCha20Poly1305` | `XChaCha20Poly1305` | Total Payload |
|---|---:|---:|---:|---:|
| Small control / WireGuard handshake | 64 B | 32 | 32 | 4,096 B |
| Exact 4-block SIMD boundary | 256 B | 24 | 24 | 12,288 B |
| IP / WireGuard MTU frame | 1,400 B | 24 | 24 | 67,200 B |
| Disk / database page | 4,096 B | 16 | 16 | 131,072 B |
| TLS 1.3 maximum record | 16,384 B | 16 | 16 | 524,288 B |
| Bulk streaming / storage chunk | 65,536 B | 10 | 10 | 1,310,720 B |
| **Total per `one_call`** | — | **122** | **122** | **2,049,664 B** (~2.0 MiB × 2 enc/dec) |

For every record:
1. Copies the deterministic plaintext slice into a single pre-allocated scratch
   buffer (zero heap allocations inside the hot loop).
2. Runs **in-place detached encryption** with the record's key (cycling 4
   distinct 256-bit keys), unique nonce, and varied AAD (`0`, `12`, `13`, `16`,
   `28`, or `48` bytes).
3. Folds **100% of the ciphertext bytes** (in 8-byte little-endian `u64` words)
   and both 64-bit halves of the **16-byte Poly1305 tag** into the FNV-1a
   accumulator.
4. On every 6th record (41 records total), runs an **authenticate-before-decrypt
   tamper rejection test** cycling across:
   - `tamper_kind == 1`: single-bit flip in the 16-byte tag (`0x11`),
   - `tamper_kind == 2`: single-bit flip in AAD (`0x22`),
   - `tamper_kind == 3`: single-bit flip in the midpoint ciphertext byte (`0x33`),
   verifying decryption returns `Err` and folding the error flag into FNV-1a.
5. Runs **in-place detached decryption** with the clean tag/AAD/ciphertext,
   verifies **exact byte-for-byte plaintext recovery** (returning `REJECTED` on
   any mismatch or tamper leak), and folds **100% of the recovered plaintext**
   and record metadata into FNV-1a.

## Fixture Format (`fixture.bin`)

Generated deterministically by `gen_fixture.mjs` (zero `Math.random()`, zero
timestamps):

- **Size:** `140,976` bytes (`16` B header + `128` B keys + `9,760` B record
  table + `131,072` B payload/AAD pool)
- **SHA-256:** `7b949749314bd13ab371dc12d7de6bb9f441ca5a6c1581defbb1b09ff332fe71`
- **Header (16 B):**
  - `0..4`: ASCII magic `"CP11"`
  - `4..8`: `u32` LE `num_keys` (`4`)
  - `8..12`: `u32` LE `record_count` (`244`)
  - `12..16`: `u32` LE `pool_len` (`131072`)
- **Keys (`16..144`):** 4 × 32-byte keys from SplitMix64 (`seed = 0x534e495045520325`).
- **Record Table (`144..9904`):** 244 × 40-byte descriptors (`alg`, `key_idx`,
  `tamper_kind`, `aad_len`, `pt_len`, `pt_off`, `aad_off`, `nonce[24]`).
- **Payload/AAD Pool (`9904..140976`):** 128 KiB deterministic SplitMix64 stream.

## Checksum Formula (FNV-1a 64-bit)

Starting from `h = 0xcbf29ce484222325` (`FNV_OFFSET`) with `P = 0x0100000001b3`:
- `mix(h, v) = (h ^ v).wrapping_mul(P)`
- `fold_words(h, slice)`: folds every 8-byte little-endian `u64` word via `mix`,
  followed by any trailing `< 8` bytes as `u64`.
- Per record: `fold_words(ct)` → `mix(tag_lo)` → `mix(tag_hi)` → optional tamper
  rejection tag (`0x11` / `0x22` / `0x33`) → `fold_words(recovered_pt)` →
  `mix((alg << 24) | (tamper_kind << 16) | aad_len)` → `mix(pt_len)`.
- Epilogue: `mix(record_count)` → `mix(pool_len)`.
- Independent OpenSSL + HChaCha20 oracle `one_call(fixture.bin)`:
  **`12780973337700245421`** (`0xb15f2388bd5c9fad`).
- Independent OpenSSL + HChaCha20 oracle `one_call(smoke_13rec)`:
  **`8931288237560997483`** (`0x7bf24f550272a66b`).

## Implementation & Fairness Notes

- **Rust (`chacha20poly1305 = "=0.11.0"`, `default-features = false, features = ["alloc"]`):**
  - Uses `aead 0.6` `AeadInOut::encrypt_inout_detached` / `decrypt_inout_detached`
    with `InOutBuf::from(&mut *buf)` for zero-alloc detached in-place AEAD
    identical to Blood's `encrypt_in_place_detached` / `decrypt_in_place_detached`.
  - Disables `getrandom` (`default-features = false`) so the crate compiles
    `#![no_std]`-clean and 100% freestanding on `wasm32-unknown-unknown` with
    **0 host imports**.
  - On native x86-64, upstream `chacha20 0.10` / `poly1305 0.9` include runtime
    SIMD dispatch (`cpufeatures` AVX2/SSE2); on `wasm32-unknown-unknown`, both
    sides run with `+simd128` enabled.
- **Blood (`chacha20poly1305 0.1.0`):**
  - `caps: []`, `0 unsafe`, `0` external dependencies, portable 4-block
    transposed `simd<u32, 4>` ChaCha20 + 1-block row-SIMD tail/OTK/HChaCha20 +
    constant-time radix-2^44 (`std.u64.mul_hi`) Poly1305.
  - Compiles 100% freestanding on `wasm32-unknown-unknown` with **0 host imports**.

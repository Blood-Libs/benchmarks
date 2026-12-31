# Benchmark Workload — `334-aes-gcm-siv` (`aes_gcm_siv` vs `aes-gcm-siv 0.12.1`)

## What It Measures

End-to-end RFC 8452 Nonce-Misuse-Resistant AEAD encryption, decryption,
per-nonce key derivation, POLYVAL authentication, and tamper-rejection across
realistic packet and record sizes for **both** **`Aes128GcmSiv`** and
**`Aes256GcmSiv`**:

Each `one_call(fixture.bin)` executes **208 AEAD packet round-trips**
(`596,672` B encrypted + `596,672` B decrypted = **~1.14 MiB** total AEAD
throughput, plus **35 tampered-input rejection checks**):

| Packet Profile | Size | `Aes128GcmSiv` | `Aes256GcmSiv` | Total Payload |
|---|---:|---:|---:|---:|
| Small control / handshake packet | 64 B | 32 | 32 | 4,096 B |
| Exact 16-block SIMD AES boundary | 256 B | 24 | 24 | 12,288 B |
| Network MTU frame | 1,400 B | 20 | 20 | 56,000 B |
| Disk / database page | 4,096 B | 16 | 16 | 131,072 B |
| TLS / storage record | 16,384 B | 12 | 12 | 393,216 B |
| **Total per `one_call`** | — | **104** | **104** | **596,672 B** (~583 KiB × 2 enc/dec) |

For every record:
1. Copies the deterministic plaintext slice into a pre-allocated scratch buffer
   (`work`) outside the record loop (zero heap allocations in the hot loop).
2. Runs **in-place detached encryption** with the record's key (cycling 4
   distinct keys per variant), unique 96-bit nonce, and varied AAD (`0`, `12`,
   `13`, `16`, `28`, or `48` bytes).
3. Folds **100% of the ciphertext bytes** (in 8-byte little-endian `u64` words)
   and both 64-bit halves of the **16-byte synthetic IV tag** into the FNV-1a
   accumulator.
4. On every 6th record (35 records total), copies ciphertext into a separate
   pre-allocated `tamper_work` buffer and runs a **tamper rejection test**
   cycling across:
   - `tamper_kind == 1`: single-bit flip in the 16-byte tag (`0x11`),
   - `tamper_kind == 2`: single-bit flip in AAD (`0x22`),
   - `tamper_kind == 3`: single-bit flip in the midpoint ciphertext byte (`0x33`),
   verifying decryption returns `Err` and folding the error flag into FNV-1a.
   Using a dedicated `tamper_work` buffer isolates the tamper test from the
   subsequent clean decrypt (RustCrypto re-encrypts the buffer on failure while
   Blood scrubs it to zeros with `volatile_zero_slice`).
5. Runs **in-place detached decryption** on `work` with the clean tag/AAD,
   verifies **exact byte-for-byte plaintext recovery** (returning `REJECTED` on
   any mismatch), and folds **100% of the recovered plaintext** and record
   metadata into FNV-1a.

## Fixture Format (`fixture.bin`)

Generated deterministically by `gen_fixture.mjs` (zero `Math.random()`, zero
timestamps):

- **Size:** `71,504` bytes (`16` B header + `128` B keys + `5,824` B record
  table + `65,536` B payload/AAD pool)
- **SHA-256:** `58039a732475f81916aedeade068d0b2c09a1046ccfba5c7dd846a270fc88cfa`
- **Header (16 B):**
  - `0..4`: ASCII magic `"GS12"`
  - `4..8`: `u32` LE `num_keys` (`4`)
  - `8..12`: `u32` LE `record_count` (`208`)
  - `12..16`: `u32` LE `pool_len` (`65536`)
- **Keys (`16..144`):** 4 × 32-byte keys from SplitMix64 (`seed = 0x534e495045520334`;
  `Aes128GcmSiv` uses bytes `0..16`, `Aes256GcmSiv` uses all `0..32`).
- **Record Table (`144..5968`):** 208 × 28-byte descriptors (`alg`, `key_idx`,
  `tamper_kind`, `aad_len`, `pt_len`, `pt_off`, `aad_off`, `nonce[12]`).
- **Payload/AAD Pool (`5968..71504`):** 64 KiB deterministic SplitMix64 stream.

## Checksum Formula (FNV-1a 64-bit)

Starting from `h = 0xcbf29ce484222325` (`FNV_OFFSET`) with `P = 0x0100000001b3`:
- `mix(h, v) = (h ^ v).wrapping_mul(P)`
- `fold_words(h, slice)`: folds every 8-byte little-endian `u64` word via `mix`,
  followed by any trailing `< 8` bytes as `u64`.
- Per record: `fold_words(ct)` → `mix(tag_lo)` → `mix(tag_hi)` → optional tamper
  rejection flag (`0x11` / `0x22` / `0x33`) → `fold_words(recovered_pt)` →
  `mix((alg << 24) | (tamper_kind << 16) | aad_len)` → `mix(pt_len)`.
- Epilogue: `mix(record_count)` → `mix(pool_len)`.
- Independent OpenSSL AES-ECB + JS POLYVAL RFC 8452 oracle `one_call(fixture.bin)`:
  **`7889675478444022180`** (`0x6d7dc20bddc419a4`).
- Independent OpenSSL AES-ECB + JS POLYVAL RFC 8452 oracle `one_call(smoke_13rec)`:
  **`17702518221893511511`** (`0xf5abfa87e5d7a957`).

## Implementation & Fairness Notes

- **Rust (`aes-gcm-siv = "=0.12.1"`, `default-features = false, features = ["aes", "alloc"]`):**
  - Uses `aead 0.6` `AeadInOut::encrypt_inout_detached` / `decrypt_inout_detached`
    with `InOutBuf::from(&mut *buf)` for zero-alloc detached in-place AEAD
    matching Blood's `encrypt_in_place_detached` / `decrypt_in_place_detached`.
  - Enables `"aes"` (required in `aes-gcm-siv 0.12.1` for `Aes128GcmSiv` /
    `Aes256GcmSiv`) and `"alloc"` while omitting `"getrandom"`, compiling
    `#![no_std]`-clean and 100% freestanding on `wasm32-unknown-unknown` with
    **0 host imports**.
  - On native x86-64, upstream `aes 0.9` / `polyval 0.7` dispatch to hardware
    AES-NI / PCLMULQDQ via `cpufeatures`; on `wasm32-unknown-unknown`, both
    sides compile with `+simd128` (Rust uses portable software `fixslice32` AES
    + BearSSL `bmul64` POLYVAL).
- **Blood (`aes_gcm_siv 0.1.0`):**
  - `caps: []`, `0 unsafe`, `0` external dependencies, constant-time Boyar-Peralta
    bit-sliced 8-block `simd<u8, 16>` / 16-block `simd<u8, 32>` AES + dual-tier
    constant-time BearSSL `bmul64` / 4-block `simd<u8, 32>` `swizzle` POLYVAL.
  - Compiles 100% freestanding on `wasm32-unknown-unknown` with **0 host imports**.

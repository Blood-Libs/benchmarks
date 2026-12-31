# 313-num-bigint Benchmark Workload (Arbitrary-Precision Unsigned & Signed Big Integer Arithmetic)

## Libraries Compared
- **Blood:** `num_bigint` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) —
  64-bit little-endian limb arithmetic with hardware widening multiply (`std.u64.mul_hi`)
  and carry/borrow intrinsics, schoolbook + Karatsuba multiplication/squaring, Möller-Granlund
  2-by-1 single-limb reciprocal division + Knuth Algorithm D, zero-alloc CIOS Montgomery
  sliding-window modular exponentiation + CRT Hensel-lifted even-modulus `modpow`,
  Lehmer/Stein GCD, Newton integer roots, super-radix text conversion (`2..=36`), and
  full two's-complement signed `BigInt` arithmetic & bitwise operations.
- **Rust:** `num-bigint` `0.5.1` (`rust-num/num-bigint`, `MIT OR Apache-2.0`, VCS SHA-1
  `33c59ba44b7bdb09975b38a321b1b88c6a444005`, `#![no_std]` + `alloc`, `default-features = false`),
  paired with `num-integer 0.1` (`default-features = false`) and `num-traits 0.2` (`default-features = false`).

## Fixture (`fixture.bin`)
Deterministic compact `"BINT"` binary bundle (**16,522 bytes / 16.13 KiB**, SHA-256
`565ed8c8326aecc81ab7c22a97aa373dd7fa9d83a967c62ffea72657993f693b`, verified 2× identical
via `gen_fixture.mjs` with Mulberry32 seeded with `0x3130_cafe`):

- **Header (16 bytes):** `"BINT"` magic, `record_count = 48` (u32 LE),
  `expected_ops = 48` (u32 LE), `expected_out_bytes = 20,259` (u32 LE).
- **Records (`48` arbitrary-precision workloads spanning 256-bit to 4096-bit):**
  - **Op 0 — `MUL_KARATSUBA` (10 records, 256..4096 bits):** unsigned LE parse, `a * b` + `a^2`
    (crossing Karatsuba mul/sqr thresholds on 2048-, 3072-, and 4096-bit operands), unsigned LE output.
  - **Op 1 — `DIV_REM_KNUTH` (10 records, 512..4096 ÷ 192..1024 bits):** Knuth Algorithm D
    quotient + remainder, serialized as BE quotient + LE remainder.
  - **Op 2 — `MODPOW_RSA` (8 records, 256/512/1024 bits):** odd RSA-scale public (`e` 24-bit) &
    private (512/1024-bit) exponents (CIOS Montgomery sliding window) plus 256- and 512-bit even
    moduli exercising CRT + Hensel power-of-two splitting.
  - **Op 3 — `GCD_SQRT` (8 records, 256..2048 bits):** shared-factor and coprime Lehmer/Stein GCD
    plus Newton-Raphson integer `sqrt`.
  - **Op 4 — `RADIX_ROUNDTRIP` (6 records, 256..1024 bits):** base-10 and base-16 ASCII parsing,
    sum & product, formatted back to lowercase hex and decimal ASCII strings.
  - **Op 5 — `SIGNED_TWOS_COMPLEMENT` (6 records, 256..1024 bits, all 4 sign quadrants):**
    `from_signed_bytes_be`, signed `+`, `*`, truncating `div_rem`, two's-complement `(x & y) ^ (!y)`,
    and signed LE/BE byte serialization.

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`,
`REJECTED = 0xdeadbeefdeadbeef`.

Every record folds its opcode and every length-prefixed exact output byte slice or radix
string into the running 64-bit FNV-1a accumulator, validates exact stream consumption
(`pos == data.len()`), `ops_done == 48`, and `total_out_bytes == 20,259`, and folds both
counts before returning.

Verified 100% bit-for-bit against the independent JS `BigInt` oracle in `gen_fixture.mjs`
and the Blood BIR VM:
- Full 48-record `fixture.bin` oracle checksum (`seed = 0, iters = 1`):
  - Hex: `0x61ac772e043d6842`
  - Dec: `7038131357196576834`
- Embedded 6-record smoke bundle (1 record per opcode):
  - Hex: `0x3894ec3401622d13`
  - Dec: `4077143270782807315`

## WASM32 Compatibility (`0` Host Imports)
- **Blood `num_bigint` (`v0.1.0`):** `caps: []`, `0 unsafe`, `0` external dependencies —
  compiles directly to freestanding `wasm32-unknown-unknown` with **0 host imports**.
- **Rust `num-bigint 0.5.1`:** `default-features = false` (`#![no_std]` + `alloc`) with
  `num-integer` (`default-features = false`) and `num-traits` (`default-features = false`) —
  compiles 100% freestanding on `wasm32-unknown-unknown` with **0 host imports**.

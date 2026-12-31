# 319-pkcs8-spki Benchmark Workload (RFC 5958 PKCS#8, RFC 5280 SPKI & RFC 7468 PEM DER/PEM Codec)

## What It Measures

End-to-end DER and RFC 7468 PEM decoding, structural validation, algorithm/parameter/key inspection, and canonical DER & PEM re-encoding across all three PKCS#8/SPKI document families plus strict malformed-input rejection:

- **Fixture (`fixture.bin`, `159,052` bytes, deterministic `PK81` container):** `440` records (`400` valid + `40` malformed):
  - **70 × `kind = 0` (`PrivateKeyInfo` DER):** PKCS#8 v1 (RSA-2048, ECDSA P-256, ECDSA P-384, Ed25519) & PKCS#8 v2 `OneAsymmetricKey` with `[1]` IMPLICIT `publicKey` (Ed25519, X25519) — decode DER, fold version/OID/parameters/key/publicKey, re-encode canonically to DER (byte-identical check) and PEM (`PRIVATE KEY`).
  - **70 × `kind = 1` (`PrivateKeyInfo` PEM):** RFC 7468 PEM decode + label verification (`PRIVATE KEY`) + DER parse + field fold + canonical DER & PEM round-trip verification.
  - **70 × `kind = 2` (`SubjectPublicKeyInfo` DER):** RSA-2048, ECDSA P-256/P-384, Ed25519, X25519 SPKI — decode DER, fold OID/parameters/bit string, re-encode to DER (byte-identical check) and PEM (`PUBLIC KEY`).
  - **70 × `kind = 3` (`SubjectPublicKeyInfo` PEM):** RFC 7468 PEM decode + label check (`PUBLIC KEY`) + DER parse + field fold + canonical DER & PEM round-trip verification.
  - **60 × `kind = 4` (`EncryptedPrivateKeyInfo` DER):** PKCS#5 PBES2 (`PBKDF2-HMAC-SHA256`/`SHA512`/`SHA1` + `AES-128-CBC`/`AES-256-CBC`) — decode DER, inspect PBES2 KDF salt/iterations/PRF & cipher IV + ciphertext, re-encode to DER (byte-identical check) and PEM (`ENCRYPTED PRIVATE KEY`).
  - **60 × `kind = 5` (`EncryptedPrivateKeyInfo` PEM):** RFC 7468 PEM decode + label check (`ENCRYPTED PRIVATE KEY`) + DER parse + PBES2 inspection + canonical DER & PEM round-trip verification.
  - **40 × `kind = 6` (Malformed DER & PEM):** truncated/indefinite/non-minimal DER, invalid PKCS#8 versions (`2`), V1-with-publicKey / V2-missing-publicKey mismatches, invalid BIT STRING `unused_bits`, empty OIDs, wrong PEM labels, mismatched boundaries, bad Base64 characters/padding, unsupported PBES2 KDFs, and wrong IV lengths — every malformed record must fail strictly. (Note: Blood `pkcs8_spki` also strictly enforces X.690 §8.19.2 non-minimal OID subidentifier rejection and X.690 §11.2.2 zero-padding BIT STRING checks, which upstream `const-oid 0.10.3` / `der 0.8.3` accept leniently; those stricter checks are covered in the library's unit tests rather than the cross-engine fixture.)

## Checksum Formula (FNV-1a 64-bit, Wrapping `u64`)

- `FNV_PRIME = 0x0100_0000_01b3`, `FNV_OFFSET = 0xcbf2_9ce4_8422_2325`, `REJECTED = 0xdead_beef_dead_beef`.
- For each valid record: folds `(kind, sub)`, all parsed structural fields (version, algorithm OID DER bytes, parameter presence/NULL/value, key/bitstring/PBES2 salt/iterationCount/PRF/cipher/IV/ciphertext), re-encoded DER length, and PEM output bytes (or verified PEM length).
- For each malformed record: verifies strict rejection and folds `(0xEE, sub)` and increments `err_count`.
- Finalizes `h = mix(mix(h, ok_count), err_count)` after verifying `pos == data.len()` and `ok_count > 0`.

## Upstream & Freestanding WASM32 Notes

- **Rust crate:** `pkcs8 = { version = "=0.11.0", default-features = false, features = ["alloc", "pem", "pkcs5"] }` (crates.io `pkcs8 0.11.0`, `der 0.8`, `spki 0.8`, `pkcs5 0.8`, `pem-rfc7468 1.0`). Pure `#![no_std]` + `alloc` with zero `getrandom`/OS dependencies — compiles 100% freestanding on `wasm32-unknown-unknown` with **0 host imports**.
- **Blood package:** `pkcs8_spki 0.1.0` (`caps: []`, `0 unsafe`, `0` external deps) executes the entire `one_call` hot path with **0 heap allocations** (`decode_pem_into`, `parse_*_ref`, `encode_into`, `encode_pem_into` into fixed stack buffers).

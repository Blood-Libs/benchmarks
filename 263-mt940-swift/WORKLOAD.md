# 263-mt940-swift Benchmark Workload (SWIFT MT940 Multi-Statement Corporate Bank Statement Parsing)

## Libraries Compared
- **Blood:** `mt940_swift` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) —
  validates UTF-8 once via SIMD `std.bytes.is_valid_utf8`, iterates all 60 statements
  and 1,200 transactions via `Mt940TagIter` + `Mt940Stream` (SIMD `std.bytes.find_byte`),
  decodes every SWIFT MT940 field (`:20:`, `:21:`, `:25:`, `:28C:`, `:60F/M:`, `:61:`,
  `:86:` plain & structured ZKA/SEPA `?00`..`?79`, `:62F/M:`, `:64:`, `:65:`) and folds
  every decoded field into FNV-1a 64-bit via `fold_mt940_stream` with **0 heap allocations**
  across the entire 232,721-byte corpus (proven under `@budget(max_heap_allocs: 0)` in the
  Blood BIR VM).
- **Rust:** `mt940` `1.1.1` (crates.io, MIT License, `svenstaro/mt940-rs`, Author:
  Sven-Hendrik Haase `<svenstaro@gmail.com>`, tarball SHA-256
  `f96338648d5d82d66f5738f75b010dbc29b1ea47843b25974eb0b91f4f5eb4cc`, VCS SHA-1
  `2f96ba4685a74213f3c5267ee4c0ad34572f3983`, backed by `pest 2` + `chrono 0.4` +
  `rust_decimal 1` + `strum`) — validates UTF-8 via `std::str::from_utf8(data)`, parses
  all 60 statements in one call via `mt940::parse_mt940(text) -> Result<Vec<Message>, ParseError>`,
  and folds the exact same decoded fields into FNV-1a 64-bit.

## Fixture (`fixture.bin`)
Deterministic multi-statement SWIFT MT940 corporate bank statement stream
(**232,721 bytes / 227.27 KiB**, SHA-256
`3be87dc023524c54acbe742d897bbd52ed9e06f84fc8949872b62f871776f7f9`, verified 2×
identical via `gen_fixture.mjs` with a fixed-seed Mulberry32 PRNG):

- **`60` concatenated SWIFT MT940 statements** (`\r\n` CRLF line endings, 100% SWIFT
  MT101/MT940 X-charset compliant, zero inter-message `-` separators so `mt940::parse_mt940`
  parses all 60 statements directly without running the sanitizer).
- **4 synthetic corporate bank accounts & ISO-4217 currencies:** `EUR` (`COBADEFFXXX`),
  `USD` (`EXMPUS33XXX`), `CHF` (`EXMPCHZZXXX`, starting in overdraft Debit balance), and
  `GBP` (`EXMPGB2LXXX`), with synthetic example IBANs and fictional counterparties
  (`Example Corp Treasury GmbH`, `Northwind Trading AG`, `Meridian Cloud Services Ltd`,
  `Solstice Logistics NV`, `Alpine Components SA`, etc.).
- **Balances & headers:** `40` `:60F:` + `20` `:60M:` opening balances, `40` `:62F:` +
  `20` `:62M:` closing balances, `20` optional `:21:` related references, `48` `:64:`
  closing available balances, `20` `:65:` forward available balances, and `10`
  message-level `:86:` notices. Every single statement reconciles exactly to the cent
  (`60/60` balanced: `opening + sum(signed_txs) == closing`).
- **`1,200` statement lines (`:61:`):** `539` `C` (Credit), `489` `D` (Debit), `117` `RC`
  (Reversal of Credit, debit effect), and `55` `RD` (Reversal of Debit, credit effect);
  mixing optional `entry_date`, optional `funds_code` (`R`/`D`/`F`/`P`), 0/1/2-decimal
  comma amounts, `N` and `F` transaction type prefixes, standard SWIFT codes (`TRF`, `MSC`,
  `DDT`, `STO`, `CHG`, `INT`, `CHK`, `TAX`, `FEX`, `RTI`, `COM`, `DIV`, `COL`, `TRA`) plus
  non-standard codes (`024`, `051`), optional `//bank_ref`, and optional second-line
  `supplementary_details`.
- **`1,090` `:86:` info blocks:** `540` structured multi-line ZKA/SEPA blocks (`166`/`105`/
  `191`/`159`/`051`/`008` with `?00`, `?10`, `?20`..`?22` carrying `EREF+`/`MREF+`/`CRED+`/
  `SVWZ+`, `?30`, `?31`, `?32`, `?33`, `?34`, `?60`, `?61`, wrapped at `<= 65` chars/line,
  `<= 4` lines) and `550` plain multi-line corporate remittance blocks.

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`,
`REJECTED = 0xdeadbeefdeadbeef`.

1. Reject empty buffers or invalid UTF-8 (`REJECTED`).
2. Parse all statements strictly (`mt940_swift.fold_mt940_stream` in Blood;
   `mt940::parse_mt940` in Rust). Any parse error or zero statements returns `REJECTED`.
3. For each statement in order:
   - Fold `:20:` (`len` + bytes), `:21:` (`0` or `1` + `len` + bytes), `:25:` (`len` + bytes),
     `:28C:` `statement_no` (`len` + bytes) and `sequence_no` (`0` or `1` + `len` + bytes).
   - Fold `:60F/M:` `opening_balance`: `is_intermediate` (`0`/`1`), `dc_id` (`C=1, D=2`),
     `year`, `month`, `day`, 3-byte ISO currency, `amount.mantissa`, `amount.scale`.
   - For each `:61:` transaction line:
     - Fold `value_date` (`year`, `month`, `day`), `entry_date` (`0` or `1, month, day`),
       canonical wire credit/debit ID (`"C" => 1`, `"D" => 2`, `"RC" => 3`, `"RD" => 4`),
       `funds_code` (`0` or `1, byte`), `amount.mantissa`, `amount.scale`, 3-byte
       `tx_type_code` (e.g. `TRF`, `024`), `customer_ref`, `bank_ref`, `supplementary`,
       and `:86:` (`0` if `None`; `1` + `Plain` bytes with `\r\n` -> `\n`; `2` +
       `transaction_code` + all 12 optional `Structured` fields in exact `mt940 1.1.1`
       struct order: `posting_text`, `prima_nota`, `unknown11`, `purpose`, `applicant_bin`,
       `applicant_iban`, `applicant_name`, `return_debit_notes`, `recipient_name`,
       `unknown38`, `additional_purpose`, `unknown70`).
   - Fold `statement_lines.len()`, `:62F/M:` `closing_balance`, `:64:` (`0` or `1` + fields),
     `:65:` (`0` or `1` + fields), and message-level `:86:`.
4. Finalize with `mix(h, statement_count)` (`60`) and `mix(h, total_tx_count)` (`1200`).
   If `h == REJECTED`, return `h ^ 1`, else `h`.

### Upstream `mt940 1.1.1` Wire-Code Note
In `mt940 1.1.1` (`src/lib.rs` lines 245–248), `ExtDebitOrCredit::from_str` maps wire `"RC"`
to `ExtDebitOrCredit::ReverseDebit` and wire `"RD"` to `ExtDebitOrCredit::ReverseCredit`.
`rust/src/kernel.rs` maps `ReverseDebit => 3` (`"RC"`) and `ReverseCredit => 4` (`"RD"`) so
both Blood and Rust fold the exact same canonical wire IDs (`C=1, D=2, RC=3, RD=4`).

Verified bit-exact across:
1. Independent strict `mt940.pest` JS wire oracle in `gen_fixture.mjs`
2. Full 232,721-byte `fixture.bin` execution of `bench_kernel.one_call` in the Blood BIR VM
   under `@budget(max_heap_allocs: 0)`
3. Full owned `mt940_swift.parse_mt940` + `reconcile_balances` verification on all 60 statements

- **Hex:** `0xd2d45f15d8308ad5`
- **Dec:** `15191871990453537493`

## Rust Features & WASM32 Compatibility Notes
- **Blood `mt940_swift` `v0.1.0`:** Pure Blood (`caps: []`, `0 unsafe`, `0` external
  dependencies) — compiles cleanly to native Linux x86_64 and freestanding
  `wasm32-unknown-unknown` with **0 host imports** (verified by
  `check-bench-blood.sh 263-mt940-swift --run-vm-tests`).
- **Rust `mt940` `1.1.1`:**
  - Declared as `mt940 = { version = "1.1.1", default-features = false }` (plus
    `chrono = { version = "0.4", default-features = false }` and
    `rust_decimal = { version = "1.0", default-features = false }` for `Datelike` /
    `Decimal` accessors).
  - Upstream `mt940 1.1.1` defines **no optional Cargo features** and unconditionally
    depends on `chrono = { version = "0.4", features = ["serde"] }` (with default
    `clock` -> `iana-time-zone` -> `js-sys` -> `wasm-bindgen` on `wasm32-unknown-unknown`),
    `clap 4` (`derive`, `wrap_help`), `deunicode 1`, `pest 2`, `pest_derive 2`,
    `rust_decimal 1` (`serde`), `serde`, `serde_derive`, `serde_json`, `serde_with`,
    `strum`, `strum_macros`, `thiserror`, and `log` (`edition = "2024"`).
  - **Expected WASM32 behavior (`wasm_rust_unsupported`):** Native Linux x86_64 builds and
    runs the full Blood-vs-Rust duel; on freestanding `wasm32-unknown-unknown`, `chrono`'s
    unconditional default `clock`/`iana-time-zone`/`wasm-bindgen` dependency pulls
    `__wbindgen_*` JS host imports into the `.wasm` module (same mechanism as
    `146-las-lidar`), so per `HARNESS.md` §1.5 `run-all.mjs` classifies Rust WASM as
    unsupported while reporting Blood's full freestanding 0-import WASM32 speed and size
    measurements alongside the native duel.

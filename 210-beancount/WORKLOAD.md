# 210-beancount Benchmark Workload (Beancount Double-Entry Accounting Ledger Parsing)

## Libraries Compared
- **Blood:** `beancount` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) —
  single-pass zero-allocation streaming cursor `beancount.BeancountStreamIter` (`@derive(Copy)`)
  combined with zero-allocation sub-iterators (`TagLinkIter`, `CurrencyListIter`), exact 96-bit
  fixed-scale `Decimal` expression evaluation (`Decimal.normalize()`), fixed stack scratch/tag
  buffers, and commutative set/map folding — **0 heap allocations** across the entire `one_call`
  on the full 212.86 KiB `fixture.bin` (proven by `@budget(max_heap_allocs: 0)` in the Blood BIR VM).
- **Rust:** `beancount-parser` `2.6.0` (`jcornaz/beancount-parser`, Unlicense, `default-features = false`,
  ~64K+ downloads) + `rust_decimal` `1` (`default-features = false`, pure Rust 96-bit fixed-scale
  decimal) — `beancount_parser::parse::<rust_decimal::Decimal>(text)` traversing `file.options`,
  `file.includes`, and `file.directives` (all 8 upstream `DirectiveContent` variants, postings,
  cost specs, `@`/`@@` prices, tags, links, and metadata).

## Fixture (`fixture.bin`)
Deterministic realistic 1-year personal + SaaS company Beancount ledger (**217,968 bytes / 212.86 KiB**,
SHA-256 `729254e2671b857a7b7eca24ef22a37c38e0753d5c6720ce0ee33eefddfdb93d`, verified 2× identical
via `gen_fixture.mjs` using a deterministic Mulberry32 PRNG):

- **Top-level controls:** `5` `option` directives (including duplicate `operating_currency` and
  escaped `\"` quotes), `2` `include` directives, `2` `plugin` lines, and `32` `pushtag`/`poptag`
  quarterly + monthly scope pairs.
- **1,429 dated directives** across FY 2026 (`2026-01-01` to `2026-12-31`):
  - **1,200 `Transaction`s** (**2,796 postings**): 2–5 postings per transaction, `*`/`!`/`txn`
    flags, payee + narration and narration-only forms, `#tags` (stacked via `pushtag` + inline)
    and `^links`, auto-elided postings, arithmetic expressions with parentheses & thousands commas
    (`(1,500.00 + 45.00) * 3 / 4 USD`), `Cost` specs (`{amount, date}` and `{date, amount}`),
    `PostingPrice` (`@` unit and `@@` total), and both directive-level and posting-level metadata.
  - **144 `Price`** directives (weekly market prices for `VTI`, `USD/BRL`, `BTC`).
  - **36 `Open`** directives (hierarchical accounts, multi-currency constraints, `"STRICT"`/`"FIFO"`
    booking methods) and **1 `Close`** directive.
  - **26 `Balance`** assertions (including explicit `~ 0.01` tolerance) and **2 `Pad`** directives
    — verified as a 100% balanced double-entry ledger by `beancount.compute_balances`.
  - **12 `Event`** directives (including `\"` escapes) and **8 `Commodity`** directives.
- **853 metadata entries** (`String`, `Number`, `Currency`) across directives and postings.

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`,
`REJECTED = 0xdeadbeefdeadbeef`.
Tags: `TAG_OPT = 0x11`, `TAG_INC = 0x12`, `TAG_TXN = 0x21`, `TAG_OPEN = 0x22`, `TAG_CLOSE = 0x23`,
`TAG_COMMODITY = 0x24`, `TAG_BALANCE = 0x25`, `TAG_PAD = 0x26`, `TAG_PRICE = 0x27`,
`TAG_EVENT = 0x28`, `TAG_POSTING = 0x30`.

Three independent accumulators (`h_opts`, `h_incs`, `h_dirs`, all initialized to `FNV_OFFSET`)
let Blood compute the canonical hash in **1 single zero-allocation streaming pass** while Rust
traverses `file.options`, `file.includes`, and `file.directives`. Because `beancount-parser`
stores `Transaction.tags`, `Transaction.links`, `Open.currencies`, and `metadata::Map` in
`HashSet`/`HashMap` (randomized iteration order in Rust), all four fold commutatively via
`(count, wrapping_sum, xor)` of mixed item hashes. Every `Decimal` is normalized via
`.normalize()` and folded as `(neg, scale, mantissa_lo, mantissa_hi)` — identical bit-for-bit
between `beancount.Decimal` and `rust_decimal::Decimal`.

1. Validate non-empty UTF-8 input.
2. Fold options (`TAG_OPT`, `name`, `value`) into `h_opts`; includes (`TAG_INC`, `path`) into `h_incs`.
3. Fold each directive in source order into `h_dirs` (tag, date `Y/M/D`, directive payload,
   commutative metadata; for `Transaction`, header + commutative tags/links + directive metadata +
   every posting with flag, account, optional amount, optional cost `{amount, date}`, optional
   price `@`/`@@`, commutative posting metadata, and posting count).
4. Reject if `dir_count == 0`.
5. Final combine:
   `h = mix(FNV_OFFSET, h_opts) -> opt_count -> h_incs -> inc_count -> h_dirs -> dir_count -> total_postings -> total_metas`
   (flip bit 0 if `h == REJECTED`).

Independent JS generator oracle, independent strict `beancount-parser 2.6.0` nom-grammar JS
parser, and full-fixture Blood BIR VM (`@budget(max_heap_allocs: 0)`) verified checksum
(`one_call(fixture.bin)`):
- Hex: `0x5c11682a1093fa68`
- Dec: `6634198255969499752`

## WASM32 Compatibility (`0` Host Imports)
- **Blood `beancount`:** `caps: []`, `0 unsafe`, zero external dependencies — compiles directly
  to freestanding `wasm32-unknown-unknown` with **0 host imports**.
- **Rust `beancount-parser 2.6.0` + `rust_decimal 1` (`default-features = false`):**
  Runtime dependency tree is pure Rust (`nom 8`, `nom_locate 5`, `memchr`, `bytecount`,
  `arrayvec`, `num-traits`). Optional `miette` is disabled; `beancount_parser::parse::<Decimal>()`
  executes zero OS/filesystem/clock/network calls (dead `read_files` I/O helpers are stripped by
  LTO), and Rust `std::collections::HashMap`/`HashSet` use a pure-Rust fallback seed on
  `wasm32-unknown-unknown` -> compiles freestanding with **0 host imports**.

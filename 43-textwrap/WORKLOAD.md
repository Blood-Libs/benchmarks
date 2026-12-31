# 43-textwrap Benchmark Workload (OptimalFit SMAWK + FirstFit + Unicode/ANSI Width + Dedent/Indent)

## Libraries Compared
- **Blood:** `textwrap` `v0.1.0` (`caps: []`, `0 unsafe`, 0 external deps) — `textwrap.fill_with` (`WrapAlgorithm.OptimalFit(Penalties.new())` Wilber+SMAWK O(n) and `WrapAlgorithm.FirstFit` with ASCII fast path), `textwrap.WordSeparator.AsciiSpace`, `textwrap.WordSplitter.HyphenSplitter` / `NoHyphenation`, `textwrap.dedent`, `textwrap.indent`.
- **Rust:** `textwrap` `0.16.4` (`mgeisler/textwrap`, path `../../../43-textwrap/_upstream/textwrap`, `default-features = false, features = ["smawk", "unicode-width"]`) — `textwrap::fill` (`WrapAlgorithm::OptimalFit(Penalties::new())` and `WrapAlgorithm::FirstFit`), `WordSeparator::AsciiSpace`, `WordSplitter::HyphenSplitter` / `NoHyphenation`, `textwrap::dedent`, `textwrap::indent`.

## Fixture (`fixture.bin`)
60 deterministic paragraphs separated by `\0` (**78,617 bytes**, SHA-256 `df57ef5a3b18e15bf178eed392071297575b7622f07248a8b4d4246745ca7cbc`), cycling across 4 realistic archetypes (15 paragraphs each):
1. **Pure printable ASCII English technical prose** (`idx % 4 == 0`, 15 paragraphs): rich in hyphenated compounds (`lock-free`, `zero-copy`, `write-ahead`, `cache-coherent`, `read-modify-write`, etc.) and long snake_case identifiers (`> 40` columns) to exercise both `HyphenSplitter` + `SMAWK` at width 72 and `break_words` + Blood's zero-`Word`-alloc `wrap_first_fit_ascii` fast path at width 40.
2. **Brazilian Portuguese UTF-8 technical prose** (`idx % 4 == 1`, 15 paragraphs): Latin-1 NFC accented words (`configuração`, `latência`, `execução`, `memória`, `validação`, etc.) and PT-BR hyphenated compounds (`pré-alocado`, `pós-compilação`, `contra-pressão`, `re-indexação`, etc.) exercising Unicode `display_width` and Unicode alphanumeric detection in `HyphenSplitter`.
3. **Bilingual CLI/telemetry diagnostic reports with ANSI CSI escape codes** (`idx % 4 == 2`, 15 paragraphs): `\x1b[32m...\x1b[0m`, `\x1b[33m...\x1b[0m`, `\x1b[31m...\x1b[0m`, `\x1b[36m...\x1b[0m`, `\x1b[1;34m...\x1b[0m` wrapping both ASCII and UTF-8 hyphenated tokens, exercising zero-width ANSI skipping alongside Unicode width and optimal-fit wrapping.
4. **Multi-line indented technical runbooks** (`idx % 4 == 3`, 15 paragraphs): 16 lines per block with 4/6/8-space nested indentation, UTF-8 accents, hyphens, ANSI tags, and whitespace-only `"    "` separator lines for `dedent` + `indent(..., "    ")` and hanging-indent wrapping.

## Parity & Correctness Guarantees
- **Penalties parity:** Both Blood `textwrap.Penalties.new()` (`43-textwrap/wrap_algorithms.blood`) and Rust `Penalties::new()` (`_upstream/textwrap/src/wrap_algorithms/optimal_fit.rs`) use identical defaults: `nline_penalty = 1000`, `overflow_penalty = 2500` (`50 * 50`), `short_last_line_fraction = 4`, `short_last_line_penalty = 25`, `hyphen_penalty = 25`.
- **Unique Knuth-Plass optima:** Per-paragraph deterministic salts in `gen_fixture.mjs` guarantee that **all 60 paragraphs have a strictly unique minimum-cost `OptimalFit` solution** (0 tie-breaking ambiguity between `<` and `<=` variants).
- **Multi-line hanging-indent parity:** Upstream Rust `wrap.rs` inserts `Word::from("")` on every `\n`-split line when `!initial_indent.is_empty()`, whereas Blood `lib.blood` only inserts it on the first overall line (`is_first_overall`). Using whitespace-only `"    "` separator lines (no empty `""` lines or trailing `\n`) ensures 100% byte-for-byte parity across all 60 paragraphs while still exercising blank-line collapsing in `dedent` and `trimmed_prefix` in `indent`.
- **Unicode width & alphanumeric parity:** Every non-ASCII scalar in `fixture.bin` (`á â ã ç é ê í ó õ —`) has width `1` in both `unicode-width 0.2.0` and Blood `width.blood`, and identical alphanumeric classification in `HyphenSplitter`.

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`, `REJECTED = 0xdeadbeefdeadbeef`.

For each `one_call(data)`:
1. Reject empty input (`data.len() == 0`). Initialize `h = FNV_OFFSET`, `para_count = 0`.
2. For each non-empty `\0`-delimited UTF-8 paragraph `para` (returning `REJECTED` on invalid UTF-8):
   - **Step 1 (OptimalFit 72):** `fill` with `Options(72)`, `WrapAlgorithm::OptimalFit(Penalties::new())`, `WordSeparator::AsciiSpace`, `WordSplitter::HyphenSplitter`, `initial_indent: "> "`, `subsequent_indent: "  "`. Fold `out.len()` + every UTF-8 byte into `h` (1,284 total lines across `fixture.bin`).
   - **Step 2 (FirstFit 40):** `fill` with `Options(40)`, `WrapAlgorithm::FirstFit`, `WordSeparator::AsciiSpace`, `WordSplitter::NoHyphenation`. Fold `out.len()` + every UTF-8 byte into `h` (2,144 total lines across `fixture.bin`).
   - **Step 3 (Dedent + Indent):** When `(para_count & 3) == 3` (all 15 multi-line indented blocks): compute `ded = dedent(para)` and `ind = indent(ded, "    ")`, folding length + every UTF-8 byte of both `ded` and `ind` into `h`.
   - Increment `para_count`.
3. Reject if `para_count == 0`, then return `mix(h, para_count)`.
   - Verified reference checksum on `fixture.bin` (Blood VM & independent Rust-spec oracle): **`0xe734fb0bc61088df`** (`16660216949536491743`).

## WASM32 Compatibility
Both Blood `textwrap` (`caps: []`, `0 unsafe`, 0 external deps) and Rust `textwrap` (`default-features = false, features = ["smawk", "unicode-width"]`, pulling only pure-Rust 0-dep `smawk 0.3.2` and `unicode-width 0.2.0` with no `icu_segmenter` `thread_local!` and no `terminal_size` TTY ioctls) compile to freestanding `wasm32-unknown-unknown` with **0 host imports**.

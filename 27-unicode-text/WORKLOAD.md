# 27-unicode-text Benchmark Workload (Unicode 18.0.0 UAX #29 + UAX #15 + UAX #11)

## Libraries Compared
- **Blood:** `unicode_text` `v0.1.0` (`caps: []`, `0 unsafe`, 0 external deps, Unicode 18.0.0).
- **Rust:** `unicode-segmentation` `1.14.0` + `unicode-normalization` `0.1.26` + `unicode-width` `0.2.3` (all `no_std`/WASM32 freestanding `0` imports, Unicode 18.0.0).

## Fixture (`fixture.bin`)
120 deterministic multilingual lines combining:
- English ASCII prose (contractions, decimals, abbreviations)
- Western European combining marks & compatibility ligatures (`e\u0301`, `\u212B`, `\uFB01`, `\u2167`)
- Emoji ZWJ sequences, skin tones, Regional Indicator flags, VS15/VS16, keycaps
- CJK (Chinese, Japanese, Hangul precomposed + Jamo, fullwidth/ambiguous punctuation)
- Arabic Lam-Alef ligatures, Devanagari Indic conjuncts (GB9c), Greek/Cyrillic/Hebrew diacritics
- Pure ASCII structured log lines

## Parity Checksum (FNV-1a 64-bit)
For every line:
1. UAX #29: iterate extended grapheme clusters, `unicode_words`, and `unicode_sentences` (folding counts, lengths, and word bytes).
2. UAX #15: check `is_nfc`, normalize to `nfc`, `nfd`, and `nfkc` (folding every output byte).
3. UAX #11 / UTS #51: compute `str_width` and `str_width_cjk` (folding both widths).

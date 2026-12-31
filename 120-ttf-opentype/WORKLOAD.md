# 120-ttf-opentype Benchmark Workload (Zero-Alloc TrueType / OpenType Parsing, Queries & Glyph Outlining)

## Libraries Compared
- **Blood:** `ttf_opentype` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) —
  zero-allocation `Face.parse`, `cmap` Format 4/12 binary search, `hmtx`, `OS/2`, `name` UTF-16BE,
  `post` v2 glyph names, `kern` Format 0 binary search, and `glyf` simple + composite outline traversal.
- **Rust:** `ttf-parser` `0.25.1` (`harfbuzz/ttf-parser`, `default-features = false`,
  `features = ["std", "opentype-layout", "glyph-names"]`, `MIT OR Apache-2.0`).

## Fixture (`fixture.bin`)
Deterministic binary stream (**178,768 bytes**, SHA-256
`9c8f65aabd5552d86cba88816cf715f18ce1c3473bfa5fc1abed64a6c6834e2e`) prefixed with magic `TTFB`
(`0x54544642`), shared query arrays, and **20 complete, spec-compliant TrueType SFNT `.ttf` fonts**:
- **Queries (executed on every font):**
  - `160` Unicode codepoints spanning ASCII, Latin-1 (direct delta & `glyphIdArray` with `0` gaps),
    Greek, Cyrillic, punctuation, currency (`U+20AC`), arrows, CJK BMP, BMP Format-12 fallback,
    supplementary-plane emoji (`U+1F300..U+1F91F`), CJK Ext B (`U+20000..U+2F80F`), and miss probes
    (**3,200** `glyph_index` + `glyph_hor_advance` + `glyph_hor_side_bearing` queries per call).
  - `120` `(left, right)` glyph pairs mixing hits and misses (**2,400** `kern` Format 0 binary searches).
  - `48` glyph IDs per font covering `.notdef` (2-contour hollow box), empty space (`gid 1`),
    26 multi-contour simple glyphs (polygons, quadratic curves, consecutive off-curve implicit midpoints,
    all-off-curve loops), 12 single-level composites, and 8 two-level nested composites with exact
    dyadic `F2DOT14` scale/2×2 affine transforms (**960** full `outline_glyph` traversals per call).
- **Per-font SFNT tables (11 tables per font, valid `head.checkSumAdjustment`):**
  - `head` (alternating Short 16-bit and Long 32-bit `indexToLocFormat`, UPEM 512/1000/1024/2048)
  - `hhea`, `maxp` v1.0 (`96` glyphs), `hmtx` (`72` long metrics + `24` trailing side bearings)
  - `OS/2` v4 (varying weight, width, `USE_TYPO_METRICS`, bold/italic/oblique, `xHeight`, `capHeight`)
  - `name` v0 (`6` Windows UTF-16BE records including multibyte UTF-8: `Zürich`, `SãoPaulo`, `東京`)
  - `post` v2.0 (`96` glyph names: standard Macintosh names + custom Pascal strings; 16 sampled per font)
  - `cmap` (Windows BMP Format 4 with 22 segments + Windows Full Repertoire Format 12 with 16 groups)
  - `loca` + `glyf` (`96` glyphs: simple multi-contour + composite 2×2 affine)
  - `kern` v0 Format 0 horizontal subtable (~180 sorted pairs per font)

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_PRIME = 0x0100000001b3`, `FNV_OFFSET = 0xcbf29ce484222325`,
`REJECTED = 0xdeadbeefdeadbeef`.

For each call (`one_call`):
1. Validate `TTFB` header and bounds of query tables; mix counts into `h`.
2. For each of the 20 length-prefixed `.ttf` fonts:
   - Parse `Face::parse(font_bytes, 0)` and fold global metrics (`units_per_em`, `ascender`,
     `descender`, `line_gap`, `number_of_glyphs`, `global_bounding_box`, `weight`, `width`,
     style/mono bitmask, `x_height`, `capital_height`).
   - Run all 160 `glyph_index` queries; on hit fold `gid`, `glyph_hor_advance`, `glyph_hor_side_bearing`.
   - Run all 120 `kern` Format 0 binary searches; fold kerning value or miss sentinel `0xdead0002`.
   - Iterate all `name` records, decode UTF-16BE -> UTF-8, fold `name_id`, byte length, and UTF-8 bytes.
   - Sample 16 `post` glyph names (`0, 6, ..., 90`); fold byte length and name bytes.
   - Run all 48 `outline_glyph` queries through a zero-allocation `HashOutline` (`OutlineBuilder`),
     folding every `MoveTo` (`1`), `LineTo` (`2`), `QuadTo` (`3`), `CurveTo` (`4`), `Close` (`5`)
     and normalized IEEE-754 `f32` bits (with `-0.0` canonicalized to `0`), plus the returned tight `Rect`.
3. Verify exact stream consumption (`pos == data.len()`) and mix `font_count` (`20`).

All composite `F2DOT14` matrix entries are exact dyadic fractions (`k / 4` in `±0.25, ±0.5, ±0.75, ±1.0`)
and simple glyph coordinates are integers, guaranteeing exact IEEE-754 `f32` bit parity across
Blood, Rust, and JavaScript regardless of CPU target or WASM32.

Independent JS oracle expected checksum (`one_call(fixture.bin)`):
- Hex: `0x3518aca15d634c30`
- Dec: `3825997692507737136`

## Anti-Cheat & WASM32 Compatibility
- Outer harness loop matches `HARNESS.md`: `h = (h * FNV_PRIME) ^ (payload ^ seed ^ i)` with `REJECTED` propagation.
- Both Blood `ttf_opentype` (`caps: []`, `0 unsafe`, `0` external deps) and Rust `ttf-parser` `0.25.1`
  (`default-features = false`, `features = ["std", "opentype-layout", "glyph-names"]`, `0` crate dependencies)
  target freestanding `wasm32-unknown-unknown` with **0 host imports**.

# 327-kurbo Benchmark Workload (Blood `kurbo` vs Rust `kurbo 0.13.2`)

## What This Benchmark Measures

End-to-end 2D computational curves, Bézier geometry, and SVG path processing across four deterministic phases packed into `fixture.bin` (`KRB1` binary layout):

1. **Phase 1 — SVG Vector Graphics Paths (`40` paths × `10` winding queries):**
   - `BezPath::from_svg` parsing realistic icons and typography glyph outlines (`M/m`, `L/l`, `H/h`, `V/v`, `C/c`, `S/s`, `Q/q`, `T/t`, `A/a` including compact arc flags, multi-subpath counter holes, and `Z/z`).
   - In-place non-trivial `Affine` transformation (`apply_affine`: rotation + non-uniform scale + translation).
   - Tight `bounding_box()`, Green's theorem `area()`, adaptive `perimeter(1e-4)`, 10 `winding(pt)` + `contains(pt)` queries per path, parabolic `flatten(0.25)` polyline accumulation, and `reverse_subpaths()`.
2. **Phase 2 — Malformed SVG Path Rejection (`24` invalid inputs):**
   - Verifies exact error variant parity (`Wrong`, `UnexpectedEof`, `UnknownCommand`, `UninitializedPath`) on truncated commands, invalid numbers/exponents, bad arc flags, and missing `M`.
3. **Phase 3 — Batch `CubicBez` Calculus (`220` curves):**
   - Adaptive Gauss-Legendre `arclen(1e-6)`, Green's theorem `signed_area()`, tight `bounding_box()`, analytical `extrema()`, `inflections()`, quintic `nearest(pt, 1e-9)`, analytical `intersect_line` (sorted by `segment_t`), and de Casteljau `subdivide()` + split arc lengths.
4. **Phase 4 — Batch `QuadBez` Calculus (`220` curves):**
   - Analytical/quadrature `arclen(1e-6)`, `signed_area()`, tight `bounding_box()`, analytical `extrema()`, cubic-root `nearest(pt, 1e-6)`, `intersect_line`, `subdivide()`, and `raise()` cubic elevation + `eval(0.37)`.

## Checksum & Cross-Target Float Parity Contract

- Both Blood and Rust fold identical operations into a 64-bit FNV-1a accumulator (`FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x100000001b3`).
- Exact discrete outputs (`elements().len()`, `winding(pt)`, `contains(pt)`, `extrema().len()`, `inflections().len()`, `intersect_line().len()`, `SvgParseError` variant tags, flattened `MoveTo`/`ClosePath` counts) are folded directly.
- Continuous `f64` outputs are quantized via deterministic half-away-from-zero scaling (`q1000(v) = (v * 1000.0).round() as i64 as u64`, and `q100` for flattened polyline chord length/bounds).
- All fixture inputs are audited to stay strictly away from half-integer quantization boundaries so 1–2 ULP transcendental differences between Blood LLVM and Rust `libm` never alter any quantized integer, guaranteeing bit-exact `Blood Native == Rust Native == Blood WASM == Rust WASM` parity.

## Freestanding `wasm32-unknown-unknown` Notes

- Rust depends on `kurbo = { version = "=0.13.2", default-features = false, features = ["libm"] }` (`#![no_std]` + `alloc`, zero host imports).
- Blood `kurbo` is `caps: []`, `0 unsafe`, `std`-only, zero host imports.

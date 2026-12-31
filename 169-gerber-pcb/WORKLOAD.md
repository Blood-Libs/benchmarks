# 169-gerber-pcb Benchmark Workload (RS-274X / Gerber X2 PCB Manufacturing CAM Decode)

## Libraries Compared
- **Blood:** `gerber_pcb` `v0.1.0` (`caps: []`, `0 unsafe`, `0` external dependencies) —
  zero-allocation streaming `gerber_pcb.GerberCommandIter` (`@derive(Copy)`, 56-byte state) +
  zero-allocation `AttrArgIter`, `classify_file_attr`, `classify_aperture_attr`, and
  `classify_object_attr` — **0 heap allocations** across the entire 233.60 KiB / 13,352-command
  `one_call` on `fixture.bin` (proven by `@budget(max_heap_allocs: 0)` in the Blood BIR VM).
- **Rust:** `gerber_parser` `0.5.0` (`MakerPnP/gerber-parser`, `MIT OR Apache-2.0`,
  `default-features = false`, re-exporting `gerber-types 0.7.0` via `gerber_parser::gerber_types`) —
  canonical `gerber_parser::parse(BufReader::new(Cursor::new(data)))` iterating all commands in
  `doc.commands` (failing with `REJECTED` on any `Err` entry or missing `M02*`).

## Fixture (`fixture.bin`)
Deterministic Gerber X2 multilayer PCB top-copper CAM file (**239,206 bytes / 233.60 KiB**,
**13,352 commands**, **24 aperture definitions**, **11,066 coordinate operations**, SHA-256
`2d15e77ba0ddea67706329ff7e1c6aa8af28ba4dd1e67b3488c3b3a79be0728c`) representing a dense
160 mm × 100 mm 6-layer high-speed SoC carrier PCB:

- **Header & Gerber X2 File Attributes (`%TF.*%`):** `.GenerationSoftware`, `.Part,Single`,
  `.FileFunction,Copper,L1,Top,Signal`, `.FilePolarity,Positive`, `.MD5`, `%FSLAX46Y46*%`,
  `%MOMM*%`.
- **24 Standard Manufacturing Apertures (`D10`–`D33`) with `%TA.AperFunction` / `%TD`:**
  - `8×` Circle (`C`): `0.125`..`0.5` mm traces, vias, and annular pads with holes (`0.875X0.375`, `1.25X0.625`).
  - `6×` Rectangle (`R`): 0402/0603/QFN/SOIC/power SMD pads (with and without hole).
  - `6×` Obround (`O`): connector & DIP pads (with and without hole).
  - `4×` Regular Polygon (`P`): 4/6/8-vertex fiducial and thermal pads (with rotation and hole).
- **Aperture Block (`%ABD100*%`..`%AB*%`):** fiducial cluster definition.
- **Section 1 — Board Perimeter Guard Ring:** `160 × 100 mm` trace with `4×` CCW `G03` rounded corners (`I`/`J`).
- **Section 2 — Dense Component Pad Flashes (`D03`):** BGA-400 (`20 × 20` 0.8 mm pitch array with `%TO.C`/`%TO.P` pin tags), `4×` QFN-64 packages (`256` pads), `480` discrete SMD pads, `240` obround connector pads, and `64` polygon pads.
- **Section 3 — High-Speed Bus & Meander Routing (`D01`/`D02`/`G02`/`G03`):** `280` differential/bus nets (`%TO.N`), each with `26` linear segments (full `XY`, modal horizontal `X`-only, and modal vertical `Y`-only moves) + `G02` CW & `G03` CCW `180°` serpentine U-turns with `I`/`J` center offsets + fanout via flash.
- **Section 4 — Copper Pour Planes (`G36`/`G37`) & Polarity Cutouts (`%LPD*%`/`%LPC*%`):** `80` chamfered octagonal dark copper regions paired with clear-polarity antipad flashes and rectangular slot regions.
- **Section 5 — Transforms & Step-and-Repeat (`%LM`, `%LR`, `%LS`, `%SR`, `G74`/`G75`):** mirrored/rotated/scaled `2 × 2` test coupon + single-quadrant (`G74`) CW arc + `%TD*%` + `M02*`.

### Exact Bit-Parity Design
- Every floating-point aperture dimension, rotation angle, scale factor, and step-and-repeat
  distance is an exact binary IEEE-754 dyadic fraction (`k / 16` or exact integer), ensuring
  100% bit-identical `f64::to_bits()` across Blood, Rust `gerber_parser 0.5.0`, and the JS oracle.
- Every Gerber coordinate integer uses `FSLAX46Y46` (6 decimal places, magnitude `< 10^10 << 2^53`),
  so exact `10^-6` nano-units (`i64`) match bit-for-bit between Blood's integer parser and
  Rust's `(f64::from(CoordinateNumber) * 1_000_000.0).round() as i64`.

## Parity Checksum (FNV-1a 64-bit)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`,
`REJECTED = 0xdeadbeefdeadbeef`.

Every parsed command is folded in exact document order with its command tag and decoded fields:
- `1`: `FS` `(zero_omission, mode, integer, decimal)`
- `2`: `MO` `(0=MM | 1=IN)`
- `3`: `AD` `(code, shape_tag 1..5, exact f64 to_bits / vertices / optional rotation & hole)`
- `4`: `LP` `(1=Dark | 0=Clear)` · `5`: `LM` `(0..3)` · `6`: `LR` `(deg.to_bits())` · `7`: `LS` `(scale.to_bits())`
- `8`: `SR` `(0=Close | 1=Open, rx, ry, sx.to_bits(), sy.to_bits())`
- `9`: `AB` `(0=Close | 1=Open, code)`
- `10`: `TF` (structured `.GenerationSoftware`, `.Part`, `.FileFunction` copper, `.FilePolarity`, `.MD5`)
- `11`: `TA` (structured `.AperFunction` code) · `12`: `TO` (`.N` nets, `.C` refdes, `.P` pin) · `13`: `TD` (`0=All` | `1, name`)
- `20`: `D01` `(opt X, opt Y, opt I, opt J)` in exact `i64` nano-units · `21`: `D02` `(opt X, opt Y)` · `22`: `D03` `(opt X, opt Y)`
- `23`: `D10+` `(code)` · `24`: `G01/G02/G03` `(1|2|3)` · `25`: `G04` `(kind, len, text)` · `26`: `G36/G37` `(1|0)` · `27`: `G74/G75` `(1|2)` · `28`: `M02`
- At EOF: verify `saw_eof && cmd_count > 0` (and `0` parse errors in Rust), then fold `cmd_count` (`13352`), `aperture_count` (`24`), `op_count` (`11066`).

Independent JS wire oracle & Blood BIR VM (`@budget(max_heap_allocs: 0)`) verified checksum
(`one_call(fixture.bin)`):
- Hex: `0x657328aa931047ae`
- Dec: `7310231333229316014`

## WASM32 Compatibility (`0` Host Imports)
- **Blood `gerber_pcb`:** `caps: []`, `0 unsafe`, zero external dependencies — compiles directly
  to freestanding `wasm32-unknown-unknown` with **0 host imports** and executes
  `one_call(fixture.bin)` with **0 heap allocations**.
- **Rust `gerber_parser 0.5.0`:** uses `default-features = false` (omitting optional `env_logger`)
  and imports types exclusively from `gerber_parser::gerber_types` (`gerber-types 0.7.0`).
  Runtime dependencies (`regex`, `lazy-regex`, `strum`, `thiserror`, `anyhow`, `log`,
  `num-rational`, `chrono 0.4` without `wasmbind` in modern `0.4.30+` defaults and with
  `Utc::now()`/`Local::now()` unreachable under fat LTO, and `uuid 1` without `v4`/`getrandom`)
  contain no OS/FS/clock/RNG host calls on the parse path, targeting freestanding
  `wasm32-unknown-unknown` with **0 host imports** (note: per `HARNESS.md` §1.5, if a transitive
  lock ever pulls a JS import on `wasm32`, `run-all.mjs` classifies Rust WASM as
  `wasm_rust_unsupported` while running the full Native x86_64 duel and Blood freestanding WASM).

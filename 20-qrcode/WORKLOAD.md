# Workload — `20-qrcode` (`qrcode` Blood vs `kennytm/qrcode-rust` 0.15.0)

## What It Measures
End-to-end ISO/IEC 18004 QR Code encoding across 80 varied payloads (`\n`-separated lines of `<EC>\t<payload>`, ~24 KiB total) spanning Normal QR Versions **v1 through v21**, all four Error Correction Levels (**L, M, Q, H**), and all three primary data modes (**Numeric**, **Alphanumeric**, and **Byte / UTF-8**):

- **Full Pipeline Per Symbol:** mode segmentation & greedy segment optimization (`Parser` + `Optimizer`), automatic minimum-version selection (`encode_auto`), bitstream packing & `0xEC`/`0x11` padding, Reed-Solomon GF(256) codeword synthesis & Group 1/2 block interleaving, functional pattern placement (finder, separator, timing, alignment, BCH(18,6) version info, BCH(15,5) format info), zig-zag data placement, and full 8-mask penalty evaluation (ISO Rules N1–N4).
- **Matrix Folding:** For each of the 80 payloads, folds `width` (`u64`) and then every `width * width` module in flat row-major order (`1` for Dark, `0` for Light) into 64-bit FNV-1a, plus the final symbol count (`80`).

## Checksum Parity
Exact 64-bit FNV-1a (`P = 0x0100_0000_01b3`, `FNV0 = 0xcbf2_9ce4_8422_2325`) across Blood and Rust (Native + WASM32).
- `Blood-Libs/qrcode` implements the exact same state-machine segmentation, greedy merger, ISO capacity/block tables, GF(256) RS encoding, zig-zag placement, and N1–N4 penalty formulas as `kennytm/qrcode-rust`.
- **Mask tie-breaking verification:** Rust `Iterator::min_by_key` breaks ties in favor of the last minimum element whereas Blood `apply_best_mask` keeps the first (`<`). Every one of the 80 payloads in `fixture.bin` is verified to have a strictly unique minimum penalty score across all 8 masks, guaranteeing 100% bit-for-bit matrix parity between Blood and Rust.

## Freestanding WASM32 Notes
Both Blood (`qrcode`, `caps: []`, `0 unsafe`, 0 external deps) and Rust (`qrcode` 0.15.0 with `default-features = false` — pure `no_std` + `alloc`, no `image`/`svg`/`pic`/`eps` crates) compile to freestanding `wasm32-unknown-unknown` with **0 host imports**.

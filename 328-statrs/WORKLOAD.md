# 328-statrs Benchmark Workload (Statistical Computing: Special Functions, Distributions, Descriptive & Order Statistics)

## Libraries Compared
- **Blood:** `statrs` `v0.1.0` (`caps: []`, `0 unsafe`, `0 extern service`, `0` external
  dependencies) — pure Blood port of `statrs 0.19.1` covering special mathematical
  functions (`erf`, `erfc`, `erf_inv`, `erfc_inv`, `gamma`, `ln_gamma`, `digamma`,
  `gamma_lr`, `gamma_ur`, `inv_gamma_lr`, `beta`, `ln_beta`, `beta_reg`, `inv_beta_reg`,
  `factorial`, `ln_factorial`, `binomial`, `ln_binomial`), 12 continuous & 6 discrete
  probability distributions, and single-pass descriptive / online-moment / in-place
  order statistics verified under `@budget(max_heap_allocs: 0)`.
- **Rust:** `statrs` `0.19.1` (`statrs-dev/statrs`, MIT, 56.2M+ downloads,
  crates.io VCS SHA-1 `4775e876d0d6d1c46ef4dada162fc001a7ebea0e`,
  `default-features = false, features = ["std"]` — omits `rand`/`getrandom` and
  `nalgebra`, compiling freestanding on `wasm32-unknown-unknown` with 0 host imports).

## Fixture (`fixture.bin`)
Deterministic compact `"STRS"` binary bundle (**125,232 bytes / 122.30 KiB**,
SHA-256 `14950ce6c55a662f1c4b4f2834dbcfebefb0c6a541b2cd67e6bcccc096af70e0`,
verified 2× byte-identical via `gen_fixture.mjs` with fixed-seed SplitMix64 PRNG
`0x32857a75cafebabe`):

- **Header (32 bytes, little-endian `u32`):**
  `"STRS"` magic, `version = 1`, `n_spec = 600`, `n_cont = 550`, `n_disc = 250`,
  `n_series = 16`, `series_len = 256`, `n_quantiles = 8`.
- **Section 1 — Special Functions (`600` records × 32 B = `19,200` B, 100 per kind):**
  - Kind 0: `erf(x)`, `erfc(x)`
  - Kind 1: `erf_inv(a)`, `erfc_inv(b)`
  - Kind 2: `ln_gamma(a)`, `digamma(a)`
  - Kind 3: `gamma_lr(a, x)`, `gamma_ur(a, x)`
  - Kind 4: `ln_beta(a, b)`, `beta_reg(a, b, x)`, `inv_beta_reg(a, b, x)`
  - Kind 5: `ln_factorial(n)`, `ln_binomial(n, k)`
- **Section 2 — Continuous Distributions (`550` records × 48 B = `26,400` B, 50 per distribution):**
  `Normal`, `StudentsT`, `ChiSquared`, `Gamma`, `Beta`, `Exp`, `Weibull`,
  `LogNormal`, `Cauchy`, `Laplace`, `FisherSnedecor` — each record evaluates all 5
  methods: `pdf(x)`, `ln_pdf(x)`, `cdf(x)`, `sf(x)`, and `inverse_cdf(prob)` (`2,750` total).
- **Section 3 — Discrete Distributions (`250` records × 56 B = `14,000` B, 50 per distribution):**
  `Poisson`, `Binomial`, `Geometric`, `NegativeBinomial`, `Hypergeometric` — each
  record evaluates all 5 methods: `pmf(k)`, `ln_pmf(k)`, `cdf(k)`, `sf(k)`, and
  `inverse_cdf(prob)` (`1,250` total).
- **Section 4 — Descriptive & Order Statistics (`64` B quantiles + `16` paired series × 2 × `256` `f64`s = `65,600` B):**
  Realistic financial/telemetry paired time-series `(xs, ys)`. Each pair computes:
  `min`, `max`, `mean`, `variance`, `std_dev`, `population_variance`, `quadratic_mean`,
  single-pass `OnlineMoments` `skewness`, `covariance`, `population_covariance`,
  zero-alloc reusable-scratch `median`, `interquartile_range`, 8 `quantile(tau)` calls
  (`[0.05, 0.1, 0.25, 0.5, 0.75, 0.9, 0.95, 0.99]`), and 64-element `ranks(Average)`.

## Parity Checksum (FNV-1a 64-bit with Fixed-Scale Float Quantization)
Constants: `FNV_OFFSET = 0xcbf29ce484222325`, `FNV_PRIME = 0x0100000001b3`,
`REJECTED = 0xdeadbeefdeadbeef`, `QSCALE = 100000.0`, `mix(h, v) = (h ^ v) * FNV_PRIME`.

Continuous `f64` outputs are quantized via:
`quantize(v) = (v * 100000.0).round() as i64 as u64` (ties away from zero, matching
both Blood `std.f64.round` and Rust `f64::round`).

To eliminate any cross-target 1–4 ULP rounding discrepancy across LLVM / libm / WASM:
1. `gen_fixture.mjs` screens every continuous output so `|frac(v * 1e5) - 0.5| >= 0.03`
   (at least `3e-7` from any rounding boundary).
2. `gen_fixture.mjs` screens every discrete `inverse_cdf(prob)` input so
   `min_k |prob - cdf(k)| >= 0.005` (strictly interior to a CDF step).
3. Discrete `inverse_cdf(prob)` returns exact `u64` mixed directly into `h`.

Verified bit-for-bit across:
1. Independent pure-JS reference math oracle in `gen_fixture.mjs`
2. Full 125,232-byte `fixture.bin` execution of `bench_kernel.one_call` in Blood BIR VM

- **Hex:** `0xd968c6dcbe7a83eb`
- **Dec:** `15665989955199075307`

## WASM32 Compatibility (`0` Host Imports)
- **Blood `statrs`:** `caps: []`, `0 unsafe`, zero external dependencies — compiles
  directly to freestanding `wasm32-unknown-unknown` with **0 host imports**.
- **Rust `statrs 0.19.1` (`default-features = false, features = ["std"]`):** pulls only
  `approx`, `num-traits` (`libm` + `std`), and `thiserror` — zero `rand`/`getrandom`,
  compiles freestanding on `wasm32-unknown-unknown` with **0 host imports** under `lto = "fat"`.

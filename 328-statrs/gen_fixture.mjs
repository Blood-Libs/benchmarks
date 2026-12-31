#!/usr/bin/env node
// Deterministic fixture generator and independent pure-JS numerical oracle for
// 328-statrs benchmark (Blood statrs v0.1.0 vs Rust statrs 0.19.1).
//
// Guarantees:
// 1. Fixed-seed SplitMix64 PRNG (zero Math.random(), zero timestamps).
// 2. Every continuous f64 result quantized via `Math.round(v * 1e5)` (ties away
//    from zero) is screened so `|frac(v * 1e5) - 0.5| >= 0.03` (at least 3e-7
//    from any rounding boundary), guaranteeing bit-for-bit FNV-1a parity across
//    Blood Native, Rust Native, Blood WASM, and Rust WASM.
// 3. Every discrete `inverse_cdf(p)` input is screened so `min_k |p - cdf(k)| >= 0.005`,
//    preventing any step-edge flip across implementations.

import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const FIXTURE_PATH = join(HERE, "fixture.bin");

const FNV_OFFSET = 0xcbf29ce484222325n;
const FNV_PRIME = 0x0100000001b3n;
const MASK64 = 0xffffffffffffffffn;
const REJECTED = 0xdeadbeefdeadbeefn;
const QSCALE = 100000.0;
const TIE_MARGIN = 0.03;

function mix(h, v) {
  return ((h ^ (v & MASK64)) * FNV_PRIME) & MASK64;
}

// Ties-away-from-zero rounding matching Rust f64::round and Blood std.f64.round.
function roundAway(x) {
  const w = Math.trunc(x);
  const f = x - w;
  if (f >= 0.5) return w + 1;
  if (f <= -0.5) return w - 1;
  return w;
}

function quantizeSafe(val) {
  if (!Number.isFinite(val) || Math.abs(val) > 1e8) return null;
  const scaled = val * QSCALE;
  const frac = Math.abs(scaled - Math.trunc(scaled));
  if (Math.abs(frac - 0.5) < TIE_MARGIN) return null;
  const qi = BigInt(roundAway(scaled));
  return qi & MASK64;
}

function quantizeStrict(val, label) {
  const q = quantizeSafe(val);
  if (q === null) {
    throw new Error(`Quantization safety margin violated for ${label}: val=${val}`);
  }
  return q;
}

// Deterministic SplitMix64 PRNG
class Rng {
  constructor(seed) {
    this.state = BigInt(seed) & MASK64;
  }
  nextU64() {
    this.state = (this.state + 0x9e3779b97f4a7c15n) & MASK64;
    let z = this.state;
    z = ((z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n) & MASK64;
    z = ((z ^ (z >> 27n)) * 0x94d049bb133111ebn) & MASK64;
    return (z ^ (z >> 31n)) & MASK64;
  }
  nextF64() {
    return Number(this.nextU64() >> 11n) / 9007199254740992.0;
  }
  range(lo, hi) {
    return lo + this.nextF64() * (hi - lo);
  }
  int(lo, hi) {
    return lo + Number(this.nextU64() % BigInt(hi - lo + 1));
  }
}

// ---------------------------------------------------------------------------
// Independent pure-JS reference implementations matching statrs 0.19.1
// ---------------------------------------------------------------------------

const SQRT_2 = Math.SQRT2;
const SQRT_2PI = Math.sqrt(2.0 * Math.PI);
const LN_SQRT_2PI = 0.5 * Math.log(2.0 * Math.PI);
const LN_PI = Math.log(Math.PI);
const LN_2_SQRT_E_OVER_PI = Math.log(2.0 * Math.sqrt(Math.E / Math.PI));
const TWO_SQRT_E_OVER_PI = 2.0 * Math.sqrt(Math.E / Math.PI);
const GAMMA_R = 10.900511;
const GAMMA_DK = [
  2.48574089138753565546e-5,
  1.05142378581721974210,
  -3.45687097222016235469,
  4.51227709466894823700,
  -2.98285225323576655721,
  1.05639711577126713077,
  -1.95428773191645869583e-1,
  1.70970543404441224307e-2,
  -5.71926117404305781283e-4,
  4.63399473359905636708e-6,
  -2.71994908488607703910e-9,
];

function lnGamma(x) {
  if (x < 0.5) {
    let s = GAMMA_DK[0];
    for (let i = 1; i < 11; i++) s += GAMMA_DK[i] / (i - x);
    return (
      LN_PI -
      Math.log(Math.sin(Math.PI * x)) -
      Math.log(s) -
      LN_2_SQRT_E_OVER_PI -
      (0.5 - x) * Math.log((0.5 - x + GAMMA_R) / Math.E)
    );
  }
  let s = GAMMA_DK[0];
  for (let i = 1; i < 11; i++) s += GAMMA_DK[i] / (x + i - 1);
  return Math.log(s) + LN_2_SQRT_E_OVER_PI + (x - 0.5) * Math.log((x - 0.5 + GAMMA_R) / Math.E);
}

function gammaFn(x) {
  return Math.exp(lnGamma(x));
}

function digamma(x) {
  let y = x;
  let r = 0.0;
  if (y <= 0.0) {
    const f = y - Math.floor(y);
    r = -Math.PI / Math.tan(Math.PI * f);
    y = 1.0 - y;
  }
  while (y < 12.0) {
    r -= 1.0 / y;
    y += 1.0;
  }
  const inv = 1.0 / y;
  const inv2 = inv * inv;
  r += Math.log(y) - 0.5 * inv - inv2 * (1 / 12 - inv2 * (1 / 120 - inv2 * (1 / 252 - inv2 * (1 / 240 - inv2 / 132))));
  return r;
}

function gammaLr(a, x) {
  if (x <= 0) return 0.0;
  const ax = a * Math.log(x) - x - lnGamma(a);
  if (ax < -709.78271289338399) return a < x ? 1.0 : 0.0;
  if (x <= 1.0 || x <= a) {
    let r = a;
    let c = 1.0;
    let ans = 1.0;
    for (let i = 0; i < 100000; i++) {
      r += 1.0;
      c *= x / r;
      ans += c;
      if (c / ans <= 1e-15) break;
    }
    return Math.exp(ax) * ans / a;
  }
  let y = 1.0 - a;
  let z = x + y + 1.0;
  let c = 0.0;
  let p3 = 1.0, q3 = x, p2 = x + 1.0, q2 = z * x;
  let ans = p2 / q2;
  for (let i = 0; i < 100000; i++) {
    y += 1.0; z += 2.0; c += 1.0;
    const yc = y * c;
    const p = p2 * z - p3 * yc;
    const q = q2 * z - q3 * yc;
    p3 = p2; p2 = p; q3 = q2; q2 = q;
    if (Math.abs(p) > 4503599627370496.0) {
      const bi = 2.22044604925031308085e-16;
      p3 *= bi; p2 *= bi; q3 *= bi; q2 *= bi;
    }
    if (q !== 0.0) {
      const next = p / q;
      const err = Math.abs((ans - next) / next);
      ans = next;
      if (err <= 1e-15) break;
    }
  }
  return 1.0 - Math.exp(ax) * ans;
}

function gammaUr(a, x) {
  return 1.0 - gammaLr(a, x);
}

// High-accuracy erf / erfc via gammaLr(0.5, x^2) + gammaUr(0.5, x^2)
function erfFn(x) {
  if (x === 0) return 0.0;
  const s = x < 0 ? -1.0 : 1.0;
  return s * gammaLr(0.5, x * x);
}

function erfcFn(x) {
  if (x < 0) return 2.0 - erfcFn(-x);
  if (x === 0) return 1.0;
  return gammaUr(0.5, x * x);
}

function erfInv(y) {
  if (y === 0) return 0.0;
  const s = y < 0 ? -1.0 : 1.0;
  const ay = Math.abs(y);
  let lo = 0.0, hi = 6.0;
  for (let i = 0; i < 80; i++) {
    const mid = 0.5 * (lo + hi);
    if (erfFn(mid) < ay) lo = mid; else hi = mid;
  }
  return s * 0.5 * (lo + hi);
}

function erfcInv(q) {
  if (q === 1.0) return 0.0;
  if (q > 1.0) return -erfcInv(2.0 - q);
  let lo = 0.0, hi = 10.0;
  for (let i = 0; i < 90; i++) {
    const mid = 0.5 * (lo + hi);
    if (erfcFn(mid) > q) lo = mid; else hi = mid;
  }
  return 0.5 * (lo + hi);
}

function invGammaLr(a, p) {
  let lo = 0.0;
  let hi = Math.max(a + 10.0 * Math.sqrt(a) + 20.0, 10.0);
  while (gammaLr(a, hi) < p) hi *= 2.0;
  for (let i = 0; i < 100; i++) {
    const mid = 0.5 * (lo + hi);
    if (gammaLr(a, mid) < p) lo = mid; else hi = mid;
  }
  return 0.5 * (lo + hi);
}

function lnBeta(a, b) {
  return lnGamma(a) + lnGamma(b) - lnGamma(a + b);
}

function betaReg(a, b, x) {
  if (x <= 0.0) return 0.0;
  if (x >= 1.0) return 1.0;
  const bt = Math.exp(lnGamma(a + b) - lnGamma(a) - lnGamma(b) + a * Math.log(x) + b * Math.log(1.0 - x));
  const sym = x >= (a + 1.0) / (a + b + 2.0);
  const aa = sym ? b : a;
  const bb = sym ? a : b;
  const xx = sym ? 1.0 - x : x;
  const qab = aa + bb, qap = aa + 1.0, qam = aa - 1.0;
  let c = 1.0;
  let d = 1.0 - qab * xx / qap;
  if (Math.abs(d) < 1e-30) d = 1e-30;
  d = 1.0 / d;
  let h = d;
  for (let m = 1; m <= 500; m++) {
    const m2 = 2 * m;
    let num = m * (bb - m) * xx / ((qam + m2) * (aa + m2));
    d = 1.0 + num * d; if (Math.abs(d) < 1e-30) d = 1e-30;
    c = 1.0 + num / c; if (Math.abs(c) < 1e-30) c = 1e-30;
    d = 1.0 / d;
    h *= d * c;
    num = -(aa + m) * (qab + m) * xx / ((aa + m2) * (qap + m2));
    d = 1.0 + num * d; if (Math.abs(d) < 1e-30) d = 1e-30;
    c = 1.0 + num / c; if (Math.abs(c) < 1e-30) c = 1e-30;
    d = 1.0 / d;
    const del = d * c;
    h *= del;
    if (Math.abs(del - 1.0) < 1e-14) break;
  }
  const val = bt * h / aa;
  return sym ? 1.0 - val : val;
}

function invBetaReg(a, b, p) {
  let lo = 0.0, hi = 1.0;
  for (let i = 0; i < 90; i++) {
    const mid = 0.5 * (lo + hi);
    if (betaReg(a, b, mid) < p) lo = mid; else hi = mid;
  }
  return 0.5 * (lo + hi);
}

function lnFactorial(n) {
  if (n <= 1) return 0.0;
  return lnGamma(n + 1.0);
}

function lnBinomial(n, k) {
  if (k > n) return -Infinity;
  return lnFactorial(n) - lnFactorial(k) - lnFactorial(n - k);
}

// Continuous distribution evaluator returning [pdf, ln_pdf, cdf, sf, inv_cdf]
function evalContinuous(kind, p1, p2, p3, x, prob) {
  switch (kind) {
    case 0: { // Normal(mean=p1, sd=p2)
      const d = (x - p1) / p2;
      const pdf = Math.exp(-0.5 * d * d) / (SQRT_2PI * p2);
      const ln_pdf = -0.5 * d * d - LN_SQRT_2PI - Math.log(p2);
      const cdf = 0.5 * erfcFn((p1 - x) / (p2 * SQRT_2));
      const sf = 0.5 * erfcFn((x - p1) / (p2 * SQRT_2));
      const icdf = p1 - p2 * SQRT_2 * erfcInv(2.0 * prob);
      return [pdf, ln_pdf, cdf, sf, icdf];
    }
    case 1: { // StudentsT(loc=p1, scale=p2, df=p3)
      const d = (x - p1) / p2;
      const ln_pdf = lnGamma(0.5 * (p3 + 1.0)) - lnGamma(0.5 * p3) - 0.5 * Math.log(p3 * Math.PI) - Math.log(p2) - 0.5 * (p3 + 1.0) * Math.log(1.0 + d * d / p3);
      const pdf = Math.exp(ln_pdf);
      const k = (x - p1) / p2;
      const h = p3 / (p3 + k * k);
      const ib = 0.5 * betaReg(0.5 * p3, 0.5, h);
      const cdf = k <= 0.0 ? ib : 1.0 - ib;
      const sf = k >= 0.0 ? ib : 1.0 - ib;
      let icdf;
      if (prob === 0.5) {
        icdf = p1;
      } else {
        const y = invBetaReg(0.5 * p3, 0.5, 2.0 * Math.min(prob, 1.0 - prob));
        const t = Math.sqrt(p3 * (1.0 - y) / y);
        icdf = prob < 0.5 ? p1 - p2 * t : p1 + p2 * t;
      }
      return [pdf, ln_pdf, cdf, sf, icdf];
    }
    case 2: { // ChiSquared(df=p1) = Gamma(p1/2, 0.5)
      return evalContinuous(3, 0.5 * p1, 0.5, 0.0, x, prob);
    }
    case 3: { // Gamma(shape=p1, rate=p2)
      const ln_pdf = p1 * Math.log(p2) + (p1 - 1.0) * Math.log(x) - p2 * x - lnGamma(p1);
      const pdf = Math.exp(ln_pdf);
      const cdf = gammaLr(p1, x * p2);
      const sf = gammaUr(p1, x * p2);
      const icdf = invGammaLr(p1, prob) / p2;
      return [pdf, ln_pdf, cdf, sf, icdf];
    }
    case 4: { // Beta(a=p1, b=p2)
      const ln_pdf = (p1 - 1.0) * Math.log(x) + (p2 - 1.0) * Math.log(1.0 - x) - lnBeta(p1, p2);
      const pdf = Math.exp(ln_pdf);
      const cdf = betaReg(p1, p2, x);
      const sf = betaReg(p2, p1, 1.0 - x);
      const icdf = invBetaReg(p1, p2, prob);
      return [pdf, ln_pdf, cdf, sf, icdf];
    }
    case 5: { // Exp(rate=p1)
      const pdf = p1 * Math.exp(-p1 * x);
      const ln_pdf = Math.log(p1) - p1 * x;
      const cdf = 1.0 - Math.exp(-p1 * x);
      const sf = Math.exp(-p1 * x);
      const icdf = -Math.log(1.0 - prob) / p1;
      return [pdf, ln_pdf, cdf, sf, icdf];
    }
    case 6: { // Weibull(shape=p1, scale=p2)
      const u = x / p2;
      const ln_pdf = Math.log(p1) + (p1 - 1.0) * Math.log(u) - Math.pow(u, p1) - Math.log(p2);
      const pdf = Math.exp(ln_pdf);
      const sf = Math.exp(-Math.pow(u, p1));
      const cdf = 1.0 - sf;
      const icdf = p2 * Math.pow(-Math.log(1.0 - prob), 1.0 / p1);
      return [pdf, ln_pdf, cdf, sf, icdf];
    }
    case 7: { // LogNormal(loc=p1, scale=p2)
      const a = (Math.log(x) - p1) / p2;
      const ln_pdf = -0.5 * a * a - Math.log(x * p2 * SQRT_2PI);
      const pdf = Math.exp(ln_pdf);
      const cdf = 0.5 * erfcFn((p1 - Math.log(x)) / (p2 * SQRT_2));
      const sf = 0.5 * erfcFn((Math.log(x) - p1) / (p2 * SQRT_2));
      const icdf = Math.exp(p1 - p2 * SQRT_2 * erfcInv(2.0 * prob));
      return [pdf, ln_pdf, cdf, sf, icdf];
    }
    case 8: { // Cauchy(loc=p1, scale=p2)
      const z = (x - p1) / p2;
      const pdf = 1.0 / (Math.PI * p2 * (1.0 + z * z));
      const ln_pdf = Math.log(pdf);
      const cdf = 0.5 + Math.atan(z) / Math.PI;
      const sf = 0.5 - Math.atan(z) / Math.PI;
      const icdf = p1 + p2 * Math.tan(Math.PI * (prob - 0.5));
      return [pdf, ln_pdf, cdf, sf, icdf];
    }
    case 9: { // Laplace(loc=p1, scale=p2)
      const ln_pdf = -Math.log(2.0 * p2) - Math.abs(x - p1) / p2;
      const pdf = Math.exp(ln_pdf);
      const cdf = x < p1 ? 0.5 * Math.exp((x - p1) / p2) : 1.0 - 0.5 * Math.exp(-(x - p1) / p2);
      const sf = x < p1 ? 1.0 - 0.5 * Math.exp((x - p1) / p2) : 0.5 * Math.exp(-(x - p1) / p2);
      const icdf = prob < 0.5 ? p1 + p2 * Math.log(2.0 * prob) : p1 - p2 * Math.log(2.0 * (1.0 - prob));
      return [pdf, ln_pdf, cdf, sf, icdf];
    }
    case 10: { // FisherSnedecor(d1=p1, d2=p2)
      const ln_pdf = 0.5 * (p1 * Math.log(p1 * x) + p2 * Math.log(p2) - (p1 + p2) * Math.log(p1 * x + p2)) - Math.log(x) - lnBeta(0.5 * p1, 0.5 * p2);
      const pdf = Math.exp(ln_pdf);
      const cdf = betaReg(0.5 * p1, 0.5 * p2, p1 * x / (p1 * x + p2));
      const sf = betaReg(0.5 * p2, 0.5 * p1, p2 / (p1 * x + p2));
      const z = invBetaReg(0.5 * p1, 0.5 * p2, prob);
      const icdf = p2 / (p1 * (1.0 / z - 1.0));
      return [pdf, ln_pdf, cdf, sf, icdf];
    }
    default:
      throw new Error(`Unknown continuous kind ${kind}`);
  }
}

// Discrete evaluator returning { pmf, ln_pmf, cdf, sf, inv_cdf, stepMargin }
function evalDiscrete(kind, k, u1, u2, f1, f2, prob) {
  let cdfFn, sfFn, lnPmfFn, kMin = 0, kMax = 200;
  switch (kind) {
    case 0: { // Poisson(lambda=f1)
      cdfFn = (m) => gammaUr(m + 1.0, f1);
      sfFn = (m) => gammaLr(m + 1.0, f1);
      lnPmfFn = (m) => -f1 + m * Math.log(f1) - lnFactorial(m);
      kMax = Math.ceil(f1 + 10 * Math.sqrt(f1) + 20);
      break;
    }
    case 1: { // Binomial(p=f1, n=u1)
      cdfFn = (m) => m >= u1 ? 1.0 : betaReg(u1 - m, m + 1, 1.0 - f1);
      sfFn = (m) => m >= u1 ? 0.0 : betaReg(m + 1, u1 - m, f1);
      lnPmfFn = (m) => lnBinomial(u1, m) + m * Math.log(f1) + (u1 - m) * Math.log(1.0 - f1);
      kMax = u1;
      break;
    }
    case 2: { // Geometric(p=f1), support {1, 2, ...}
      kMin = 1;
      cdfFn = (m) => m === 0 ? 0.0 : 1.0 - Math.pow(1.0 - f1, m);
      sfFn = (m) => m === 0 ? 1.0 : Math.pow(1.0 - f1, m);
      lnPmfFn = (m) => m === 0 ? -Infinity : (m - 1) * Math.log(1.0 - f1) + Math.log(f1);
      kMax = Math.ceil(Math.log(1e-6) / Math.log(1.0 - f1)) + 5;
      break;
    }
    case 3: { // NegativeBinomial(r=f1, p=f2)
      cdfFn = (m) => betaReg(f1, m + 1.0, f2);
      sfFn = (m) => betaReg(m + 1.0, f1, 1.0 - f2);
      lnPmfFn = (m) => lnGamma(f1 + m) - lnGamma(f1) - lnGamma(m + 1.0) + f1 * Math.log(f2) + m * Math.log(1.0 - f2);
      kMax = Math.ceil(f1 * (1.0 - f2) / f2 + 12 * Math.sqrt(f1 * (1.0 - f2)) / f2 + 30);
      break;
    }
    case 4: { // Hypergeometric(pop=u1, succ=u2, draws=Math.round(f1))
      const pop = u1, succ = u2, draws = Math.round(f1);
      lnPmfFn = (m) => lnBinomial(succ, m) + lnBinomial(pop - succ, draws - m) - lnBinomial(pop, draws);
      cdfFn = (m) => {
        if (m >= Math.min(succ, draws)) return 1.0;
        let s = 0.0;
        for (let i = 0; i <= m; i++) s += Math.exp(lnPmfFn(i));
        return Math.min(1.0, s);
      };
      sfFn = (m) => 1.0 - cdfFn(m);
      kMax = Math.min(succ, draws);
      break;
    }
    default:
      throw new Error(`Unknown discrete kind ${kind}`);
  }
  const ln_pmf = lnPmfFn(k);
  const pmf = Math.exp(ln_pmf);
  const cdf = cdfFn(k);
  const sf = sfFn(k);

  let inv = kMax;
  let minGap = Infinity;
  for (let m = kMin; m <= kMax; m++) {
    const cm = cdfFn(m);
    const gap = Math.abs(cm - prob);
    if (gap < minGap) minGap = gap;
    if (inv === kMax && cm >= prob) inv = m;
  }
  return { pmf, ln_pmf, cdf, sf, inv_cdf: inv, stepMargin: minGap };
}

// Descriptive & Order Statistics oracle matching statrs 0.19.1
function evalSeriesStats(xs, ys, quantiles) {
  const n = xs.length;
  let mn = xs[0], mx = xs[0];
  let m = 0, m2 = 0, m3 = 0;
  let qm = 0;
  for (let i = 0; i < n; i++) {
    const x = xs[i];
    if (x < mn) mn = x;
    if (x > mx) mx = x;
    const k = i + 1;
    const delta = x - m;
    const delta_n = delta / k;
    const new_m = m + delta_n;
    m3 += delta * delta_n * delta_n * (k - 1) * (k - 2) - 3.0 * delta_n * m2;
    m2 += delta * (x - new_m);
    m = new_m;
    qm += (x * x - qm) / k;
  }
  const vari = m2 / (n - 1);
  const sd = Math.sqrt(vari);
  const popVar = m2 / n;
  const qmean = Math.sqrt(qm);
  const skew = (m3 / n) / Math.pow(m2 / n, 1.5);

  let m1c = 0, m2c = 0, com = 0;
  for (let i = 0; i < n; i++) {
    const k = i + 1;
    const old2 = m2c;
    m1c += (xs[i] - m1c) / k;
    m2c += (ys[i] - m2c) / k;
    com += (xs[i] - m1c) * (ys[i] - old2);
  }
  const cov = com / (n - 1);
  const popCov = com / n;

  const sorted = [...xs].sort((a, b) => a - b);
  const kMid = Math.floor(n / 2);
  const med = (n % 2 === 1) ? sorted[kMid] : 0.5 * (sorted[kMid - 1] + sorted[kMid]);
  function quant(tau) {
    const h = (n + 1.0 / 3.0) * tau + 1.0 / 3.0;
    const hf = Math.trunc(h);
    if (hf <= 0 || tau === 0) return sorted[0];
    if (hf >= n || tau === 1) return sorted[n - 1];
    const a = sorted[hf - 1];
    const b = sorted[hf];
    return a + (h - hf) * (b - a);
  }
  const iqr = quant(0.75) - quant(0.25);
  const qVals = quantiles.map(quant);

  // Ranks on first 64 elements (RankTieBreaker::Average)
  const rLen = Math.min(64, n);
  const enumIdx = Array.from({ length: rLen }, (_, i) => [i, xs[i]]);
  enumIdx.sort((a, b) => a[1] !== b[1] ? a[1] - b[1] : a[0] - b[0]);
  const rOut = new Array(rLen).fill(0);
  let prev = 0;
  for (let i = 1; i <= rLen; i++) {
    if (i === rLen || Math.abs(enumIdx[i][1] - enumIdx[prev][1]) > 0.0) {
      const rankVal = i / 2.0 + prev / 2.0 + 0.5;
      for (let j = prev; j < i; j++) rOut[enumIdx[j][0]] = rankVal;
      prev = i;
    }
  }

  return { vals: [mn, mx, m, vari, sd, popVar, qmean, skew, cov, popCov, med, iqr, ...qVals], ranks: rOut };
}

function buildFixture(cfg) {
  const rng = new Rng(cfg.seed);
  const quantiles = [0.05, 0.1, 0.25, 0.5, 0.75, 0.9, 0.95, 0.99];

  // 1. Special function queries
  const specRecords = [];
  for (let kind = 0; kind < 6; kind++) {
    for (let idx = 0; idx < cfg.specPerKind; idx++) {
      let accepted = null;
      for (let tries = 0; tries < 500; tries++) {
        let a = 0, b = 0, x = 0;
        let outs = [];
        if (kind === 0) {
          x = rng.range(-3.2, 3.2);
          outs = [erfFn(x), erfcFn(x)];
        } else if (kind === 1) {
          a = rng.range(-0.98, 0.98);
          b = rng.range(0.002, 1.98);
          outs = [erfInv(a), erfcInv(b)];
        } else if (kind === 2) {
          a = rng.range(0.25, 60.0);
          outs = [lnGamma(a), digamma(a)];
        } else if (kind === 3) {
          a = rng.range(0.6, 35.0);
          x = rng.range(0.3, 50.0);
          outs = [gammaLr(a, x), gammaUr(a, x)];
        } else if (kind === 4) {
          a = rng.range(0.6, 15.0);
          b = rng.range(0.6, 15.0);
          x = rng.range(0.05, 0.95);
          outs = [lnBeta(a, b), betaReg(a, b, x), invBetaReg(a, b, x)];
        } else {
          const n = rng.int(10, 400);
          const k = rng.int(1, n - 1);
          a = n; b = k;
          outs = [lnFactorial(n), lnBinomial(n, k)];
        }
        if (outs.every((v) => quantizeSafe(v) !== null)) {
          accepted = { kind, a, b, x, outs };
          break;
        }
      }
      if (!accepted) throw new Error(`Failed to screen spec kind=${kind}`);
      specRecords.push(accepted);
    }
  }

  // 2. Continuous distribution queries (11 distributions)
  const contRecords = [];
  for (let kind = 0; kind < 11; kind++) {
    for (let idx = 0; idx < cfg.contPerKind; idx++) {
      let accepted = null;
      for (let tries = 0; tries < 500; tries++) {
        let p1 = 0, p2 = 0, p3 = 0, x = 0;
        const prob = rng.range(0.04, 0.96);
        switch (kind) {
          case 0: p1 = rng.range(-10, 10); p2 = rng.range(0.5, 5.0); x = p1 + rng.range(-2.5, 2.5) * p2; break;
          case 1: p1 = rng.range(-5, 5); p2 = rng.range(0.5, 3.0); p3 = rng.range(2.5, 25.0); x = p1 + rng.range(-2.5, 2.5) * p2; break;
          case 2: p1 = rng.range(2.0, 30.0); x = rng.range(0.5, p1 * 1.8); break;
          case 3: p1 = rng.range(1.2, 14.0); p2 = rng.range(0.4, 3.5); x = rng.range(0.3, (p1 / p2) * 2.0); break;
          case 4: p1 = rng.range(0.7, 10.0); p2 = rng.range(0.7, 10.0); x = rng.range(0.05, 0.95); break;
          case 5: p1 = rng.range(0.3, 4.0); x = rng.range(0.05, 4.0 / p1); break;
          case 6: p1 = rng.range(0.8, 6.0); p2 = rng.range(0.5, 8.0); x = rng.range(0.2 * p2, 1.8 * p2); break;
          case 7: p1 = rng.range(-1.5, 1.5); p2 = rng.range(0.25, 1.4); x = Math.exp(p1 + rng.range(-2.0, 2.0) * p2); break;
          case 8: p1 = rng.range(-5, 5); p2 = rng.range(0.5, 4.0); x = p1 + rng.range(-3.0, 3.0) * p2; break;
          case 9: p1 = rng.range(-5, 5); p2 = rng.range(0.5, 4.0); x = p1 + rng.range(-3.0, 3.0) * p2; break;
          case 10: p1 = rng.range(2.0, 18.0); p2 = rng.range(3.0, 22.0); x = rng.range(0.2, 4.0); break;
        }
        const outs = evalContinuous(kind, p1, p2, p3, x, prob);
        if (outs.every((v) => quantizeSafe(v) !== null)) {
          accepted = { kind, p1, p2, p3, x, prob, outs };
          break;
        }
      }
      if (!accepted) throw new Error(`Failed to screen cont kind=${kind}`);
      contRecords.push(accepted);
    }
  }

  // 3. Discrete distribution queries (5 distributions)
  const discRecords = [];
  for (let kind = 0; kind < 5; kind++) {
    for (let idx = 0; idx < cfg.discPerKind; idx++) {
      let accepted = null;
      for (let tries = 0; tries < 500; tries++) {
        let k = 0, u1 = 0, u2 = 0, f1 = 0, f2 = 0;
        const prob = rng.range(0.05, 0.95);
        switch (kind) {
          case 0: {
            f1 = rng.range(1.5, 25.0);
            k = rng.int(0, Math.round(f1 * 1.5));
            break;
          }
          case 1: {
            u1 = rng.int(8, 60);
            f1 = rng.range(0.12, 0.88);
            k = rng.int(1, u1 - 1);
            break;
          }
          case 2: {
            f1 = rng.range(0.08, 0.75);
            k = rng.int(1, 15);
            break;
          }
          case 3: {
            f1 = rng.range(2.0, 12.0);
            f2 = rng.range(0.2, 0.8);
            k = rng.int(0, 18);
            break;
          }
          case 4: {
            // Keep draws + successes <= pop so min == 0 (safe for statrs 0.19.1 DiscreteCDF::inverse_cdf)
            u1 = rng.int(30, 80);
            u2 = rng.int(6, Math.floor(u1 / 2) - 1);
            const draws = rng.int(4, Math.floor(u1 / 2) - 1);
            f1 = draws;
            k = rng.int(0, Math.min(u2, draws));
            break;
          }
        }
        const ev = evalDiscrete(kind, k, u1, u2, f1, f2, prob);
        if (
          ev.stepMargin >= 0.005 &&
          [ev.pmf, ev.ln_pmf, ev.cdf, ev.sf].every((v) => quantizeSafe(v) !== null)
        ) {
          accepted = { kind, k, u1, u2, f1, f2, prob, ev };
          break;
        }
      }
      if (!accepted) throw new Error(`Failed to screen disc kind=${kind}`);
      discRecords.push(accepted);
    }
  }

  // 4. Financial / telemetry paired series
  const seriesPairs = [];
  for (let s = 0; s < cfg.nSeries; s++) {
    let accepted = null;
    for (let tries = 0; tries < 200; tries++) {
      const xs = new Array(cfg.seriesLen);
      const ys = new Array(cfg.seriesLen);
      const base = rng.range(50.0, 500.0);
      const drift = rng.range(-0.15, 0.15);
      const vol = rng.range(1.0, 12.0);
      let price = base;
      for (let i = 0; i < cfg.seriesLen; i++) {
        // Approximate Gaussian shock (sum of 4 uniforms - 2) + occasional exact ties for ranks
        const shock = (rng.nextF64() + rng.nextF64() + rng.nextF64() + rng.nextF64() - 2.0) * vol;
        price = Math.max(1.0, price + drift + shock);
        // Round to 3 decimal places to emulate realistic financial ticks & create natural ties
        xs[i] = Math.round(price * 1000.0) / 1000.0;
        const shockY = (rng.nextF64() + rng.nextF64() + rng.nextF64() + rng.nextF64() - 2.0) * vol * 0.7;
        ys[i] = Math.round((0.65 * xs[i] + 15.0 + shockY) * 1000.0) / 1000.0;
      }
      const st = evalSeriesStats(xs, ys, quantiles);
      if (
        st.vals.every((v) => quantizeSafe(v) !== null) &&
        st.ranks.every((v) => quantizeSafe(v) !== null)
      ) {
        accepted = { xs, ys, st };
        break;
      }
    }
    if (!accepted) throw new Error(`Failed to screen series s=${s}`);
    seriesPairs.push(accepted);
  }

  // Pack binary buffer
  const totalBytes =
    32 +
    specRecords.length * 32 +
    contRecords.length * 48 +
    discRecords.length * 56 +
    quantiles.length * 8 +
    seriesPairs.length * 2 * cfg.seriesLen * 8;

  const buf = Buffer.alloc(totalBytes);
  let off = 0;
  buf.write("STRS", 0, 4, "ascii"); off = 4;
  buf.writeUInt32LE(1, off); off += 4;
  buf.writeUInt32LE(specRecords.length, off); off += 4;
  buf.writeUInt32LE(contRecords.length, off); off += 4;
  buf.writeUInt32LE(discRecords.length, off); off += 4;
  buf.writeUInt32LE(seriesPairs.length, off); off += 4;
  buf.writeUInt32LE(cfg.seriesLen, off); off += 4;
  buf.writeUInt32LE(quantiles.length, off); off += 4;

  for (const r of specRecords) {
    buf.writeUInt32LE(r.kind, off); off += 4;
    buf.writeUInt32LE(0, off); off += 4;
    buf.writeDoubleLE(r.a, off); off += 8;
    buf.writeDoubleLE(r.b, off); off += 8;
    buf.writeDoubleLE(r.x, off); off += 8;
  }
  for (const r of contRecords) {
    buf.writeUInt32LE(r.kind, off); off += 4;
    buf.writeUInt32LE(0, off); off += 4;
    buf.writeDoubleLE(r.p1, off); off += 8;
    buf.writeDoubleLE(r.p2, off); off += 8;
    buf.writeDoubleLE(r.p3, off); off += 8;
    buf.writeDoubleLE(r.x, off); off += 8;
    buf.writeDoubleLE(r.prob, off); off += 8;
  }
  for (const r of discRecords) {
    buf.writeUInt32LE(r.kind, off); off += 4;
    buf.writeUInt32LE(0, off); off += 4;
    buf.writeBigUInt64LE(BigInt(r.k), off); off += 8;
    buf.writeBigUInt64LE(BigInt(r.u1), off); off += 8;
    buf.writeBigUInt64LE(BigInt(r.u2), off); off += 8;
    buf.writeDoubleLE(r.f1, off); off += 8;
    buf.writeDoubleLE(r.f2, off); off += 8;
    buf.writeDoubleLE(r.prob, off); off += 8;
  }
  for (const q of quantiles) {
    buf.writeDoubleLE(q, off); off += 8;
  }
  for (const sp of seriesPairs) {
    for (const v of sp.xs) { buf.writeDoubleLE(v, off); off += 8; }
    for (const v of sp.ys) { buf.writeDoubleLE(v, off); off += 8; }
  }
  if (off !== totalBytes) throw new Error(`Offset mismatch: ${off} vs ${totalBytes}`);

  // Compute exact FNV-1a checksum in exact kernel order
  let h = FNV_OFFSET;
  for (const r of specRecords) {
    for (const v of r.outs) h = mix(h, quantizeStrict(v, `spec kind=${r.kind}`));
  }
  for (const r of contRecords) {
    for (const v of r.outs) h = mix(h, quantizeStrict(v, `cont kind=${r.kind}`));
  }
  for (const r of discRecords) {
    h = mix(h, quantizeStrict(r.ev.pmf, `disc pmf kind=${r.kind}`));
    h = mix(h, quantizeStrict(r.ev.ln_pmf, `disc lnpmf kind=${r.kind}`));
    h = mix(h, quantizeStrict(r.ev.cdf, `disc cdf kind=${r.kind}`));
    h = mix(h, quantizeStrict(r.ev.sf, `disc sf kind=${r.kind}`));
    h = mix(h, BigInt(r.ev.inv_cdf));
  }
  for (const sp of seriesPairs) {
    for (const v of sp.st.vals) h = mix(h, quantizeStrict(v, "series val"));
    for (const r of sp.st.ranks) h = mix(h, quantizeStrict(r, "series rank"));
  }
  h = mix(h, BigInt(specRecords.length));
  h = mix(h, BigInt(contRecords.length));
  h = mix(h, BigInt(discRecords.length));
  h = mix(h, BigInt(seriesPairs.length));
  if (h === REJECTED) h ^= 1n;

  return { buf, checksum: h };
}

// Main full benchmark fixture
const full = buildFixture({
  seed: 0x32857a75cafebaben,
  specPerKind: 100,   // 600 spec records
  contPerKind: 50,    // 550 cont records
  discPerKind: 50,    // 250 disc records
  nSeries: 16,        // 16 paired series
  seriesLen: 256,     // 256 f64s per series
});

writeFileSync(FIXTURE_PATH, full.buf);
const sha256 = createHash("sha256").update(full.buf).digest("hex");

console.log(`Wrote ${FIXTURE_PATH}`);
console.log(`  bytes:    ${full.buf.length}`);
console.log(`  sha256:   ${sha256}`);
console.log(`  checksum: 0x${full.checksum.toString(16).padStart(16, "0")} (${full.checksum.toString(10)})`);

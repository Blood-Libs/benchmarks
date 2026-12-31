use statrs::distribution::{
    Beta, Binomial, Cauchy, ChiSquared, Continuous, ContinuousCDF, Discrete, DiscreteCDF, Exp,
    FisherSnedecor, Gamma, Geometric, Hypergeometric, Laplace, LogNormal, NegativeBinomial, Normal,
    Poisson, StudentsT, Weibull,
};
use statrs::function::beta::{beta_reg, inv_beta_reg, ln_beta};
use statrs::function::erf::{erf, erf_inv, erfc, erfc_inv};
use statrs::function::factorial::{ln_binomial, ln_factorial};
use statrs::function::gamma::{digamma, gamma_lr, gamma_ur, ln_gamma};
use statrs::statistics::{
    Accumulate, Data, OnlineMoments, OrderStatistics, RankTieBreaker, Statistics,
};

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;
const QSCALE: f64 = 100_000.0;
const HEADER_LEN: usize = 32;
const SPEC_STRIDE: usize = 32;
const CONT_STRIDE: usize = 48;
const DISC_STRIDE: usize = 56;

#[inline(always)]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(FNV_PRIME)
}

#[inline(always)]
fn quantize(v: f64) -> u64 {
    ((v * QSCALE).round() as i64) as u64
}

#[inline(always)]
fn read_u32_le(data: &[u8], at: usize) -> usize {
    u32::from_le_bytes(data[at..at + 4].try_into().unwrap()) as usize
}

#[inline(always)]
fn read_u64_le(data: &[u8], at: usize) -> u64 {
    u64::from_le_bytes(data[at..at + 8].try_into().unwrap())
}

#[inline(always)]
fn read_f64_le(data: &[u8], at: usize) -> f64 {
    f64::from_le_bytes(data[at..at + 8].try_into().unwrap())
}

pub fn one_call(data: &[u8]) -> u64 {
    if data.len() < HEADER_LEN || &data[0..4] != b"STRS" {
        return REJECTED;
    }
    if read_u32_le(data, 4) != 1 {
        return REJECTED;
    }

    let n_spec = read_u32_le(data, 8);
    let n_cont = read_u32_le(data, 12);
    let n_disc = read_u32_le(data, 16);
    let n_series = read_u32_le(data, 20);
    let series_len = read_u32_le(data, 24);
    let n_quantiles = read_u32_le(data, 28);

    if !(2..=65536).contains(&series_len) || n_quantiles > 64 {
        return REJECTED;
    }

    let spec_off = HEADER_LEN;
    let cont_off = spec_off + n_spec * SPEC_STRIDE;
    let disc_off = cont_off + n_cont * CONT_STRIDE;
    let quant_off = disc_off + n_disc * DISC_STRIDE;
    let series_off = quant_off + n_quantiles * 8;
    let expected_len = series_off + n_series * 2 * series_len * 8;
    if data.len() != expected_len {
        return REJECTED;
    }

    let mut h = FNV_OFFSET;

    // 1. Special functions
    for si in 0..n_spec {
        let base = spec_off + si * SPEC_STRIDE;
        let kind = read_u32_le(data, base);
        let a = read_f64_le(data, base + 8);
        let b = read_f64_le(data, base + 16);
        let x = read_f64_le(data, base + 24);

        match kind {
            0 => {
                h = mix(h, quantize(erf(x)));
                h = mix(h, quantize(erfc(x)));
            }
            1 => {
                h = mix(h, quantize(erf_inv(a)));
                h = mix(h, quantize(erfc_inv(b)));
            }
            2 => {
                h = mix(h, quantize(ln_gamma(a)));
                h = mix(h, quantize(digamma(a)));
            }
            3 => {
                h = mix(h, quantize(gamma_lr(a, x)));
                h = mix(h, quantize(gamma_ur(a, x)));
            }
            4 => {
                h = mix(h, quantize(ln_beta(a, b)));
                h = mix(h, quantize(beta_reg(a, b, x)));
                h = mix(h, quantize(inv_beta_reg(a, b, x)));
            }
            5 => {
                let n = a as u64;
                let k = b as u64;
                h = mix(h, quantize(ln_factorial(n)));
                h = mix(h, quantize(ln_binomial(n, k)));
            }
            _ => return REJECTED,
        }
    }

    // 2. Continuous distributions
    for ci in 0..n_cont {
        let base = cont_off + ci * CONT_STRIDE;
        let kind = read_u32_le(data, base);
        let p1 = read_f64_le(data, base + 8);
        let p2 = read_f64_le(data, base + 16);
        let p3 = read_f64_le(data, base + 24);
        let x = read_f64_le(data, base + 32);
        let prob = read_f64_le(data, base + 40);

        match kind {
            0 => {
                let Ok(d) = Normal::new(p1, p2) else { return REJECTED };
                h = mix(h, quantize(d.pdf(x)));
                h = mix(h, quantize(d.ln_pdf(x)));
                h = mix(h, quantize(d.cdf(x)));
                h = mix(h, quantize(d.sf(x)));
                h = mix(h, quantize(d.inverse_cdf(prob)));
            }
            1 => {
                let Ok(d) = StudentsT::new(p1, p2, p3) else { return REJECTED };
                h = mix(h, quantize(d.pdf(x)));
                h = mix(h, quantize(d.ln_pdf(x)));
                h = mix(h, quantize(d.cdf(x)));
                h = mix(h, quantize(d.sf(x)));
                h = mix(h, quantize(d.inverse_cdf(prob)));
            }
            2 => {
                let Ok(d) = ChiSquared::new(p1) else { return REJECTED };
                h = mix(h, quantize(d.pdf(x)));
                h = mix(h, quantize(d.ln_pdf(x)));
                h = mix(h, quantize(d.cdf(x)));
                h = mix(h, quantize(d.sf(x)));
                h = mix(h, quantize(d.inverse_cdf(prob)));
            }
            3 => {
                let Ok(d) = Gamma::new(p1, p2) else { return REJECTED };
                h = mix(h, quantize(d.pdf(x)));
                h = mix(h, quantize(d.ln_pdf(x)));
                h = mix(h, quantize(d.cdf(x)));
                h = mix(h, quantize(d.sf(x)));
                h = mix(h, quantize(d.inverse_cdf(prob)));
            }
            4 => {
                let Ok(d) = Beta::new(p1, p2) else { return REJECTED };
                h = mix(h, quantize(d.pdf(x)));
                h = mix(h, quantize(d.ln_pdf(x)));
                h = mix(h, quantize(d.cdf(x)));
                h = mix(h, quantize(d.sf(x)));
                h = mix(h, quantize(d.inverse_cdf(prob)));
            }
            5 => {
                let Ok(d) = Exp::new(p1) else { return REJECTED };
                h = mix(h, quantize(d.pdf(x)));
                h = mix(h, quantize(d.ln_pdf(x)));
                h = mix(h, quantize(d.cdf(x)));
                h = mix(h, quantize(d.sf(x)));
                h = mix(h, quantize(d.inverse_cdf(prob)));
            }
            6 => {
                let Ok(d) = Weibull::new(p1, p2) else { return REJECTED };
                h = mix(h, quantize(d.pdf(x)));
                h = mix(h, quantize(d.ln_pdf(x)));
                h = mix(h, quantize(d.cdf(x)));
                h = mix(h, quantize(d.sf(x)));
                h = mix(h, quantize(d.inverse_cdf(prob)));
            }
            7 => {
                let Ok(d) = LogNormal::new(p1, p2) else { return REJECTED };
                h = mix(h, quantize(d.pdf(x)));
                h = mix(h, quantize(d.ln_pdf(x)));
                h = mix(h, quantize(d.cdf(x)));
                h = mix(h, quantize(d.sf(x)));
                h = mix(h, quantize(d.inverse_cdf(prob)));
            }
            8 => {
                let Ok(d) = Cauchy::new(p1, p2) else { return REJECTED };
                h = mix(h, quantize(d.pdf(x)));
                h = mix(h, quantize(d.ln_pdf(x)));
                h = mix(h, quantize(d.cdf(x)));
                h = mix(h, quantize(d.sf(x)));
                h = mix(h, quantize(d.inverse_cdf(prob)));
            }
            9 => {
                let Ok(d) = Laplace::new(p1, p2) else { return REJECTED };
                h = mix(h, quantize(d.pdf(x)));
                h = mix(h, quantize(d.ln_pdf(x)));
                h = mix(h, quantize(d.cdf(x)));
                h = mix(h, quantize(d.sf(x)));
                h = mix(h, quantize(d.inverse_cdf(prob)));
            }
            10 => {
                let Ok(d) = FisherSnedecor::new(p1, p2) else { return REJECTED };
                h = mix(h, quantize(d.pdf(x)));
                h = mix(h, quantize(d.ln_pdf(x)));
                h = mix(h, quantize(d.cdf(x)));
                h = mix(h, quantize(d.sf(x)));
                h = mix(h, quantize(d.inverse_cdf(prob)));
            }
            _ => return REJECTED,
        }
    }

    // 3. Discrete distributions
    for di in 0..n_disc {
        let base = disc_off + di * DISC_STRIDE;
        let kind = read_u32_le(data, base);
        let k = read_u64_le(data, base + 8);
        let u1 = read_u64_le(data, base + 16);
        let u2 = read_u64_le(data, base + 24);
        let f1 = read_f64_le(data, base + 32);
        let f2 = read_f64_le(data, base + 40);
        let prob = read_f64_le(data, base + 48);

        match kind {
            0 => {
                let Ok(d) = Poisson::new(f1) else { return REJECTED };
                h = mix(h, quantize(d.pmf(k)));
                h = mix(h, quantize(d.ln_pmf(k)));
                h = mix(h, quantize(d.cdf(k)));
                h = mix(h, quantize(d.sf(k)));
                h = mix(h, d.inverse_cdf(prob));
            }
            1 => {
                let Ok(d) = Binomial::new(f1, u1) else { return REJECTED };
                h = mix(h, quantize(d.pmf(k)));
                h = mix(h, quantize(d.ln_pmf(k)));
                h = mix(h, quantize(d.cdf(k)));
                h = mix(h, quantize(d.sf(k)));
                h = mix(h, d.inverse_cdf(prob));
            }
            2 => {
                let Ok(d) = Geometric::new(f1) else { return REJECTED };
                h = mix(h, quantize(d.pmf(k)));
                h = mix(h, quantize(d.ln_pmf(k)));
                h = mix(h, quantize(d.cdf(k)));
                h = mix(h, quantize(d.sf(k)));
                h = mix(h, d.inverse_cdf(prob));
            }
            3 => {
                let Ok(d) = NegativeBinomial::new(f1, f2) else { return REJECTED };
                h = mix(h, quantize(d.pmf(k)));
                h = mix(h, quantize(d.ln_pmf(k)));
                h = mix(h, quantize(d.cdf(k)));
                h = mix(h, quantize(d.sf(k)));
                h = mix(h, d.inverse_cdf(prob));
            }
            4 => {
                let draws = f1.round() as u64;
                let Ok(d) = Hypergeometric::new(u1, u2, draws) else { return REJECTED };
                h = mix(h, quantize(d.pmf(k)));
                h = mix(h, quantize(d.ln_pmf(k)));
                h = mix(h, quantize(d.cdf(k)));
                h = mix(h, quantize(d.sf(k)));
                h = mix(h, d.inverse_cdf(prob));
            }
            _ => return REJECTED,
        }
    }

    // 4. Descriptive & order statistics across paired financial/telemetry series
    let mut quantiles = [0.0f64; 64];
    for (qi, slot) in quantiles.iter_mut().enumerate().take(n_quantiles) {
        *slot = read_f64_le(data, quant_off + qi * 8);
    }

    let mut xs = vec![0.0f64; series_len];
    let mut ys = vec![0.0f64; series_len];
    let mut scratch = vec![0.0f64; series_len];
    let rlen = series_len.min(64);
    let mut rank_buf = vec![0.0f64; rlen];
    let pair_stride = 2 * series_len * 8;

    for pi in 0..n_series {
        let base_x = series_off + pi * pair_stride;
        let base_y = base_x + series_len * 8;
        for k in 0..series_len {
            xs[k] = read_f64_le(data, base_x + k * 8);
            ys[k] = read_f64_le(data, base_y + k * 8);
        }

        let xv: &[f64] = &xs;
        let yv: &[f64] = &ys;

        h = mix(h, quantize(Statistics::min(xv)));
        h = mix(h, quantize(Statistics::max(xv)));
        h = mix(h, quantize(Statistics::mean(xv)));
        h = mix(h, quantize(Statistics::variance(xv)));
        h = mix(h, quantize(Statistics::std_dev(xv)));
        h = mix(h, quantize(Statistics::population_variance(xv)));
        h = mix(h, quantize(Statistics::quadratic_mean(xv)));

        let mut om = OnlineMoments::<3>::default();
        for &x in xv {
            om = om.push(x);
        }
        let Some(sk) = om.skewness() else { return REJECTED };
        h = mix(h, quantize(sk));

        h = mix(h, quantize(Statistics::covariance(xv, yv)));
        h = mix(h, quantize(Statistics::population_covariance(xv, yv)));

        scratch.copy_from_slice(xv);
        {
            let mut d = Data::new(&mut scratch[..]);
            h = mix(h, quantize(OrderStatistics::median(&mut d)));
            h = mix(h, quantize(OrderStatistics::interquartile_range(&mut d)));
            for &tau in &quantiles[..n_quantiles] {
                h = mix(h, quantize(OrderStatistics::quantile(&mut d, tau)));
            }
        }

        rank_buf.copy_from_slice(&xv[..rlen]);
        let rv = OrderStatistics::ranks(&mut Data::new(&mut rank_buf[..]), RankTieBreaker::Average);
        for &r in &rv {
            h = mix(h, quantize(r));
        }
    }

    h = mix(h, n_spec as u64);
    h = mix(h, n_cont as u64);
    h = mix(h, n_disc as u64);
    h = mix(h, n_series as u64);
    if h == REJECTED { h ^ 1 } else { h }
}

pub fn run_kernel(data: &[u8], seed: u32, iters: u32) -> u64 {
    let mut h: u64 = 0;
    let s64 = seed as u64;
    for i in 0..(iters as u64) {
        let payload = one_call(data);
        if payload == REJECTED {
            return REJECTED;
        }
        h = h.wrapping_mul(FNV_PRIME) ^ (payload ^ s64 ^ i);
    }
    h
}

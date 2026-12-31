use std::sync::Arc;

use rustfft::{num_complex::Complex, Fft, FftPlanner};

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

const HEADER_LEN: usize = 16;
const JOB_STRIDE: usize = 12;
const QUANT_SCALE: f64 = 128.0;

#[inline(always)]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(FNV_PRIME)
}

#[inline(always)]
fn read_u32_le(data: &[u8], at: usize) -> usize {
    u32::from_le_bytes([data[at], data[at + 1], data[at + 2], data[at + 3]]) as usize
}

#[inline(always)]
fn read_f64_le(data: &[u8], at: usize) -> f64 {
    f64::from_le_bytes([
        data[at],
        data[at + 1],
        data[at + 2],
        data[at + 3],
        data[at + 4],
        data[at + 5],
        data[at + 6],
        data[at + 7],
    ])
}

#[inline(always)]
fn quant_u64(v: f64) -> u64 {
    ((v * QUANT_SCALE).round() as i64) as u64
}

#[inline]
fn fold_complex_slice(mut h: u64, buf: &[Complex<f64>]) -> u64 {
    for c in buf {
        h = mix(h, quant_u64(c.re));
        h = mix(h, quant_u64(c.im));
    }
    h
}

pub fn one_call(data: &[u8]) -> u64 {
    let n = data.len();
    if n < HEADER_LEN + JOB_STRIDE + 4 + 16 {
        return REJECTED;
    }
    if &data[0..4] != b"FFT1" {
        return REJECTED;
    }
    let version = read_u32_le(data, 4);
    let job_count = read_u32_le(data, 8);
    let pool_count = read_u32_le(data, 12);
    if version != 1 || job_count == 0 || pool_count == 0 {
        return REJECTED;
    }

    let jobs_start = HEADER_LEN;
    let jobs_bytes = match job_count.checked_mul(JOB_STRIDE) {
        Some(v) => v,
        None => return REJECTED,
    };
    let frames_start = match jobs_start.checked_add(jobs_bytes) {
        Some(v) => v,
        None => return REJECTED,
    };
    if frames_start > n {
        return REJECTED;
    }

    let mut total_frames = 0usize;
    let mut max_fft_len = 0usize;
    for j_scan in 0..job_count {
        let off = jobs_start + j_scan * JOB_STRIDE;
        let fft_len = read_u32_le(data, off);
        let frame_count = read_u32_le(data, off + 4);
        let frame_base = read_u32_le(data, off + 8);
        if fft_len == 0 || fft_len > pool_count || frame_count == 0 || frame_base != total_frames {
            return REJECTED;
        }
        if fft_len > max_fft_len {
            max_fft_len = fft_len;
        }
        total_frames = match total_frames.checked_add(frame_count) {
            Some(v) => v,
            None => return REJECTED,
        };
    }

    let frames_bytes = match total_frames.checked_mul(4) {
        Some(v) => v,
        None => return REJECTED,
    };
    let pool_start = match frames_start.checked_add(frames_bytes) {
        Some(v) => v,
        None => return REJECTED,
    };
    let pool_bytes = match pool_count.checked_mul(16) {
        Some(v) => v,
        None => return REJECTED,
    };
    if pool_start > n || n - pool_start != pool_bytes {
        return REJECTED;
    }

    let mut pool = Vec::with_capacity(pool_count);
    for pi in 0..pool_count {
        let p_off = pool_start + pi * 16;
        pool.push(Complex::new(
            read_f64_le(data, p_off),
            read_f64_le(data, p_off + 8),
        ));
    }

    let mut planner = FftPlanner::<f64>::new();
    let mut plans: Vec<(Arc<dyn Fft<f64>>, Arc<dyn Fft<f64>>)> = Vec::with_capacity(job_count);
    let mut max_scratch = 0usize;
    for jp in 0..job_count {
        let fft_len = read_u32_le(data, jobs_start + jp * JOB_STRIDE);
        let fwd = planner.plan_fft_forward(fft_len);
        let inv = planner.plan_fft_inverse(fft_len);
        let s_fwd = fwd.get_inplace_scratch_len();
        let s_inv = inv.get_inplace_scratch_len();
        if s_fwd > max_scratch {
            max_scratch = s_fwd;
        }
        if s_inv > max_scratch {
            max_scratch = s_inv;
        }
        plans.push((fwd, inv));
    }

    let mut work = vec![Complex::new(0.0f64, 0.0f64); max_fft_len];
    let mut scratch = vec![Complex::new(0.0f64, 0.0f64); max_scratch];

    let mut h = FNV_OFFSET;
    for j in 0..job_count {
        let j_off = jobs_start + j * JOB_STRIDE;
        let fft_len = read_u32_le(data, j_off);
        let frame_count = read_u32_le(data, j_off + 4);
        let frame_base = read_u32_le(data, j_off + 8);
        let nf = fft_len as f64;
        let (fwd, inv) = &plans[j];

        for f in 0..frame_count {
            let pool_off = read_u32_le(data, frames_start + (frame_base + f) * 4);
            if pool_off > pool_count - fft_len {
                return REJECTED;
            }
            let buf = &mut work[..fft_len];
            let orig0 = pool[pool_off];
            buf.copy_from_slice(&pool[pool_off..pool_off + fft_len]);

            fwd.process_with_scratch(buf, &mut scratch);
            h = fold_complex_slice(h, buf);

            inv.process_with_scratch(buf, &mut scratch);
            if (buf[0].re - orig0.re * nf).abs() > 1.0e-4
                || (buf[0].im - orig0.im * nf).abs() > 1.0e-4
            {
                return REJECTED;
            }
            h = fold_complex_slice(h, buf);
        }
        h = mix(h, fft_len as u64);
        h = mix(h, frame_count as u64);
    }

    h = mix(h, job_count as u64);
    h = mix(h, pool_count as u64);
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

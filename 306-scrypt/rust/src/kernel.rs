use scrypt::Params;

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

#[inline(always)]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(FNV_PRIME)
}

#[inline(always)]
fn fold_bytes(mut h: u64, b: &[u8]) -> u64 {
    for &byte in b {
        h = (h ^ (byte as u64)).wrapping_mul(FNV_PRIME);
    }
    h
}

#[inline(always)]
fn read_u16_le(data: &[u8], off: usize) -> usize {
    u16::from_le_bytes([data[off], data[off + 1]]) as usize
}

#[inline(always)]
fn read_u32_le(data: &[u8], off: usize) -> usize {
    u32::from_le_bytes([data[off], data[off + 1], data[off + 2], data[off + 3]]) as usize
}

pub fn one_call(data: &[u8]) -> u64 {
    let n = data.len();
    if n < 8 || &data[0..4] != b"SCR1" {
        return REJECTED;
    }

    let job_count = read_u32_le(data, 4);
    if job_count == 0 {
        return REJECTED;
    }

    let mut pos: usize = 8;
    let mut h: u64 = FNV_OFFSET;
    let mut out_buf = [0u8; 64];

    for _ in 0..job_count {
        if pos + 8 > n {
            return REJECTED;
        }
        let log_n = data[pos];
        let r = data[pos + 1];
        let p = data[pos + 2];
        let out_len = data[pos + 3] as usize;
        let pw_len = read_u16_le(data, pos + 4);
        let salt_len = read_u16_le(data, pos + 6);
        pos += 8;

        if out_len == 0 || out_len > 64 || pos + pw_len + salt_len > n {
            return REJECTED;
        }
        let pw = &data[pos..pos + pw_len];
        pos += pw_len;
        let salt = &data[pos..pos + salt_len];
        pos += salt_len;

        let Ok(params) = Params::new(log_n, r as u32, p as u32) else {
            return REJECTED;
        };
        if scrypt::scrypt(pw, salt, &params, &mut out_buf[..out_len]).is_err() {
            return REJECTED;
        }

        h = mix(h, log_n as u64);
        h = mix(h, r as u64);
        h = mix(h, p as u64);
        h = mix(h, out_len as u64);
        h = fold_bytes(h, &out_buf[..out_len]);
    }

    if pos != n {
        return REJECTED;
    }
    h = mix(h, job_count as u64);
    if h == REJECTED { h ^ 1 } else { h }
}

pub fn run_kernel(data: &[u8], seed: u32, iters: u32) -> u64 {
    let mut h: u64 = 0;
    for i in 0..iters {
        let payload = one_call(data);
        if payload == REJECTED {
            return REJECTED;
        }
        h = h.wrapping_mul(FNV_PRIME) ^ (payload ^ (seed as u64) ^ (i as u64));
    }
    h
}

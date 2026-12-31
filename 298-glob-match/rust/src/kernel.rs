use glob_match::{glob_match, glob_match_with_captures};

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;
const MAX_GLOBS: usize = 128;
const MAX_PATHS: usize = 256;

#[inline(always)]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(FNV_PRIME)
}

#[inline(always)]
fn read_u16_le(data: &[u8], at: usize) -> usize {
    u16::from_le_bytes([data[at], data[at + 1]]) as usize
}

#[inline(always)]
fn read_u32_le(data: &[u8], at: usize) -> u64 {
    u32::from_le_bytes([data[at], data[at + 1], data[at + 2], data[at + 3]]) as u64
}

fn one_call_inner(data: &[u8]) -> Option<u64> {
    let n = data.len();
    if n < 24 {
        return None;
    }
    if &data[0..4] != b"GLM1" {
        return None;
    }

    let num_globs = read_u32_le(data, 4) as usize;
    let num_paths = read_u32_le(data, 8) as usize;
    let num_cap_pairs = read_u32_le(data, 12) as usize;
    let expected_matches = read_u32_le(data, 16);
    let expected_cap_hits = read_u32_le(data, 20);

    if num_globs == 0 || num_globs > MAX_GLOBS || num_paths == 0 || num_paths > MAX_PATHS || num_cap_pairs == 0 {
        return None;
    }

    let mut globs: [&str; MAX_GLOBS] = [""; MAX_GLOBS];
    let mut paths: [&str; MAX_PATHS] = [""; MAX_PATHS];

    let mut pos = 24usize;
    for slot in globs.iter_mut().take(num_globs) {
        if n - pos < 2 {
            return None;
        }
        let len = read_u16_le(data, pos);
        pos += 2;
        if len > n - pos {
            return None;
        }
        *slot = std::str::from_utf8(&data[pos..pos + len]).ok()?;
        pos += len;
    }

    for slot in paths.iter_mut().take(num_paths) {
        if n - pos < 2 {
            return None;
        }
        let len = read_u16_le(data, pos);
        pos += 2;
        if len > n - pos {
            return None;
        }
        *slot = std::str::from_utf8(&data[pos..pos + len]).ok()?;
        pos += len;
    }

    let pairs_bytes = num_cap_pairs.checked_mul(4)?;
    if n - pos != pairs_bytes {
        return None;
    }
    let pairs_off = pos;

    let mut h = FNV_OFFSET;
    let mut match_count: u64 = 0;

    // Phase 1: full num_globs x num_paths boolean match matrix
    for gi in 0..num_globs {
        let g = globs[gi];
        let g_tag = 0x0000_0001_0000_0000u64 | ((gi as u64) << 16);
        for pi in 0..num_paths {
            if glob_match(g, paths[pi]) {
                match_count += 1;
                h = mix(h, g_tag | (pi as u64));
            } else {
                h = mix(h, 0);
            }
        }
    }

    // Phase 2: capture span extraction
    let mut cap_hits: u64 = 0;
    let mut total_caps: u64 = 0;

    for k in 0..num_cap_pairs {
        let p_at = pairs_off + k * 4;
        let cgi = read_u16_le(data, p_at);
        let cpi = read_u16_le(data, p_at + 2);
        if cgi >= num_globs || cpi >= num_paths {
            return None;
        }
        if let Some(caps) = glob_match_with_captures(globs[cgi], paths[cpi]) {
            let cnt = caps.len() as u64;
            if cnt > 32 {
                return None;
            }
            cap_hits += 1;
            total_caps += cnt;
            h = mix(h, 0x0000_0002_0000_0000u64 | cnt);
            for cap in &caps {
                h = mix(h, ((cap.start as u64) << 32) | (cap.end as u64));
            }
        } else {
            h = mix(h, 0x0000_0003_0000_0000u64);
        }
    }

    if match_count != expected_matches || cap_hits != expected_cap_hits {
        return None;
    }

    h = mix(mix(mix(h, match_count), cap_hits), total_caps);
    Some(if h == REJECTED { h ^ 1 } else { h })
}

pub fn one_call(data: &[u8]) -> u64 {
    one_call_inner(data).unwrap_or(REJECTED)
}

pub fn run_kernel(data: &[u8], seed: u32, iters: u32) -> u64 {
    let mut h: u64 = 0;
    let s = seed as u64;
    for i in 0..(iters as u64) {
        let payload = one_call(data);
        if payload == REJECTED {
            return REJECTED;
        }
        h = h.wrapping_mul(FNV_PRIME) ^ (payload ^ s ^ i);
    }
    h
}

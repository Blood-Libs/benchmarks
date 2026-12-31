use aho_corasick::{AhoCorasickBuilder, MatchKind};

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
fn read_u32_le(data: &[u8], at: usize) -> usize {
    u32::from_le_bytes([data[at], data[at + 1], data[at + 2], data[at + 3]]) as usize
}

#[inline(always)]
fn read_u16_le(data: &[u8], at: usize) -> usize {
    u16::from_le_bytes([data[at], data[at + 1]]) as usize
}

fn one_call_inner(data: &[u8]) -> Option<u64> {
    let n = data.len();
    if n < 16 {
        return None;
    }
    if &data[0..4] != b"AHC1" {
        return None;
    }
    let num_scenarios = read_u32_le(data, 4);
    if num_scenarios == 0 {
        return None;
    }

    let mut pos = 16usize;
    let mut h = FNV_OFFSET;

    for _ in 0..num_scenarios {
        if pos + 12 > n {
            return None;
        }
        let mode = data[pos];
        let ci = data[pos + 1] != 0;
        let has_reps = data[pos + 2] != 0;
        let num_pats = read_u32_le(data, pos + 4);
        let hay_len = read_u32_le(data, pos + 8);
        pos += 12;

        let mut pats: Vec<&[u8]> = Vec::with_capacity(num_pats);
        for _ in 0..num_pats {
            if pos + 2 > n {
                return None;
            }
            let plen = read_u16_le(data, pos);
            pos += 2;
            if pos + plen > n {
                return None;
            }
            pats.push(&data[pos..pos + plen]);
            pos += plen;
        }

        let mut reps: Vec<&[u8]> = Vec::with_capacity(if has_reps { num_pats } else { 0 });
        if has_reps {
            for _ in 0..num_pats {
                if pos + 2 > n {
                    return None;
                }
                let rlen = read_u16_le(data, pos);
                pos += 2;
                if pos + rlen > n {
                    return None;
                }
                reps.push(&data[pos..pos + rlen]);
                pos += rlen;
            }
        }

        if pos + hay_len > n {
            return None;
        }
        let hay = &data[pos..pos + hay_len];
        pos += hay_len;

        h = mix(h, mode as u64);
        h = mix(h, num_pats as u64);
        h = mix(h, hay_len as u64);

        if mode == 0 || mode == 2 {
            if !has_reps {
                return None;
            }
            let ac = AhoCorasickBuilder::new()
                .match_kind(MatchKind::LeftmostFirst)
                .ascii_case_insensitive(ci)
                .build(&pats)
                .ok()?;

            let mut count = 0u64;
            for m in ac.find_iter(hay) {
                count += 1;
                h = mix(h, m.pattern().as_u64());
                h = mix(h, m.start() as u64);
                h = mix(h, m.end() as u64);
            }
            h = mix(h, count);

            let replaced = ac.replace_all_bytes(hay, &reps);
            h = mix(h, replaced.len() as u64);
            h = fold_bytes(h, &replaced);
        } else if mode == 1 {
            let ac_std = AhoCorasickBuilder::new()
                .match_kind(MatchKind::Standard)
                .ascii_case_insensitive(ci)
                .build(&pats)
                .ok()?;

            let mut std_count = 0u64;
            for m in ac_std.find_iter(hay) {
                std_count += 1;
                h = mix(h, m.pattern().as_u64());
                h = mix(h, m.start() as u64);
                h = mix(h, m.end() as u64);
            }
            h = mix(h, std_count);

            let mut ov_count = 0u64;
            for m in ac_std.find_overlapping_iter(hay) {
                ov_count += 1;
                h = mix(h, m.pattern().as_u64());
                h = mix(h, m.start() as u64);
                h = mix(h, m.end() as u64);
            }
            h = mix(h, ov_count);

            let ac_ll = AhoCorasickBuilder::new()
                .match_kind(MatchKind::LeftmostLongest)
                .ascii_case_insensitive(ci)
                .build(&pats)
                .ok()?;

            let mut ll_count = 0u64;
            for m in ac_ll.find_iter(hay) {
                ll_count += 1;
                h = mix(h, m.pattern().as_u64());
                h = mix(h, m.start() as u64);
                h = mix(h, m.end() as u64);
            }
            h = mix(h, ll_count);
        } else {
            return None;
        }
    }

    if pos != n {
        return None;
    }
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

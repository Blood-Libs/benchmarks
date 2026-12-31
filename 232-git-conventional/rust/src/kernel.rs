use git_conventional::{Commit, FooterSeparator};

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

#[inline(always)]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(FNV_PRIME)
}

#[inline]
fn fold_bytes(mut h: u64, bs: &[u8]) -> u64 {
    for &b in bs {
        h = (h ^ (b as u64)).wrapping_mul(FNV_PRIME);
    }
    h
}

#[inline(always)]
fn fold_slice(h: u64, bs: &[u8]) -> u64 {
    let h = mix(h, bs.len() as u64);
    fold_bytes(h, bs)
}

#[inline(always)]
fn fold_opt_slice(h: u64, opt: Option<&[u8]>) -> u64 {
    match opt {
        None => mix(h, 0),
        Some(bs) => {
            let h = mix(h, 1);
            fold_slice(h, bs)
        }
    }
}

pub fn one_call(data: &[u8]) -> u64 {
    if data.is_empty() {
        return REJECTED;
    }

    let mut h: u64 = FNV_OFFSET;
    let mut valid_count: u64 = 0;
    let mut invalid_count: u64 = 0;
    let mut breaking_count: u64 = 0;
    let mut footer_count: u64 = 0;

    let mut pos: usize = 0;
    let n: usize = data.len();
    while pos < n {
        if n - pos < 4 {
            return REJECTED;
        }
        let msg_len =
            u32::from_le_bytes([data[pos], data[pos + 1], data[pos + 2], data[pos + 3]]) as usize;
        pos += 4;
        if n - pos < msg_len {
            return REJECTED;
        }
        let msg = &data[pos..pos + msg_len];
        pos += msg_len;

        let parsed = std::str::from_utf8(msg)
            .ok()
            .and_then(|s| Commit::parse(s).ok());

        match parsed {
            Some(commit) => {
                valid_count += 1;
                h = mix(h, 1);
                h = fold_slice(h, commit.type_().as_str().as_bytes());
                h = fold_opt_slice(h, commit.scope().map(|s| s.as_str().as_bytes()));
                let brk = commit.breaking();
                h = mix(h, if brk { 1 } else { 0 });
                if brk {
                    breaking_count += 1;
                }
                h = fold_slice(h, commit.description().as_bytes());
                h = fold_opt_slice(h, commit.body().map(|b| b.as_bytes()));
                let footers = commit.footers();
                h = mix(h, footers.len() as u64);
                for f in footers {
                    footer_count += 1;
                    h = fold_slice(h, f.token().as_str().as_bytes());
                    let sep_tag: u64 = match f.separator() {
                        FooterSeparator::Value => 1,
                        FooterSeparator::Ref => 2,
                        _ => 3,
                    };
                    h = mix(h, sep_tag);
                    h = fold_slice(h, f.value().as_bytes());
                }
                h = fold_opt_slice(h, commit.breaking_description().map(|bd| bd.as_bytes()));
            }
            None => {
                invalid_count += 1;
                h = mix(h, 0);
                h = mix(h, msg_len as u64);
            }
        }
    }

    h = mix(h, valid_count);
    h = mix(h, invalid_count);
    h = mix(h, breaking_count);
    h = mix(h, footer_count);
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

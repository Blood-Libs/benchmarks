use infer::MatcherType;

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
fn matcher_type_tag(mt: MatcherType) -> u64 {
    match mt {
        MatcherType::App => 0,
        MatcherType::Archive => 1,
        MatcherType::Audio => 2,
        MatcherType::Book => 3,
        MatcherType::Doc => 4,
        MatcherType::Font => 5,
        MatcherType::Image => 6,
        MatcherType::Text => 7,
        MatcherType::Video => 8,
        MatcherType::Custom => 9,
    }
}

pub fn one_call(data: &[u8]) -> u64 {
    let n = data.len();
    if n < 4 {
        return REJECTED;
    }
    let mut h: u64 = FNV_OFFSET;
    let mut pos: usize = 0;
    let mut matched: u64 = 0;
    let mut missed: u64 = 0;

    while pos < n {
        if n - pos < 4 {
            return REJECTED;
        }
        let slen = u32::from_le_bytes([
            data[pos],
            data[pos + 1],
            data[pos + 2],
            data[pos + 3],
        ]) as usize;
        pos += 4;
        if n - pos < slen {
            return REJECTED;
        }
        let sample = &data[pos..pos + slen];
        pos += slen;

        if let Some(ft) = infer::get(sample) {
            matched += 1;
            let mb = ft.mime_type().as_bytes();
            let eb = ft.extension().as_bytes();
            h = mix(h, 1);
            h = mix(h, matcher_type_tag(ft.matcher_type()));
            h = mix(h, mb.len() as u64);
            h = fold_bytes(h, mb);
            h = mix(h, eb.len() as u64);
            h = fold_bytes(h, eb);
        } else {
            missed += 1;
            h = mix(h, 0);
            h = mix(h, slen as u64);
        }
    }

    if matched == 0 {
        return REJECTED;
    }
    h = mix(h, matched);
    h = mix(h, missed);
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

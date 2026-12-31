use woothee::parser::Parser;

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

#[inline(always)]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(FNV_PRIME)
}

#[inline(always)]
fn fold_bytes(mut h: u64, bytes: &[u8]) -> u64 {
    for &b in bytes {
        h = (h ^ (b as u64)).wrapping_mul(FNV_PRIME);
    }
    h
}

#[inline(always)]
fn fold_str(h: u64, s: &str) -> u64 {
    let b = s.as_bytes();
    fold_bytes(mix(h, b.len() as u64), b)
}

pub fn one_call(data: &[u8]) -> u64 {
    let total = data.len();
    if total < 8 {
        return REJECTED;
    }
    if &data[0..4] != b"WTH1" {
        return REJECTED;
    }
    let count = u32::from_le_bytes([data[4], data[5], data[6], data[7]]) as usize;
    if count == 0 {
        return REJECTED;
    }

    let parser = Parser::new();
    let mut pos: usize = 8;
    let mut h: u64 = FNV_OFFSET;
    let mut some_count: u64 = 0;
    let mut none_count: u64 = 0;
    let mut crawler_count: u64 = 0;

    for _ in 0..count {
        if pos + 2 > total {
            return REJECTED;
        }
        let ua_len = u16::from_le_bytes([data[pos], data[pos + 1]]) as usize;
        pos += 2;
        if pos + ua_len > total {
            return REJECTED;
        }
        let ua_bytes = &data[pos..pos + ua_len];
        pos += ua_len;
        let ua = match std::str::from_utf8(ua_bytes) {
            Ok(s) => s,
            Err(_) => return REJECTED,
        };

        let crawl: u64 = if woothee::is_crawler(ua) {
            crawler_count += 1;
            1
        } else {
            0
        };

        match parser.parse(ua) {
            Some(r) => {
                some_count += 1;
                h = mix(h, 1);
                h = fold_str(h, r.name);
                h = fold_str(h, r.category);
                h = fold_str(h, r.os);
                h = fold_str(h, r.version);
                h = fold_str(h, &r.os_version);
                h = fold_str(h, r.vendor);
            }
            None => {
                none_count += 1;
                h = mix(h, 0);
            }
        }
        h = mix(h, crawl);
    }

    if pos != total {
        return REJECTED;
    }

    h = mix(h, count as u64);
    h = mix(h, some_count);
    h = mix(h, none_count);
    h = mix(h, crawler_count);
    if h == REJECTED { h ^ 1 } else { h }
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

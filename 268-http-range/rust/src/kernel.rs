const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

#[inline(always)]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(FNV_PRIME)
}

pub fn one_call(data: &[u8]) -> u64 {
    let total = data.len();
    if total < 8 {
        return REJECTED;
    }
    if &data[0..4] != b"RNG1" {
        return REJECTED;
    }
    let count = u32::from_le_bytes([data[4], data[5], data[6], data[7]]) as usize;
    if count == 0 {
        return REJECTED;
    }

    let mut pos: usize = 8;
    let mut h: u64 = FNV_OFFSET;
    let mut ok_count: u64 = 0;
    let mut err_count: u64 = 0;

    for _ in 0..count {
        if pos + 10 > total {
            return REJECTED;
        }
        let file_size = u64::from_le_bytes([
            data[pos],
            data[pos + 1],
            data[pos + 2],
            data[pos + 3],
            data[pos + 4],
            data[pos + 5],
            data[pos + 6],
            data[pos + 7],
        ]);
        let hdr_len = u16::from_le_bytes([data[pos + 8], data[pos + 9]]) as usize;
        pos += 10;
        if pos + hdr_len > total {
            return REJECTED;
        }
        let hdr_bytes = &data[pos..pos + hdr_len];
        pos += hdr_len;
        let hdr = match std::str::from_utf8(hdr_bytes) {
            Ok(s) => s,
            Err(_) => return REJECTED,
        };

        match http_range_header::parse_range_header(hdr).and_then(|p| p.validate(file_size)) {
            Ok(ranges) => {
                ok_count += 1;
                h = mix(h, 1);
                h = mix(h, ranges.len() as u64);
                for r in ranges {
                    h = mix(h, *r.start());
                    h = mix(h, *r.end());
                }
            }
            Err(_) => {
                err_count += 1;
                h = mix(h, 0);
            }
        }
    }

    if pos != total {
        return REJECTED;
    }

    h = mix(h, count as u64);
    h = mix(h, ok_count);
    h = mix(h, err_count);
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

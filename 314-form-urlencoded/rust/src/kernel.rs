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
fn fold_len_bytes(h: u64, b: &[u8]) -> u64 {
    fold_bytes(mix(h, b.len() as u64), b)
}

fn one_call_inner(data: &[u8]) -> Option<u64> {
    let n = data.len();
    if n < 16 {
        return None;
    }
    if &data[0..4] != b"FURL" {
        return None;
    }
    let count = u32::from_le_bytes([data[4], data[5], data[6], data[7]]) as usize;
    let expected_pairs = u32::from_le_bytes([data[8], data[9], data[10], data[11]]) as u64;
    let expected_out_bytes = u32::from_le_bytes([data[12], data[13], data[14], data[15]]) as u64;
    if count == 0 {
        return None;
    }

    let mut pos = 16usize;
    let mut h = FNV_OFFSET;
    let mut total_pairs = 0u64;
    let mut total_out_bytes = 0u64;

    // Reusable output String buffer across records via `Serializer::new(&mut String)`
    let mut ser_buf = String::with_capacity(4096);

    for _ in 0..count {
        if pos + 2 > n {
            return None;
        }
        let rlen = u16::from_le_bytes([data[pos], data[pos + 1]]) as usize;
        pos += 2;
        if pos + rlen > n {
            return None;
        }
        let slice = &data[pos..pos + rlen];
        pos += rlen;

        ser_buf.clear();
        let mut ser = form_urlencoded::Serializer::new(&mut ser_buf);
        let mut pair_count = 0u64;

        for (k, v) in form_urlencoded::parse(slice) {
            total_pairs += 1;
            pair_count += 1;
            h = fold_len_bytes(h, k.as_bytes());
            h = fold_len_bytes(h, v.as_bytes());
            ser.append_pair(&k, &v);
        }

        let finished = ser.finish();
        let out_bytes = finished.as_bytes();
        total_out_bytes += out_bytes.len() as u64;
        h = mix(h, pair_count);
        h = fold_len_bytes(h, out_bytes);
    }

    if pos != n || total_pairs != expected_pairs || total_out_bytes != expected_out_bytes {
        return None;
    }

    h = mix(h, total_pairs);
    h = mix(h, total_out_bytes);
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

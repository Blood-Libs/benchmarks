const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

#[inline(always)]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(FNV_PRIME)
}

#[inline(always)]
fn canonical_f64_bits(b: u64) -> u64 {
    let mag = b & 0x7FFF_FFFF_FFFF_FFFF;
    if mag > 0x7FF0_0000_0000_0000 {
        0x7FF8_0000_0000_0000
    } else {
        b
    }
}

#[inline(always)]
fn canonical_f32_bits(b: u32) -> u32 {
    let mag = b & 0x7FFF_FFFF;
    if mag > 0x7F80_0000 {
        0x7FC0_0000
    } else {
        b
    }
}

fn one_call_inner(data: &[u8]) -> Option<u64> {
    let n = data.len();
    if n < 16 {
        return None;
    }
    if &data[0..4] != b"FLT1" {
        return None;
    }
    let count = u32::from_le_bytes([data[4], data[5], data[6], data[7]]) as usize;
    let expected_f64_ok = u32::from_le_bytes([data[8], data[9], data[10], data[11]]) as u64;
    let expected_partial_ok = u32::from_le_bytes([data[12], data[13], data[14], data[15]]) as u64;
    if count == 0 {
        return None;
    }

    let mut pos = 16usize;
    let mut h = FNV_OFFSET;
    let mut ok_f64 = 0u64;
    let mut ok_partial = 0u64;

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

        // 1. Full f64 parse
        if let Ok(v) = fast_float2::parse::<f64, _>(slice) {
            ok_f64 += 1;
            let b = canonical_f64_bits(v.to_bits());
            h = mix(mix(h, 1), b);
        } else {
            h = mix(h, 0);
        }

        // 2. Full f32 parse
        if let Ok(v) = fast_float2::parse::<f32, _>(slice) {
            let b = canonical_f32_bits(v.to_bits()) as u64;
            h = mix(mix(h, 2), b);
        } else {
            h = mix(h, 0);
        }

        // 3. Partial f64 parse
        if let Ok((v, consumed)) = fast_float2::parse_partial::<f64, _>(slice) {
            ok_partial += 1;
            let b = canonical_f64_bits(v.to_bits());
            h = mix(mix(mix(h, 3), b), consumed as u64);
        } else {
            h = mix(h, 0);
        }
    }

    if pos != n || ok_f64 != expected_f64_ok || ok_partial != expected_partial_ok {
        return None;
    }

    h = mix(mix(h, ok_f64), ok_partial);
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

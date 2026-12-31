use sqids::Sqids;

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

const CUSTOM_ALPHA64: &str = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ-_";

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

fn one_call_inner(data: &[u8]) -> Option<u64> {
    let n = data.len();
    if n < 16 {
        return None;
    }
    if &data[0..4] != b"SQD1" {
        return None;
    }
    let count = u32::from_le_bytes([data[4], data[5], data[6], data[7]]) as usize;
    let expected_numbers = u32::from_le_bytes([data[8], data[9], data[10], data[11]]) as u64;
    if count == 0 {
        return None;
    }

    let sq0 = Sqids::default();
    let sq1 = Sqids::builder().min_length(8).build().ok()?;
    let sq2 = Sqids::builder()
        .alphabet(CUSTOM_ALPHA64.chars().collect())
        .build()
        .ok()?;

    let mut pos = 16usize;
    let mut h = FNV_OFFSET;
    let mut total_numbers = 0u64;
    let mut nums = [0u64; 6];

    for _ in 0..count {
        if pos + 2 > n {
            return None;
        }
        let profile = data[pos];
        let arity = data[pos + 1] as usize;
        pos += 2;
        if arity == 0 || arity > 6 || pos + arity * 8 > n {
            return None;
        }

        for slot in nums.iter_mut().take(arity) {
            let chunk: [u8; 8] = data[pos..pos + 8].try_into().ok()?;
            *slot = u64::from_le_bytes(chunk);
            pos += 8;
        }
        total_numbers += arity as u64;

        let sq = match profile {
            0 => &sq0,
            1 => &sq1,
            2 => &sq2,
            _ => return None,
        };

        let id = sq.encode(&nums[..arity]).ok()?;
        let dec = sq.decode(&id);
        if dec.len() != arity {
            return None;
        }

        let id_bytes = id.as_bytes();
        h = mix(h, profile as u64);
        h = mix(h, id_bytes.len() as u64);
        h = fold_bytes(h, id_bytes);
        h = mix(h, dec.len() as u64);

        for (i, &v) in dec.iter().enumerate() {
            if v != nums[i] {
                return None;
            }
            h = mix(h, v);
        }
    }

    if pos != n || total_numbers != expected_numbers {
        return None;
    }

    h = mix(h, count as u64);
    h = mix(h, total_numbers);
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

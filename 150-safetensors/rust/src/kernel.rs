use safetensors::{Dtype, SafeTensors};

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
fn dtype_tag(d: Dtype) -> u64 {
    match d {
        Dtype::BOOL => 0,
        Dtype::F4 => 1,
        Dtype::F6_E2M3 => 2,
        Dtype::F6_E3M2 => 3,
        Dtype::U8 => 4,
        Dtype::I8 => 5,
        Dtype::F8_E5M2 => 6,
        Dtype::F8_E4M3 => 7,
        Dtype::F8_E8M0 => 8,
        Dtype::F8_E4M3FNUZ => 9,
        Dtype::F8_E5M2FNUZ => 10,
        Dtype::I16 => 11,
        Dtype::U16 => 12,
        Dtype::F16 => 13,
        Dtype::BF16 => 14,
        Dtype::I32 => 15,
        Dtype::U32 => 16,
        Dtype::F32 => 17,
        Dtype::C64 => 18,
        Dtype::F64 => 19,
        Dtype::I64 => 20,
        Dtype::U64 => 21,
        _ => 255,
    }
}

fn decode_shard(shard: &[u8], h0: u64) -> Option<(u64, u64)> {
    let st = SafeTensors::deserialize(shard).ok()?;
    let n_tensors = st.len() as u64;
    if n_tensors == 0 {
        return None;
    }
    let mut h = mix(h0, n_tensors);
    let mut names = st.names();
    names.sort_unstable();
    for name in names {
        let tv = st.tensor(name).ok()?;
        let nb = name.as_bytes();
        h = mix(h, nb.len() as u64);
        h = fold_bytes(h, nb);
        h = mix(h, dtype_tag(tv.dtype()));
        let shape = tv.shape();
        h = mix(h, shape.len() as u64);
        for &dim in shape {
            h = mix(h, dim as u64);
        }
        let bytes = tv.data();
        let blen = bytes.len();
        h = mix(h, blen as u64);
        if blen <= 32 {
            h = fold_bytes(h, bytes);
        } else {
            h = fold_bytes(h, &bytes[..16]);
            h = fold_bytes(h, &bytes[blen - 16..]);
            let mut idx = 16usize;
            let stop = blen - 16;
            while idx < stop {
                h = mix(h, bytes[idx] as u64);
                idx += 16;
            }
        }
    }
    Some((h, n_tensors))
}

pub fn one_call(data: &[u8]) -> u64 {
    let n = data.len();
    let mut pos: usize = 0;
    let mut h: u64 = FNV_OFFSET;
    let mut shard_count: u64 = 0;
    let mut total_tensors: u64 = 0;

    while pos < n {
        if n - pos < 4 {
            return REJECTED;
        }
        let slen = u32::from_be_bytes([
            data[pos],
            data[pos + 1],
            data[pos + 2],
            data[pos + 3],
        ]) as usize;
        pos += 4;
        if slen == 0 || slen > n - pos {
            return REJECTED;
        }
        let (nh, nt) = match decode_shard(&data[pos..pos + slen], h) {
            Some(r) => r,
            None => return REJECTED,
        };
        h = nh;
        total_tensors += nt;
        shard_count += 1;
        pos += slen;
    }

    if shard_count == 0 || pos != n {
        return REJECTED;
    }
    h = mix(h, shard_count);
    mix(h, total_tensors)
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

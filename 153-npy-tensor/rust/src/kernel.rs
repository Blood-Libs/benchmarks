use npyz::{DType, NpyFile, Order, TypeChar};

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
pub const REJECTED: u64 = 0xdead_beef_dead_beef;

#[inline(always)]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(FNV_PRIME)
}

fn fold_npy_file(mut h: u64, file_bytes: &[u8]) -> Option<(u64, u64)> {
    let npy = NpyFile::new(file_bytes).ok()?;
    let elem_count: u64 = npy.len();
    let fortran_order: bool = npy.order() == Order::Fortran;

    h = mix(h, file_bytes.len() as u64);
    {
        let shape = npy.shape();
        h = mix(h, shape.len() as u64);
        for &d in shape {
            h = mix(h, d);
        }
    }
    h = mix(h, if fortran_order { 1 } else { 0 });
    h = mix(h, elem_count);

    let ts = match npy.dtype() {
        DType::Plain(ts) => ts,
        _ => return None,
    };

    let mut count: u64 = 0;
    match (ts.type_char(), ts.size_field()) {
        (TypeChar::Float, 4) => {
            h = mix(h, 1);
            for v in npy.data::<f32>().ok()? {
                let x = v.ok()?;
                h = mix(h, x.to_bits() as u64);
                count += 1;
            }
        }
        (TypeChar::Float, 8) => {
            h = mix(h, 2);
            for v in npy.data::<f64>().ok()? {
                let x = v.ok()?;
                h = mix(h, x.to_bits());
                count += 1;
            }
        }
        (TypeChar::Int, 4) => {
            h = mix(h, 3);
            for v in npy.data::<i32>().ok()? {
                let x = v.ok()?;
                h = mix(h, (x as u32) as u64);
                count += 1;
            }
        }
        (TypeChar::Uint, 8) => {
            h = mix(h, 4);
            for v in npy.data::<u64>().ok()? {
                let x = v.ok()?;
                h = mix(h, x);
                count += 1;
            }
        }
        (TypeChar::Int, 2) => {
            h = mix(h, 5);
            for v in npy.data::<i16>().ok()? {
                let x = v.ok()?;
                h = mix(h, (x as u16) as u64);
                count += 1;
            }
        }
        (TypeChar::Uint, 1) => {
            h = mix(h, 6);
            for v in npy.data::<u8>().ok()? {
                let x = v.ok()?;
                h = mix(h, x as u64);
                count += 1;
            }
        }
        (TypeChar::Bool, 1) => {
            h = mix(h, 7);
            for v in npy.data::<bool>().ok()? {
                let x = v.ok()?;
                h = mix(h, if x { 1 } else { 0 });
                count += 1;
            }
        }
        _ => return None,
    }

    if count != elem_count {
        return None;
    }
    h = mix(h, count);
    Some((h, count))
}

pub fn one_call(data: &[u8]) -> u64 {
    let mut h: u64 = FNV_OFFSET;
    let mut pos: usize = 0;
    let mut file_count: u64 = 0;
    let mut total_elements: u64 = 0;

    while pos < data.len() {
        if data.len() - pos < 4 {
            return REJECTED;
        }
        let flen = u32::from_be_bytes([
            data[pos],
            data[pos + 1],
            data[pos + 2],
            data[pos + 3],
        ]) as usize;
        pos += 4;
        if flen == 0 || flen > data.len() - pos {
            return REJECTED;
        }
        let fslice = &data[pos..pos + flen];
        pos += flen;

        match fold_npy_file(h, fslice) {
            Some((h_next, cnt)) => {
                h = h_next;
                total_elements += cnt;
            }
            None => return REJECTED,
        }
        file_count += 1;
    }

    if file_count == 0 {
        return REJECTED;
    }
    h = mix(h, total_elements);
    h = mix(h, file_count);
    if h == REJECTED { h ^ 1 } else { h }
}

pub fn run_kernel(data: &[u8], seed: u32, iters: u32) -> u64 {
    let mut h: u64 = 0;
    let s: u64 = seed as u64;
    for i in 0..(iters as u64) {
        let payload = one_call(data);
        if payload == REJECTED {
            return REJECTED;
        }
        h = h.wrapping_mul(FNV_PRIME) ^ (payload ^ s ^ i);
    }
    h
}

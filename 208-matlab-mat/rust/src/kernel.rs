use std::io::Cursor;

use matfile::{MatFile, NumericData};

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

pub fn one_call(data: &[u8]) -> u64 {
    let mat = match MatFile::parse(Cursor::new(data)) {
        Ok(m) => m,
        Err(_) => return REJECTED,
    };

    let mut h: u64 = FNV_OFFSET;
    let mut arr_count: u64 = 0;

    for arr in mat.arrays() {
        arr_count += 1;
        let nb = arr.name().as_bytes();
        h = mix(h, nb.len() as u64);
        h = fold_bytes(h, nb);

        let dims = arr.size();
        h = mix(h, dims.len() as u64);
        let mut elem_count: u64 = 1;
        for &d in dims {
            let d64 = d as u64;
            h = mix(h, d64);
            elem_count = elem_count.saturating_mul(d64);
        }

        match arr.data() {
            NumericData::Double { real, imag } => {
                h = mix(h, 6);
                h = mix(h, if imag.is_some() { 1 } else { 0 });
                h = mix(h, elem_count);
                for &v in real {
                    h = mix(h, v.to_bits());
                }
                if let Some(im) = imag {
                    for &v in im {
                        h = mix(h, v.to_bits());
                    }
                }
            }
            NumericData::Single { real, imag } => {
                h = mix(h, 7);
                h = mix(h, if imag.is_some() { 1 } else { 0 });
                h = mix(h, elem_count);
                for &v in real {
                    h = mix(h, v.to_bits() as u64);
                }
                if let Some(im) = imag {
                    for &v in im {
                        h = mix(h, v.to_bits() as u64);
                    }
                }
            }
            NumericData::Int8 { real, imag } => {
                h = mix(h, 8);
                h = mix(h, if imag.is_some() { 1 } else { 0 });
                h = mix(h, elem_count);
                for &v in real {
                    h = mix(h, (v as u8) as u64);
                }
                if let Some(im) = imag {
                    for &v in im {
                        h = mix(h, (v as u8) as u64);
                    }
                }
            }
            NumericData::UInt8 { real, imag } => {
                h = mix(h, 9);
                h = mix(h, if imag.is_some() { 1 } else { 0 });
                h = mix(h, elem_count);
                for &v in real {
                    h = mix(h, v as u64);
                }
                if let Some(im) = imag {
                    for &v in im {
                        h = mix(h, v as u64);
                    }
                }
            }
            NumericData::Int16 { real, imag } => {
                h = mix(h, 10);
                h = mix(h, if imag.is_some() { 1 } else { 0 });
                h = mix(h, elem_count);
                for &v in real {
                    h = mix(h, (v as u16) as u64);
                }
                if let Some(im) = imag {
                    for &v in im {
                        h = mix(h, (v as u16) as u64);
                    }
                }
            }
            NumericData::UInt16 { real, imag } => {
                h = mix(h, 11);
                h = mix(h, if imag.is_some() { 1 } else { 0 });
                h = mix(h, elem_count);
                for &v in real {
                    h = mix(h, v as u64);
                }
                if let Some(im) = imag {
                    for &v in im {
                        h = mix(h, v as u64);
                    }
                }
            }
            NumericData::Int32 { real, imag } => {
                h = mix(h, 12);
                h = mix(h, if imag.is_some() { 1 } else { 0 });
                h = mix(h, elem_count);
                for &v in real {
                    h = mix(h, (v as u32) as u64);
                }
                if let Some(im) = imag {
                    for &v in im {
                        h = mix(h, (v as u32) as u64);
                    }
                }
            }
            NumericData::UInt32 { real, imag } => {
                h = mix(h, 13);
                h = mix(h, if imag.is_some() { 1 } else { 0 });
                h = mix(h, elem_count);
                for &v in real {
                    h = mix(h, v as u64);
                }
                if let Some(im) = imag {
                    for &v in im {
                        h = mix(h, v as u64);
                    }
                }
            }
            NumericData::Int64 { real, imag } => {
                h = mix(h, 14);
                h = mix(h, if imag.is_some() { 1 } else { 0 });
                h = mix(h, elem_count);
                for &v in real {
                    h = mix(h, v as u64);
                }
                if let Some(im) = imag {
                    for &v in im {
                        h = mix(h, v as u64);
                    }
                }
            }
            NumericData::UInt64 { real, imag } => {
                h = mix(h, 15);
                h = mix(h, if imag.is_some() { 1 } else { 0 });
                h = mix(h, elem_count);
                for &v in real {
                    h = mix(h, v);
                }
                if let Some(im) = imag {
                    for &v in im {
                        h = mix(h, v);
                    }
                }
            }
        }
    }

    if arr_count == 0 {
        return REJECTED;
    }
    h = mix(h, arr_count);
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

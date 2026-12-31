use std::io::Cursor;

use netcdf3::{Attribute, DataType, DataVector, FileReader, Version};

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
fn dtype_raw(dt: &DataType) -> u64 {
    match dt {
        DataType::I8 => 1,
        DataType::U8 => 2,
        DataType::I16 => 3,
        DataType::I32 => 4,
        DataType::F32 => 5,
        DataType::F64 => 6,
    }
}

fn fold_attrs(mut h: u64, attrs: &[&Attribute]) -> Option<u64> {
    h = mix(h, attrs.len() as u64);
    for attr in attrs {
        let aname = attr.name().as_bytes();
        let dt = attr.data_type();
        h = mix(h, aname.len() as u64);
        h = fold_bytes(h, aname);
        h = mix(h, dtype_raw(&dt));
        h = mix(h, attr.len() as u64);
        match dt {
            DataType::I8 => {
                for &v in attr.get_i8()? {
                    h = mix(h, (v as u8) as u64);
                }
            }
            DataType::U8 => {
                for &v in attr.get_u8()? {
                    h = mix(h, v as u64);
                }
            }
            DataType::I16 => {
                for &v in attr.get_i16()? {
                    h = mix(h, (v as u16) as u64);
                }
            }
            DataType::I32 => {
                for &v in attr.get_i32()? {
                    h = mix(h, (v as u32) as u64);
                }
            }
            DataType::F32 => {
                for &v in attr.get_f32()? {
                    h = mix(h, v.to_bits() as u64);
                }
            }
            DataType::F64 => {
                for &v in attr.get_f64()? {
                    h = mix(h, v.to_bits());
                }
            }
        }
    }
    Some(h)
}

fn fold_netcdf3(mut h: u64, blob: &[u8]) -> Option<(u64, u8)> {
    let cursor = Cursor::new(blob.to_vec());
    let mut reader = FileReader::open_seek_read("mem.nc", Box::new(cursor)).ok()?;

    let ver_raw: u8 = match reader.version() {
        Version::Classic => 1,
        Version::Offset64Bit => 2,
    };

    let var_names: Vec<String> = {
        let ds = reader.data_set();
        let num_records = ds.num_records().unwrap_or(0) as u64;
        let record_size = ds.record_size().unwrap_or(0) as u64;

        h = mix(h, ver_raw as u64);
        h = mix(h, num_records);
        h = mix(h, record_size);

        let dims = ds.get_dims();
        h = mix(h, dims.len() as u64);
        for dim in &dims {
            let dname = dim.name();
            let db = dname.as_bytes();
            h = mix(h, db.len() as u64);
            h = fold_bytes(h, db);
            h = mix(h, if dim.is_unlimited() { 1 } else { 0 });
            h = mix(h, dim.size() as u64);
        }

        let gattrs = ds.get_global_attrs();
        h = fold_attrs(h, &gattrs)?;

        ds.get_var_names()
    };

    h = mix(h, var_names.len() as u64);
    for vname in &var_names {
        {
            let var = reader.data_set().get_var(vname)?;
            let vb = var.name().as_bytes();
            h = mix(h, vb.len() as u64);
            h = fold_bytes(h, vb);
            h = mix(h, dtype_raw(&var.data_type()));
            h = mix(h, if var.is_record_var() { 1 } else { 0 });
            let vdims = var.get_dims();
            h = mix(h, vdims.len() as u64);
            for d in &vdims {
                h = mix(h, if d.is_unlimited() { 1 } else { 0 });
                h = mix(h, d.size() as u64);
            }
            let vattrs = var.get_attrs();
            h = fold_attrs(h, &vattrs)?;
            h = mix(h, var.len() as u64);
        }

        let data_vec = reader.read_var(vname).ok()?;
        match data_vec {
            DataVector::I8(vals) => {
                for v in vals {
                    h = mix(h, (v as u8) as u64);
                }
            }
            DataVector::U8(vals) => {
                for v in vals {
                    h = mix(h, v as u64);
                }
            }
            DataVector::I16(vals) => {
                for v in vals {
                    h = mix(h, (v as u16) as u64);
                }
            }
            DataVector::I32(vals) => {
                for v in vals {
                    h = mix(h, (v as u32) as u64);
                }
            }
            DataVector::F32(vals) => {
                for v in vals {
                    h = mix(h, v.to_bits() as u64);
                }
            }
            DataVector::F64(vals) => {
                for v in vals {
                    h = mix(h, v.to_bits());
                }
            }
        }
    }

    Some((h, ver_raw))
}

pub fn one_call(data: &[u8]) -> u64 {
    let n = data.len();
    let mut pos: usize = 0;
    let mut h: u64 = FNV_OFFSET;
    let mut cdf1_count: u64 = 0;
    let mut cdf2_count: u64 = 0;

    while pos < n {
        if n - pos < 4 {
            return REJECTED;
        }
        let blen = u32::from_be_bytes([
            data[pos],
            data[pos + 1],
            data[pos + 2],
            data[pos + 3],
        ]) as usize;
        pos += 4;
        if blen == 0 || blen > n - pos {
            return REJECTED;
        }
        let blob = &data[pos..pos + blen];
        pos += blen;

        h = mix(h, blen as u64);
        let (h_next, ver) = match fold_netcdf3(h, blob) {
            Some(v) => v,
            None => return REJECTED,
        };
        h = h_next;
        if ver == 1 {
            cdf1_count += 1;
        } else if ver == 2 {
            cdf2_count += 1;
        } else {
            return REJECTED;
        }
    }

    let total = cdf1_count + cdf2_count;
    if total == 0 {
        return REJECTED;
    }
    h = mix(h, cdf1_count);
    h = mix(h, cdf2_count);
    h = mix(h, total);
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

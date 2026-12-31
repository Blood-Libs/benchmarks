use dicom_core::value::{PrimitiveValue, Value};
use dicom_core::VR;
use dicom_object::{from_reader, InMemDicomObject, StandardDataDictionary};
use std::io::Cursor;

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

#[inline]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(FNV_PRIME)
}

#[inline]
fn fold_bytes(mut h: u64, bs: &[u8]) -> u64 {
    for &b in bs {
        h = (h ^ (b as u64)).wrapping_mul(FNV_PRIME);
    }
    h
}

#[inline]
fn fold_str(h: u64, s: &str) -> u64 {
    let bs = s.as_bytes();
    fold_bytes(mix(h, bs.len() as u64), bs)
}

#[inline]
fn read_u32_le(data: &[u8], pos: usize) -> usize {
    u32::from_le_bytes([data[pos], data[pos + 1], data[pos + 2], data[pos + 3]]) as usize
}

#[inline]
fn empty_kind_for_vr(vr: VR) -> u64 {
    match vr {
        VR::AE
        | VR::AS
        | VR::CS
        | VR::DA
        | VR::DS
        | VR::DT
        | VR::IS
        | VR::LO
        | VR::LT
        | VR::PN
        | VR::SH
        | VR::ST
        | VR::TM
        | VR::UC
        | VR::UI
        | VR::UR
        | VR::UT => 1,
        VR::OB | VR::UN => 2,
        VR::US | VR::OW => 3,
        VR::SS => 4,
        VR::UL | VR::OL => 5,
        VR::SL => 6,
        VR::UV | VR::OV => 7,
        VR::SV => 8,
        VR::FL | VR::OF => 9,
        VR::FD | VR::OD => 10,
        VR::AT => 11,
        VR::SQ => 100,
    }
}

fn fold_primitive(mut h: u64, vr: VR, prim: &PrimitiveValue) -> u64 {
    match prim {
        PrimitiveValue::Empty => {
            let kind = empty_kind_for_vr(vr);
            mix(mix(h, kind), 0)
        }
        PrimitiveValue::Str(_) | PrimitiveValue::Strs(_) => {
            h = mix(h, 1);
            let s = prim.to_str();
            fold_str(h, s.as_ref())
        }
        PrimitiveValue::U8(bs) => {
            h = mix(h, 2);
            fold_bytes(mix(h, bs.len() as u64), bs)
        }
        PrimitiveValue::U16(ws) => {
            h = mix(mix(h, 3), ws.len() as u64);
            for &w in ws {
                h = mix(h, w as u64);
            }
            h
        }
        PrimitiveValue::I16(xs) => {
            h = mix(mix(h, 4), xs.len() as u64);
            for &x in xs {
                h = mix(h, (x as u16) as u64);
            }
            h
        }
        PrimitiveValue::U32(xs) => {
            h = mix(mix(h, 5), xs.len() as u64);
            for &x in xs {
                h = mix(h, x as u64);
            }
            h
        }
        PrimitiveValue::I32(xs) => {
            h = mix(mix(h, 6), xs.len() as u64);
            for &x in xs {
                h = mix(h, (x as u32) as u64);
            }
            h
        }
        PrimitiveValue::U64(xs) => {
            h = mix(mix(h, 7), xs.len() as u64);
            for &x in xs {
                h = mix(h, x);
            }
            h
        }
        PrimitiveValue::I64(xs) => {
            h = mix(mix(h, 8), xs.len() as u64);
            for &x in xs {
                h = mix(h, x as u64);
            }
            h
        }
        PrimitiveValue::F32(xs) => {
            h = mix(mix(h, 9), xs.len() as u64);
            for &x in xs {
                h = mix(h, x.to_bits() as u64);
            }
            h
        }
        PrimitiveValue::F64(xs) => {
            h = mix(mix(h, 10), xs.len() as u64);
            for &x in xs {
                h = mix(h, x.to_bits());
            }
            h
        }
        PrimitiveValue::Tags(ts) => {
            h = mix(mix(h, 11), ts.len() as u64);
            for t in ts {
                h = mix(h, ((t.0 as u64) << 16) | (t.1 as u64));
            }
            h
        }
        PrimitiveValue::Date(_) | PrimitiveValue::Time(_) | PrimitiveValue::DateTime(_) => {
            h = mix(h, 1);
            let s = prim.to_str();
            fold_str(h, s.as_ref())
        }
    }
}

fn fold_dataset(
    mut h: u64,
    ds: &InMemDicomObject<StandardDataDictionary>,
    depth: u64,
    total_elements: &mut u64,
) -> u64 {
    let count = ds.iter().count() as u64;
    h = mix(mix(h, depth), count);
    for el in ds.iter() {
        *total_elements += 1;
        let tag = el.header().tag;
        h = mix(h, tag.0 as u64);
        h = mix(h, tag.1 as u64);
        let vr = el.vr();
        let vb = vr.to_bytes();
        h = mix(h, ((vb[0] as u64) << 8) | (vb[1] as u64));
        match el.value() {
            Value::Primitive(prim) => {
                h = fold_primitive(h, vr, prim);
            }
            Value::Sequence(seq) => {
                let items = seq.items();
                h = mix(mix(h, 100), items.len() as u64);
                for item in items {
                    h = fold_dataset(h, item, depth + 1, total_elements);
                }
            }
            Value::PixelSequence(pseq) => {
                let ot = pseq.offset_table();
                h = mix(mix(h, 101), ot.len() as u64);
                for &off in ot {
                    h = mix(h, off as u64);
                }
                let frags = pseq.fragments();
                h = mix(h, frags.len() as u64);
                for frag in frags {
                    h = fold_bytes(mix(h, frag.len() as u64), frag);
                }
            }
        }
    }
    h
}

pub fn one_call(data: &[u8]) -> u64 {
    let n = data.len();
    if n < 4 {
        return REJECTED;
    }

    let mut h = FNV_OFFSET;
    let mut file_count: u64 = 0;
    let mut total_elements: u64 = 0;
    let mut pos: usize = 0;

    while pos < n {
        if n - pos < 4 {
            return REJECTED;
        }
        let flen = read_u32_le(data, pos);
        pos += 4;
        if flen == 0 || flen > n - pos {
            return REJECTED;
        }
        let slice = &data[pos..pos + flen];
        pos += flen;

        let obj = match from_reader(Cursor::new(slice)) {
            Ok(o) => o,
            Err(_) => return REJECTED,
        };

        let meta = obj.meta();
        h = mix(h, meta.information_group_length as u64);
        h = mix(h, meta.information_version[0] as u64);
        h = mix(h, meta.information_version[1] as u64);
        h = fold_str(h, meta.media_storage_sop_class_uid());
        h = fold_str(h, meta.media_storage_sop_instance_uid());
        h = fold_str(h, meta.transfer_syntax());
        h = fold_str(h, meta.implementation_class_uid());
        match meta.implementation_version_name() {
            Some(ver_name) => h = fold_str(mix(h, 1), ver_name),
            None => h = mix(h, 0),
        }

        h = fold_dataset(h, &obj, 0, &mut total_elements);
        file_count += 1;
    }

    if file_count == 0 {
        return REJECTED;
    }
    mix(mix(h, file_count), total_elements)
}

pub fn run_kernel(data: &[u8], seed: u32, iters: u32) -> u64 {
    let mut h: u64 = 0;
    let seed64 = seed as u64;
    for i in 0..(iters as u64) {
        let payload = one_call(data);
        if payload == REJECTED {
            return REJECTED;
        }
        h = h.wrapping_mul(FNV_PRIME) ^ (payload ^ seed64 ^ i);
    }
    h
}

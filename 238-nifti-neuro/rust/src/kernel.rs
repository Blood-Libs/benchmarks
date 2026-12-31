use std::io::Cursor;

use nifti::volume::element::NiftiDataRescaler;
use nifti::{InMemNiftiObject, NiftiObject, NiftiType, NiftiVolume};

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
    let obj = match InMemNiftiObject::from_reader(Cursor::new(data)) {
        Ok(o) => o,
        Err(_) => return REJECTED,
    };

    let hdr = obj.header();
    let dims = match hdr.dim() {
        Ok(d) => d,
        Err(_) => return REJECTED,
    };

    let mut h: u64 = FNV_OFFSET;

    // Header dimensions & descriptors
    h = mix(h, dims.len() as u64);
    let mut voxel_count: u64 = 1;
    for &d in dims {
        let d64 = d as u64;
        h = mix(h, d64);
        voxel_count = voxel_count.saturating_mul(d64);
    }

    h = mix(h, (hdr.datatype as u16) as u64);
    h = mix(h, (hdr.bitpix as u16) as u64);
    h = mix(h, hdr.vox_offset as u64);
    h = mix(h, hdr.scl_slope.to_bits() as u64);
    h = mix(h, hdr.scl_inter.to_bits() as u64);
    h = mix(h, (hdr.qform_code as u16) as u64);
    h = mix(h, (hdr.sform_code as u16) as u64);
    h = mix(h, hdr.xyzt_units as u64);
    h = mix(h, hdr.slice_code as u64);
    h = mix(h, (hdr.intent_code as u16) as u64);

    // pixdim[0..8] as f32 bits
    for &p in &hdr.pixdim {
        h = mix(h, p.to_bits() as u64);
    }

    // qform quaternion & offset as f32 bits (nifti 0.18.0 names qoffset_* as quatern_x/y/z)
    h = mix(h, hdr.quatern_b.to_bits() as u64);
    h = mix(h, hdr.quatern_c.to_bits() as u64);
    h = mix(h, hdr.quatern_d.to_bits() as u64);
    h = mix(h, hdr.quatern_x.to_bits() as u64);
    h = mix(h, hdr.quatern_y.to_bits() as u64);
    h = mix(h, hdr.quatern_z.to_bits() as u64);

    // sform srow_x/y/z as f32 bits
    for &v in &hdr.srow_x {
        h = mix(h, v.to_bits() as u64);
    }
    for &v in &hdr.srow_y {
        h = mix(h, v.to_bits() as u64);
    }
    for &v in &hdr.srow_z {
        h = mix(h, v.to_bits() as u64);
    }

    // descrip[80]
    h = fold_bytes(h, &hdr.descrip);

    // Extender[4] + TLV extensions
    let exts = obj.extensions();
    h = fold_bytes(h, exts.extender().as_bytes());
    let mut ext_count: u64 = 0;
    for ext in exts.iter() {
        ext_count += 1;
        h = mix(h, (ext.size() as u32) as u64);
        h = mix(h, (ext.code() as u32) as u64);
        let edata = ext.data();
        h = mix(h, edata.len() as u64);
        h = fold_bytes(h, edata);
    }
    h = mix(h, ext_count);

    // Scaled voxel traversal via nifti 0.18.0 typed data + NiftiDataRescaler
    let slope = hdr.scl_slope;
    let inter = hdr.scl_inter;
    let dtype = obj.volume().data_type();
    let vol = obj.into_volume();

    match dtype {
        NiftiType::Float32 => {
            let voxels = match vol.into_nifti_typed_data::<f32>() {
                Ok(v) => v,
                Err(_) => return REJECTED,
            };
            for v in voxels {
                let scaled = <f32 as NiftiDataRescaler<f32>>::nifti_rescale(v, slope, inter);
                h = mix(h, scaled.to_bits() as u64);
            }
        }
        NiftiType::Int16 => {
            let voxels = match vol.into_nifti_typed_data::<i16>() {
                Ok(v) => v,
                Err(_) => return REJECTED,
            };
            for v in voxels {
                let scaled = <f32 as NiftiDataRescaler<f32>>::nifti_rescale(v as f32, slope, inter);
                h = mix(h, scaled.to_bits() as u64);
            }
        }
        NiftiType::Uint8 => {
            let voxels = match vol.into_nifti_typed_data::<u8>() {
                Ok(v) => v,
                Err(_) => return REJECTED,
            };
            for v in voxels {
                let scaled = <f32 as NiftiDataRescaler<f32>>::nifti_rescale(v as f32, slope, inter);
                h = mix(h, scaled.to_bits() as u64);
            }
        }
        NiftiType::Int32 => {
            let voxels = match vol.into_nifti_typed_data::<i32>() {
                Ok(v) => v,
                Err(_) => return REJECTED,
            };
            for v in voxels {
                let scaled = <f32 as NiftiDataRescaler<f32>>::nifti_rescale(v as f32, slope, inter);
                h = mix(h, scaled.to_bits() as u64);
            }
        }
        NiftiType::Float64 => {
            let voxels = match vol.into_nifti_typed_data::<f64>() {
                Ok(v) => v,
                Err(_) => return REJECTED,
            };
            for v in voxels {
                let scaled = <f32 as NiftiDataRescaler<f32>>::nifti_rescale(v as f32, slope, inter);
                h = mix(h, scaled.to_bits() as u64);
            }
        }
        _ => return REJECTED,
    }

    h = mix(h, voxel_count);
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

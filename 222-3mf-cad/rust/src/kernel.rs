use std::io::Cursor;

use threemf::model::{Component, Unit};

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
fn fold_str(h: u64, b: &[u8]) -> u64 {
    fold_bytes(mix(h, b.len() as u64), b)
}

#[inline(always)]
fn fold_opt_str(h: u64, opt: Option<&str>) -> u64 {
    match opt {
        Some(s) => fold_str(mix(h, 1), s.as_bytes()),
        None => mix(h, 0),
    }
}

#[inline(always)]
fn fold_opt_usize(h: u64, opt: Option<usize>) -> u64 {
    match opt {
        Some(v) => mix(mix(h, 1), v as u64),
        None => mix(h, 0),
    }
}

#[inline(always)]
fn canonical_f64_bits(x: f64) -> u64 {
    if x == 0.0 { 0 } else { x.to_bits() }
}

#[inline(always)]
fn fold_opt_transform(h0: u64, opt: Option<&[f64; 12]>) -> u64 {
    match opt {
        Some(arr) => {
            let mut h = mix(h0, 1);
            for &v in arr {
                h = mix(h, canonical_f64_bits(v));
            }
            h
        }
        None => mix(h0, 0),
    }
}

#[inline(always)]
fn unit_code(u: &Unit) -> u64 {
    match u {
        Unit::Micron => 0,
        Unit::Millimeter => 1,
        Unit::Centimeter => 2,
        Unit::Inch => 3,
        Unit::Foot => 4,
        Unit::Meter => 5,
    }
}

pub fn one_call(data: &[u8]) -> u64 {
    if data.len() < 22 {
        return REJECTED;
    }
    let models = match threemf::read(Cursor::new(data)) {
        Ok(ms) if !ms.is_empty() => ms,
        _ => return REJECTED,
    };

    let mut h: u64 = mix(FNV_OFFSET, models.len() as u64);
    for model in &models {
        h = mix(h, unit_code(&model.unit));

        // Metadata
        h = mix(h, model.metadata.len() as u64);
        for m in &model.metadata {
            h = fold_str(h, m.name.as_bytes());
            h = fold_str(h, m.value.as_deref().unwrap_or("").as_bytes());
        }

        // Objects (meshes + components)
        h = mix(h, model.resources.object.len() as u64);
        for obj in &model.resources.object {
            h = mix(h, obj.id as u64);
            h = fold_opt_str(h, obj.name.as_deref());
            h = fold_opt_str(h, obj.partnumber.as_deref());
            h = fold_opt_usize(h, obj.pid);
            h = fold_opt_usize(h, obj.pindex);

            match &obj.mesh {
                Some(mesh) => {
                    h = mix(h, 1);
                    h = mix(h, mesh.vertices.vertex.len() as u64);
                    for v in &mesh.vertices.vertex {
                        h = mix(h, canonical_f64_bits(v.x));
                        h = mix(h, canonical_f64_bits(v.y));
                        h = mix(h, canonical_f64_bits(v.z));
                    }
                    h = mix(h, mesh.triangles.triangle.len() as u64);
                    for tr in &mesh.triangles.triangle {
                        h = mix(h, tr.v1 as u64);
                        h = mix(h, tr.v2 as u64);
                        h = mix(h, tr.v3 as u64);
                    }
                }
                None => {
                    h = mix(h, 0);
                }
            }

            let comps: &[Component] = obj
                .components
                .as_ref()
                .map(|c| c.component.as_slice())
                .unwrap_or(&[]);
            h = mix(h, comps.len() as u64);
            for c in comps {
                h = mix(h, c.objectid as u64);
                h = fold_opt_transform(h, c.transform.as_ref());
            }
        }

        // Build items
        h = mix(h, model.build.item.len() as u64);
        for it in &model.build.item {
            h = mix(h, it.objectid as u64);
            h = fold_opt_str(h, it.partnumber.as_deref());
            h = fold_opt_transform(h, it.transform.as_ref());
        }
    }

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

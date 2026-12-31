use dot_vox::{Dict, SceneNode};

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

/// Order-independent multiset FNV-1a fold over `dot_vox::Dict`, bit-identical to
/// Blood's zero-alloc `DictIter` fold regardless of `HashMap` bucket order.
#[inline(always)]
fn fold_dict(h0: u64, dict: &Dict) -> u64 {
    let mut xor_acc: u64 = 0;
    let mut sum_acc: u64 = 0;
    let mut count: u64 = 0;
    for (k, v) in dict.iter() {
        let kb = k.as_bytes();
        let vb = v.as_bytes();
        let mut eh = FNV_OFFSET;
        eh = mix(eh, kb.len() as u64);
        eh = fold_bytes(eh, kb);
        eh = mix(eh, vb.len() as u64);
        eh = fold_bytes(eh, vb);
        xor_acc ^= eh;
        sum_acc = sum_acc.wrapping_add(eh);
        count += 1;
    }
    let h = mix(h0, count);
    let h = mix(h, xor_acc);
    mix(h, sum_acc)
}

fn fold_vox(h0: u64, blob: &[u8]) -> Option<u64> {
    let vox = dot_vox::load_bytes(blob).ok()?;
    if vox.palette.len() != 256 || vox.index_map.len() != 256 {
        return None;
    }

    let mut h_models = FNV_OFFSET;
    for model in &vox.models {
        h_models = mix(h_models, model.size.x as u64);
        h_models = mix(h_models, model.size.y as u64);
        h_models = mix(h_models, model.size.z as u64);
        h_models = mix(h_models, model.voxels.len() as u64);
        for vx in &model.voxels {
            let packed: u64 = (vx.x as u64)
                | ((vx.y as u64) << 8)
                | ((vx.z as u64) << 16)
                | ((vx.i as u64) << 24);
            h_models = mix(h_models, packed);
        }
    }

    let mut h_scenes = FNV_OFFSET;
    for node in &vox.scenes {
        match node {
            SceneNode::Transform {
                attributes,
                frames,
                child,
                layer_id,
            } => {
                h_scenes = mix(h_scenes, 1);
                h_scenes = fold_dict(h_scenes, attributes);
                h_scenes = mix(h_scenes, *child as u64);
                h_scenes = mix(h_scenes, *layer_id as u64);
                h_scenes = mix(h_scenes, frames.len() as u64);
                for frame in frames {
                    h_scenes = fold_dict(h_scenes, &frame.attributes);
                    if let Some(p) = frame.position() {
                        h_scenes = mix(h_scenes, 1);
                        h_scenes = mix(h_scenes, p.x as u32 as u64);
                        h_scenes = mix(h_scenes, p.y as u32 as u64);
                        h_scenes = mix(h_scenes, p.z as u32 as u64);
                    } else {
                        h_scenes = mix(h_scenes, 0);
                    }
                    if let Some(rot) = frame.orientation() {
                        h_scenes = mix(h_scenes, 1);
                        let cols = rot.to_cols_array_2d();
                        for col in &cols {
                            for &val in col {
                                h_scenes = mix(h_scenes, val.to_bits() as u64);
                            }
                        }
                    } else {
                        h_scenes = mix(h_scenes, 0);
                    }
                }
            }
            SceneNode::Group {
                attributes,
                children,
            } => {
                h_scenes = mix(h_scenes, 2);
                h_scenes = fold_dict(h_scenes, attributes);
                h_scenes = mix(h_scenes, children.len() as u64);
                for &cid in children {
                    h_scenes = mix(h_scenes, cid as u64);
                }
            }
            SceneNode::Shape { attributes, models } => {
                h_scenes = mix(h_scenes, 3);
                h_scenes = fold_dict(h_scenes, attributes);
                h_scenes = mix(h_scenes, models.len() as u64);
                for sm in models {
                    h_scenes = mix(h_scenes, sm.model_id as u64);
                    h_scenes = fold_dict(h_scenes, &sm.attributes);
                }
            }
        }
    }

    let mut h_layers = FNV_OFFSET;
    for layer in &vox.layers {
        h_layers = fold_dict(h_layers, &layer.attributes);
        h_layers = mix(h_layers, if layer.hidden() { 1 } else { 0 });
        if let Some(c) = layer.color() {
            h_layers = mix(h_layers, 1);
            let rgb: u64 = (c.r as u64) | ((c.g as u64) << 8) | ((c.b as u64) << 16);
            h_layers = mix(h_layers, rgb);
        } else {
            h_layers = mix(h_layers, 0);
        }
    }

    let mut h_materials = FNV_OFFSET;
    for mat in &vox.materials {
        h_materials = mix(h_materials, mat.id as u64);
        h_materials = fold_dict(h_materials, &mat.properties);
    }

    let mut h = mix(h0, vox.version as u64);
    h = mix(h, vox.models.len() as u64);
    h = mix(h, h_models);

    for c in &vox.palette {
        let rgba: u64 = (c.r as u64)
            | ((c.g as u64) << 8)
            | ((c.b as u64) << 16)
            | ((c.a as u64) << 24);
        h = mix(h, rgba);
    }

    h = fold_bytes(h, &vox.index_map);

    h = mix(h, vox.scenes.len() as u64);
    h = mix(h, h_scenes);
    h = mix(h, vox.layers.len() as u64);
    h = mix(h, h_layers);
    h = mix(h, vox.materials.len() as u64);
    Some(mix(h, h_materials))
}

pub fn one_call(data: &[u8]) -> u64 {
    let n = data.len();
    let mut pos: usize = 0;
    let mut h: u64 = FNV_OFFSET;
    let mut total_scenes: u64 = 0;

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
        h = match fold_vox(h, blob) {
            Some(v) => v,
            None => return REJECTED,
        };
        total_scenes += 1;
    }

    if total_scenes == 0 {
        return REJECTED;
    }
    h = mix(h, total_scenes);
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

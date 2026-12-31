use gltf::animation::{Interpolation, Property};
use gltf::camera::Projection;
use gltf::material::AlphaMode;
use gltf::scene::Transform;

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

#[inline]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(FNV_PRIME)
}

#[inline]
fn mix_f32(h: u64, v: f32) -> u64 {
    mix(h, v.to_bits() as u64)
}

fn process_glb(glb_bytes: &[u8], mut h: u64) -> Result<u64, ()> {
    let glb = gltf::Glb::from_slice(glb_bytes).map_err(|_| ())?;
    let root = gltf::json::Root::from_slice(&glb.json).map_err(|_| ())?;
    let doc = gltf::Document::from_json(root).map_err(|_| ())?;
    let bin: &[u8] = glb.bin.as_deref().ok_or(())?;

    if let Some(buf0) = doc.buffers().next() {
        if bin.len() < buf0.length() {
            return Err(());
        }
    }

    // 1. Fold section counts
    h = mix(h, doc.scenes().len() as u64);
    h = mix(h, doc.nodes().len() as u64);
    h = mix(h, doc.meshes().len() as u64);
    h = mix(h, doc.materials().len() as u64);
    h = mix(h, doc.cameras().len() as u64);
    h = mix(h, doc.skins().len() as u64);
    h = mix(h, doc.animations().len() as u64);
    h = mix(h, doc.views().len() as u64);
    h = mix(h, doc.accessors().len() as u64);

    // 2. Default scene + scenes
    let def_sc: u64 = match doc.default_scene() {
        Some(sc) => (sc.index() as u64) + 1,
        None => 0,
    };
    h = mix(h, def_sc);
    for sc in doc.scenes() {
        h = mix(h, sc.nodes().len() as u64);
        for nd in sc.nodes() {
            h = mix(h, nd.index() as u64);
        }
    }

    // 3. Nodes + transforms
    for nd in doc.nodes() {
        h = mix(h, nd.children().len() as u64);
        for ch in nd.children() {
            h = mix(h, ch.index() as u64);
        }
        h = mix(h, nd.mesh().map_or(0, |m| (m.index() as u64) + 1));
        h = mix(h, nd.camera().map_or(0, |c| (c.index() as u64) + 1));
        h = mix(h, nd.skin().map_or(0, |s| (s.index() as u64) + 1));

        match nd.transform() {
            Transform::Matrix { matrix } => {
                h = mix(h, 1);
                for col in matrix {
                    for val in col {
                        h = mix_f32(h, val);
                    }
                }
            }
            Transform::Decomposed {
                translation,
                rotation,
                scale,
            } => {
                h = mix(h, 2);
                for v in translation {
                    h = mix_f32(h, v);
                }
                for v in rotation {
                    h = mix_f32(h, v);
                }
                for v in scale {
                    h = mix_f32(h, v);
                }
            }
        }
    }

    // 4. PBR materials
    for mat in doc.materials() {
        let pbr = mat.pbr_metallic_roughness();
        for v in pbr.base_color_factor() {
            h = mix_f32(h, v);
        }
        h = mix_f32(h, pbr.metallic_factor());
        h = mix_f32(h, pbr.roughness_factor());
        for v in mat.emissive_factor() {
            h = mix_f32(h, v);
        }
        let am_tag: u64 = match mat.alpha_mode() {
            AlphaMode::Opaque => 0,
            AlphaMode::Mask => 1,
            AlphaMode::Blend => 2,
        };
        h = mix(h, am_tag);
        h = mix_f32(h, mat.alpha_cutoff().unwrap_or(0.5));
        h = mix(h, mat.double_sided() as u64);
        let bct: u64 = match pbr.base_color_texture() {
            Some(ti) => ((ti.texture().index() as u64) + 1) | ((ti.tex_coord() as u64) << 16),
            None => 0,
        };
        h = mix(h, bct);
    }

    // 5. Cameras
    for cam in doc.cameras() {
        match cam.projection() {
            Projection::Perspective(p) => {
                h = mix(h, 1);
                h = mix_f32(h, p.yfov());
                h = mix_f32(h, p.znear());
                h = mix_f32(h, p.aspect_ratio().unwrap_or(0.0));
                h = mix_f32(h, p.zfar().unwrap_or(0.0));
            }
            Projection::Orthographic(o) => {
                h = mix(h, 2);
                h = mix_f32(h, o.xmag());
                h = mix_f32(h, o.ymag());
                h = mix_f32(h, o.znear());
                h = mix_f32(h, o.zfar());
            }
        }
    }

    // 6. Skins
    for sk in doc.skins() {
        h = mix(h, sk.joints().len() as u64);
        for j in sk.joints() {
            h = mix(h, j.index() as u64);
        }
        h = mix(h, sk.skeleton().map_or(0, |n| (n.index() as u64) + 1));
        h = mix(
            h,
            sk.inverse_bind_matrices()
                .map_or(0, |a| (a.index() as u64) + 1),
        );
    }

    // 7. Animations
    for an in doc.animations() {
        h = mix(h, an.samplers().count() as u64);
        for smp in an.samplers() {
            h = mix(h, smp.input().index() as u64);
            h = mix(h, smp.output().index() as u64);
            let itag: u64 = match smp.interpolation() {
                Interpolation::Linear => 0,
                Interpolation::Step => 1,
                Interpolation::CubicSpline => 2,
            };
            h = mix(h, itag);
        }
        h = mix(h, an.channels().count() as u64);
        for ch in an.channels() {
            h = mix(h, ch.sampler().index() as u64);
            h = mix(h, (ch.target().node().index() as u64) + 1);
            let ptag: u64 = match ch.target().property() {
                Property::Translation => 0,
                Property::Rotation => 1,
                Property::Scale => 2,
                Property::MorphTargetWeights => 3,
            };
            h = mix(h, ptag);
        }
    }

    // 8. Meshes + Primitives + Binary Geometry (POSITION f32 bits + INDICES u16/u32)
    for mesh in doc.meshes() {
        h = mix(h, mesh.primitives().len() as u64);
        for prim in mesh.primitives() {
            h = mix(h, prim.mode().as_gl_enum() as u64);
            h = mix(h, prim.material().index().map_or(0, |i| (i as u64) + 1));

            let reader = prim.reader(|buf| {
                if buf.index() == 0 {
                    Some(bin)
                } else {
                    None
                }
            });

            let positions = reader.read_positions().ok_or(())?;
            let mut vcount: u64 = 0;
            for [x, y, z] in positions {
                h = mix_f32(h, x);
                h = mix_f32(h, y);
                h = mix_f32(h, z);
                vcount += 1;
            }
            h = mix(h, vcount);

            let indices = reader.read_indices().ok_or(())?.into_u32();
            let mut icount: u64 = 0;
            for ix in indices {
                h = mix(h, ix as u64);
                icount += 1;
            }
            h = mix(h, icount);
        }
    }

    Ok(h)
}

pub fn one_call(data: &[u8]) -> u64 {
    let n = data.len();
    let mut pos: usize = 0;
    let mut count: u64 = 0;
    let mut h: u64 = FNV_OFFSET;

    while pos < n {
        if n - pos < 4 {
            return REJECTED;
        }
        let glb_len = u32::from_be_bytes([data[pos], data[pos + 1], data[pos + 2], data[pos + 3]])
            as usize;
        pos += 4;
        if glb_len == 0 || n - pos < glb_len {
            return REJECTED;
        }
        let glb_bytes = &data[pos..pos + glb_len];
        pos += glb_len;

        match process_glb(glb_bytes, h) {
            Ok(next_h) => h = next_h,
            Err(()) => return REJECTED,
        }
        count += 1;
    }

    if count == 0 {
        return REJECTED;
    }
    mix(h, count)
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

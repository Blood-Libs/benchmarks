use std::io::Cursor;

use asefile::{AnimationDirection, AsepriteFile, BlendMode};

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
fn blend_mode_id(mode: BlendMode) -> u64 {
    match mode {
        BlendMode::Normal => 0,
        BlendMode::Multiply => 1,
        BlendMode::Screen => 2,
        BlendMode::Overlay => 3,
        BlendMode::Darken => 4,
        BlendMode::Lighten => 5,
        BlendMode::ColorDodge => 6,
        BlendMode::ColorBurn => 7,
        BlendMode::HardLight => 8,
        BlendMode::SoftLight => 9,
        BlendMode::Difference => 10,
        BlendMode::Exclusion => 11,
        BlendMode::Hue => 12,
        BlendMode::Saturation => 13,
        BlendMode::Color => 14,
        BlendMode::Luminosity => 15,
        BlendMode::Addition => 16,
        BlendMode::Subtract => 17,
        BlendMode::Divide => 18,
    }
}

#[inline(always)]
fn anim_dir_id(dir: AnimationDirection) -> u64 {
    match dir {
        AnimationDirection::Forward => 0,
        AnimationDirection::Reverse => 1,
        AnimationDirection::PingPong => 2,
    }
}

fn fold_aseprite(mut h: u64, blob: &[u8]) -> Option<u64> {
    let ase = AsepriteFile::read(Cursor::new(blob)).ok()?;

    // Fold sprite metadata
    h = mix(h, ase.width() as u64);
    h = mix(h, ase.height() as u64);
    h = mix(h, ase.num_frames() as u64);
    h = mix(h, ase.num_layers() as u64);
    h = mix(h, ase.pixel_format().bytes_per_pixel() as u64);
    h = mix(h, ase.palette().map_or(0u64, |p| p.num_colors() as u64));

    // Fold layers
    for li in 0..ase.num_layers() {
        let layer = ase.layer(li);
        let nb = layer.name().as_bytes();
        h = mix(h, nb.len() as u64);
        h = fold_bytes(h, nb);
        h = mix(h, layer.opacity() as u64);
        h = mix(h, if layer.is_visible() { 1 } else { 0 });
        h = mix(h, blend_mode_id(layer.blend_mode()));
    }

    // Fold tags
    let n_tags = ase.num_tags();
    h = mix(h, n_tags as u64);
    for ti in 0..n_tags {
        let tag = ase.tag(ti);
        let nb = tag.name().as_bytes();
        h = mix(h, nb.len() as u64);
        h = fold_bytes(h, nb);
        h = mix(h, tag.from_frame() as u64);
        h = mix(h, tag.to_frame() as u64);
        h = mix(h, anim_dir_id(tag.animation_direction()));
        h = mix(h, tag.repeat().map_or(0u64, |r| r.get() as u64));
    }

    // Fold slices
    let slices = ase.slices();
    h = mix(h, slices.len() as u64);
    for sl in slices {
        let nb = sl.name.as_bytes();
        h = mix(h, nb.len() as u64);
        h = fold_bytes(h, nb);
        h = mix(h, sl.keys.len() as u64);
        for k in &sl.keys {
            h = mix(h, k.from_frame as u64);
            h = mix(h, k.origin.0 as u32 as u64);
            h = mix(h, k.origin.1 as u32 as u64);
            h = mix(h, k.size.0 as u64);
            h = mix(h, k.size.1 as u64);
            if let Some(ref s9) = k.slice9 {
                h = mix(h, 1);
                h = mix(h, s9.center_x as u32 as u64);
                h = mix(h, s9.center_y as u32 as u64);
                h = mix(h, s9.center_width as u64);
                h = mix(h, s9.center_height as u64);
            } else {
                h = mix(h, 0);
            }
            if let Some((px, py)) = k.pivot {
                h = mix(h, 1);
                h = mix(h, px as u32 as u64);
                h = mix(h, py as u32 as u64);
            } else {
                h = mix(h, 0);
            }
        }
    }

    // Render every frame to RGBA32 and fold duration + all pixels
    for fi in 0..ase.num_frames() {
        let frame = ase.frame(fi);
        h = mix(h, frame.duration() as u64);
        let img = frame.image();
        let raw = img.as_raw();
        h = mix(h, raw.len() as u64);
        h = fold_bytes(h, raw);
    }

    Some(h)
}

pub fn one_call(data: &[u8]) -> u64 {
    let n = data.len();
    let mut pos: usize = 0;
    let mut h: u64 = FNV_OFFSET;
    let mut file_count: u64 = 0;

    while pos < n {
        if n - pos < 4 {
            return REJECTED;
        }
        let blen = u32::from_le_bytes([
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
        h = match fold_aseprite(h, blob) {
            Some(v) => v,
            None => return REJECTED,
        };
        file_count += 1;
    }

    if file_count == 0 {
        return REJECTED;
    }
    h = mix(h, file_count);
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

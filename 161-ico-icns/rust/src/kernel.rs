use std::io::Cursor;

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

fn fold_ico(mut h: u64, blob: &[u8]) -> Option<u64> {
    let dir = ico::IconDir::read(Cursor::new(blob)).ok()?;
    let rtype: u64 = match dir.resource_type() {
        ico::ResourceType::Icon => 1,
        ico::ResourceType::Cursor => 2,
    };
    h = mix(h, rtype);
    h = mix(h, dir.entries().len() as u64);

    for entry in dir.entries() {
        let img = entry.decode().ok()?;
        h = mix(h, img.width() as u64);
        h = mix(h, img.height() as u64);
        let (hx, hy) = img.cursor_hotspot().unwrap_or((0, 0));
        h = mix(h, hx as u64);
        h = mix(h, hy as u64);
        let rgba = img.rgba_data();
        h = mix(h, rgba.len() as u64);
        h = fold_bytes(h, rgba);
    }
    Some(h)
}

fn fold_icns(mut h: u64, blob: &[u8]) -> Option<u64> {
    let fam = icns::IconFamily::read(Cursor::new(blob)).ok()?;
    let available = fam.available_icons();
    h = mix(h, available.len() as u64);

    for icon_type in available {
        let img = fam.get_icon_with_type(icon_type).ok()?;
        let rgba = if img.pixel_format() == icns::PixelFormat::RGBA {
            img
        } else {
            img.convert_to(icns::PixelFormat::RGBA)
        };
        let raw_ot = u32::from_be_bytes(icon_type.ostype().0);
        h = mix(h, raw_ot as u64);
        h = mix(h, rgba.width() as u64);
        h = mix(h, rgba.height() as u64);
        let px = rgba.data();
        h = mix(h, px.len() as u64);
        h = fold_bytes(h, px);
    }
    Some(h)
}

pub fn one_call(data: &[u8]) -> u64 {
    let n = data.len();
    let mut pos: usize = 0;
    let mut h: u64 = FNV_OFFSET;
    let mut ico_count: u64 = 0;
    let mut icns_count: u64 = 0;

    while pos < n {
        if n - pos < 5 {
            return REJECTED;
        }
        let kind = data[pos];
        let blen = u32::from_be_bytes([
            data[pos + 1],
            data[pos + 2],
            data[pos + 3],
            data[pos + 4],
        ]) as usize;
        pos += 5;
        if blen == 0 || blen > n - pos {
            return REJECTED;
        }
        let blob = &data[pos..pos + blen];
        pos += blen;

        h = mix(h, kind as u64);
        h = mix(h, blen as u64);
        if kind == 0 {
            h = match fold_ico(h, blob) {
                Some(v) => v,
                None => return REJECTED,
            };
            ico_count += 1;
        } else if kind == 1 {
            h = match fold_icns(h, blob) {
                Some(v) => v,
                None => return REJECTED,
            };
            icns_count += 1;
        } else {
            return REJECTED;
        }
    }

    let total = ico_count + icns_count;
    if total == 0 {
        return REJECTED;
    }
    h = mix(h, ico_count);
    h = mix(h, icns_count);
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

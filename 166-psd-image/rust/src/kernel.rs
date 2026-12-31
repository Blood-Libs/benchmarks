use psd::{Psd, PsdChannelCompression};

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

fn fold_psd(mut h: u64, blob: &[u8]) -> Option<u64> {
    let psd = Psd::from_bytes(blob).ok()?;
    let comp_raw: u64 = match psd.compression() {
        PsdChannelCompression::RawData => 0,
        PsdChannelCompression::RleCompressed => 1,
        PsdChannelCompression::ZipWithoutPrediction => 2,
        PsdChannelCompression::ZipWithPrediction => 3,
    };

    h = mix(h, psd.width() as u64);
    h = mix(h, psd.height() as u64);
    h = mix(h, psd.depth() as u16 as u64);
    h = mix(h, psd.color_mode() as u16 as u64);
    h = mix(h, comp_raw);

    let comp_rgba = psd.rgba();
    h = mix(h, comp_rgba.len() as u64);
    h = fold_bytes(h, &comp_rgba);

    // `psd 0.3.5` reverses the file's bottom-to-top layer order during parsing, so
    // `.iter().rev()` visits layers in canonical file order (bottom-to-top) with 0 allocs.
    let mut layer_count_seen: u64 = 0;
    for layer in psd.layers().iter().rev() {
        let nb = layer.name().as_bytes();
        h = mix(h, nb.len() as u64);
        h = fold_bytes(h, nb);
        h = mix(h, layer.layer_top() as u32 as u64);
        h = mix(h, layer.layer_left() as u32 as u64);
        h = mix(h, layer.width() as u64);
        h = mix(h, layer.height() as u64);
        h = mix(h, layer.opacity() as u64);
        // Published `psd 0.3.5` has an inverted visibility bit check (`flags & 2 != 0`),
        // fixed on upstream `chinedufn/psd` trunk in PR #56 (`28357a29`). Inverting recovers
        // the true Adobe PSD spec visibility (`flags & 2 == 0` -> visible).
        let visible = !layer.visible();
        h = mix(h, if visible { 1 } else { 0 });
        h = mix(h, layer.blend_mode() as u8 as u64);

        let lrgba = layer.rgba();
        h = mix(h, lrgba.len() as u64);
        h = fold_bytes(h, &lrgba);
        layer_count_seen += 1;
    }
    Some(mix(h, layer_count_seen))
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
        h = match fold_psd(h, blob) {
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

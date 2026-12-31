const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

#[inline(always)]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(FNV_PRIME)
}

pub fn one_call(data: &[u8]) -> u64 {
    if data.is_empty() {
        return REJECTED;
    }

    let mut h: u64 = FNV_OFFSET;
    let mut sub_count: u64 = 0;
    let mut total_pixels: u64 = 0;

    for res in vobsub::subtitles(data) {
        let sub = match res {
            Ok(s) => s,
            Err(_) => return REJECTED,
        };
        let coords = sub.coordinates();
        let x1 = coords.left();
        let y1 = coords.top();
        let w = coords.width();
        let h_px = coords.height();
        if w == 0 || h_px == 0 {
            return REJECTED;
        }
        let x2 = x1 + w - 1;
        let y2 = y1 + h_px - 1;

        let start_ms = (sub.start_time() * 1000.0).round() as u64;
        let end_ms = (sub.end_time() * 1000.0).round() as u64;
        let pal = sub.palette();
        let alp = sub.alpha();
        let raw = sub.raw_image();

        h = mix(h, sub_count);
        h = mix(h, start_ms);
        h = mix(h, end_ms);
        h = mix(h, x1 as u64);
        h = mix(h, y1 as u64);
        h = mix(h, x2 as u64);
        h = mix(h, y2 as u64);
        h = mix(h, if sub.force() { 1 } else { 0 });
        h = mix(h, pal[0] as u64);
        h = mix(h, pal[1] as u64);
        h = mix(h, pal[2] as u64);
        h = mix(h, pal[3] as u64);
        h = mix(h, alp[0] as u64);
        h = mix(h, alp[1] as u64);
        h = mix(h, alp[2] as u64);
        h = mix(h, alp[3] as u64);

        for &px in raw {
            h = mix(h, px as u64);
        }
        total_pixels += raw.len() as u64;
        sub_count += 1;
    }

    if sub_count == 0 {
        return REJECTED;
    }
    h = mix(h, sub_count);
    h = mix(h, total_pixels);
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

use edid::Descriptor;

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
fn fold_str(h: u64, s: &str) -> u64 {
    let b = s.as_bytes();
    fold_bytes(mix(h, b.len() as u64), b)
}

pub fn one_call(data: &[u8]) -> u64 {
    let n = data.len();
    if n < 128 || (n % 128) != 0 {
        return REJECTED;
    }
    let blocks = n / 128;
    let mut h = mix(FNV_OFFSET, blocks as u64);

    for bi in 0..blocks {
        let off = bi * 128;
        let chunk = &data[off..off + 128];
        let parsed = match edid::parse(chunk).to_full_result() {
            Ok(e) => e,
            Err(_) => return REJECTED,
        };

        // 1. Identification header
        let hdr = &parsed.header;
        h = mix(h, hdr.vendor[0] as u64);
        h = mix(h, hdr.vendor[1] as u64);
        h = mix(h, hdr.vendor[2] as u64);
        h = mix(h, hdr.product as u64);
        h = mix(h, hdr.serial as u64);
        h = mix(h, hdr.week as u64);
        h = mix(h, hdr.year as u64);
        h = mix(h, hdr.version as u64);
        h = mix(h, hdr.revision as u64);

        // 2. Basic display parameters
        let disp = &parsed.display;
        h = mix(h, disp.video_input as u64);
        h = mix(h, disp.width as u64);
        h = mix(h, disp.height as u64);
        h = mix(h, disp.gamma as u64);
        h = mix(h, disp.features as u64);

        // 3. All 4 18-byte descriptor slots
        if parsed.descriptors.len() != 4 {
            return REJECTED;
        }
        for desc in &parsed.descriptors {
            match desc {
                Descriptor::DetailedTiming(d) => {
                    h = mix(h, 1);
                    h = mix(h, d.pixel_clock as u64);
                    h = mix(h, d.horizontal_active_pixels as u64);
                    h = mix(h, d.horizontal_blanking_pixels as u64);
                    h = mix(h, d.vertical_active_lines as u64);
                    h = mix(h, d.vertical_blanking_lines as u64);
                    h = mix(h, d.horizontal_front_porch as u64);
                    h = mix(h, d.horizontal_sync_width as u64);
                    h = mix(h, d.vertical_front_porch as u64);
                    h = mix(h, d.vertical_sync_width as u64);
                    h = mix(h, d.horizontal_size as u64);
                    h = mix(h, d.vertical_size as u64);
                    h = mix(h, d.horizontal_border_pixels as u64);
                    h = mix(h, d.vertical_border_pixels as u64);
                    h = mix(h, d.features as u64);
                }
                Descriptor::SerialNumber(s) => {
                    h = fold_str(mix(h, 2), s);
                }
                Descriptor::UnspecifiedText(s) => {
                    h = fold_str(mix(h, 3), s);
                }
                Descriptor::RangeLimits => {
                    h = mix(h, 4);
                }
                Descriptor::ProductName(s) => {
                    h = fold_str(mix(h, 5), s);
                }
                Descriptor::WhitePoint => {
                    h = mix(h, 6);
                }
                Descriptor::StandardTiming => {
                    h = mix(h, 7);
                }
                Descriptor::ColorManagement => {
                    h = mix(h, 8);
                }
                Descriptor::TimingCodes => {
                    h = mix(h, 9);
                }
                Descriptor::EstablishedTimings => {
                    h = mix(h, 10);
                }
                Descriptor::Dummy => {
                    h = mix(h, 11);
                }
                Descriptor::Unknown(payload) => {
                    h = fold_bytes(mix(h, 12), payload);
                }
            }
        }
    }

    h = mix(h, blocks as u64);
    if h == REJECTED { h ^ 1 } else { h }
}

pub fn run_kernel(data: &[u8], seed: u32, iters: u32) -> u64 {
    let mut h: u64 = 0;
    let s = seed as u64;
    for i in 0..(iters as u64) {
        let payload = one_call(data);
        if payload == REJECTED {
            return REJECTED;
        }
        h = h.wrapping_mul(FNV_PRIME) ^ (payload ^ s ^ i);
    }
    h
}

use qrcode::{Color, EcLevel, QrCode};

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

#[inline]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(FNV_PRIME)
}

#[inline]
fn parse_ec_level(ch: u8) -> Option<EcLevel> {
    match ch {
        b'L' => Some(EcLevel::L),
        b'M' => Some(EcLevel::M),
        b'Q' => Some(EcLevel::Q),
        b'H' => Some(EcLevel::H),
        _ => None,
    }
}

pub fn one_call(data: &[u8]) -> u64 {
    let mut h = FNV_OFFSET;
    let mut count: u64 = 0;

    for raw in data.split(|&b| b == b'\n') {
        let line = match raw.strip_suffix(b"\r") {
            Some(stripped) => stripped,
            None => raw,
        };
        if line.is_empty() {
            continue;
        }
        if line.len() < 2 || line[1] != b'\t' {
            return REJECTED;
        }
        let ec = match parse_ec_level(line[0]) {
            Some(level) => level,
            None => return REJECTED,
        };
        let payload = &line[2..];
        let qr = match QrCode::with_error_correction_level(payload, ec) {
            Ok(q) => q,
            Err(_) => return REJECTED,
        };
        let w = qr.width() as u64;
        h = mix(h, w);
        let colors = qr.into_colors();
        for c in colors {
            let bit: u64 = match c {
                Color::Dark => 1,
                Color::Light => 0,
            };
            h = mix(h, bit);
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

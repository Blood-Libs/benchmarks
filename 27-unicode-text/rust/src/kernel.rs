use unicode_normalization::{is_nfc, UnicodeNormalization};
use unicode_segmentation::UnicodeSegmentation;
use unicode_width::UnicodeWidthStr;

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

#[inline]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(FNV_PRIME)
}

#[inline]
fn fold_bytes(mut h: u64, b: &[u8]) -> u64 {
    for &byte in b {
        h = (h ^ (byte as u64)).wrapping_mul(FNV_PRIME);
    }
    h
}

#[inline]
fn fold_str(h: u64, s: &str) -> u64 {
    let b = s.as_bytes();
    fold_bytes(mix(h, b.len() as u64), b)
}

pub fn one_call(data: &[u8]) -> u64 {
    if data.is_empty() {
        return REJECTED;
    }

    let mut h = FNV_OFFSET;
    let mut line_count: u64 = 0;
    for raw in data.split(|&b| b == b'\n') {
        if raw.is_empty() {
            continue;
        }
        let line = match std::str::from_utf8(raw) {
            Ok(s) => s,
            Err(_) => return REJECTED,
        };

        // 1. UAX #29 Extended Grapheme Clusters
        let gs: Vec<&str> = line.graphemes(true).collect();
        h = mix(h, gs.len() as u64);
        for g in gs {
            let gb = g.as_bytes();
            h = mix(h, gb.len() as u64);
            if !gb.is_empty() {
                h = mix(h, gb[0] as u64);
            }
        }

        // 2. UAX #29 Words
        let ws: Vec<&str> = line.unicode_words().collect();
        h = mix(h, ws.len() as u64);
        for w in ws {
            h = fold_str(h, w);
        }

        // 3. UAX #29 Sentences
        let ss: Vec<&str> = line.unicode_sentences().collect();
        h = mix(h, ss.len() as u64);
        for s in ss {
            h = mix(h, s.len() as u64);
        }

        // 4. UAX #15 Normalization (is_nfc + NFC + NFD + NFKC)
        h = mix(h, if is_nfc(line) { 1 } else { 0 });
        let s_nfc: String = line.nfc().collect();
        h = fold_str(h, &s_nfc);
        let s_nfd: String = line.nfd().collect();
        h = fold_str(h, &s_nfd);
        let s_nfkc: String = line.nfkc().collect();
        h = fold_str(h, &s_nfkc);

        // 5. UAX #11 / UTS #51 Display Width (non-CJK & CJK)
        h = mix(h, line.width() as u64);
        h = mix(h, line.width_cjk() as u64);

        line_count += 1;
    }

    if line_count == 0 {
        return REJECTED;
    }
    mix(h, line_count)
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

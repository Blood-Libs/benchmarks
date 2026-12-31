use oxilangtag::LanguageTag;
use unic_langid::LanguageIdentifier;

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;
const MAGIC_BCP4: u32 = 0x4243_5034;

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

pub fn one_call(data: &[u8]) -> u64 {
    let n = data.len();
    if n < 12 {
        return REJECTED;
    }
    let magic = u32::from_be_bytes([data[0], data[1], data[2], data[3]]);
    if magic != MAGIC_BCP4 {
        return REJECTED;
    }
    let count_a = u32::from_be_bytes([data[4], data[5], data[6], data[7]]) as usize;
    let count_b = u32::from_be_bytes([data[8], data[9], data[10], data[11]]) as usize;
    if count_a == 0 && count_b == 0 {
        return REJECTED;
    }

    let mut pos: usize = 12;
    let mut h: u64 = FNV_OFFSET;

    let mut valid_a: u64 = 0;
    let mut invalid_a: u64 = 0;
    for _ in 0..count_a {
        if n - pos < 2 {
            return REJECTED;
        }
        let rec_len = u16::from_be_bytes([data[pos], data[pos + 1]]) as usize;
        pos += 2;
        if n - pos < rec_len {
            return REJECTED;
        }
        let raw = &data[pos..pos + rec_len];
        pos += rec_len;

        let s = match core::str::from_utf8(raw) {
            Ok(s) => s,
            Err(_) => {
                invalid_a += 1;
                h = mix(h, 0);
                h = mix(h, rec_len as u64);
                continue;
            }
        };

        match LanguageTag::parse_and_normalize(s) {
            Ok(tag) => {
                valid_a += 1;
                h = mix(h, 1);

                let full = tag.as_str().as_bytes();
                h = mix(h, full.len() as u64);
                h = fold_bytes(h, full);

                let pl = tag.primary_language().as_bytes();
                h = mix(h, pl.len() as u64);
                h = fold_bytes(h, pl);

                if let Some(sc) = tag.script() {
                    h = mix(h, 1);
                    h = fold_bytes(h, sc.as_bytes());
                } else {
                    h = mix(h, 0);
                }
                if let Some(rg) = tag.region() {
                    h = mix(h, 1);
                    h = fold_bytes(h, rg.as_bytes());
                } else {
                    h = mix(h, 0);
                }
                if let Some(vr) = tag.variant() {
                    h = mix(h, 1);
                    h = fold_bytes(h, vr.as_bytes());
                } else {
                    h = mix(h, 0);
                }
                if let Some(ex) = tag.extension() {
                    h = mix(h, 1);
                    h = fold_bytes(h, ex.as_bytes());
                } else {
                    h = mix(h, 0);
                }
                if let Some(pu) = tag.private_use() {
                    h = mix(h, 1);
                    h = fold_bytes(h, pu.as_bytes());
                } else {
                    h = mix(h, 0);
                }
            }
            Err(_) => {
                invalid_a += 1;
                h = mix(h, 0);
                h = mix(h, rec_len as u64);
            }
        }
    }

    let mut valid_b: u64 = 0;
    let mut invalid_b: u64 = 0;
    for _ in 0..count_b {
        if n - pos < 2 {
            return REJECTED;
        }
        let rec_len = u16::from_be_bytes([data[pos], data[pos + 1]]) as usize;
        pos += 2;
        if n - pos < rec_len {
            return REJECTED;
        }
        let raw = &data[pos..pos + rec_len];
        pos += rec_len;

        match LanguageIdentifier::from_bytes(raw) {
            Ok(li) => {
                valid_b += 1;
                h = mix(h, 1);

                let lang = li.language.as_str().as_bytes();
                h = mix(h, lang.len() as u64);
                h = fold_bytes(h, lang);

                if let Some(sc) = li.script {
                    h = mix(h, 1);
                    h = fold_bytes(h, sc.as_str().as_bytes());
                } else {
                    h = mix(h, 0);
                }
                if let Some(rg) = li.region {
                    h = mix(h, 1);
                    h = fold_bytes(h, rg.as_str().as_bytes());
                } else {
                    h = mix(h, 0);
                }

                let vars = li.variants();
                h = mix(h, vars.len() as u64);
                for v in vars {
                    let vb = v.as_str().as_bytes();
                    h = mix(h, vb.len() as u64);
                    h = fold_bytes(h, vb);
                }

                let formatted = li.to_string();
                let fb = formatted.as_bytes();
                h = mix(h, fb.len() as u64);
                h = fold_bytes(h, fb);
            }
            Err(_) => {
                invalid_b += 1;
                h = mix(h, 0);
                h = mix(h, rec_len as u64);
            }
        }
    }

    if pos != n {
        return REJECTED;
    }
    h = mix(h, valid_a);
    h = mix(h, invalid_a);
    h = mix(h, valid_b);
    mix(h, invalid_b)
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

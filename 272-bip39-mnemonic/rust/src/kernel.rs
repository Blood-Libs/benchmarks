use core::fmt::{self, Write};
use bip39::{Error, Language, Mnemonic};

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
fn read_u16_le(data: &[u8], off: usize) -> usize {
    u16::from_le_bytes([data[off], data[off + 1]]) as usize
}

#[inline(always)]
fn read_u32_le(data: &[u8], off: usize) -> usize {
    u32::from_le_bytes([data[off], data[off + 1], data[off + 2], data[off + 3]]) as usize
}

/// Zero-allocation fixed stack formatter for `Display` on `bip39::Mnemonic`.
struct StackBuf {
    buf: [u8; 256],
    len: usize,
}

impl StackBuf {
    #[inline(always)]
    fn new() -> Self {
        Self {
            buf: [0u8; 256],
            len: 0,
        }
    }

    #[inline(always)]
    fn clear(&mut self) {
        self.len = 0;
    }

    #[inline(always)]
    fn as_bytes(&self) -> &[u8] {
        &self.buf[..self.len]
    }
}

impl Write for StackBuf {
    #[inline(always)]
    fn write_str(&mut self, s: &str) -> fmt::Result {
        let bytes = s.as_bytes();
        let end = self.len + bytes.len();
        if end > self.buf.len() {
            return Err(fmt::Error);
        }
        self.buf[self.len..end].copy_from_slice(bytes);
        self.len = end;
        Ok(())
    }
}

pub fn one_call(data: &[u8]) -> u64 {
    let n = data.len();
    if n < 12 || &data[0..4] != b"B391" {
        return REJECTED;
    }

    let p1_count = read_u32_le(data, 4);
    let p2_count = read_u32_le(data, 8);
    let mut pos: usize = 12;
    let mut h: u64 = FNV_OFFSET;
    let mut corrupt_rejected: u64 = 0;
    let mut phrase_buf = StackBuf::new();

    // Phase 1: Entropy -> Mnemonic -> Format -> Parse -> Validate -> Entropy Round-Trip
    for _ in 0..p1_count {
        if pos + 2 > n {
            return REJECTED;
        }
        let ent_len = data[pos] as usize;
        let corrupt = data[pos + 1];
        pos += 2;
        if pos + ent_len > n {
            return REJECTED;
        }
        let ent = &data[pos..pos + ent_len];
        pos += ent_len;

        let Ok(m) = Mnemonic::from_entropy(ent) else {
            return REJECTED;
        };
        phrase_buf.clear();
        if write!(&mut phrase_buf, "{m}").is_err() {
            return REJECTED;
        }
        let pbytes = phrase_buf.as_bytes();
        let plen = pbytes.len();

        h = mix(h, m.word_count() as u64);
        h = mix(h, m.checksum() as u64);
        h = mix(h, plen as u64);
        h = fold_bytes(h, pbytes);

        let Ok(phrase_str) = core::str::from_utf8(pbytes) else {
            return REJECTED;
        };
        let Ok(m2) = Mnemonic::parse_in_normalized(Language::English, phrase_str) else {
            return REJECTED;
        };
        let (ent_arr, elen) = m2.to_entropy_array();
        if elen != ent_len || &ent_arr[..elen] != ent {
            return REJECTED;
        }
        h = mix(h, m2.checksum() as u64);
        h = fold_bytes(h, &ent_arr[..elen]);

        if corrupt == 1 {
            if pos + 2 > n {
                return REJECTED;
            }
            let bad_len = read_u16_le(data, pos);
            pos += 2;
            if pos + bad_len > n {
                return REJECTED;
            }
            let bad_bytes = &data[pos..pos + bad_len];
            pos += bad_len;

            let Ok(bad_str) = core::str::from_utf8(bad_bytes) else {
                return REJECTED;
            };
            match Mnemonic::parse_in_normalized(Language::English, bad_str) {
                Err(Error::InvalidChecksum) => {
                    corrupt_rejected += 1;
                    h = mix(h, 0xc5e1);
                    h = mix(h, bad_len as u64);
                }
                _ => return REJECTED,
            }
        } else if corrupt != 0 {
            return REJECTED;
        }
    }

    // Phase 2: Full 2,048-round PBKDF2-HMAC-SHA512 Seed Derivation
    for _ in 0..p2_count {
        if pos + 2 > n {
            return REJECTED;
        }
        let plen = read_u16_le(data, pos);
        pos += 2;
        if pos + plen > n {
            return REJECTED;
        }
        let pbytes = &data[pos..pos + plen];
        pos += plen;

        if pos + 2 > n {
            return REJECTED;
        }
        let pass_len = read_u16_le(data, pos);
        pos += 2;
        if pos + pass_len > n {
            return REJECTED;
        }
        let pass_bytes = &data[pos..pos + pass_len];
        pos += pass_len;

        let Ok(pstr) = core::str::from_utf8(pbytes) else {
            return REJECTED;
        };
        let Ok(pass_str) = core::str::from_utf8(pass_bytes) else {
            return REJECTED;
        };
        let Ok(m) = Mnemonic::parse_in_normalized(Language::English, pstr) else {
            return REJECTED;
        };
        let seed = m.to_seed_normalized(pass_str);

        h = mix(h, m.word_count() as u64);
        h = mix(h, m.checksum() as u64);
        h = mix(h, pass_len as u64);
        h = fold_bytes(h, &seed);
    }

    if pos != n {
        return REJECTED;
    }
    h = mix(h, p1_count as u64);
    h = mix(h, p2_count as u64);
    h = mix(h, corrupt_rejected);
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

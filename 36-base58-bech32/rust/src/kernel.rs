use bech32::{hrp, segwit};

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

#[inline]
fn read_u32_le(data: &[u8], pos: usize) -> u32 {
    u32::from_le_bytes([data[pos], data[pos + 1], data[pos + 2], data[pos + 3]])
}

#[inline]
fn read_u16_le(data: &[u8], pos: usize) -> u16 {
    u16::from_le_bytes([data[pos], data[pos + 1]])
}

pub fn one_call(data: &[u8]) -> u64 {
    let n = data.len();
    if n < 12 {
        return REJECTED;
    }

    let n_b58 = read_u32_le(data, 0) as usize;
    let n_b58c = read_u32_le(data, 4) as usize;
    let n_segwit = read_u32_le(data, 8) as usize;
    let mut pos: usize = 12;
    let mut h = FNV_OFFSET;

    // Section A: Base58 encode + decode roundtrip
    for _ in 0..n_b58 {
        if n - pos < 2 {
            return REJECTED;
        }
        let plen = read_u16_le(data, pos) as usize;
        pos += 2;
        if plen > n - pos {
            return REJECTED;
        }
        let payload = &data[pos..pos + plen];
        pos += plen;

        let enc = bs58::encode(payload).into_string();
        let dec = match bs58::decode(&enc).into_vec() {
            Ok(v) => v,
            Err(_) => return REJECTED,
        };
        if dec.as_slice() != payload {
            return REJECTED;
        }
        h = fold_str(h, &enc);
    }

    // Section B: Base58Check (double-SHA256) encode + decode roundtrip
    for _ in 0..n_b58c {
        if n - pos < 2 {
            return REJECTED;
        }
        let plen = read_u16_le(data, pos) as usize;
        pos += 2;
        if plen > n - pos {
            return REJECTED;
        }
        let payload = &data[pos..pos + plen];
        pos += plen;

        let enc = bs58::encode(payload).with_check().into_string();
        let dec = match bs58::decode(&enc).with_check(None).into_vec() {
            Ok(v) => v,
            Err(_) => return REJECTED,
        };
        if dec.as_slice() != payload {
            return REJECTED;
        }
        h = fold_str(h, &enc);
    }

    // Section C: Bech32 / Bech32m SegWit v0 & v1 Taproot encode + decode roundtrip
    for _ in 0..n_segwit {
        if n - pos < 3 {
            return REJECTED;
        }
        let hrp_id = data[pos];
        let ver = data[pos + 1];
        let plen = data[pos + 2] as usize;
        pos += 3;
        if plen > n - pos {
            return REJECTED;
        }
        let prog = &data[pos..pos + plen];
        pos += plen;

        let h_part = match hrp_id {
            0 => hrp::BC,
            1 => hrp::TB,
            _ => return REJECTED,
        };

        let enc = match ver {
            0 => match segwit::encode_v0(h_part, prog) {
                Ok(s) => s,
                Err(_) => return REJECTED,
            },
            1 => match segwit::encode_v1(h_part, prog) {
                Ok(s) => s,
                Err(_) => return REJECTED,
            },
            _ => return REJECTED,
        };

        let (dec_hrp, dec_ver, dec_prog) = match segwit::decode(&enc) {
            Ok(v) => v,
            Err(_) => return REJECTED,
        };
        if dec_hrp != h_part || dec_ver.to_u8() != ver || dec_prog.as_slice() != prog {
            return REJECTED;
        }
        h = fold_str(h, &enc);
    }

    let total_records = (n_b58 + n_b58c + n_segwit) as u64;
    if pos != n || total_records == 0 {
        return REJECTED;
    }
    mix(h, total_records)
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

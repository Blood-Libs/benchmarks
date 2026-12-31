use ssh_key::{Algorithm, EcdsaCurve, HashAlg, PublicKey};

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
fn alg_tag(alg: &Algorithm) -> u64 {
    match alg {
        Algorithm::Ed25519 => 1,
        Algorithm::Rsa { .. } => 2,
        Algorithm::Ecdsa {
            curve: EcdsaCurve::NistP256,
        } => 3,
        Algorithm::Ecdsa {
            curve: EcdsaCurve::NistP384,
        } => 4,
        Algorithm::Ecdsa {
            curve: EcdsaCurve::NistP521,
        } => 5,
        Algorithm::Dsa => 6,
        Algorithm::SkEd25519 => 7,
        Algorithm::SkEcdsaSha2NistP256 => 8,
        _ => 9,
    }
}

pub fn one_call(data: &[u8]) -> u64 {
    if data.is_empty() {
        return REJECTED;
    }

    let mut h = FNV_OFFSET;
    let mut count: u64 = 0;

    for raw in data.split(|&b| b == b'\n') {
        let line_bytes = match raw.last() {
            Some(b'\r') => &raw[..raw.len() - 1],
            _ => raw,
        };
        let first_non_ws = line_bytes
            .iter()
            .position(|&b| b != b' ' && b != b'\t')
            .unwrap_or(line_bytes.len());
        if first_non_ws >= line_bytes.len() || line_bytes[first_non_ws] == b'#' {
            continue;
        }
        let line = match std::str::from_utf8(line_bytes) {
            Ok(s) => s,
            Err(_) => return REJECTED,
        };
        let pk = match PublicKey::from_openssh(line) {
            Ok(k) => k,
            Err(_) => return REJECTED,
        };
        let alg = pk.algorithm();
        let fp_str = pk.fingerprint(HashAlg::Sha256).to_string();
        let reencoded = match pk.to_openssh() {
            Ok(s) => s,
            Err(_) => return REJECTED,
        };

        h = mix(h, alg_tag(&alg));
        h = fold_str(h, alg.as_str());
        h = fold_str(h, &fp_str);
        h = fold_str(h, &reencoded);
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

use coset::iana::EnumI64;
use coset::{
    Algorithm, CborOrdering, CborSerializable, CoseKey, CoseMac0, CoseSign1, Header, KeyType,
    MacContext, ProtectedHeader, RegisteredLabel, RegisteredLabelWithPrivate,
    TaggedCborSerializable, mac_structure_data,
};

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;
const AAD: &[u8] = b"cose-bench-v1-aad";

#[inline]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(FNV_PRIME)
}

#[inline]
fn fold_bytes(mut h: u64, bs: &[u8]) -> u64 {
    for &b in bs {
        h = (h ^ (b as u64)).wrapping_mul(FNV_PRIME);
    }
    h
}

#[inline]
fn fold_len_bytes(h: u64, bs: &[u8]) -> u64 {
    fold_bytes(mix(h, bs.len() as u64), bs)
}

#[inline]
fn alg_to_i64(alg: Option<&Algorithm>) -> i64 {
    match alg {
        Some(RegisteredLabelWithPrivate::Assigned(a)) => a.to_i64(),
        Some(RegisteredLabelWithPrivate::PrivateUse(v)) => *v,
        _ => 0,
    }
}

#[inline]
fn effective_alg_i64(prot: &ProtectedHeader, unprot: &Header) -> i64 {
    if prot.header.alg.is_some() {
        alg_to_i64(prot.header.alg.as_ref())
    } else {
        alg_to_i64(unprot.alg.as_ref())
    }
}

#[inline]
fn effective_kid<'a>(prot: &'a ProtectedHeader, unprot: &'a Header) -> &'a [u8] {
    if !prot.header.key_id.is_empty() {
        &prot.header.key_id
    } else {
        &unprot.key_id
    }
}

#[inline]
fn kty_to_i64(kty: &KeyType) -> i64 {
    match kty {
        RegisteredLabel::Assigned(k) => k.to_i64(),
        RegisteredLabel::Text(_) => 0,
    }
}

pub fn one_call(data: &[u8]) -> u64 {
    let n = data.len();
    if n == 0 {
        return REJECTED;
    }

    let mut h = FNV_OFFSET;
    let mut count: u64 = 0;
    let mut pos: usize = 0;

    while pos < n {
        if pos + 5 > n {
            return REJECTED;
        }
        let len = u32::from_le_bytes([data[pos], data[pos + 1], data[pos + 2], data[pos + 3]])
            as usize;
        let kind = data[pos + 4];
        pos += 5;
        if len == 0 || pos + len > n {
            return REJECTED;
        }
        let raw = &data[pos..pos + len];
        pos += len;

        h = mix(h, kind as u64);

        match kind {
            1 => {
                let msg = match CoseSign1::from_tagged_slice(raw) {
                    Ok(m) => m,
                    Err(_) => return REJECTED,
                };
                let tbs = msg.tbs_data(AAD);
                let alg_id = effective_alg_i64(&msg.protected, &msg.unprotected);
                let kid = effective_kid(&msg.protected, &msg.unprotected).to_vec();
                let payload_len = msg.payload.as_ref().map_or(0u64, |p| p.len() as u64);
                let reencoded = match msg.to_tagged_vec() {
                    Ok(b) => b,
                    Err(_) => return REJECTED,
                };
                h = mix(h, alg_id as u64);
                h = fold_len_bytes(h, &kid);
                h = mix(h, payload_len);
                h = fold_len_bytes(h, &tbs);
                h = fold_len_bytes(h, &reencoded);
            }
            2 => {
                let mac = match CoseMac0::from_tagged_slice(raw) {
                    Ok(m) => m,
                    Err(_) => return REJECTED,
                };
                let payload = match mac.payload.as_deref() {
                    Some(p) => p,
                    None => return REJECTED,
                };
                let tbm = mac_structure_data(MacContext::CoseMac0, mac.protected.clone(), AAD, payload);
                let alg_id = effective_alg_i64(&mac.protected, &mac.unprotected);
                let kid = effective_kid(&mac.protected, &mac.unprotected).to_vec();
                let payload_len = payload.len() as u64;
                let reencoded = match mac.to_tagged_vec() {
                    Ok(b) => b,
                    Err(_) => return REJECTED,
                };
                h = mix(h, alg_id as u64);
                h = fold_len_bytes(h, &kid);
                h = mix(h, payload_len);
                h = fold_len_bytes(h, &tbm);
                h = fold_len_bytes(h, &reencoded);
            }
            3 => {
                let mut key = match CoseKey::from_slice(raw) {
                    Ok(k) => k,
                    Err(_) => return REJECTED,
                };
                key.canonicalize(CborOrdering::Lexicographic);
                let kty_id = kty_to_i64(&key.kty);
                let alg_id = alg_to_i64(key.alg.as_ref());
                let params_len = key.params.len() as u64;
                let kid = key.key_id.clone();
                let reencoded = match key.to_vec() {
                    Ok(b) => b,
                    Err(_) => return REJECTED,
                };
                h = mix(h, kty_id as u64);
                h = mix(h, alg_id as u64);
                h = fold_len_bytes(h, &kid);
                h = mix(h, params_len);
                h = fold_len_bytes(h, &reencoded);
            }
            _ => return REJECTED,
        }

        count += 1;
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

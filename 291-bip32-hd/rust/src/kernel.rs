use bip32::{ChildNumber, DerivationPath, Error, ExtendedKey, Prefix, XPrv, XPub};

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
fn read_u32_le(data: &[u8], off: usize) -> u32 {
    u32::from_le_bytes([data[off], data[off + 1], data[off + 2], data[off + 3]])
}

pub fn one_call(data: &[u8]) -> u64 {
    let n = data.len();
    if n < 8 || &data[0..4] != b"B321" {
        return REJECTED;
    }

    let wallet_count = read_u32_le(data, 4) as usize;
    let mut pos: usize = 8;
    let mut h: u64 = FNV_OFFSET;
    let mut invalid_rejected: u64 = 0;
    let mut hardened_rejected: u64 = 0;
    let mut b58_buf = [0u8; ExtendedKey::MAX_BASE58_SIZE];

    for _ in 0..wallet_count {
        if pos + 4 > n {
            return REJECTED;
        }
        let seed_len = data[pos] as usize;
        let prefix_kind = data[pos + 1];
        let path_len = data[pos + 2] as usize;
        let bad_count = data[pos + 3] as usize;
        pos += 4;

        let (prv_prefix, pub_prefix) = match prefix_kind {
            0 => (Prefix::XPRV, Prefix::XPUB),
            1 => (Prefix::TPRV, Prefix::TPUB),
            2 => (Prefix::YPRV, Prefix::YPUB),
            3 => (Prefix::ZPRV, Prefix::ZPUB),
            _ => return REJECTED,
        };

        if pos + seed_len + path_len + 12 > n {
            return REJECTED;
        }
        let seed = &data[pos..pos + seed_len];
        pos += seed_len;
        let path_bytes = &data[pos..pos + path_len];
        pos += path_len;
        let p0 = read_u32_le(data, pos);
        let p1 = read_u32_le(data, pos + 4);
        let p2 = read_u32_le(data, pos + 8);
        pos += 12;

        // 1. Master key from seed
        let Ok(root) = XPrv::new(seed) else {
            return REJECTED;
        };
        h = fold_bytes(h, &root.to_bytes());
        h = fold_bytes(h, &root.public_key().fingerprint());

        // 2. DerivationPath parse + hardened/normal CKDpriv chain
        let Ok(path_str) = core::str::from_utf8(path_bytes) else {
            return REJECTED;
        };
        let Ok(path) = path_str.parse::<DerivationPath>() else {
            return REJECTED;
        };
        h = mix(h, path.len() as u64);

        let mut acct = root;
        for cn in path.iter() {
            let Ok(next) = acct.derive_child(cn) else {
                return REJECTED;
            };
            acct = next;
        }
        h = mix(h, acct.attrs().depth as u64);
        h = mix(h, acct.attrs().child_number.0 as u64);
        h = fold_bytes(h, &acct.attrs().parent_fingerprint);
        h = fold_bytes(h, &acct.attrs().chain_code);
        h = fold_bytes(h, &acct.to_bytes());

        // 3. Watch-only 3-level CKDpub chain + CKDpriv/CKDpub parity cross-check
        let acct_pub = acct.public_key();
        let Ok(c0) = ChildNumber::new(p0, false) else {
            return REJECTED;
        };
        let Ok(c1) = ChildNumber::new(p1, false) else {
            return REJECTED;
        };
        let Ok(c2) = ChildNumber::new(p2, false) else {
            return REJECTED;
        };

        let Ok(pub0) = acct_pub.derive_child(c0) else {
            return REJECTED;
        };
        let Ok(prv0) = acct.derive_child(c0) else {
            return REJECTED;
        };
        if prv0.public_key().to_bytes() != pub0.to_bytes() {
            return REJECTED;
        }
        let Ok(pub1) = pub0.derive_child(c1) else {
            return REJECTED;
        };
        let Ok(pub2) = pub1.derive_child(c2) else {
            return REJECTED;
        };

        h = mix(h, pub2.attrs().depth as u64);
        h = fold_bytes(h, &pub2.attrs().parent_fingerprint);
        h = fold_bytes(h, &pub2.attrs().chain_code);
        h = fold_bytes(h, &pub2.to_bytes());
        h = fold_bytes(h, &pub2.fingerprint());

        // 4. Verify CKDpub rejects hardened derivation
        let Ok(h0) = ChildNumber::new(0, true) else {
            return REJECTED;
        };
        match acct_pub.derive_child(h0) {
            Err(Error::ChildNumber) => {
                hardened_rejected += 1;
                h = mix(h, 0xbad2);
            }
            _ => return REJECTED,
        }

        // 5. Base58Check serialize + parse roundtrip for XPrv
        let ek_prv = acct.to_extended_key(prv_prefix);
        let Ok(prv_b58) = ek_prv.write_base58(&mut b58_buf) else {
            return REJECTED;
        };
        h = mix(h, prv_b58.len() as u64);
        h = fold_bytes(h, prv_b58.as_bytes());
        let Ok(parsed_prv) = prv_b58.parse::<XPrv>() else {
            return REJECTED;
        };
        if parsed_prv.to_bytes() != acct.to_bytes()
            || parsed_prv.attrs().chain_code != acct.attrs().chain_code
        {
            return REJECTED;
        }
        h = fold_bytes(h, &parsed_prv.public_key().fingerprint());

        // 6. Base58Check serialize + parse roundtrip for XPub
        let ek_pub = pub2.to_extended_key(pub_prefix);
        let Ok(pub_b58) = ek_pub.write_base58(&mut b58_buf) else {
            return REJECTED;
        };
        h = mix(h, pub_b58.len() as u64);
        h = fold_bytes(h, pub_b58.as_bytes());
        let Ok(parsed_pub) = pub_b58.parse::<XPub>() else {
            return REJECTED;
        };
        if parsed_pub.to_bytes() != pub2.to_bytes()
            || parsed_pub.attrs().chain_code != pub2.attrs().chain_code
        {
            return REJECTED;
        }
        h = fold_bytes(h, &parsed_pub.fingerprint());

        // 7. Invalid extended key rejection checks
        for _ in 0..bad_count {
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
            if bad_str.parse::<XPrv>().is_ok() || bad_str.parse::<XPub>().is_ok() {
                return REJECTED;
            }
            invalid_rejected += 1;
            h = mix(h, 0xbad1);
            h = mix(h, bad_len as u64);
        }
    }

    if pos != n {
        return REJECTED;
    }
    h = mix(h, wallet_count as u64);
    h = mix(h, invalid_rejected);
    h = mix(h, hardened_rejected);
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

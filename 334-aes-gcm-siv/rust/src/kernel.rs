use aes_gcm_siv::{
    aead::{array::Array, inout::InOutBuf, AeadInOut, KeyInit},
    Aes128GcmSiv, Aes256GcmSiv,
};

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

const HEADER_LEN: usize = 16;
const EXPECTED_KEYS: usize = 4;
const RECORD_STRIDE: usize = 28;
const MAX_PT_LEN: usize = 65536;

#[inline(always)]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(FNV_PRIME)
}

#[inline(always)]
fn read_u32_le(data: &[u8], at: usize) -> usize {
    u32::from_le_bytes([data[at], data[at + 1], data[at + 2], data[at + 3]]) as usize
}

#[inline(always)]
fn read_u64_le(data: &[u8], at: usize) -> u64 {
    u64::from_le_bytes([
        data[at],
        data[at + 1],
        data[at + 2],
        data[at + 3],
        data[at + 4],
        data[at + 5],
        data[at + 6],
        data[at + 7],
    ])
}

#[inline(always)]
fn fold_words(mut h: u64, data: &[u8]) -> u64 {
    let n = data.len();
    let full = n & !7usize;
    let mut i = 0usize;
    while i < full {
        h = mix(h, read_u64_le(data, i));
        i += 8;
    }
    while i < n {
        h = mix(h, data[i] as u64);
        i += 1;
    }
    h
}

#[inline(always)]
fn key16(slice: &[u8]) -> Option<[u8; 16]> {
    slice.try_into().ok()
}

#[inline(always)]
fn key32(slice: &[u8]) -> Option<[u8; 32]> {
    slice.try_into().ok()
}

pub fn one_call(data: &[u8]) -> u64 {
    let n = data.len();
    if n < HEADER_LEN + EXPECTED_KEYS * 32 + RECORD_STRIDE + 64 {
        return REJECTED;
    }
    if &data[0..4] != b"GS12" {
        return REJECTED;
    }
    let num_keys = read_u32_le(data, 4);
    let record_count = read_u32_le(data, 8);
    let pool_len = read_u32_le(data, 12);
    if num_keys != EXPECTED_KEYS || record_count == 0 || pool_len < 64 {
        return REJECTED;
    }

    let keys_start = HEADER_LEN;
    let rec_start = match keys_start.checked_add(num_keys * 32) {
        Some(v) => v,
        None => return REJECTED,
    };
    let records_bytes = match record_count.checked_mul(RECORD_STRIDE) {
        Some(v) => v,
        None => return REJECTED,
    };
    let pool_start = match rec_start.checked_add(records_bytes) {
        Some(v) => v,
        None => return REJECTED,
    };
    if pool_start > n || n - pool_start != pool_len {
        return REJECTED;
    }

    let k128_0 = match key16(&data[keys_start..keys_start + 16]) {
        Some(k) => Array(k),
        None => return REJECTED,
    };
    let k128_1 = match key16(&data[keys_start + 32..keys_start + 48]) {
        Some(k) => Array(k),
        None => return REJECTED,
    };
    let k128_2 = match key16(&data[keys_start + 64..keys_start + 80]) {
        Some(k) => Array(k),
        None => return REJECTED,
    };
    let k128_3 = match key16(&data[keys_start + 96..keys_start + 112]) {
        Some(k) => Array(k),
        None => return REJECTED,
    };

    let k256_0 = match key32(&data[keys_start..keys_start + 32]) {
        Some(k) => Array(k),
        None => return REJECTED,
    };
    let k256_1 = match key32(&data[keys_start + 32..keys_start + 64]) {
        Some(k) => Array(k),
        None => return REJECTED,
    };
    let k256_2 = match key32(&data[keys_start + 64..keys_start + 96]) {
        Some(k) => Array(k),
        None => return REJECTED,
    };
    let k256_3 = match key32(&data[keys_start + 96..keys_start + 128]) {
        Some(k) => Array(k),
        None => return REJECTED,
    };

    let c128 = [
        Aes128GcmSiv::new(&k128_0),
        Aes128GcmSiv::new(&k128_1),
        Aes128GcmSiv::new(&k128_2),
        Aes128GcmSiv::new(&k128_3),
    ];
    let c256 = [
        Aes256GcmSiv::new(&k256_0),
        Aes256GcmSiv::new(&k256_1),
        Aes256GcmSiv::new(&k256_2),
        Aes256GcmSiv::new(&k256_3),
    ];

    let mut max_len = 0usize;
    for scan in 0..record_count {
        let pt_l = read_u32_le(data, rec_start + scan * RECORD_STRIDE + 4);
        if pt_l > MAX_PT_LEN {
            return REJECTED;
        }
        if pt_l > max_len {
            max_len = pt_l;
        }
    }

    let pool = &data[pool_start..pool_start + pool_len];
    let mut work = vec![0u8; max_len];
    let mut tamper_work = vec![0u8; max_len];
    let mut bad_aad_buf = [0u8; 64];
    let mut h = FNV_OFFSET;

    for r in 0..record_count {
        let off = rec_start + r * RECORD_STRIDE;
        let alg = data[off];
        let key_idx = data[off + 1] as usize;
        let tamper_kind = data[off + 2];
        let aad_len = data[off + 3] as usize;
        let pt_len = read_u32_le(data, off + 4);
        let pt_off = read_u32_le(data, off + 8);
        let aad_off = read_u32_le(data, off + 12);

        if alg > 1 || key_idx >= 4 || tamper_kind > 3 || aad_len > 64 {
            return REJECTED;
        }
        if pt_off > pool_len || pool_len - pt_off < pt_len {
            return REJECTED;
        }
        if aad_off > pool_len || pool_len - aad_off < aad_len {
            return REJECTED;
        }

        let pt = &pool[pt_off..pt_off + pt_len];
        let aad = &pool[aad_off..aad_off + aad_len];
        let nonce_arr: [u8; 12] = match data[off + 16..off + 28].try_into() {
            Ok(a) => a,
            Err(_) => return REJECTED,
        };
        let nonce = Array(nonce_arr);
        let buf = &mut work[..pt_len];
        buf.copy_from_slice(pt);

        if alg == 0 {
            let cipher = &c128[key_idx];
            let tag = match cipher.encrypt_inout_detached(&nonce, aad, InOutBuf::from(&mut *buf)) {
                Ok(t) => t,
                Err(_) => return REJECTED,
            };
            h = fold_words(h, buf);
            let tag_bytes = tag.as_slice();
            h = mix(h, read_u64_le(tag_bytes, 0));
            h = mix(h, read_u64_le(tag_bytes, 8));

            if tamper_kind != 0 {
                let tbuf = &mut tamper_work[..pt_len];
                tbuf.copy_from_slice(buf);
                if tamper_kind == 1 {
                    let mut bad_tag = tag;
                    bad_tag[r & 15] ^= 1;
                    if cipher
                        .decrypt_inout_detached(&nonce, aad, InOutBuf::from(&mut *tbuf), &bad_tag)
                        .is_ok()
                    {
                        return REJECTED;
                    }
                    h = mix(h, 0x11);
                } else if tamper_kind == 2 {
                    if aad_len == 0 {
                        return REJECTED;
                    }
                    bad_aad_buf[..aad_len].copy_from_slice(aad);
                    bad_aad_buf[0] ^= 1;
                    if cipher
                        .decrypt_inout_detached(
                            &nonce,
                            &bad_aad_buf[..aad_len],
                            InOutBuf::from(&mut *tbuf),
                            &tag,
                        )
                        .is_ok()
                    {
                        return REJECTED;
                    }
                    h = mix(h, 0x22);
                } else {
                    if pt_len == 0 {
                        return REJECTED;
                    }
                    tbuf[pt_len >> 1] ^= 1;
                    if cipher
                        .decrypt_inout_detached(&nonce, aad, InOutBuf::from(&mut *tbuf), &tag)
                        .is_ok()
                    {
                        return REJECTED;
                    }
                    h = mix(h, 0x33);
                }
            }

            if cipher
                .decrypt_inout_detached(&nonce, aad, InOutBuf::from(&mut *buf), &tag)
                .is_err()
            {
                return REJECTED;
            }
        } else {
            let cipher = &c256[key_idx];
            let tag = match cipher.encrypt_inout_detached(&nonce, aad, InOutBuf::from(&mut *buf)) {
                Ok(t) => t,
                Err(_) => return REJECTED,
            };
            h = fold_words(h, buf);
            let tag_bytes = tag.as_slice();
            h = mix(h, read_u64_le(tag_bytes, 0));
            h = mix(h, read_u64_le(tag_bytes, 8));

            if tamper_kind != 0 {
                let tbuf = &mut tamper_work[..pt_len];
                tbuf.copy_from_slice(buf);
                if tamper_kind == 1 {
                    let mut bad_tag = tag;
                    bad_tag[r & 15] ^= 1;
                    if cipher
                        .decrypt_inout_detached(&nonce, aad, InOutBuf::from(&mut *tbuf), &bad_tag)
                        .is_ok()
                    {
                        return REJECTED;
                    }
                    h = mix(h, 0x11);
                } else if tamper_kind == 2 {
                    if aad_len == 0 {
                        return REJECTED;
                    }
                    bad_aad_buf[..aad_len].copy_from_slice(aad);
                    bad_aad_buf[0] ^= 1;
                    if cipher
                        .decrypt_inout_detached(
                            &nonce,
                            &bad_aad_buf[..aad_len],
                            InOutBuf::from(&mut *tbuf),
                            &tag,
                        )
                        .is_ok()
                    {
                        return REJECTED;
                    }
                    h = mix(h, 0x22);
                } else {
                    if pt_len == 0 {
                        return REJECTED;
                    }
                    tbuf[pt_len >> 1] ^= 1;
                    if cipher
                        .decrypt_inout_detached(&nonce, aad, InOutBuf::from(&mut *tbuf), &tag)
                        .is_ok()
                    {
                        return REJECTED;
                    }
                    h = mix(h, 0x33);
                }
            }

            if cipher
                .decrypt_inout_detached(&nonce, aad, InOutBuf::from(&mut *buf), &tag)
                .is_err()
            {
                return REJECTED;
            }
        }

        if buf != pt {
            return REJECTED;
        }
        h = fold_words(h, buf);
        let meta = ((alg as u64) << 24) | ((tamper_kind as u64) << 16) | (aad_len as u64);
        h = mix(h, meta);
        h = mix(h, pt_len as u64);
    }

    h = mix(h, record_count as u64);
    h = mix(h, pool_len as u64);
    if h == REJECTED { h ^ 1 } else { h }
}

pub fn run_kernel(data: &[u8], seed: u32, iters: u32) -> u64 {
    let mut h: u64 = 0;
    let s64 = seed as u64;
    for i in 0..(iters as u64) {
        let payload = one_call(data);
        if payload == REJECTED {
            return REJECTED;
        }
        h = h.wrapping_mul(FNV_PRIME) ^ (payload ^ s64 ^ i);
    }
    h
}

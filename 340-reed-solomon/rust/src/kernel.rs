use reed_solomon_erasure::galois_8::ReedSolomon;

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

const HEADER_LEN: usize = 16;
const STRIPE_STRIDE: usize = 20;
const MAX_SHARD_LEN: usize = 16384;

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

pub fn one_call(data: &[u8]) -> u64 {
    let n = data.len();
    if n < HEADER_LEN + STRIPE_STRIDE + 64 {
        return REJECTED;
    }
    if &data[0..4] != b"RS08" {
        return REJECTED;
    }
    let stripe_count = read_u32_le(data, 4);
    let pool_len = read_u32_le(data, 8);
    if stripe_count == 0 || pool_len < 64 {
        return REJECTED;
    }
    let table_bytes = match stripe_count.checked_mul(STRIPE_STRIDE) {
        Some(v) => v,
        None => return REJECTED,
    };
    let pool_start = match HEADER_LEN.checked_add(table_bytes) {
        Some(v) => v,
        None => return REJECTED,
    };
    if pool_start > n || n - pool_start != pool_len {
        return REJECTED;
    }
    let pool = &data[pool_start..n];

    let rs_10_4 = match ReedSolomon::new(10, 4) {
        Ok(r) => r,
        Err(_) => return REJECTED,
    };
    let rs_16_4 = match ReedSolomon::new(16, 4) {
        Ok(r) => r,
        Err(_) => return REJECTED,
    };
    let rs_6_3 = match ReedSolomon::new(6, 3) {
        Ok(r) => r,
        Err(_) => return REJECTED,
    };

    // Pre-allocate shard & scratch buffers once outside the stripe loop (0 per-stripe allocs).
    let mut shards: Vec<Vec<u8>> = (0..20).map(|_| vec![0u8; MAX_SHARD_LEN]).collect();
    let mut verify_buf: Vec<Vec<u8>> = (0..4).map(|_| vec![0u8; MAX_SHARD_LEN]).collect();
    let mut master_parity: Vec<Vec<u8>> = (0..4).map(|_| vec![0u8; MAX_SHARD_LEN]).collect();

    let mut h = FNV_OFFSET;
    for s in 0..stripe_count {
        let off = HEADER_LEN + s * STRIPE_STRIDE;
        let profile = data[off] as usize;
        let k = data[off + 1] as usize;
        let m = data[off + 2] as usize;
        let ecount = data[off + 3] as usize;
        let slen = read_u32_le(data, off + 4);
        let pool_off = read_u32_le(data, off + 8);
        let eidx = [
            data[off + 12] as usize,
            data[off + 13] as usize,
            data[off + 14] as usize,
            data[off + 15] as usize,
        ];
        let corrupt_pos = read_u32_le(data, off + 16);

        let total = k + m;
        let data_bytes = match k.checked_mul(slen) {
            Some(v) => v,
            None => return REJECTED,
        };
        let total_bytes = match total.checked_mul(slen) {
            Some(v) => v,
            None => return REJECTED,
        };
        if slen == 0 || slen > MAX_SHARD_LEN || pool_off + data_bytes > pool_len || corrupt_pos >= total_bytes {
            return REJECTED;
        }

        // Load data shards from pool
        for d in 0..k {
            let src_start = pool_off + d * slen;
            shards[d][..slen].copy_from_slice(&pool[src_start..src_start + slen]);
        }

        if profile == 0 {
            if k != 10 || m != 4 || ecount != 4 {
                return REJECTED;
            }
            {
                let mut it = shards[..14].iter_mut();
                let mut refs: [&mut [u8]; 14] = core::array::from_fn(|_| &mut it.next().unwrap()[..slen]);
                if rs_10_4.encode(&mut refs[..]).is_err() {
                    return REJECTED;
                }
            }
            for p in 0..4 {
                master_parity[p][..slen].copy_from_slice(&shards[10 + p][..slen]);
                h = fold_words(h, &shards[10 + p][..slen]);
            }
            {
                let srefs: [&[u8]; 14] = core::array::from_fn(|i| &shards[i][..slen]);
                let mut vit = verify_buf[..4].iter_mut();
                let mut vrefs: [&mut [u8]; 4] = core::array::from_fn(|_| &mut vit.next().unwrap()[..slen]);
                match rs_10_4.verify_with_buffer(&srefs, &mut vrefs) {
                    Ok(true) => {}
                    _ => return REJECTED,
                }
            }
            h = mix(h, 1);

            let mut pres = [true; 14];
            for e in 0..4 {
                let idx = eidx[e];
                if idx >= 14 {
                    return REJECTED;
                }
                pres[idx] = false;
                shards[idx][..slen].fill(0xa5);
            }
            {
                let mut it = shards[..14].iter_mut();
                let mut tuples: [(&mut [u8], bool); 14] =
                    core::array::from_fn(|i| (&mut it.next().unwrap()[..slen], pres[i]));
                if rs_10_4.reconstruct(&mut tuples).is_err() {
                    return REJECTED;
                }
            }
            {
                let srefs: [&[u8]; 14] = core::array::from_fn(|i| &shards[i][..slen]);
                let mut vit = verify_buf[..4].iter_mut();
                let mut vrefs: [&mut [u8]; 4] = core::array::from_fn(|_| &mut vit.next().unwrap()[..slen]);
                match rs_10_4.verify_with_buffer(&srefs, &mut vrefs) {
                    Ok(true) => {}
                    _ => return REJECTED,
                }
            }
            for d in 0..10 {
                let src_start = pool_off + d * slen;
                if &shards[d][..slen] != &pool[src_start..src_start + slen] {
                    return REJECTED;
                }
            }
            for p in 0..4 {
                if &shards[10 + p][..slen] != &master_parity[p][..slen] {
                    return REJECTED;
                }
            }
            for e in 0..4 {
                h = fold_words(h, &shards[eidx[e]][..slen]);
            }
        } else if profile == 1 {
            if k != 16 || m != 4 || ecount != 4 {
                return REJECTED;
            }
            {
                let mut it = shards[..20].iter_mut();
                let mut refs: [&mut [u8]; 20] = core::array::from_fn(|_| &mut it.next().unwrap()[..slen]);
                if rs_16_4.encode(&mut refs[..]).is_err() {
                    return REJECTED;
                }
            }
            for p in 0..4 {
                master_parity[p][..slen].copy_from_slice(&shards[16 + p][..slen]);
                h = fold_words(h, &shards[16 + p][..slen]);
            }

            let c_shard = corrupt_pos / slen;
            let c_byte = corrupt_pos % slen;
            shards[c_shard][c_byte] ^= 1;
            {
                let srefs: [&[u8]; 20] = core::array::from_fn(|i| &shards[i][..slen]);
                let mut vit = verify_buf[..4].iter_mut();
                let mut vrefs: [&mut [u8]; 4] = core::array::from_fn(|_| &mut vit.next().unwrap()[..slen]);
                match rs_16_4.verify_with_buffer(&srefs, &mut vrefs) {
                    Ok(false) => {}
                    _ => return REJECTED,
                }
            }
            h = mix(h, 0xf0);
            shards[c_shard][c_byte] ^= 1;

            let mut pres = [true; 20];
            for e in 0..4 {
                let idx = eidx[e];
                if idx >= 20 {
                    return REJECTED;
                }
                pres[idx] = false;
                shards[idx][..slen].fill(0x5a);
            }
            {
                let mut it = shards[..20].iter_mut();
                let mut tuples: [(&mut [u8], bool); 20] =
                    core::array::from_fn(|i| (&mut it.next().unwrap()[..slen], pres[i]));
                if rs_16_4.reconstruct(&mut tuples).is_err() {
                    return REJECTED;
                }
            }
            {
                let srefs: [&[u8]; 20] = core::array::from_fn(|i| &shards[i][..slen]);
                let mut vit = verify_buf[..4].iter_mut();
                let mut vrefs: [&mut [u8]; 4] = core::array::from_fn(|_| &mut vit.next().unwrap()[..slen]);
                match rs_16_4.verify_with_buffer(&srefs, &mut vrefs) {
                    Ok(true) => {}
                    _ => return REJECTED,
                }
            }
            for d in 0..16 {
                let src_start = pool_off + d * slen;
                if &shards[d][..slen] != &pool[src_start..src_start + slen] {
                    return REJECTED;
                }
            }
            for p in 0..4 {
                if &shards[16 + p][..slen] != &master_parity[p][..slen] {
                    return REJECTED;
                }
            }
            for e in 0..4 {
                h = fold_words(h, &shards[eidx[e]][..slen]);
            }
        } else if profile == 2 {
            if k != 6 || m != 3 || ecount != 3 {
                return REJECTED;
            }
            {
                let mut it = shards[..9].iter_mut();
                let mut refs: [&mut [u8]; 9] = core::array::from_fn(|_| &mut it.next().unwrap()[..slen]);
                if rs_6_3.encode(&mut refs[..]).is_err() {
                    return REJECTED;
                }
            }
            for p in 0..3 {
                master_parity[p][..slen].copy_from_slice(&shards[6 + p][..slen]);
                h = fold_words(h, &shards[6 + p][..slen]);
            }
            for p in 0..3 {
                shards[6 + p][..slen].fill(0xcc);
            }
            {
                let mut it = shards[..9].iter_mut();
                let mut refs: [&mut [u8]; 9] = core::array::from_fn(|_| &mut it.next().unwrap()[..slen]);
                for d in 0..6 {
                    if rs_6_3.encode_single(d, &mut refs[..]).is_err() {
                        return REJECTED;
                    }
                }
            }
            {
                let srefs: [&[u8]; 9] = core::array::from_fn(|i| &shards[i][..slen]);
                let mut vit = verify_buf[..3].iter_mut();
                let mut vrefs: [&mut [u8]; 3] = core::array::from_fn(|_| &mut vit.next().unwrap()[..slen]);
                match rs_6_3.verify_with_buffer(&srefs, &mut vrefs) {
                    Ok(true) => {}
                    _ => return REJECTED,
                }
            }
            for p in 0..3 {
                if &shards[6 + p][..slen] != &master_parity[p][..slen] {
                    return REJECTED;
                }
            }
            h = mix(h, 0x51);

            let mut pres = [true; 9];
            for e in 0..3 {
                let idx = eidx[e];
                if idx >= 9 {
                    return REJECTED;
                }
                pres[idx] = false;
                shards[idx][..slen].fill(0x3c);
            }
            {
                let mut it = shards[..9].iter_mut();
                let mut tuples: [(&mut [u8], bool); 9] =
                    core::array::from_fn(|i| (&mut it.next().unwrap()[..slen], pres[i]));
                if rs_6_3.reconstruct(&mut tuples).is_err() {
                    return REJECTED;
                }
            }
            {
                let srefs: [&[u8]; 9] = core::array::from_fn(|i| &shards[i][..slen]);
                let mut vit = verify_buf[..3].iter_mut();
                let mut vrefs: [&mut [u8]; 3] = core::array::from_fn(|_| &mut vit.next().unwrap()[..slen]);
                match rs_6_3.verify_with_buffer(&srefs, &mut vrefs) {
                    Ok(true) => {}
                    _ => return REJECTED,
                }
            }
            for d in 0..6 {
                let src_start = pool_off + d * slen;
                if &shards[d][..slen] != &pool[src_start..src_start + slen] {
                    return REJECTED;
                }
            }
            for p in 0..3 {
                if &shards[6 + p][..slen] != &master_parity[p][..slen] {
                    return REJECTED;
                }
            }
            for e in 0..3 {
                h = fold_words(h, &shards[eidx[e]][..slen]);
            }
        } else {
            return REJECTED;
        }

        h = mix(h, ((profile << 24) | (k << 16) | (m << 8) | ecount) as u64);
        h = mix(h, slen as u64);
    }

    h = mix(h, stripe_count as u64);
    h = mix(h, pool_len as u64);
    if h == REJECTED { h ^ 1 } else { h }
}

pub fn run_kernel(data: &[u8], seed: u32, iters: u32) -> u64 {
    let mut h = 0u64;
    let s64 = seed as u64;
    for i in 0..iters as u64 {
        let payload = one_call(data);
        if payload == REJECTED {
            return REJECTED;
        }
        h = h.wrapping_mul(FNV_PRIME) ^ (payload ^ s64 ^ i);
    }
    h
}

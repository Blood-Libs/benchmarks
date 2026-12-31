const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;
const MISS_SENTINEL: u64 = 0x0000_0000_ffff_ffff;

#[inline]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(FNV_PRIME)
}

#[inline]
fn read_u16_le(data: &[u8], pos: usize) -> usize {
    u16::from_le_bytes([data[pos], data[pos + 1]]) as usize
}

#[inline]
fn read_u32_le(data: &[u8], pos: usize) -> usize {
    u32::from_le_bytes([data[pos], data[pos + 1], data[pos + 2], data[pos + 3]]) as usize
}

#[inline]
fn read_u64_le(data: &[u8], pos: usize) -> u64 {
    u64::from_le_bytes([
        data[pos],
        data[pos + 1],
        data[pos + 2],
        data[pos + 3],
        data[pos + 4],
        data[pos + 5],
        data[pos + 6],
        data[pos + 7],
    ])
}

pub fn one_call(data: &[u8]) -> u64 {
    let n = data.len();
    if n < 12 || &data[0..4] != b"PHFB" {
        return REJECTED;
    }

    let num_keys = read_u32_le(data, 4);
    let num_queries = read_u32_le(data, 8);
    if num_keys == 0 || num_queries == 0 {
        return REJECTED;
    }

    let mut pos = 12usize;
    let mut keys: Vec<&str> = Vec::with_capacity(num_keys);
    let mut values: Vec<u64> = Vec::with_capacity(num_keys);

    for _ in 0..num_keys {
        if pos + 2 > n {
            return REJECTED;
        }
        let klen = read_u16_le(data, pos);
        pos += 2;
        if pos + klen + 8 > n {
            return REJECTED;
        }
        let ks = match core::str::from_utf8(&data[pos..pos + klen]) {
            Ok(s) => s,
            Err(_) => return REJECTED,
        };
        pos += klen;
        let vid = read_u64_le(data, pos);
        pos += 8;
        keys.push(ks);
        values.push(vid);
    }

    let queries_start = pos;
    for _ in 0..num_queries {
        if pos + 2 > n {
            return REJECTED;
        }
        let qlen = read_u16_le(data, pos);
        pos += 2;
        if pos + qlen > n {
            return REJECTED;
        }
        pos += qlen;
    }
    if pos != n {
        return REJECTED;
    }

    // 1. Build CHD minimal perfect hash table + slot-ordered entries table
    let state = phf_generator::generate_hash(&keys);
    if state.disps.is_empty() || state.map.len() != num_keys {
        return REJECTED;
    }
    let mut entries: Vec<(&str, u64)> = Vec::with_capacity(num_keys);
    for &orig_idx in &state.map {
        entries.push((keys[orig_idx], values[orig_idx]));
    }

    // 2. Execute all O(1) lookups (hits + misses) and fold FNV-1a 64-bit
    let mut h = mix(mix(FNV_OFFSET, num_keys as u64), num_queries as u64);
    let mut hits: u64 = 0;
    let mut qpos = queries_start;
    let table_len = entries.len();

    for _ in 0..num_queries {
        let qlen = read_u16_le(data, qpos);
        qpos += 2;
        let qbytes = &data[qpos..qpos + qlen];
        qpos += qlen;

        let hashes = phf_shared::hash(qbytes, &state.key);
        let slot = phf_shared::get_index(&hashes, &state.disps, table_len) as usize;
        let entry = &entries[slot];
        let res = if entry.0.as_bytes() == qbytes {
            hits += 1;
            entry.1
        } else {
            MISS_SENTINEL
        };
        h = mix(h, res);
    }

    mix(h, hits)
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

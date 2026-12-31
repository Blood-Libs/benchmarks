use sourcemap::{decode_slice, DecodedMap, Token};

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
fn read_u32_le(data: &[u8], pos: usize) -> u32 {
    u32::from_le_bytes([data[pos], data[pos + 1], data[pos + 2], data[pos + 3]])
}

#[inline]
fn fold_opt_str(h: u64, opt: Option<&str>) -> u64 {
    match opt {
        Some(s) => fold_bytes(mix(h, 1), s.as_bytes()),
        None => mix(h, 0),
    }
}

#[inline]
fn fold_opt_debug_id(h: u64, opt: Option<String>) -> u64 {
    match opt {
        Some(s) => fold_bytes(mix(h, 1), s.as_bytes()),
        None => mix(h, 0),
    }
}

#[inline]
fn fold_token_opt(h0: u64, opt: Option<Token<'_>>) -> u64 {
    let Some(tok) = opt else {
        return mix(h0, 0);
    };
    let mut h = mix(h0, 1);
    h = mix(h, tok.get_dst_line() as u64);
    h = mix(h, tok.get_dst_col() as u64);
    h = mix(h, tok.get_src_line() as u64);
    h = mix(h, tok.get_src_col() as u64);
    match tok.get_source() {
        Some(src) => {
            h = mix(h, src.len() as u64);
            h = fold_bytes(h, src.as_bytes());
        }
        None => {
            h = mix(h, 0xffff_ffff);
        }
    }
    match tok.get_name() {
        Some(nm) => {
            h = mix(h, nm.len() as u64);
            h = fold_bytes(h, nm.as_bytes());
        }
        None => {
            h = mix(h, 0xffff_fffe);
        }
    }
    h
}

pub fn one_call(data: &[u8]) -> u64 {
    let n = data.len();
    if n < 8 || &data[0..4] != b"SMAP" {
        return REJECTED;
    }
    let map_count = read_u32_le(data, 4);
    if map_count != 3 {
        return REJECTED;
    }

    let mut pos = 8usize;
    let mut map_slices: [&[u8]; 3] = [&[], &[], &[]];
    for slot in &mut map_slices {
        if pos + 4 > n {
            return REJECTED;
        }
        let mlen = read_u32_le(data, pos) as usize;
        pos += 4;
        if pos + mlen > n {
            return REJECTED;
        }
        *slot = &data[pos..pos + mlen];
        pos += mlen;
    }

    if pos + 4 > n {
        return REJECTED;
    }
    let query_count = read_u32_le(data, pos) as usize;
    pos += 4;
    let queries_end = match query_count.checked_mul(12).and_then(|q| pos.checked_add(q)) {
        Some(end) if end == n => end,
        _ => return REJECTED,
    };
    let _ = queries_end;

    let mut h = FNV_OFFSET;

    // Decode Map 0 (Regular)
    let dm0 = match decode_slice(map_slices[0]) {
        Ok(m) => m,
        Err(_) => return REJECTED,
    };
    let did0 = dm0.debug_id().map(|d| d.to_string());
    let sm0 = match dm0 {
        DecodedMap::Regular(sm) => sm,
        _ => return REJECTED,
    };
    h = mix(h, 1);
    h = mix(h, sm0.get_token_count() as u64);
    h = mix(h, sm0.get_source_count() as u64);
    h = mix(h, sm0.get_name_count() as u64);
    h = fold_opt_str(h, sm0.get_file());
    h = fold_opt_debug_id(h, did0);

    // Decode Map 1 (Regular)
    let dm1 = match decode_slice(map_slices[1]) {
        Ok(m) => m,
        Err(_) => return REJECTED,
    };
    let did1 = dm1.debug_id().map(|d| d.to_string());
    let sm1 = match dm1 {
        DecodedMap::Regular(sm) => sm,
        _ => return REJECTED,
    };
    h = mix(h, 1);
    h = mix(h, sm1.get_token_count() as u64);
    h = mix(h, sm1.get_source_count() as u64);
    h = mix(h, sm1.get_name_count() as u64);
    h = fold_opt_str(h, sm1.get_file());
    h = fold_opt_debug_id(h, did1);

    // Decode Map 2 (Indexed) + flatten()
    let dm2 = match decode_slice(map_slices[2]) {
        Ok(m) => m,
        Err(_) => return REJECTED,
    };
    let did2 = dm2.debug_id().map(|d| d.to_string());
    let idx2 = match dm2 {
        DecodedMap::Index(smi) => smi,
        _ => return REJECTED,
    };
    h = mix(h, 2);
    h = mix(h, idx2.get_section_count() as u64);
    h = fold_opt_str(h, idx2.get_file());
    h = fold_opt_debug_id(h, did2);
    let flat2 = match idx2.flatten() {
        Ok(f) => f,
        Err(_) => return REJECTED,
    };
    h = mix(h, flat2.get_token_count() as u64);
    h = mix(h, flat2.get_source_count() as u64);
    h = mix(h, flat2.get_name_count() as u64);

    // Execute all lookup_token queries
    let mut qpos = pos;
    for _ in 0..query_count {
        let target = read_u32_le(data, qpos);
        let line = read_u32_le(data, qpos + 4);
        let col = read_u32_le(data, qpos + 8);
        qpos += 12;
        h = match target {
            0 => fold_token_opt(h, sm0.lookup_token(line, col)),
            1 => fold_token_opt(h, sm1.lookup_token(line, col)),
            2 => fold_token_opt(h, flat2.lookup_token(line, col)),
            3 => fold_token_opt(h, idx2.lookup_token(line, col)),
            _ => return REJECTED,
        };
    }

    mix(h, query_count as u64)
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

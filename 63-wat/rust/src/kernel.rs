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

/// Walk a canonical WebAssembly binary (`\0asm\x01\0\0\0` + sections) and fold the
/// 8-byte header plus every core section (`section_id != 0`) byte-for-byte into FNV-1a.
/// Non-semantic custom sections (`section_id == 0`, e.g. debug `"name"` emitted by `wast`)
/// are skipped so Blood `wat` and Rust `wat` match bit-for-bit even on modules with `$id` names.
fn fold_canonical_wasm(h0: u64, wasm: &[u8]) -> Option<u64> {
    let n = wasm.len();
    if n < 8 || &wasm[0..8] != b"\x00asm\x01\x00\x00\x00" {
        return None;
    }

    let mut h = fold_bytes(h0, &wasm[0..8]);
    let mut pos = 8usize;
    let mut core_secs = 0u64;
    let mut core_bytes = 0u64;

    while pos < n {
        let sec_id = wasm[pos];
        pos += 1;

        let mut sec_len = 0u64;
        let mut shift = 0u32;
        loop {
            if pos >= n || shift >= 35 {
                return None;
            }
            let b = wasm[pos];
            pos += 1;
            sec_len |= ((b & 0x7F) as u64) << shift;
            if (b & 0x80) == 0 {
                break;
            }
            shift += 7;
        }

        let sec_len_usize = sec_len as usize;
        if pos.checked_add(sec_len_usize)? > n {
            return None;
        }

        if sec_id != 0 {
            core_secs += 1;
            core_bytes += sec_len;
            h = mix(h, sec_id as u64);
            h = mix(h, sec_len);
            h = fold_bytes(h, &wasm[pos..pos + sec_len_usize]);
        }
        pos += sec_len_usize;
    }

    h = mix(h, core_secs);
    h = mix(h, core_bytes);
    Some(h)
}

pub fn one_call(data: &[u8]) -> u64 {
    let n = data.len();
    if n == 0 {
        return REJECTED;
    }

    let mut h = FNV_OFFSET;
    let mut count = 0u64;
    let mut start = 0usize;

    for i in 0..=n {
        if i == n || data[i] == 0 {
            if i == start {
                return REJECTED;
            }
            let src = match core::str::from_utf8(&data[start..i]) {
                Ok(s) => s,
                Err(_) => return REJECTED,
            };
            let wasm = match wat::parse_str(src) {
                Ok(b) => b,
                Err(_) => return REJECTED,
            };
            h = match fold_canonical_wasm(h, &wasm) {
                Some(next_h) => next_h,
                None => return REJECTED,
            };
            count += 1;
            start = i + 1;
        }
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

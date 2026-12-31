use core::str;

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

#[derive(Copy, Clone)]
struct EnvEntry<'a> {
    kind: u8,
    err_code: u8,
    key: &'a [u8],
    val: &'a str,
}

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
fn fold_len_bytes(h: u64, b: &[u8]) -> u64 {
    fold_bytes(mix(h, b.len() as u64), b)
}

#[inline(always)]
fn bsearch_env<'a>(table: &[EnvEntry<'a>], name: &[u8]) -> Option<EnvEntry<'a>> {
    let mut lo = 0usize;
    let mut hi = table.len();
    while lo < hi {
        let mid = lo + ((hi - lo) >> 1);
        match table[mid].key.cmp(name) {
            core::cmp::Ordering::Less => lo = mid + 1,
            core::cmp::Ordering::Greater => hi = mid,
            core::cmp::Ordering::Equal => return Some(table[mid]),
        }
    }
    None
}

fn one_call_inner(data: &[u8]) -> Option<u64> {
    let n = data.len();
    if n < 24 {
        return None;
    }
    if &data[0..4] != b"SHEX" {
        return None;
    }
    let env_count = u32::from_le_bytes([data[4], data[5], data[6], data[7]]) as usize;
    let home_len = u32::from_le_bytes([data[8], data[9], data[10], data[11]]) as usize;
    let rec_count = u32::from_le_bytes([data[12], data[13], data[14], data[15]]) as usize;
    let expected_ok = u32::from_le_bytes([data[16], data[17], data[18], data[19]]) as u64;
    let expected_err = u32::from_le_bytes([data[20], data[21], data[22], data[23]]) as u64;

    if env_count > 64 || rec_count == 0 || 24 + home_len > n {
        return None;
    }

    let home_dir = str::from_utf8(&data[24..24 + home_len]).ok()?;
    let mut pos = 24 + home_len;

    let mut table = [EnvEntry {
        kind: 0,
        err_code: 0,
        key: b"",
        val: "",
    }; 64];
    for entry in table.iter_mut().take(env_count) {
        if pos + 4 > n {
            return None;
        }
        let kind = data[pos];
        let klen = data[pos + 1] as usize;
        let vlen = u16::from_le_bytes([data[pos + 2], data[pos + 3]]) as usize;
        pos += 4;
        if pos + klen + vlen > n {
            return None;
        }
        let key = &data[pos..pos + klen];
        pos += klen;
        let val_bytes = &data[pos..pos + vlen];
        pos += vlen;
        let (err_code, val) = if kind == 0 {
            (0u8, str::from_utf8(val_bytes).ok()?)
        } else {
            let code = if !val_bytes.is_empty() { val_bytes[0] } else { 0u8 };
            (code, "")
        };
        *entry = EnvEntry {
            kind,
            err_code,
            key,
            val,
        };
    }
    let env_slice = &table[..env_count];

    let mut h = FNV_OFFSET;
    let mut ok_count = 0u64;
    let mut err_count = 0u64;

    for _ in 0..rec_count {
        if pos + 2 > n {
            return None;
        }
        let rlen = u16::from_le_bytes([data[pos], data[pos + 1]]) as usize;
        pos += 2;
        if pos + rlen > n {
            return None;
        }
        let rec_bytes = &data[pos..pos + rlen];
        pos += rlen;
        let rec = str::from_utf8(rec_bytes).ok()?;

        // 1. Strict full expansion (errors propagated with offending var_name)
        match shellexpand::full_with_context(
            rec,
            || Some(home_dir),
            |name| match bsearch_env(env_slice, name.as_bytes()) {
                None => Ok(None),
                Some(e) if e.kind == 0 => Ok(Some(e.val)),
                Some(e) => Err(e.err_code),
            },
        ) {
            Ok(expanded) => {
                ok_count += 1;
                h = mix(h, 1);
                h = fold_len_bytes(h, expanded.as_bytes());
            }
            Err(err) => {
                err_count += 1;
                h = mix(h, 2);
                h = mix(h, err.cause as u64);
                h = fold_len_bytes(h, err.var_name.as_bytes());
            }
        }

        // 2. Infallible full expansion (error keys treated as absent / literal)
        let no_err = shellexpand::full_with_context_no_errors(
            rec,
            || Some(home_dir),
            |name| match bsearch_env(env_slice, name.as_bytes()) {
                Some(e) if e.kind == 0 => Some(e.val),
                _ => None,
            },
        );
        h = mix(h, 3);
        h = fold_len_bytes(h, no_err.as_bytes());
    }

    if pos != n || ok_count != expected_ok || err_count != expected_err {
        return None;
    }

    h = mix(h, ok_count);
    h = mix(h, err_count);
    Some(if h == REJECTED { h ^ 1 } else { h })
}

pub fn one_call(data: &[u8]) -> u64 {
    one_call_inner(data).unwrap_or(REJECTED)
}

pub fn run_kernel(data: &[u8], seed: u32, iters: u32) -> u64 {
    let mut h: u64 = 0;
    let s = seed as u64;
    for i in 0..(iters as u64) {
        let payload = one_call(data);
        if payload == REJECTED {
            return REJECTED;
        }
        h = h.wrapping_mul(FNV_PRIME) ^ (payload ^ s ^ i);
    }
    h
}

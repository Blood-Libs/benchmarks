use prqlc::Options;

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
fn fold_bytes_upper(mut h: u64, b: &[u8]) -> u64 {
    for &byte in b {
        let up = if (97..=122).contains(&byte) {
            byte - 32
        } else {
            byte
        };
        h = (h ^ (up as u64)).wrapping_mul(FNV_PRIME);
    }
    h
}

#[inline]
fn is_ws(b: u8) -> bool {
    b == b' ' || b == b'\t' || b == b'\n' || b == b'\r'
}

#[inline]
fn is_ident_start(b: u8) -> bool {
    (65..=90).contains(&b) || (97..=122).contains(&b) || b == 95
}

#[inline]
fn is_ident_cont(b: u8) -> bool {
    is_ident_start(b) || (48..=57).contains(&b)
}

#[inline]
fn is_digit(b: u8) -> bool {
    (48..=57).contains(&b)
}

/// Canonical SQL token fold (identical to Blood `bench_kernel.fold_sql_canonical`):
/// - Skips ASCII whitespace so single-line/spacing trivia never drifts.
/// - Tag 1: single-quoted SQL string literal ('...' with '' escapes), exact bytes.
/// - Tag 2: quoted SQL identifier ("..." or `...` with doubled-quote escapes), exact bytes.
/// - Tag 3: SQL keyword or unquoted identifier ([A-Za-z_][A-Za-z0-9_]*), ASCII-uppercased.
/// - Tag 4: numeric literal ([0-9][0-9.]*), exact bytes.
/// - Tag 5: single SQL operator or punctuation byte, exact byte.
/// Finally mixes token count into the running FNV-1a digest.
fn fold_sql_canonical(h0: u64, sql: &[u8]) -> u64 {
    let mut h = h0;
    let n = sql.len();
    let mut i: usize = 0;
    let mut tok_count: u64 = 0;

    while i < n {
        let b = sql[i];
        if is_ws(b) {
            i += 1;
            continue;
        }
        if b == b'\'' {
            let start = i;
            i += 1;
            while i < n {
                if sql[i] == b'\'' {
                    i += 1;
                    if i < n && sql[i] == b'\'' {
                        i += 1;
                    } else {
                        break;
                    }
                } else {
                    i += 1;
                }
            }
            h = fold_bytes(mix(mix(h, 1), (i - start) as u64), &sql[start..i]);
            tok_count += 1;
        } else if b == b'"' || b == b'`' {
            let q = b;
            let start = i;
            i += 1;
            while i < n {
                if sql[i] == q {
                    i += 1;
                    if i < n && sql[i] == q {
                        i += 1;
                    } else {
                        break;
                    }
                } else {
                    i += 1;
                }
            }
            h = fold_bytes(mix(mix(h, 2), (i - start) as u64), &sql[start..i]);
            tok_count += 1;
        } else if is_ident_start(b) {
            let start = i;
            i += 1;
            while i < n && is_ident_cont(sql[i]) {
                i += 1;
            }
            h = fold_bytes_upper(mix(mix(h, 3), (i - start) as u64), &sql[start..i]);
            tok_count += 1;
        } else if is_digit(b) {
            let start = i;
            i += 1;
            while i < n && (is_digit(sql[i]) || sql[i] == b'.') {
                i += 1;
            }
            h = fold_bytes(mix(mix(h, 4), (i - start) as u64), &sql[start..i]);
            tok_count += 1;
        } else {
            h = mix(mix(h, 5), b as u64);
            i += 1;
            tok_count += 1;
        }
    }

    mix(h, tok_count)
}

pub fn one_call(data: &[u8]) -> u64 {
    if data.is_empty() {
        return REJECTED;
    }

    let opts = Options::default().no_format().no_signature();

    let mut h = FNV_OFFSET;
    let mut query_count: u64 = 0;

    for raw in data.split(|&b| b == 0) {
        if raw.is_empty() {
            continue;
        }
        let src = match std::str::from_utf8(raw) {
            Ok(s) => s,
            Err(_) => return REJECTED,
        };
        let sql = match prqlc::compile(src, &opts) {
            Ok(s) => s,
            Err(_) => return REJECTED,
        };
        let sql_bytes = sql.as_bytes();
        if sql_bytes.is_empty() {
            return REJECTED;
        }
        h = fold_sql_canonical(h, sql_bytes);
        query_count += 1;
    }

    if query_count == 0 {
        return REJECTED;
    }
    mix(h, query_count)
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

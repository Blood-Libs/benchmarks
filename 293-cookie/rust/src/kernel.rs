use cookie::prefix::{Host, Secure};
use cookie::{Cookie, CookieJar, ParseError, SameSite};

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

#[inline(always)]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(FNV_PRIME)
}

#[inline(always)]
fn fold_bytes(mut h: u64, bytes: &[u8]) -> u64 {
    h = mix(h, bytes.len() as u64);
    for &b in bytes {
        h = mix(h, b as u64);
    }
    h
}

#[inline(always)]
fn fold_opt_bytes(h: u64, opt: Option<&[u8]>) -> u64 {
    match opt {
        Some(b) => fold_bytes(mix(h, 1), b),
        None => mix(h, 0),
    }
}

#[inline(always)]
fn fold_opt_bool(h: u64, opt: Option<bool>) -> u64 {
    match opt {
        None => mix(h, 0),
        Some(false) => mix(h, 1),
        Some(true) => mix(h, 2),
    }
}

#[inline(always)]
fn fold_opt_samesite(h: u64, opt: Option<SameSite>) -> u64 {
    match opt {
        None => mix(h, 0),
        Some(SameSite::Strict) => mix(h, 1),
        Some(SameSite::Lax) => mix(h, 2),
        Some(SameSite::None) => mix(h, 3),
    }
}

#[inline(always)]
fn fold_opt_i64(h: u64, opt: Option<i64>) -> u64 {
    match opt {
        None => mix(h, 0),
        Some(v) => mix(mix(h, 1), v as u64),
    }
}

#[inline(always)]
fn parse_error_code(e: ParseError) -> u64 {
    match e {
        ParseError::MissingPair => 1,
        ParseError::EmptyName => 2,
        ParseError::Utf8Error(_) => 3,
        ParseError::InvalidControl => 4,
        ParseError::EncodedPrefix => 5,
        _ => 6,
    }
}

#[inline(always)]
fn hash_owned_cookie(c: &Cookie<'_>) -> u64 {
    let mut h = FNV_OFFSET;
    h = fold_bytes(h, c.name().as_bytes());
    h = fold_bytes(h, c.value().as_bytes());
    h = fold_opt_bool(h, c.http_only());
    h = fold_opt_bool(h, c.secure());
    h = fold_opt_bool(h, c.partitioned());
    h = fold_opt_samesite(h, c.same_site());
    h = fold_opt_bytes(h, c.path().map(str::as_bytes));
    h = fold_opt_bytes(h, c.domain().map(str::as_bytes));
    h
}

#[inline(always)]
fn apply_attr_flags(c: &mut Cookie<'static>, flags: u8) {
    if (flags & 1) != 0 {
        c.set_http_only(true);
    }
    if (flags & 2) != 0 {
        c.set_secure(true);
    } else if (flags & 4) != 0 {
        c.set_secure(false);
    }
    if (flags & 8) != 0 {
        c.set_partitioned(true);
    }
    match (flags >> 4) & 3 {
        1 => c.set_same_site(SameSite::Strict),
        2 => c.set_same_site(SameSite::Lax),
        3 => c.set_same_site(SameSite::None),
        _ => {}
    }
}

#[inline(always)]
fn read_u8_str(data: &[u8], pos: usize) -> Option<(String, usize)> {
    if pos >= data.len() {
        return None;
    }
    let n = data[pos] as usize;
    let s = pos + 1;
    if s + n > data.len() {
        return None;
    }
    let text = std::str::from_utf8(&data[s..s + n]).ok()?;
    Some((text.to_owned(), s + n))
}

pub fn one_call(data: &[u8]) -> u64 {
    let total = data.len();
    if total < 16 || &data[0..4] != b"CKB1" {
        return REJECTED;
    }

    let set_count = u32::from_le_bytes([data[4], data[5], data[6], data[7]]) as usize;
    let req_count = u32::from_le_bytes([data[8], data[9], data[10], data[11]]) as usize;
    let jar_count = u32::from_le_bytes([data[12], data[13], data[14], data[15]]) as usize;
    let mut pos: usize = 16;

    let mut h: u64 = FNV_OFFSET;
    let mut ok_set: u64 = 0;
    let mut err_set: u64 = 0;
    let mut ok_req: u64 = 0;
    let mut err_req: u64 = 0;

    // Section 1: Set-Cookie parse + attribute inspection + re-serialization
    for _ in 0..set_count {
        if pos + 3 > total {
            return REJECTED;
        }
        let mode = data[pos];
        let slen = u16::from_le_bytes([data[pos + 1], data[pos + 2]]) as usize;
        pos += 3;
        if pos + slen > total || mode > 1 {
            return REJECTED;
        }
        let raw_str = match std::str::from_utf8(&data[pos..pos + slen]) {
            Ok(s) => s,
            Err(_) => return REJECTED,
        };
        pos += slen;

        let parsed = if mode == 0 {
            Cookie::parse(raw_str)
        } else {
            Cookie::parse_encoded(raw_str)
        };
        match parsed {
            Err(e) => {
                err_set += 1;
                h = mix(h, parse_error_code(e));
            }
            Ok(c) => {
                ok_set += 1;
                h = mix(h, 0);
                h = fold_bytes(h, c.name().as_bytes());
                h = fold_bytes(h, c.value().as_bytes());
                h = fold_bytes(h, c.value_trimmed().as_bytes());
                h = fold_opt_bool(h, c.http_only());
                h = fold_opt_bool(h, c.secure());
                h = fold_opt_bool(h, c.partitioned());
                h = fold_opt_samesite(h, c.same_site());
                h = fold_opt_i64(h, c.max_age().map(|d| d.whole_seconds()));
                h = fold_opt_i64(h, c.expires_datetime().map(|dt| dt.unix_timestamp()));
                h = fold_opt_bytes(h, c.path().map(str::as_bytes));
                h = fold_opt_bytes(h, c.domain().map(str::as_bytes));
                let formatted = if mode == 0 {
                    c.to_string()
                } else {
                    c.encoded().to_string()
                };
                h = fold_bytes(h, formatted.as_bytes());
            }
        }
    }

    // Section 2: Multi-cookie `Cookie:` request header split_parse / split_parse_encoded
    for _ in 0..req_count {
        if pos + 3 > total {
            return REJECTED;
        }
        let mode = data[pos];
        let slen = u16::from_le_bytes([data[pos + 1], data[pos + 2]]) as usize;
        pos += 3;
        if pos + slen > total || mode > 1 {
            return REJECTED;
        }
        let raw_str = match std::str::from_utf8(&data[pos..pos + slen]) {
            Ok(s) => s,
            Err(_) => return REJECTED,
        };
        pos += slen;

        let mut yielded: u64 = 0;
        let iter = if mode == 0 {
            Cookie::split_parse(raw_str)
        } else {
            Cookie::split_parse_encoded(raw_str)
        };
        for item in iter {
            yielded += 1;
            match item {
                Err(e) => {
                    err_req += 1;
                    h = mix(h, parse_error_code(e));
                }
                Ok(c) => {
                    ok_req += 1;
                    h = mix(h, 0);
                    h = fold_bytes(h, c.name().as_bytes());
                    h = fold_bytes(h, c.value().as_bytes());
                    h = fold_bytes(h, c.value_trimmed().as_bytes());
                }
            }
        }
        h = mix(h, yielded);
    }

    // Section 3: CookieJar sessions (order-independent folding of iter & delta)
    for _ in 0..jar_count {
        if pos >= total {
            return REJECTED;
        }
        let op_count = data[pos] as usize;
        pos += 1;

        let mut jar = CookieJar::new();
        for _ in 0..op_count {
            if pos >= total {
                return REJECTED;
            }
            let opcode = data[pos];
            pos += 1;

            if opcode == 0 || opcode == 1 || opcode == 6 || opcode == 8 {
                if pos >= total {
                    return REJECTED;
                }
                let aflags = data[pos];
                pos += 1;
                let (name, p1) = match read_u8_str(data, pos) {
                    Some(v) => v,
                    None => return REJECTED,
                };
                let (val, p2) = match read_u8_str(data, p1) {
                    Some(v) => v,
                    None => return REJECTED,
                };
                let (pth, p3) = match read_u8_str(data, p2) {
                    Some(v) => v,
                    None => return REJECTED,
                };
                let (dom, p4) = match read_u8_str(data, p3) {
                    Some(v) => v,
                    None => return REJECTED,
                };
                pos = p4;

                let mut c = Cookie::new(name, val);
                apply_attr_flags(&mut c, aflags);
                if !pth.is_empty() {
                    c.set_path(pth);
                }
                if !dom.is_empty() {
                    c.set_domain(dom);
                }
                match opcode {
                    0 => jar.add_original(c),
                    1 => jar.add(c),
                    6 => jar.prefixed_mut(Host).add(c),
                    _ => jar.prefixed_mut(Secure).add(c),
                }
            } else if opcode == 2 || opcode == 3 || opcode == 4 || opcode == 7 || opcode == 9 {
                let (name, p1) = match read_u8_str(data, pos) {
                    Some(v) => v,
                    None => return REJECTED,
                };
                pos = p1;
                match opcode {
                    2 => jar.remove(name),
                    3 => jar.force_remove(name),
                    4 => match jar.get(&name) {
                        Some(c) => h = mix(mix(h, 1), hash_owned_cookie(c)),
                        None => h = mix(h, 0),
                    },
                    7 => match jar.prefixed(Host).get(&name) {
                        Some(c) => h = mix(mix(h, 1), hash_owned_cookie(&c)),
                        None => h = mix(h, 0),
                    },
                    _ => match jar.prefixed(Secure).get(&name) {
                        Some(c) => h = mix(mix(h, 1), hash_owned_cookie(&c)),
                        None => h = mix(h, 0),
                    },
                }
            } else if opcode == 5 {
                jar.reset_delta();
            } else {
                return REJECTED;
            }
        }

        // Order-independent fold over jar.iter()
        let mut it_cnt: u64 = 0;
        let mut it_xor: u64 = 0;
        let mut it_sum: u64 = 0;
        for c in jar.iter() {
            let ch = hash_owned_cookie(c);
            it_cnt += 1;
            it_xor ^= ch;
            it_sum = it_sum.wrapping_add(ch);
        }
        h = mix(mix(mix(h, it_cnt), it_xor), it_sum);

        // Order-independent fold over jar.delta()
        let mut dl_cnt: u64 = 0;
        let mut dl_xor: u64 = 0;
        let mut dl_sum: u64 = 0;
        for c in jar.delta() {
            let ch = hash_owned_cookie(c);
            dl_cnt += 1;
            dl_xor ^= ch;
            dl_sum = dl_sum.wrapping_add(ch);
        }
        h = mix(mix(mix(h, dl_cnt), dl_xor), dl_sum);
    }

    if pos != total {
        return REJECTED;
    }

    h = mix(h, ok_set);
    h = mix(h, err_set);
    h = mix(h, ok_req);
    h = mix(h, err_req);
    if h == REJECTED { h ^ 1 } else { h }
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

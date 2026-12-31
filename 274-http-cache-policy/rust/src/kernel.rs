use std::time::{Duration, SystemTime};

use http::header::{HeaderName, HeaderValue};
use http::{HeaderMap, Method, Request, Response, StatusCode, Uri};
use http_cache_semantics::{AfterResponse, BeforeRequest, CacheOptions, CachePolicy};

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
fn fold_opt_header(h: u64, headers: &HeaderMap, name: &str) -> u64 {
    match headers.get(name) {
        Some(v) => fold_bytes(mix(h, 1), v.as_bytes()),
        None => mix(h, 0),
    }
}

#[inline(always)]
fn fold_date_prefix25(h: u64, headers: &HeaderMap) -> u64 {
    match headers.get("date") {
        Some(v) => {
            let b = v.as_bytes();
            if b.len() < 25 {
                mix(h, 0)
            } else {
                fold_bytes(mix(h, 1), &b[..25])
            }
        }
        None => mix(h, 0),
    }
}

#[inline(always)]
fn fold_warnings(mut h: u64, headers: &HeaderMap) -> u64 {
    let mut wcount: u64 = 0;
    for _ in headers.get_all("warning") {
        wcount += 1;
    }
    h = mix(h, wcount);
    for v in headers.get_all("warning") {
        h = fold_bytes(h, v.as_bytes());
    }
    h
}

#[inline(always)]
fn decode_method(code: u8) -> Option<Method> {
    match code {
        0 => Some(Method::GET),
        1 => Some(Method::HEAD),
        2 => Some(Method::POST),
        3 => Some(Method::PUT),
        4 => Some(Method::DELETE),
        5 => Some(Method::PATCH),
        6 => Some(Method::OPTIONS),
        _ => None,
    }
}

#[inline(always)]
fn decode_heuristic(code: u8) -> Option<f32> {
    match code {
        0 => Some(0.1_f32),
        1 => Some(0.25_f32),
        2 => Some(0.0_f32),
        3 => Some(0.05_f32),
        _ => None,
    }
}

#[inline(always)]
fn read_u16_le(data: &[u8], pos: usize) -> Option<u16> {
    if pos + 2 > data.len() {
        return None;
    }
    Some(u16::from_le_bytes([data[pos], data[pos + 1]]))
}

#[inline(always)]
fn read_u64_le(data: &[u8], pos: usize) -> Option<u64> {
    if pos + 8 > data.len() {
        return None;
    }
    Some(u64::from_le_bytes([
        data[pos],
        data[pos + 1],
        data[pos + 2],
        data[pos + 3],
        data[pos + 4],
        data[pos + 5],
        data[pos + 6],
        data[pos + 7],
    ]))
}

fn read_headers(data: &[u8], pos0: usize) -> Option<(HeaderMap, usize)> {
    if pos0 >= data.len() {
        return None;
    }
    let count = data[pos0] as usize;
    let mut pos = pos0 + 1;
    let mut headers = HeaderMap::with_capacity(count);
    for _ in 0..count {
        if pos + 3 > data.len() {
            return None;
        }
        let nlen = data[pos] as usize;
        let vlen = u16::from_le_bytes([data[pos + 1], data[pos + 2]]) as usize;
        pos += 3;
        if pos + nlen + vlen > data.len() {
            return None;
        }
        let name = HeaderName::from_bytes(&data[pos..pos + nlen]).ok()?;
        pos += nlen;
        let val = HeaderValue::from_bytes(&data[pos..pos + vlen]).ok()?;
        pos += vlen;
        headers.append(name, val);
    }
    Some((headers, pos))
}

fn read_request(data: &[u8], pos0: usize) -> Option<(Request<()>, usize)> {
    if pos0 + 3 > data.len() {
        return None;
    }
    let method = decode_method(data[pos0])?;
    let ulen = u16::from_le_bytes([data[pos0 + 1], data[pos0 + 2]]) as usize;
    let mut pos = pos0 + 3;
    if pos + ulen > data.len() {
        return None;
    }
    let uri = Uri::try_from(&data[pos..pos + ulen]).ok()?;
    pos += ulen;
    let (headers, pos2) = read_headers(data, pos)?;
    let mut req = Request::builder().method(method).uri(uri).body(()).ok()?;
    *req.headers_mut() = headers;
    Some((req, pos2))
}

fn read_response(data: &[u8], pos0: usize) -> Option<(Response<()>, usize)> {
    let status_u16 = read_u16_le(data, pos0)?;
    let status = StatusCode::from_u16(status_u16).ok()?;
    let (headers, pos2) = read_headers(data, pos0 + 2)?;
    let mut res = Response::builder().status(status).body(()).ok()?;
    *res.headers_mut() = headers;
    Some((res, pos2))
}

#[inline(always)]
fn sys_time(secs: u64) -> SystemTime {
    SystemTime::UNIX_EPOCH + Duration::from_secs(secs)
}

pub fn one_call(data: &[u8]) -> u64 {
    let total = data.len();
    if total < 8 || &data[0..4] != b"HCP1" {
        return REJECTED;
    }
    let count = u32::from_le_bytes([data[4], data[5], data[6], data[7]]) as usize;
    if count == 0 {
        return REJECTED;
    }

    let mut pos: usize = 8;
    let mut h: u64 = FNV_OFFSET;
    let mut fresh_count: u64 = 0;
    let mut stale_count: u64 = 0;
    let mut reval_not_mod: u64 = 0;
    let mut reval_mod: u64 = 0;

    for _ in 0..count {
        if pos + 28 > total {
            return REJECTED;
        }
        let flags = data[pos];
        let hcode = data[pos + 1];
        let imm_hours = match read_u16_le(data, pos + 2) {
            Some(v) => v as u64,
            None => return REJECTED,
        };
        let resp_time = match read_u64_le(data, pos + 4) {
            Some(v) => v,
            None => return REJECTED,
        };
        let now = match read_u64_le(data, pos + 12) {
            Some(v) => v,
            None => return REJECTED,
        };
        let reval_time = match read_u64_le(data, pos + 20) {
            Some(v) => v,
            None => return REJECTED,
        };
        pos += 28;

        let heur = match decode_heuristic(hcode) {
            Some(v) => v,
            None => return REJECTED,
        };
        let opts = CacheOptions {
            shared: (flags & 1) != 0,
            cache_heuristic: heur,
            immutable_min_time_to_live: Duration::from_secs(imm_hours * 3_600),
            ignore_cargo_cult: (flags & 2) != 0,
        };
        let has_reval = (flags & 4) != 0;

        let (req1, p1) = match read_request(data, pos) {
            Some(v) => v,
            None => return REJECTED,
        };
        let (res1, p2) = match read_response(data, p1) {
            Some(v) => v,
            None => return REJECTED,
        };
        let (req2, p3) = match read_request(data, p2) {
            Some(v) => v,
            None => return REJECTED,
        };
        pos = p3;

        let policy = CachePolicy::new_options(&req1, &res1, sys_time(resp_time), opts);
        let now_st = sys_time(now);
        h = mix(h, if policy.is_storable() { 1 } else { 0 });
        h = mix(h, policy.age(now_st).as_secs());
        h = mix(h, policy.time_to_live(now_st).as_secs());
        h = mix(h, if policy.is_stale(now_st) { 1 } else { 0 });

        match policy.before_request(&req2, now_st) {
            BeforeRequest::Fresh(parts) => {
                fresh_count += 1;
                h = mix(h, 0x11);
                h = mix(h, parts.status.as_u16() as u64);
                h = fold_opt_header(h, &parts.headers, "age");
                h = fold_date_prefix25(h, &parts.headers);
                h = fold_warnings(h, &parts.headers);
                h = fold_opt_header(h, &parts.headers, "etag");
                h = fold_opt_header(h, &parts.headers, "vary");
                h = fold_opt_header(h, &parts.headers, "x-keep");
                let mut hop_mask: u64 = 0;
                if parts.headers.contains_key("connection") {
                    hop_mask |= 1;
                }
                if parts.headers.contains_key("keep-alive") {
                    hop_mask |= 2;
                }
                if parts.headers.contains_key("te") {
                    hop_mask |= 4;
                }
                if parts.headers.contains_key("transfer-encoding") {
                    hop_mask |= 8;
                }
                if parts.headers.contains_key("x-hop") {
                    hop_mask |= 16;
                }
                h = mix(h, hop_mask);
            }
            BeforeRequest::Stale { request, matches } => {
                stale_count += 1;
                h = mix(h, if matches { 0x22 } else { 0x20 });
                h = fold_opt_header(h, &request.headers, "if-none-match");
                h = fold_opt_header(h, &request.headers, "if-modified-since");
                h = mix(h, if request.headers.contains_key("if-range") { 1 } else { 0 });
                h = mix(h, if request.headers.contains_key("connection") { 1 } else { 0 });
                h = mix(h, if request.headers.contains_key("keep-alive") { 1 } else { 0 });
                h = mix(h, if request.headers.contains_key("x-hop") { 1 } else { 0 });
                h = fold_opt_header(h, &request.headers, "x-client");
            }
        }

        if has_reval {
            let (res2, p4) = match read_response(data, pos) {
                Some(v) => v,
                None => return REJECTED,
            };
            pos = p4;

            let (not_modified, new_policy, new_parts) =
                match policy.after_response(&req2, &res2, sys_time(reval_time)) {
                    AfterResponse::NotModified(np, parts) => (true, np, parts),
                    AfterResponse::Modified(np, parts) => (false, np, parts),
                };
            if not_modified {
                reval_not_mod += 1;
                h = mix(h, 0x31);
            } else {
                reval_mod += 1;
                h = mix(h, 0x30);
            }
            h = mix(h, new_parts.status.as_u16() as u64);
            h = mix(h, if new_policy.is_storable() { 1 } else { 0 });
            let t_check = sys_time(reval_time + 15);
            h = mix(h, new_policy.age(t_check).as_secs());
            h = mix(h, new_policy.time_to_live(t_check).as_secs());
            h = mix(h, if new_policy.is_stale(t_check) { 1 } else { 0 });
            h = fold_opt_header(h, &new_parts.headers, "age");
            h = fold_date_prefix25(h, &new_parts.headers);
            h = fold_opt_header(h, &new_parts.headers, "etag");
            h = fold_opt_header(h, &new_parts.headers, "content-length");
            h = fold_opt_header(h, &new_parts.headers, "content-encoding");
            h = fold_opt_header(h, &new_parts.headers, "x-version");
            h = fold_warnings(h, &new_parts.headers);
        }
    }

    if pos != total {
        return REJECTED;
    }

    h = mix(h, count as u64);
    h = mix(h, fresh_count);
    h = mix(h, stale_count);
    h = mix(h, reval_not_mod);
    h = mix(h, reval_mod);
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

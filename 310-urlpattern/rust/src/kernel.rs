use std::borrow::Cow;
use url::Url;
use urlpattern::{
    UrlPattern, UrlPatternComponentResult, UrlPatternMatchInput, UrlPatternOptions, quirks,
};

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;
const MAX_RULES: usize = 128;
const MAX_URLS: usize = 1024;

#[inline(always)]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(FNV_PRIME)
}

#[inline(always)]
fn fold_bytes(mut h: u64, s: &[u8]) -> u64 {
    for &b in s {
        h = (h ^ (b as u64)).wrapping_mul(FNV_PRIME);
    }
    h
}

#[inline(always)]
fn read_u16_le(data: &[u8], at: usize) -> usize {
    u16::from_le_bytes([data[at], data[at + 1]]) as usize
}

#[inline(always)]
fn read_u32_le(data: &[u8], at: usize) -> usize {
    u32::from_le_bytes([data[at], data[at + 1], data[at + 2], data[at + 3]]) as usize
}

#[inline]
fn fold_component_result(
    mut h: u64,
    names: &[String],
    res: &UrlPatternComponentResult,
    total_groups: &mut u64,
) -> u64 {
    h = fold_bytes(h, res.input.as_bytes());
    h = mix(h, 0xFE);
    for name in names {
        *total_groups += 1;
        match res.groups.get(name) {
            Some(Some(val)) => {
                h = mix(h, 1);
                h = fold_bytes(h, val.as_bytes());
                h = mix(h, 0xFD);
            }
            _ => {
                h = mix(h, 2);
            }
        }
    }
    h
}

pub fn one_call(data: &[u8]) -> u64 {
    let n = data.len();
    if n < 24 || &data[0..4] != b"UPT1" {
        return REJECTED;
    }

    let num_rules = read_u32_le(data, 4);
    let num_urls = read_u32_le(data, 8);
    let expected_matches = read_u32_le(data, 12) as u64;
    let expected_exec_groups = read_u32_le(data, 16) as u64;

    if num_rules == 0 || num_rules > MAX_RULES || num_urls == 0 || num_urls > MAX_URLS {
        return REJECTED;
    }

    let mut pos = 24usize;
    let mut patterns: Vec<UrlPattern> = Vec::with_capacity(num_rules);
    let mut h = FNV_OFFSET;

    // Phase 1: parse & compile all rules, folding canonical pattern strings & has_regexp_groups
    for _ in 0..num_rules {
        if n - pos < 5 {
            return REJECTED;
        }
        let flags = data[pos];
        let pat_len = read_u16_le(data, pos + 1);
        pos += 3;
        if pat_len > n - pos {
            return REJECTED;
        }
        let Ok(pat_str) = core::str::from_utf8(&data[pos..pos + pat_len]) else {
            return REJECTED;
        };
        pos += pat_len;

        if n - pos < 2 {
            return REJECTED;
        }
        let base_len = read_u16_le(data, pos);
        pos += 2;
        if base_len > n - pos {
            return REJECTED;
        }
        let base_opt = if base_len == 0 {
            None
        } else {
            let Ok(bs) = core::str::from_utf8(&data[pos..pos + base_len]) else {
                return REJECTED;
            };
            Some(bs)
        };
        pos += base_len;

        let Ok(init) = quirks::process_construct_pattern_input(
            quirks::StringOrInit::String(Cow::Borrowed(pat_str)),
            base_opt,
        ) else {
            return REJECTED;
        };
        let opts = UrlPatternOptions {
            ignore_case: (flags & 1) != 0,
            ..Default::default()
        };
        let Ok(pat) = <UrlPattern>::parse(init, opts) else {
            return REJECTED;
        };

        h = mix(fold_bytes(h, pat.protocol().as_bytes()), 0xFF);
        h = mix(fold_bytes(h, pat.username().as_bytes()), 0xFF);
        h = mix(fold_bytes(h, pat.password().as_bytes()), 0xFF);
        h = mix(fold_bytes(h, pat.hostname().as_bytes()), 0xFF);
        h = mix(fold_bytes(h, pat.port().as_bytes()), 0xFF);
        h = mix(fold_bytes(h, pat.pathname().as_bytes()), 0xFF);
        h = mix(fold_bytes(h, pat.search().as_bytes()), 0xFF);
        h = mix(fold_bytes(h, pat.hash().as_bytes()), 0xFF);
        h = mix(h, if pat.has_regexp_groups() { 1 } else { 0 });

        patterns.push(pat);
    }

    // Parse all URLs once into `Vec<Url>` (symmetric to `Vec<ParsedUrl>` in Blood)
    let mut urls: Vec<Url> = Vec::with_capacity(num_urls);
    for _ in 0..num_urls {
        if n - pos < 2 {
            return REJECTED;
        }
        let ulen = read_u16_le(data, pos);
        pos += 2;
        if ulen > n - pos {
            return REJECTED;
        }
        let Ok(ustr) = core::str::from_utf8(&data[pos..pos + ulen]) else {
            return REJECTED;
        };
        pos += ulen;

        let Ok(u) = Url::parse(ustr) else {
            return REJECTED;
        };
        urls.push(u);
    }

    if pos != n {
        return REJECTED;
    }

    // Phase 2 & 3: full `num_rules x num_urls` `test()` matrix + `exec()` on hits
    let mut total_matches: u64 = 0;
    let mut total_exec_groups: u64 = 0;

    for (ri, pat) in patterns.iter().enumerate() {
        let r_tag: u64 = 0x0000_0001_0000_0000u64 | ((ri as u64) << 16);
        for (ui, u) in urls.iter().enumerate() {
            let Ok(matched) = pat.test(UrlPatternMatchInput::Url(u.clone())) else {
                return REJECTED;
            };
            if matched {
                total_matches += 1;
                h = mix(h, r_tag | (ui as u64));
                let Ok(Some(res)) = pat.exec(UrlPatternMatchInput::Url(u.clone())) else {
                    return REJECTED;
                };
                h = fold_component_result(h, &pat.protocol.group_name_list, &res.protocol, &mut total_exec_groups);
                h = fold_component_result(h, &pat.username.group_name_list, &res.username, &mut total_exec_groups);
                h = fold_component_result(h, &pat.password.group_name_list, &res.password, &mut total_exec_groups);
                h = fold_component_result(h, &pat.hostname.group_name_list, &res.hostname, &mut total_exec_groups);
                h = fold_component_result(h, &pat.port.group_name_list, &res.port, &mut total_exec_groups);
                h = fold_component_result(h, &pat.pathname.group_name_list, &res.pathname, &mut total_exec_groups);
                h = fold_component_result(h, &pat.search.group_name_list, &res.search, &mut total_exec_groups);
                h = fold_component_result(h, &pat.hash.group_name_list, &res.hash, &mut total_exec_groups);
            } else {
                h = mix(h, 0);
            }
        }
    }

    if total_matches != expected_matches || total_exec_groups != expected_exec_groups {
        return REJECTED;
    }

    h = mix(mix(h, total_matches), total_exec_groups);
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

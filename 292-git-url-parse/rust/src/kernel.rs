use core::str;

use git_url_parse::types::provider::{AzureDevOpsProvider, GenericProvider, GitLabProvider};
use git_url_parse::{GitUrl, GitUrlParseError};

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

#[inline(always)]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(FNV_PRIME)
}

#[inline(always)]
fn fold_bytes(h_in: u64, b: &[u8]) -> u64 {
    let mut h = mix(h_in, b.len() as u64);
    for &byte in b {
        h = (h ^ (byte as u64)).wrapping_mul(FNV_PRIME);
    }
    h
}

#[inline(always)]
fn fold_opt_str(h_in: u64, opt: Option<&str>) -> u64 {
    match opt {
        Some(s) => fold_bytes(mix(h_in, 1), s.as_bytes()),
        None => mix(h_in, 0),
    }
}

#[inline(always)]
fn err_code(e: &GitUrlParseError) -> u64 {
    match e {
        GitUrlParseError::UrlParseError(_) => 0,
        GitUrlParseError::NomParseError(_) => 1,
        GitUrlParseError::InvalidPathEmpty => 2,
        GitUrlParseError::InvalidPortNumber => 3,
        GitUrlParseError::InvalidPasswordUnsupported => 4,
        GitUrlParseError::InvalidFilePattern => 5,
        GitUrlParseError::ProviderUnsupported => 6,
        GitUrlParseError::FoundNullBytes => 7,
        GitUrlParseError::ProviderParseFail(_) => 8,
        GitUrlParseError::UnexpectedError => 9,
    }
}

fn one_call_inner(data: &[u8]) -> Option<u64> {
    let n = data.len();
    if n < 16 {
        return None;
    }
    if &data[0..4] != b"GUP1" {
        return None;
    }
    let count = u32::from_le_bytes([data[4], data[5], data[6], data[7]]) as usize;
    let expected_ok = u32::from_le_bytes([data[8], data[9], data[10], data[11]]) as u64;
    let expected_prov_ok = u32::from_le_bytes([data[12], data[13], data[14], data[15]]) as u64;
    if count == 0 {
        return None;
    }

    let mut pos = 16usize;
    let mut h = FNV_OFFSET;
    let mut ok_count = 0u64;
    let mut err_count = 0u64;
    let mut prov_ok = 0u64;

    for _ in 0..count {
        if pos + 3 > n {
            return None;
        }
        let ptag = data[pos];
        let rlen = u16::from_le_bytes([data[pos + 1], data[pos + 2]]) as usize;
        pos += 3;
        if pos + rlen > n {
            return None;
        }
        let slice = &data[pos..pos + rlen];
        pos += rlen;

        let s = str::from_utf8(slice).ok()?;

        match GitUrl::parse(s) {
            Ok(u) => {
                ok_count += 1;
                h = mix(h, 1);
                h = fold_opt_str(h, u.scheme());
                h = fold_opt_str(h, u.user());
                h = fold_opt_str(h, u.password());
                h = fold_opt_str(h, u.host());
                match u.port() {
                    Some(port) => {
                        h = mix(h, 1);
                        h = mix(h, port as u64);
                    }
                    None => {
                        h = mix(h, 0);
                    }
                }
                let path = u.path();
                h = fold_bytes(h, path.as_bytes());
                h = mix(h, if u.print_scheme() { 1 } else { 0 });
                h = mix(h, if path.ends_with(".git") { 1 } else { 0 });

                if ptag == 1 {
                    match u.provider_info::<GenericProvider>() {
                        Ok(gp) => {
                            prov_ok += 1;
                            h = mix(h, 11);
                            h = fold_bytes(h, gp.owner().as_bytes());
                            h = fold_bytes(h, gp.repo().as_bytes());
                        }
                        Err(pe) => {
                            h = mix(h, 10);
                            h = mix(h, err_code(&pe));
                        }
                    }
                } else if ptag == 2 {
                    match u.provider_info::<GitLabProvider>() {
                        Ok(gl) => {
                            prov_ok += 1;
                            h = mix(h, 21);
                            h = fold_bytes(h, gl.owner().as_bytes());
                            match gl.subgroup() {
                                Some(subs) => {
                                    h = mix(h, subs.len() as u64);
                                    for sg in subs {
                                        h = fold_bytes(h, sg.as_bytes());
                                    }
                                }
                                None => {
                                    h = mix(h, 0);
                                }
                            }
                            h = fold_bytes(h, gl.repo().as_bytes());
                        }
                        Err(pe) => {
                            h = mix(h, 20);
                            h = mix(h, err_code(&pe));
                        }
                    }
                } else if ptag == 3 {
                    match u.provider_info::<AzureDevOpsProvider>() {
                        Ok(az) => {
                            prov_ok += 1;
                            h = mix(h, 31);
                            h = fold_bytes(h, az.org().as_bytes());
                            h = fold_bytes(h, az.project().as_bytes());
                            h = fold_bytes(h, az.repo().as_bytes());
                        }
                        Err(pe) => {
                            h = mix(h, 30);
                            h = mix(h, err_code(&pe));
                        }
                    }
                } else {
                    h = mix(h, 40);
                }
            }
            Err(err) => {
                err_count += 1;
                h = mix(h, 0);
                h = mix(h, err_code(&err));
            }
        }
    }

    if pos != n || ok_count != expected_ok || prov_ok != expected_prov_ok {
        return None;
    }

    h = mix(h, ok_count);
    h = mix(h, err_count);
    h = mix(h, prov_ok);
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

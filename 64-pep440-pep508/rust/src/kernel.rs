use std::cmp::Ordering;
use std::str::FromStr;

use pep440_rs::{Version, VersionSpecifiers};
use pep508_rs::{
    ExtraName, MarkerEnvironment, MarkerEnvironmentBuilder, Requirement, VerbatimUrl, VersionOrUrl,
};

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
fn fold_str(h: u64, s: &str) -> u64 {
    let b = s.as_bytes();
    fold_bytes(mix(h, b.len() as u64), b)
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
fn ord_code(o: Ordering) -> u64 {
    match o {
        Ordering::Less => 0,
        Ordering::Equal => 1,
        Ordering::Greater => 2,
    }
}

#[inline]
fn version_flags(v: &Version) -> u64 {
    let mut f = 0u64;
    if v.any_prerelease() {
        f |= 1;
    }
    if v.is_post() {
        f |= 2;
    }
    if v.is_dev() {
        f |= 4;
    }
    if v.is_local() {
        f |= 8;
    }
    f
}

pub fn one_call(data: &[u8]) -> u64 {
    let n = data.len();
    if n < 16 || &data[0..4] != b"P458" {
        return REJECTED;
    }

    let num_vers = read_u32_le(data, 4);
    let num_specs = read_u32_le(data, 8);
    let num_reqs = read_u32_le(data, 12);
    if num_vers == 0 || num_specs == 0 || num_reqs == 0 {
        return REJECTED;
    }

    let mut h = mix(
        mix(mix(FNV_OFFSET, num_vers as u64), num_specs as u64),
        num_reqs as u64,
    );
    let mut pos = 16usize;

    // Phase 1: Parse, normalize, and order-compare all PEP 440 versions
    let mut versions: Vec<Version> = Vec::with_capacity(num_vers);
    for _ in 0..num_vers {
        if pos + 2 > n {
            return REJECTED;
        }
        let vlen = read_u16_le(data, pos);
        pos += 2;
        if pos + vlen > n {
            return REJECTED;
        }
        let raw = match core::str::from_utf8(&data[pos..pos + vlen]) {
            Ok(s) => s,
            Err(_) => return REJECTED,
        };
        pos += vlen;

        let v = match Version::from_str(raw) {
            Ok(v) => v,
            Err(_) => return REJECTED,
        };

        let canon = v.to_string();
        h = fold_str(h, &canon);
        h = mix(h, v.epoch());
        h = mix(h, version_flags(&v));
        versions.push(v);
    }

    // Deterministic total-order comparison checks across adjacent & strided pairs
    for ci in 0..num_vers {
        let next_idx = (ci + 1) % num_vers;
        let jump_idx = (ci * 7 + 13) % num_vers;
        h = mix(h, ord_code(versions[ci].cmp(&versions[next_idx])));
        h = mix(h, ord_code(versions[ci].cmp(&versions[jump_idx])));
    }

    // Phase 2: Parse PEP 440 VersionSpecifiers and evaluate contains across all parsed versions
    let mut total_spec_matches = 0u64;
    for _ in 0..num_specs {
        if pos + 2 > n {
            return REJECTED;
        }
        let slen = read_u16_le(data, pos);
        pos += 2;
        if pos + slen > n {
            return REJECTED;
        }
        let raw = match core::str::from_utf8(&data[pos..pos + slen]) {
            Ok(s) => s,
            Err(_) => return REJECTED,
        };
        pos += slen;

        let sp = match VersionSpecifiers::from_str(raw) {
            Ok(s) => s,
            Err(_) => return REJECTED,
        };

        h = mix(h, sp.len() as u64);
        let mut matched = 0u64;
        let mut spec_h = FNV_OFFSET;
        for (k, v) in versions.iter().enumerate() {
            if sp.contains(v) {
                matched += 1;
                spec_h = mix(spec_h, k as u64);
            }
        }
        total_spec_matches += matched;
        h = mix(h, matched);
        h = mix(h, spec_h);
    }
    h = mix(h, total_spec_matches);

    // Phase 3: Parse PEP 508 Requirements and evaluate markers against 2 fixed MarkerEnvironments
    let env_linux = match MarkerEnvironment::try_from(MarkerEnvironmentBuilder {
        implementation_name: "cpython",
        implementation_version: "3.12.0",
        os_name: "posix",
        platform_machine: "x86_64",
        platform_python_implementation: "CPython",
        platform_release: "6.8.0",
        platform_system: "Linux",
        platform_version: "#1 SMP",
        python_full_version: "3.12.0",
        python_version: "3.12",
        sys_platform: "linux",
    }) {
        Ok(e) => e,
        Err(_) => return REJECTED,
    };

    let env_win = match MarkerEnvironment::try_from(MarkerEnvironmentBuilder {
        implementation_name: "cpython",
        implementation_version: "3.12.0",
        os_name: "nt",
        platform_machine: "AMD64",
        platform_python_implementation: "CPython",
        platform_release: "11",
        platform_system: "Windows",
        platform_version: "10.0.22631",
        python_full_version: "3.12.0",
        python_version: "3.12",
        sys_platform: "win32",
    }) {
        Ok(e) => e,
        Err(_) => return REJECTED,
    };

    let no_extras: [ExtraName; 0] = [];
    let dev_extras: [ExtraName; 2] = match (ExtraName::from_str("dev"), ExtraName::from_str("security")) {
        (Ok(a), Ok(b)) => [a, b],
        _ => return REJECTED,
    };
    let mut eval_counts: [u64; 4] = [0, 0, 0, 0];

    for _ in 0..num_reqs {
        if pos + 2 > n {
            return REJECTED;
        }
        let rlen = read_u16_le(data, pos);
        pos += 2;
        if pos + rlen > n {
            return REJECTED;
        }
        let raw = match core::str::from_utf8(&data[pos..pos + rlen]) {
            Ok(s) => s,
            Err(_) => return REJECTED,
        };
        pos += rlen;

        let req = match Requirement::<VerbatimUrl>::from_str(raw) {
            Ok(r) => r,
            Err(_) => return REJECTED,
        };

        h = fold_str(h, req.name.as_ref());
        h = mix(h, req.extras.len() as u64);
        for extra in &req.extras {
            h = fold_str(h, extra.as_ref());
        }

        match &req.version_or_url {
            None => {
                h = mix(h, 0);
            }
            Some(VersionOrUrl::VersionSpecifier(sp)) => {
                h = mix(h, 1);
                h = mix(h, sp.len() as u64);
            }
            Some(VersionOrUrl::Url(u)) => {
                h = mix(h, 2);
                h = fold_str(h, u.given().unwrap_or(u.as_str()));
            }
        }

        let m0 = req.evaluate_markers(&env_linux, &no_extras);
        let m1 = req.evaluate_markers(&env_win, &no_extras);
        let m2 = req.evaluate_markers(&env_linux, &dev_extras);
        let m3 = req.evaluate_markers(&env_win, &dev_extras);

        let mut bits = 0u64;
        if m0 {
            bits |= 1;
            eval_counts[0] += 1;
        }
        if m1 {
            bits |= 2;
            eval_counts[1] += 1;
        }
        if m2 {
            bits |= 4;
            eval_counts[2] += 1;
        }
        if m3 {
            bits |= 8;
            eval_counts[3] += 1;
        }
        h = mix(h, bits);
    }

    if pos != n {
        return REJECTED;
    }

    // Sort parsed versions using PEP 440 total order and fold order invariants
    versions.sort();
    for ti in 0..num_vers {
        h = mix(h, versions[ti].epoch());
        h = mix(h, version_flags(&versions[ti]));
        if ti > 0 {
            let oc = ord_code(versions[ti - 1].cmp(&versions[ti]));
            if oc == 2 {
                return REJECTED;
            }
            h = mix(h, oc);
        }
    }

    h = mix(h, eval_counts[0]);
    h = mix(h, eval_counts[1]);
    h = mix(h, eval_counts[2]);
    h = mix(h, eval_counts[3]);
    h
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

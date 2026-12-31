use alpm_pkginfo::{PackageInfo, PackageInfoV1, PackageInfoV2};
use alpm_types::FullVersion;
use std::cmp::Ordering;
use std::fmt::Display;
use std::str::FromStr;

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

#[inline(always)]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(FNV_PRIME)
}

#[inline(always)]
fn fold_bytes(mut h: u64, bs: &[u8]) -> u64 {
    for &b in bs {
        h = (h ^ (b as u64)).wrapping_mul(FNV_PRIME);
    }
    h
}

#[inline(always)]
fn fold_str(h: u64, s: &str) -> u64 {
    let bs = s.as_bytes();
    fold_bytes(mix(h, bs.len() as u64), bs)
}

#[inline(always)]
fn ord_code(o: Ordering) -> u64 {
    match o {
        Ordering::Less => 1,
        Ordering::Equal => 2,
        Ordering::Greater => 3,
    }
}

#[inline]
fn fold_display_list<T: Display>(mut hp: u64, items: &[T]) -> u64 {
    let mut hl = FNV_OFFSET;
    for item in items {
        let s = item.to_string();
        hl = fold_str(hl, &s);
    }
    hp = mix(hp, items.len() as u64);
    mix(hp, hl)
}

#[inline]
fn fold_str_list(mut hp: u64, items: &[String]) -> u64 {
    let mut hl = FNV_OFFSET;
    for item in items {
        hl = fold_str(hl, item.as_str());
    }
    hp = mix(hp, items.len() as u64);
    mix(hp, hl)
}

#[inline(always)]
fn read_u32_le(data: &[u8], pos: usize) -> u64 {
    u32::from_le_bytes([data[pos], data[pos + 1], data[pos + 2], data[pos + 3]]) as u64
}

fn fold_pkginfo_fields(
    is_v2: u64,
    pkgname: &str,
    pkgbase: &str,
    pkgver: &FullVersion,
    pkgdesc: &str,
    url: &str,
    builddate: i64,
    packager_name: &str,
    packager_email: &str,
    size: u64,
    arch: &str,
    prev_ver: &Option<FullVersion>,
    ref0: &FullVersion,
    ref1: &FullVersion,
    ref2: &FullVersion,
    ver_lt: &mut u64,
    ver_eq: &mut u64,
    ver_gt: &mut u64,
) -> u64 {
    let mut hp = FNV_OFFSET;
    hp = mix(hp, is_v2);
    hp = fold_str(hp, pkgname);
    hp = fold_str(hp, pkgbase);

    let has_epoch: u64 = if pkgver.epoch.is_some() { 1 } else { 0 };
    let epoch_val: u64 = pkgver.epoch.map(|e| e.0 as u64).unwrap_or(0);
    hp = mix(hp, has_epoch);
    hp = mix(hp, epoch_val);
    hp = fold_str(hp, pkgver.pkgver.as_ref());
    hp = mix(hp, pkgver.pkgrel.major as u64);
    let has_min: u64 = if pkgver.pkgrel.minor.is_some() { 1 } else { 0 };
    let min_val: u64 = pkgver.pkgrel.minor.map(|m| m as u64).unwrap_or(0);
    hp = mix(hp, has_min);
    hp = mix(hp, min_val);

    let mut record_cmp = |o: Ordering| {
        hp = mix(hp, ord_code(o));
        match o {
            Ordering::Less => *ver_lt += 1,
            Ordering::Equal => *ver_eq += 1,
            Ordering::Greater => *ver_gt += 1,
        }
    };
    if let Some(pv) = prev_ver.as_ref() {
        record_cmp(pkgver.cmp(pv));
    }
    record_cmp(pkgver.cmp(ref0));
    record_cmp(pkgver.cmp(ref1));
    record_cmp(pkgver.cmp(ref2));

    hp = fold_str(hp, pkgdesc);
    hp = fold_str(hp, url);
    hp = mix(hp, builddate as u64);
    hp = fold_str(hp, packager_name);
    hp = fold_str(hp, packager_email);
    hp = mix(hp, size);
    hp = fold_str(hp, arch);
    hp
}

fn fold_v1(
    p: &PackageInfoV1,
    prev_ver: &Option<FullVersion>,
    ref0: &FullVersion,
    ref1: &FullVersion,
    ref2: &FullVersion,
    ver_lt: &mut u64,
    ver_eq: &mut u64,
    ver_gt: &mut u64,
) -> (u64, u64) {
    let arch_s = p.arch.to_string();
    let mut hp = fold_pkginfo_fields(
        0,
        p.pkgname.as_ref(),
        p.pkgbase.as_ref(),
        &p.pkgver,
        p.pkgdesc.as_ref(),
        p.url.as_str(),
        p.builddate,
        p.packager.name(),
        p.packager.email().as_str(),
        p.size,
        &arch_s,
        prev_ver,
        ref0,
        ref1,
        ref2,
        ver_lt,
        ver_eq,
        ver_gt,
    );
    hp = fold_display_list(hp, &p.license);
    hp = fold_display_list(hp, &p.replaces);
    hp = fold_str_list(hp, &p.group);
    hp = fold_display_list(hp, &p.conflict);
    hp = fold_display_list(hp, &p.provides);
    hp = fold_display_list(hp, &p.backup);
    hp = fold_display_list(hp, &p.depend);
    hp = fold_display_list(hp, &p.optdepend);
    hp = fold_display_list(hp, &p.makedepend);
    hp = fold_display_list(hp, &p.checkdepend);
    // xdata is empty in V1
    hp = mix(hp, 0);
    hp = mix(hp, FNV_OFFSET);

    let fc: u64 = 9
        + p.license.len() as u64
        + p.replaces.len() as u64
        + p.group.len() as u64
        + p.conflict.len() as u64
        + p.provides.len() as u64
        + p.backup.len() as u64
        + p.depend.len() as u64
        + p.optdepend.len() as u64
        + p.makedepend.len() as u64
        + p.checkdepend.len() as u64;
    (hp, fc)
}

fn fold_v2(
    p: &PackageInfoV2,
    prev_ver: &Option<FullVersion>,
    ref0: &FullVersion,
    ref1: &FullVersion,
    ref2: &FullVersion,
    ver_lt: &mut u64,
    ver_eq: &mut u64,
    ver_gt: &mut u64,
) -> (u64, u64) {
    let arch_s = p.arch.to_string();
    let mut hp = fold_pkginfo_fields(
        1,
        p.pkgname.as_ref(),
        p.pkgbase.as_ref(),
        &p.pkgver,
        p.pkgdesc.as_ref(),
        p.url.as_str(),
        p.builddate,
        p.packager.name(),
        p.packager.email().as_str(),
        p.size,
        &arch_s,
        prev_ver,
        ref0,
        ref1,
        ref2,
        ver_lt,
        ver_eq,
        ver_gt,
    );
    hp = fold_display_list(hp, &p.license);
    hp = fold_display_list(hp, &p.replaces);
    hp = fold_str_list(hp, &p.group);
    hp = fold_display_list(hp, &p.conflict);
    hp = fold_display_list(hp, &p.provides);
    hp = fold_display_list(hp, &p.backup);
    hp = fold_display_list(hp, &p.depend);
    hp = fold_display_list(hp, &p.optdepend);
    hp = fold_display_list(hp, &p.makedepend);
    hp = fold_display_list(hp, &p.checkdepend);

    let xentries = p.xdata.as_ref();
    let mut h_xd = FNV_OFFSET;
    for entry in xentries {
        h_xd = fold_str(fold_str(h_xd, entry.key()), entry.value());
    }
    hp = mix(hp, xentries.len() as u64);
    hp = mix(hp, h_xd);

    let fc: u64 = 9
        + p.license.len() as u64
        + p.replaces.len() as u64
        + p.group.len() as u64
        + p.conflict.len() as u64
        + p.provides.len() as u64
        + p.backup.len() as u64
        + p.depend.len() as u64
        + p.optdepend.len() as u64
        + p.makedepend.len() as u64
        + p.checkdepend.len() as u64
        + xentries.len() as u64;
    (hp, fc)
}

pub fn one_call(data: &[u8]) -> u64 {
    if data.len() < 8 || &data[0..4] != b"ALP1" {
        return REJECTED;
    }
    let count = read_u32_le(data, 4);
    if count == 0 {
        return REJECTED;
    }

    let ref0 = match FullVersion::from_str("1.0a-1") {
        Ok(v) => v,
        Err(_) => return REJECTED,
    };
    let ref1 = match FullVersion::from_str("1.0-1") {
        Ok(v) => v,
        Err(_) => return REJECTED,
    };
    let ref2 = match FullVersion::from_str("1:2.0.0-1.2") {
        Ok(v) => v,
        Err(_) => return REJECTED,
    };

    let mut pos: usize = 8;
    let mut h: u64 = FNV_OFFSET;
    let mut v2_count: u64 = 0;
    let mut total_fields: u64 = 0;
    let mut ver_lt: u64 = 0;
    let mut ver_eq: u64 = 0;
    let mut ver_gt: u64 = 0;
    let mut prev_ver: Option<FullVersion> = None;

    for _ in 0..count {
        if pos + 4 > data.len() {
            return REJECTED;
        }
        let rec_len = read_u32_le(data, pos) as usize;
        pos += 4;
        if rec_len == 0 || pos + rec_len > data.len() {
            return REJECTED;
        }
        let s = match core::str::from_utf8(&data[pos..pos + rec_len]) {
            Ok(v) => v,
            Err(_) => return REJECTED,
        };
        pos += rec_len;

        let pkg = match PackageInfo::from_str(s) {
            Ok(p) => p,
            Err(_) => return REJECTED,
        };
        let (hp, fc, cur_ver) = match pkg {
            PackageInfo::V1(p) => {
                let (hp, fc) = fold_v1(
                    &p,
                    &prev_ver,
                    &ref0,
                    &ref1,
                    &ref2,
                    &mut ver_lt,
                    &mut ver_eq,
                    &mut ver_gt,
                );
                (hp, fc, p.pkgver)
            }
            PackageInfo::V2(p) => {
                v2_count += 1;
                let (hp, fc) = fold_v2(
                    &p,
                    &prev_ver,
                    &ref0,
                    &ref1,
                    &ref2,
                    &mut ver_lt,
                    &mut ver_eq,
                    &mut ver_gt,
                );
                (hp, fc, p.pkgver)
            }
        };
        total_fields += fc;
        prev_ver = Some(cur_ver);
        h = mix(h, hp);
    }

    if pos != data.len() {
        return REJECTED;
    }

    h = mix(h, count);
    h = mix(h, v2_count);
    h = mix(h, total_fields);
    h = mix(h, ver_lt);
    h = mix(h, ver_eq);
    h = mix(h, ver_gt);

    if h == REJECTED { h ^ 1 } else { h }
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

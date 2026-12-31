use deb822_lossless::Deb822;
use debversion::Version;
use std::cmp::Ordering;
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
fn ord_code(o: Ordering) -> u64 {
    match o {
        Ordering::Less => 1,
        Ordering::Equal => 2,
        Ordering::Greater => 3,
    }
}

pub fn one_call(data: &[u8]) -> u64 {
    if data.is_empty() {
        return REJECTED;
    }
    let s = match core::str::from_utf8(data) {
        Ok(v) => v,
        Err(_) => return REJECTED,
    };
    let doc = match Deb822::from_str(s) {
        Ok(d) => d,
        Err(_) => return REJECTED,
    };

    let ref0 = match Version::from_str("1.0~rc1") {
        Ok(v) => v,
        Err(_) => return REJECTED,
    };
    let ref1 = match Version::from_str("1:2.0+dfsg-1") {
        Ok(v) => v,
        Err(_) => return REJECTED,
    };
    let ref2 = match Version::from_str("2:5.10.0-1~bpo12+1") {
        Ok(v) => v,
        Err(_) => return REJECTED,
    };

    let mut h: u64 = FNV_OFFSET;
    let mut para_count: u64 = 0;
    let mut total_fields: u64 = 0;
    let mut ver_lt: u64 = 0;
    let mut ver_eq: u64 = 0;
    let mut ver_gt: u64 = 0;
    let mut prev_ver: Option<Version> = None;

    for para in doc.paragraphs() {
        para_count += 1;
        let mut hp: u64 = FNV_OFFSET;
        let mut fc: u64 = 0;
        let mut has_pkg = false;
        let mut has_desc = false;
        let mut ver_str: Option<String> = None;

        for entry in para.entries() {
            let key = match entry.key() {
                Some(k) => k,
                None => return REJECTED,
            };
            let val = entry.value();
            fc += 1;
            let kb = key.as_bytes();
            let vb = val.as_bytes();
            hp = mix(hp, kb.len() as u64);
            hp = fold_bytes(hp, kb);
            hp = mix(hp, vb.len() as u64);
            hp = fold_bytes(hp, vb);

            if !has_pkg && key.eq_ignore_ascii_case("package") {
                has_pkg = true;
            } else if ver_str.is_none() && key.eq_ignore_ascii_case("version") {
                ver_str = Some(val);
            } else if !has_desc && key.eq_ignore_ascii_case("description") {
                has_desc = true;
            }
        }

        let has_ver = ver_str.is_some();
        if let Some(vs) = ver_str {
            let vv = match Version::from_str(&vs) {
                Ok(v) => v,
                Err(_) => return REJECTED,
            };
            let ef: u64 = if vv.epoch.is_some() { 1 } else { 0 };
            let nf: u64 = if vv.is_native() { 1 } else { 0 };
            hp = mix(hp, (ef << 1) | nf);
            hp = mix(hp, vv.epoch.unwrap_or(0) as u64);

            let ub = vv.upstream_version.as_bytes();
            hp = mix(hp, ub.len() as u64);
            hp = fold_bytes(hp, ub);

            if let Some(rv) = vv.debian_revision.as_deref() {
                let rb = rv.as_bytes();
                hp = mix(hp, 1);
                hp = mix(hp, rb.len() as u64);
                hp = fold_bytes(hp, rb);
            } else {
                hp = mix(hp, 0);
            }

            if let Some(pv) = prev_ver.as_ref() {
                let op = vv.cmp(pv);
                hp = mix(hp, ord_code(op));
                match op {
                    Ordering::Less => ver_lt += 1,
                    Ordering::Equal => ver_eq += 1,
                    Ordering::Greater => ver_gt += 1,
                }
            }

            let o0 = vv.cmp(&ref0);
            hp = mix(hp, ord_code(o0));
            match o0 {
                Ordering::Less => ver_lt += 1,
                Ordering::Equal => ver_eq += 1,
                Ordering::Greater => ver_gt += 1,
            }

            let o1 = vv.cmp(&ref1);
            hp = mix(hp, ord_code(o1));
            match o1 {
                Ordering::Less => ver_lt += 1,
                Ordering::Equal => ver_eq += 1,
                Ordering::Greater => ver_gt += 1,
            }

            let o2 = vv.cmp(&ref2);
            hp = mix(hp, ord_code(o2));
            match o2 {
                Ordering::Less => ver_lt += 1,
                Ordering::Equal => ver_eq += 1,
                Ordering::Greater => ver_gt += 1,
            }

            prev_ver = Some(vv);
        }

        let meta_bits: u64 = (if has_pkg { 1 } else { 0 })
            | (if has_ver { 2 } else { 0 })
            | (if has_desc { 4 } else { 0 });
        hp = mix(hp, meta_bits);

        total_fields += fc;
        h = mix(h, fc);
        h = mix(h, hp);
    }

    if para_count == 0 {
        return REJECTED;
    }

    h = mix(h, para_count);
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

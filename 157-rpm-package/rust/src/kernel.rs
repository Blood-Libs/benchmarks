use std::io::Cursor;

use rpm::PackageMetadata;

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
pub const REJECTED: u64 = 0xdead_beef_dead_beef;

#[inline(always)]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(FNV_PRIME)
}

#[inline(always)]
fn fold_bytes(mut h: u64, b: &[u8]) -> u64 {
    for &x in b {
        h = (h ^ (x as u64)).wrapping_mul(FNV_PRIME);
    }
    h
}

#[inline(always)]
fn fold_slice(h: u64, b: &[u8]) -> u64 {
    fold_bytes(mix(h, b.len() as u64), b)
}

fn fold_rpm_package(mut h: u64, pkg_bytes: &[u8]) -> Option<(u64, u64, u64)> {
    let mut cursor = Cursor::new(pkg_bytes);
    let meta = PackageMetadata::parse(&mut cursor).ok()?;

    h = mix(h, pkg_bytes.len() as u64);
    h = fold_slice(h, meta.get_name().ok()?.as_bytes());
    h = fold_slice(h, meta.get_version().ok()?.as_bytes());
    h = fold_slice(h, meta.get_release().ok()?.as_bytes());
    h = mix(h, meta.get_epoch().unwrap_or(0) as u64);
    h = fold_slice(h, meta.get_arch().ok()?.as_bytes());
    h = fold_slice(h, meta.get_license().ok()?.as_bytes());
    h = mix(h, meta.get_build_time().ok()?);
    h = mix(h, meta.get_installed_size().ok()?);

    let files = meta.get_file_entries().ok()?;
    let file_count = files.len() as u64;
    for f in &files {
        h = fold_slice(h, f.dirname().as_bytes());
        h = fold_slice(h, f.basename().as_bytes());
        h = mix(h, f.size() as u64);
        h = mix(h, f.mode().raw_mode() as u64);
        let digest_bytes = f.digest().map(|d| d.as_hex().as_bytes()).unwrap_or(&[]);
        h = fold_slice(h, digest_bytes);
    }
    h = mix(h, file_count);

    let reqs = meta.get_requires().ok()?;
    let req_count = reqs.len() as u64;
    for d in &reqs {
        h = fold_slice(h, d.name.as_bytes());
        h = fold_slice(h, d.version.as_bytes());
        h = mix(h, d.flags.bits() as u64);
    }
    h = mix(h, req_count);

    let provs = meta.get_provides().ok()?;
    let prov_count = provs.len() as u64;
    for d in &provs {
        h = fold_slice(h, d.name.as_bytes());
        h = fold_slice(h, d.version.as_bytes());
        h = mix(h, d.flags.bits() as u64);
    }
    h = mix(h, prov_count);

    Some((h, file_count, req_count + prov_count))
}

pub fn one_call(data: &[u8]) -> u64 {
    let mut h: u64 = FNV_OFFSET;
    let mut pos: usize = 0;
    let mut pkg_count: u64 = 0;
    let mut total_files: u64 = 0;
    let mut total_deps: u64 = 0;

    while pos < data.len() {
        if data.len() - pos < 4 {
            return REJECTED;
        }
        let plen = u32::from_be_bytes([
            data[pos],
            data[pos + 1],
            data[pos + 2],
            data[pos + 3],
        ]) as usize;
        pos += 4;
        if plen == 0 || plen > data.len() - pos {
            return REJECTED;
        }
        let pslice = &data[pos..pos + plen];
        pos += plen;

        match fold_rpm_package(h, pslice) {
            Some((h_next, files_in_pkg, deps_in_pkg)) => {
                h = h_next;
                total_files += files_in_pkg;
                total_deps += deps_in_pkg;
            }
            None => return REJECTED,
        }
        pkg_count += 1;
    }

    if pkg_count == 0 {
        return REJECTED;
    }
    h = mix(h, total_files);
    h = mix(h, total_deps);
    h = mix(h, pkg_count);
    if h == REJECTED { h ^ 1 } else { h }
}

pub fn run_kernel(data: &[u8], seed: u32, iters: u32) -> u64 {
    let mut h: u64 = 0;
    let s: u64 = seed as u64;
    for i in 0..(iters as u64) {
        let payload = one_call(data);
        if payload == REJECTED {
            return REJECTED;
        }
        h = h.wrapping_mul(FNV_PRIME) ^ (payload ^ s ^ i);
    }
    h
}

use mount_fstab::{Fstab, Spec};

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

#[inline(always)]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(FNV_PRIME)
}

#[inline]
fn fold_bytes(mut h: u64, bs: &[u8]) -> u64 {
    for &b in bs {
        h = (h ^ (b as u64)).wrapping_mul(FNV_PRIME);
    }
    h
}

#[inline]
#[allow(deprecated)]
fn fold_spec(mut h: u64, spec: &Spec) -> u64 {
    match spec {
        Spec::Device(p) => {
            let b = p.as_os_str().as_encoded_bytes();
            h = mix(h, b.len() as u64);
            fold_bytes(h, b)
        }
        Spec::Uuid(v) => {
            let b = v.as_bytes();
            h = mix(h, (5 + b.len()) as u64);
            h = fold_bytes(h, b"UUID=");
            fold_bytes(h, b)
        }
        Spec::Label(v) => {
            let b = v.as_bytes();
            h = mix(h, (6 + b.len()) as u64);
            h = fold_bytes(h, b"LABEL=");
            fold_bytes(h, b)
        }
        Spec::PartUuid(v) => {
            let b = v.as_bytes();
            h = mix(h, (9 + b.len()) as u64);
            h = fold_bytes(h, b"PARTUUID=");
            fold_bytes(h, b)
        }
        Spec::PartLabel(v) => {
            let b = v.as_bytes();
            h = mix(h, (10 + b.len()) as u64);
            h = fold_bytes(h, b"PARTLABEL=");
            fold_bytes(h, b)
        }
        Spec::Id(v) => {
            let b = v.as_bytes();
            h = mix(h, (3 + b.len()) as u64);
            h = fold_bytes(h, b"ID=");
            fold_bytes(h, b)
        }
        Spec::NetworkMount { host, path } => {
            let hb = host.as_bytes();
            let pb = path.as_os_str().as_encoded_bytes();
            h = mix(h, (hb.len() + 1 + pb.len()) as u64);
            h = fold_bytes(h, hb);
            h = fold_bytes(h, b":");
            fold_bytes(h, pb)
        }
        Spec::Keyword(v) => {
            let b = v.as_bytes();
            h = mix(h, b.len() as u64);
            fold_bytes(h, b)
        }
        _ => {
            let s = spec.to_string();
            let b = s.as_bytes();
            h = mix(h, b.len() as u64);
            fold_bytes(h, b)
        }
    }
}

pub fn one_call(data: &[u8]) -> u64 {
    if data.is_empty() {
        return REJECTED;
    }
    let text = match std::str::from_utf8(data) {
        Ok(s) => s,
        Err(_) => return REJECTED,
    };
    let table = match Fstab::parse_str(text) {
        Ok(t) => t,
        Err(_) => return REJECTED,
    };

    let mut h: u64 = FNV_OFFSET;
    let mut entry_count: u64 = 0;

    for entry in &table.entries {
        entry_count += 1;

        // 1. fs_spec
        h = fold_spec(h, &entry.spec);

        // 2. fs_file / mountpoint
        let mp = entry.file.as_path().as_os_str().as_encoded_bytes();
        h = mix(h, mp.len() as u64);
        h = fold_bytes(h, mp);

        // 3. fs_vfstype
        let vt = entry.vfstype.as_str().as_bytes();
        h = mix(h, vt.len() as u64);
        h = fold_bytes(h, vt);

        // 4. fs_mntops
        let mut opt_count: u64 = 0;
        for opt in entry.options.iter() {
            opt_count += 1;
            let kb = opt.name().as_bytes();
            h = mix(h, kb.len() as u64);
            h = fold_bytes(h, kb);
            match opt.value() {
                Some(v) => {
                    let vb = v.as_bytes();
                    h = mix(h, 1);
                    h = mix(h, vb.len() as u64);
                    h = fold_bytes(h, vb);
                }
                None => {
                    h = mix(h, 0);
                }
            }
        }
        h = mix(h, opt_count);

        // 5. fs_freq & 6. fs_passno
        h = mix(h, entry.freq as u64);
        h = mix(h, entry.passno as u64);
    }

    h = mix(h, entry_count);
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

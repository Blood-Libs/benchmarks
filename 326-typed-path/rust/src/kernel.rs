use typed_path::{
    CheckedPathError, UnixComponent, UnixPath, WindowsComponent, WindowsPath, WindowsPrefix,
};

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

#[inline(always)]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(FNV_PRIME)
}

#[inline(always)]
fn fold_bytes(mut h: u64, b: &[u8]) -> u64 {
    for &byte in b {
        h = (h ^ (byte as u64)).wrapping_mul(FNV_PRIME);
    }
    h
}

#[inline(always)]
fn fold_len_bytes(h: u64, b: &[u8]) -> u64 {
    fold_bytes(mix(h, b.len() as u64), b)
}

#[inline(always)]
fn fold_opt_bytes(h: u64, opt: Option<&[u8]>) -> u64 {
    match opt {
        Some(b) => fold_len_bytes(mix(h, 1), b),
        None => mix(h, 0),
    }
}

#[inline(always)]
fn checked_err_code(e: CheckedPathError) -> u64 {
    match e {
        CheckedPathError::InvalidFilename => 1,
        CheckedPathError::PathTraversalAttack => 2,
        CheckedPathError::UnexpectedPrefix => 3,
        CheckedPathError::UnexpectedRoot => 4,
    }
}

#[inline(always)]
fn read_u32_le(data: &[u8], at: usize) -> u64 {
    u32::from_le_bytes([data[at], data[at + 1], data[at + 2], data[at + 3]]) as u64
}

#[inline(always)]
fn read_u16_le(data: &[u8], at: usize) -> usize {
    u16::from_le_bytes([data[at], data[at + 1]]) as usize
}

pub fn one_call(data: &[u8]) -> u64 {
    let n = data.len();
    if n < 16 || &data[0..4] != b"PTH1" {
        return REJECTED;
    }
    let rec_count = read_u32_le(data, 4);
    let expected_ok = read_u32_le(data, 8);
    let expected_err = read_u32_le(data, 12);
    if rec_count == 0 {
        return REJECTED;
    }

    let mut pos: usize = 16;
    let mut h: u64 = FNV_OFFSET;
    let mut checked_ok: u64 = 0;
    let mut checked_err: u64 = 0;

    for _ in 0..rec_count {
        if pos + 3 > n {
            return REJECTED;
        }
        let kind = data[pos];
        pos += 1;
        if kind > 1 {
            return REJECTED;
        }

        let p_len = read_u16_le(data, pos);
        pos += 2;
        if pos + p_len + 2 > n {
            return REJECTED;
        }
        let p_bytes = &data[pos..pos + p_len];
        pos += p_len;

        let r_len = read_u16_le(data, pos);
        pos += 2;
        if pos + r_len + 2 > n {
            return REJECTED;
        }
        let r_bytes = &data[pos..pos + r_len];
        pos += r_len;

        let u_len = read_u16_le(data, pos);
        pos += 2;
        if pos + u_len + 2 > n {
            return REJECTED;
        }
        let u_bytes = &data[pos..pos + u_len];
        pos += u_len;

        let b_len = read_u16_le(data, pos);
        pos += 2;
        if pos + b_len > n {
            return REJECTED;
        }
        let b_bytes = &data[pos..pos + b_len];
        pos += b_len;

        h = mix(h, 0x7A7B + (kind as u64));

        if kind == 0 {
            let p = UnixPath::new(p_bytes);
            let base = UnixPath::new(b_bytes);

            // 1. Components forward iteration
            let mut comp_cnt: u64 = 0;
            for comp in p.components() {
                comp_cnt += 1;
                match comp {
                    UnixComponent::RootDir => {
                        h = mix(h, 1);
                        h = fold_len_bytes(h, b"/");
                    }
                    UnixComponent::CurDir => {
                        h = mix(h, 2);
                        h = fold_len_bytes(h, b".");
                    }
                    UnixComponent::ParentDir => {
                        h = mix(h, 3);
                        h = fold_len_bytes(h, b"..");
                    }
                    UnixComponent::Normal(seg) => {
                        h = mix(h, 4);
                        h = fold_len_bytes(h, seg);
                    }
                }
            }
            h = mix(h, comp_cnt);

            // 2. Flags bitmask
            let flags: u64 = (if p.is_absolute() { 1 } else { 0 })
                | (if p.has_root() { 2 } else { 0 })
                | (if p.is_valid() { 4 } else { 0 })
                | (if p.starts_with(base) { 8 } else { 0 });
            h = mix(h, flags);

            // 3. Metadata: parent, file_name, file_stem, extension
            h = fold_opt_bytes(h, p.parent().map(|par| par.as_bytes()));
            h = fold_opt_bytes(h, p.file_name());
            h = fold_opt_bytes(h, p.file_stem());
            h = fold_opt_bytes(h, p.extension());

            // 4. Lexical normalize
            let norm = p.normalize();
            h = fold_len_bytes(h, norm.as_bytes());

            // 5. Join
            let joined = p.join(UnixPath::new(r_bytes));
            h = fold_len_bytes(h, joined.as_bytes());

            // 6. Join checked (traversal & validity guard)
            match p.join_checked(UnixPath::new(u_bytes)) {
                Ok(checked) => {
                    checked_ok += 1;
                    h = mix(h, 1);
                    h = fold_len_bytes(h, checked.as_bytes());
                }
                Err(e) => {
                    checked_err += 1;
                    h = mix(h, 2);
                    h = mix(h, checked_err_code(e));
                }
            }

            // 7. Strip prefix
            match p.strip_prefix(base) {
                Ok(rem) => h = fold_len_bytes(mix(h, 1), rem.as_bytes()),
                Err(_) => h = mix(h, 0),
            }

            // 8. Cross-encoding conversion (Unix -> Windows)
            let win = p.with_windows_encoding();
            h = fold_len_bytes(h, win.as_bytes());
        } else {
            let p = WindowsPath::new(p_bytes);
            let base = WindowsPath::new(b_bytes);

            // 1. Components forward iteration + full WindowsPrefix parsing
            let mut comp_cnt: u64 = 0;
            for comp in p.components() {
                comp_cnt += 1;
                match comp {
                    WindowsComponent::Prefix(pref) => {
                        h = mix(h, 10);
                        h = fold_len_bytes(h, pref.as_bytes());
                        match pref.kind() {
                            WindowsPrefix::Verbatim(v) => {
                                h = mix(h, 11);
                                h = fold_len_bytes(h, v);
                            }
                            WindowsPrefix::VerbatimUNC(server, share) => {
                                h = mix(h, 12);
                                h = fold_len_bytes(h, server);
                                h = fold_len_bytes(h, share);
                            }
                            WindowsPrefix::VerbatimDisk(d) => {
                                h = mix(h, 13);
                                h = mix(h, d as u64);
                            }
                            WindowsPrefix::DeviceNS(dev) => {
                                h = mix(h, 14);
                                h = fold_len_bytes(h, dev);
                            }
                            WindowsPrefix::UNC(server, share) => {
                                h = mix(h, 15);
                                h = fold_len_bytes(h, server);
                                h = fold_len_bytes(h, share);
                            }
                            WindowsPrefix::Disk(d) => {
                                h = mix(h, 16);
                                h = mix(h, d as u64);
                            }
                        }
                    }
                    WindowsComponent::RootDir => {
                        h = mix(h, 1);
                        h = fold_len_bytes(h, b"\\");
                    }
                    WindowsComponent::CurDir => {
                        h = mix(h, 2);
                        h = fold_len_bytes(h, b".");
                    }
                    WindowsComponent::ParentDir => {
                        h = mix(h, 3);
                        h = fold_len_bytes(h, b"..");
                    }
                    WindowsComponent::Normal(seg) => {
                        h = mix(h, 4);
                        h = fold_len_bytes(h, seg);
                    }
                }
            }
            h = mix(h, comp_cnt);

            // 2. Flags bitmask
            let flags: u64 = (if p.is_absolute() { 1 } else { 0 })
                | (if p.has_root() { 2 } else { 0 })
                | (if p.is_valid() { 4 } else { 0 })
                | (if p.starts_with(base) { 8 } else { 0 });
            h = mix(h, flags);

            // 3. Metadata: parent, file_name, file_stem, extension
            h = fold_opt_bytes(h, p.parent().map(|par| par.as_bytes()));
            h = fold_opt_bytes(h, p.file_name());
            h = fold_opt_bytes(h, p.file_stem());
            h = fold_opt_bytes(h, p.extension());

            // 4. Lexical normalize
            let norm = p.normalize();
            h = fold_len_bytes(h, norm.as_bytes());

            // 5. Join
            let joined = p.join(WindowsPath::new(r_bytes));
            h = fold_len_bytes(h, joined.as_bytes());

            // 6. Join checked (traversal & validity guard)
            match p.join_checked(WindowsPath::new(u_bytes)) {
                Ok(checked) => {
                    checked_ok += 1;
                    h = mix(h, 1);
                    h = fold_len_bytes(h, checked.as_bytes());
                }
                Err(e) => {
                    checked_err += 1;
                    h = mix(h, 2);
                    h = mix(h, checked_err_code(e));
                }
            }

            // 7. Strip prefix
            match p.strip_prefix(base) {
                Ok(rem) => h = fold_len_bytes(mix(h, 1), rem.as_bytes()),
                Err(_) => h = mix(h, 0),
            }

            // 8. Cross-encoding conversion (Windows -> Unix)
            let ux = p.with_unix_encoding();
            h = fold_len_bytes(h, ux.as_bytes());
        }
    }

    if pos != n || checked_ok != expected_ok || checked_err != expected_err {
        return REJECTED;
    }

    h = mix(h, checked_ok);
    h = mix(h, checked_err);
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

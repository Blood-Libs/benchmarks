use gix_actor::bstr::BStr;
use gix_actor::SignatureRef;
use gix_mailmap::Snapshot;

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

#[inline(always)]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(FNV_PRIME)
}

#[inline(always)]
fn fold_bytes(mut h: u64, bytes: &[u8]) -> u64 {
    for &b in bytes {
        h = (h ^ (b as u64)).wrapping_mul(FNV_PRIME);
    }
    h
}

#[inline(always)]
fn read_u32_le(data: &[u8], pos: &mut usize) -> Option<usize> {
    if *pos + 4 > data.len() {
        return None;
    }
    let arr: [u8; 4] = [data[*pos], data[*pos + 1], data[*pos + 2], data[*pos + 3]];
    *pos += 4;
    Some(u32::from_le_bytes(arr) as usize)
}

#[inline(always)]
fn read_u16_le(data: &[u8], pos: &mut usize) -> Option<usize> {
    if *pos + 2 > data.len() {
        return None;
    }
    let arr: [u8; 2] = [data[*pos], data[*pos + 1]];
    *pos += 2;
    Some(u16::from_le_bytes(arr) as usize)
}

pub fn one_call(data: &[u8]) -> u64 {
    if data.len() < 12 || &data[0..4] != b"GML1" {
        return REJECTED;
    }
    let mut pos: usize = 4;
    let mm_len = match read_u32_le(data, &mut pos) {
        Some(n) if n > 0 && pos + n + 4 <= data.len() => n,
        _ => return REJECTED,
    };
    let mailmap_bytes = &data[pos..pos + mm_len];
    pos += mm_len;

    let sig_count = match read_u32_le(data, &mut pos) {
        Some(n) if n > 0 => n,
        _ => return REJECTED,
    };

    let snap = Snapshot::from_bytes(mailmap_bytes);

    let mut h: u64 = FNV_OFFSET;
    let mut changed_count: u64 = 0;

    for _ in 0..sig_count {
        let nlen = match read_u16_le(data, &mut pos) {
            Some(n) if pos + n + 2 <= data.len() => n,
            _ => return REJECTED,
        };
        let name = &data[pos..pos + nlen];
        pos += nlen;

        let elen = match read_u16_le(data, &mut pos) {
            Some(n) if pos + n <= data.len() => n,
            _ => return REJECTED,
        };
        let email = &data[pos..pos + elen];
        pos += elen;

        let sig_ref = SignatureRef {
            name: BStr::new(name),
            email: BStr::new(email),
            time: "",
        };

        if let Some(rv) = snap.try_resolve_ref(sig_ref) {
            changed_count += 1;
            let rname: &[u8] = rv.name.map_or(name, |s| &s[..]);
            let remail: &[u8] = rv.email.map_or(email, |s| &s[..]);
            h = mix(h, 1);
            h = mix(h, rname.len() as u64);
            h = fold_bytes(h, rname);
            h = mix(h, remail.len() as u64);
            h = fold_bytes(h, remail);
        } else {
            h = mix(h, 0);
            h = mix(h, name.len() as u64);
            h = fold_bytes(h, name);
            h = mix(h, email.len() as u64);
            h = fold_bytes(h, email);
        }
    }

    if pos != data.len() {
        return REJECTED;
    }

    h = mix(h, sig_count as u64);
    h = mix(h, changed_count);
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

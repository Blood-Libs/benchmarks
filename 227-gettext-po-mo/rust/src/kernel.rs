use rspolib::{mofile, pofile};

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

const TAG_PO: u64 = 0x10;
const TAG_META: u64 = 0x11;
const TAG_PO_ENTRY: u64 = 0x12;
const TAG_OCC: u64 = 0x13;
const TAG_FLAG: u64 = 0x14;
const TAG_PLURAL: u64 = 0x15;
const TAG_MO: u64 = 0x20;
const TAG_MO_ENTRY: u64 = 0x22;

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
fn fold_meta_pair(k: &[u8], v: &[u8]) -> u64 {
    let mut mh = mix(FNV_OFFSET, TAG_META);
    mh = fold_bytes(mh, k);
    mh = mix(mh, k.len() as u64);
    mh = fold_bytes(mh, v);
    mh = mix(mh, v.len() as u64);
    mix(mh, mh >> 32)
}

fn fold_po_section(po_bytes: &[u8]) -> Option<u64> {
    let po = pofile(po_bytes.to_vec()).ok()?;

    let mut meta_cnt: u64 = 0;
    let mut meta_sum: u64 = 0;
    let mut meta_xor: u64 = 0;
    for (k, v) in &po.metadata {
        let mh = fold_meta_pair(k.as_bytes(), v.as_bytes());
        meta_sum = meta_sum.wrapping_add(mh);
        meta_xor ^= mh;
        meta_cnt += 1;
    }

    let mut h_po: u64 = FNV_OFFSET;
    let mut entry_count: u64 = 0;
    for e in &po.entries {
        let mut he = mix(FNV_OFFSET, TAG_PO_ENTRY);
        he = mix(he, if e.obsolete { 1 } else { 0 });

        let (has_ctxt, ctxt_b) = match &e.msgctxt {
            Some(c) => (1u64, c.as_bytes()),
            None => (0u64, &[][..]),
        };
        he = mix(mix(mix(he, has_ctxt), fold_bytes(FNV_OFFSET, ctxt_b)), ctxt_b.len() as u64);

        let id_b = e.msgid.as_bytes();
        he = mix(mix(he, fold_bytes(FNV_OFFSET, id_b)), id_b.len() as u64);

        let (has_pl, pl_b) = match &e.msgid_plural {
            Some(p) => (1u64, p.as_bytes()),
            None => (0u64, &[][..]),
        };
        he = mix(mix(mix(he, has_pl), fold_bytes(FNV_OFFSET, pl_b)), pl_b.len() as u64);

        if has_pl == 0 {
            let (has_str, str_b) = match &e.msgstr {
                Some(s) => (1u64, s.as_bytes()),
                None => (0u64, &[][..]),
            };
            he = mix(mix(mix(he, has_str), fold_bytes(FNV_OFFSET, str_b)), str_b.len() as u64);
        } else {
            let mut h_pf: u64 = FNV_OFFSET;
            for (k, form) in e.msgstr_plural.iter().enumerate() {
                let fb = form.as_bytes();
                let fh = fold_bytes(FNV_OFFSET, fb);
                h_pf = mix(mix(h_pf, TAG_PLURAL), k as u64);
                h_pf = mix(mix(h_pf, fh), fb.len() as u64);
            }
            he = mix(mix(he, e.msgstr_plural.len() as u64), h_pf);
        }

        let mut h_flags: u64 = FNV_OFFSET;
        for fl in &e.flags {
            let fb = fl.as_bytes();
            h_flags = mix(h_flags, TAG_FLAG);
            h_flags = fold_bytes(h_flags, fb);
            h_flags = mix(h_flags, fb.len() as u64);
        }
        he = mix(mix(he, e.flags.len() as u64), h_flags);

        let mut h_occs: u64 = FNV_OFFSET;
        for (file, line) in &e.occurrences {
            let fb = file.as_bytes();
            let lb = line.as_bytes();
            h_occs = mix(h_occs, TAG_OCC);
            h_occs = fold_bytes(h_occs, fb);
            h_occs = mix(h_occs, fb.len() as u64);
            h_occs = fold_bytes(h_occs, lb);
            h_occs = mix(h_occs, lb.len() as u64);
        }
        he = mix(mix(he, e.occurrences.len() as u64), h_occs);

        h_po = mix(h_po, he);
        entry_count += 1;
    }

    let mut h_sec = mix(FNV_OFFSET, TAG_PO);
    h_sec = mix(mix(mix(h_sec, meta_cnt), meta_sum), meta_xor);
    Some(mix(mix(h_sec, entry_count), h_po))
}

fn fold_mo_section(mo_bytes: &[u8]) -> Option<u64> {
    let mo = mofile(mo_bytes.to_vec()).ok()?;

    let mut meta_cnt: u64 = 0;
    let mut meta_sum: u64 = 0;
    let mut meta_xor: u64 = 0;
    for (k, v) in &mo.metadata {
        let mh = fold_meta_pair(k.as_bytes(), v.as_bytes());
        meta_sum = meta_sum.wrapping_add(mh);
        meta_xor ^= mh;
        meta_cnt += 1;
    }

    let mut h_mo: u64 = FNV_OFFSET;
    let mut entry_count: u64 = 0;
    for e in &mo.entries {
        // Note: rspolib 0.2.0 `src/moparser.rs:54` swaps (msgctxt, msgid) when splitting on EOT (0x04).
        // Recover the true GNU gettext (msgctxt, msgid) pair so both kernels hash identical fields.
        let (has_ctxt, ctxt_b, id_b): (u64, &[u8], &[u8]) = match &e.msgctxt {
            Some(real_msgid) => (1, e.msgid.as_bytes(), real_msgid.as_bytes()),
            None => (0, &[], e.msgid.as_bytes()),
        };

        let (has_pl, pl_b): (u64, &[u8]) = match &e.msgid_plural {
            Some(p) => (1, p.as_bytes()),
            None => (0, &[]),
        };

        let mut he = mix(FNV_OFFSET, TAG_MO_ENTRY);
        he = mix(mix(mix(he, has_ctxt), fold_bytes(FNV_OFFSET, ctxt_b)), ctxt_b.len() as u64);
        he = mix(mix(he, fold_bytes(FNV_OFFSET, id_b)), id_b.len() as u64);
        he = mix(mix(mix(he, has_pl), fold_bytes(FNV_OFFSET, pl_b)), pl_b.len() as u64);

        if has_pl == 0 {
            let tr_b = e.msgstr.as_deref().unwrap_or("").as_bytes();
            he = mix(mix(he, fold_bytes(FNV_OFFSET, tr_b)), tr_b.len() as u64);
        } else {
            let mut h_pf: u64 = FNV_OFFSET;
            for (k, form) in e.msgstr_plural.iter().enumerate() {
                let fb = form.as_bytes();
                let fh = fold_bytes(FNV_OFFSET, fb);
                h_pf = mix(mix(h_pf, TAG_PLURAL), k as u64);
                h_pf = mix(mix(h_pf, fh), fb.len() as u64);
            }
            he = mix(mix(he, e.msgstr_plural.len() as u64), h_pf);
        }

        h_mo = mix(h_mo, he);
        entry_count += 1;
    }

    let mut h_sec = mix(FNV_OFFSET, TAG_MO);
    h_sec = mix(mix(mix(h_sec, meta_cnt), meta_sum), meta_xor);
    Some(mix(mix(h_sec, entry_count), h_mo))
}

pub fn one_call(data: &[u8]) -> u64 {
    let n = data.len();
    if n < 8 {
        return REJECTED;
    }
    let po_len = u32::from_le_bytes([data[0], data[1], data[2], data[3]]) as usize;
    if po_len == 0 || 4 + po_len + 4 > n {
        return REJECTED;
    }
    let po_bytes = &data[4..4 + po_len];
    let mo_len = u32::from_le_bytes([
        data[4 + po_len],
        data[5 + po_len],
        data[6 + po_len],
        data[7 + po_len],
    ]) as usize;
    if mo_len < 28 || 8 + po_len + mo_len != n {
        return REJECTED;
    }
    let mo_bytes = &data[8 + po_len..n];

    let h_po_sec = match fold_po_section(po_bytes) {
        Some(v) => v,
        None => return REJECTED,
    };
    let h_mo_sec = match fold_mo_section(mo_bytes) {
        Some(v) => v,
        None => return REJECTED,
    };
    let h = mix(mix(FNV_OFFSET, h_po_sec), h_mo_sec);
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

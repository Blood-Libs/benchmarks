const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

#[inline]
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
fn fold_str(h: u64, s: &str) -> u64 {
    let bs = s.as_bytes();
    fold_bytes(mix(h, bs.len() as u64), bs)
}

pub fn one_call(data: &[u8]) -> u64 {
    if data.is_empty() {
        return REJECTED;
    }

    let mut h = FNV_OFFSET;
    let mut doc_count: u64 = 0;
    let mut total_segments: u64 = 0;
    let mut total_elements: u64 = 0;

    for chunk in data.split(|&b| b == 0) {
        if chunk.is_empty() {
            return REJECTED;
        }
        let src = match core::str::from_utf8(chunk) {
            Ok(s) => s,
            Err(_) => return REJECTED,
        };
        let doc = match edi::parse(src) {
            Ok(d) => d,
            Err(_) => return REJECTED,
        };
        if doc.interchanges.len() != 1 {
            return REJECTED;
        }
        let ic = &doc.interchanges[0];

        h = fold_str(h, ic.sender_id.as_ref());
        h = fold_str(h, ic.receiver_id.as_ref());
        h = fold_str(h, ic.version.as_ref());
        h = fold_str(h, ic.interchange_control_number.as_ref());

        let n_groups = ic.functional_groups.len() as u64;
        h = mix(h, n_groups);

        for g in &ic.functional_groups {
            h = fold_str(h, g.functional_identifier_code.as_ref());
            h = fold_str(h, g.application_sender_code.as_ref());
            h = fold_str(h, g.application_receiver_code.as_ref());
            h = fold_str(h, g.group_control_number.as_ref());
            h = fold_str(h, g.version.as_ref());

            let n_txs = g.transactions.len() as u64;
            h = mix(h, n_txs);

            for tx in &g.transactions {
                h = fold_str(h, tx.transaction_code.as_ref());
                h = fold_str(h, tx.transaction_set_control_number.as_ref());

                let n_segs = tx.segments.len() as u64;
                h = mix(h, n_segs);
                total_segments += n_segs;

                for seg in &tx.segments {
                    h = fold_str(h, seg.segment_abbreviation.as_ref());
                    let n_els = seg.elements.len() as u64;
                    h = mix(h, n_els);
                    total_elements += n_els;

                    for el in &seg.elements {
                        h = fold_str(h, el.as_ref());
                    }
                }
            }
        }

        doc_count += 1;
    }

    mix(mix(mix(h, doc_count), total_segments), total_elements)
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

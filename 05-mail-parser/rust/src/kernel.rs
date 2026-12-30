use mail_parser::MessageParser;

const P: u64 = 0x100000001b3;
const FNV0: u64 = 0xcbf29ce484222325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

#[inline]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(P)
}

#[inline]
fn fold_bytes(mut h: u64, bs: &[u8]) -> u64 {
    for &b in bs {
        h = (h ^ (b as u64)).wrapping_mul(P);
    }
    h
}

#[inline]
fn fold_str(h: u64, s: &str) -> u64 {
    let bs = s.as_bytes();
    let acc = mix(h, bs.len() as u64);
    fold_bytes(acc, bs)
}

#[inline]
fn outer_step(h: u64, payload: u64, seed: u64, i: u64) -> u64 {
    h.wrapping_mul(P) ^ (payload ^ seed ^ i)
}

pub fn one_call(data: &[u8]) -> u64 {
    let n = data.len();
    if n == 0 {
        return REJECTED;
    }
    let parser = MessageParser::new();
    let mut h = FNV0;
    let mut count: u64 = 0;
    let mut start: usize = 0;
    let mut pos: usize = 0;

    while pos <= n {
        let is_sep = pos == n || data[pos] == 0;
        if is_sep {
            if pos > start {
                let raw_email = &data[start..pos];
                let Some(msg) = parser.parse(raw_email) else {
                    return REJECTED;
                };
                let subj = msg.subject().unwrap_or("");
                h = fold_str(h, subj);

                let from_cnt = msg
                    .from()
                    .map_or(0u64, |al| al.mailboxes().count() as u64);
                h = mix(h, from_cnt);

                let to_cnt = msg
                    .to()
                    .map_or(0u64, |al| al.mailboxes().count() as u64);
                h = mix(h, to_cnt);

                let mid = msg.message_id().unwrap_or("");
                h = fold_str(h, mid);

                let bt = msg.body_text(0);
                h = fold_str(h, bt.as_deref().unwrap_or(""));

                let bh = msg.body_html(0);
                h = fold_str(h, bh.as_deref().unwrap_or(""));

                let atts = msg.attachments();
                h = mix(h, atts.len() as u64);
                for att in atts {
                    let dec = att.decoded();
                    let dec_bytes = dec.as_ref();
                    h = mix(h, dec_bytes.len() as u64);
                    h = fold_bytes(h, dec_bytes);
                }

                count += 1;
            }
            start = pos + 1;
        }
        pos += 1;
    }

    if count == 0 {
        return REJECTED;
    }
    h = mix(h, count);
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
        h = outer_step(h, payload, s, i);
    }
    h
}

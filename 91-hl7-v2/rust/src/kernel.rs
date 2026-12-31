use hl7_parser::message::Separators;
use hl7_parser::Message;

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

#[inline]
fn fold_subcomponent(h: u64, raw: &str, seps: &Separators) -> u64 {
    let esc = seps.escape as u8;
    if raw.as_bytes().contains(&esc) {
        let dec = seps.decode(raw).to_string();
        fold_str(h, &dec)
    } else {
        fold_str(h, raw)
    }
}

fn fold_lookup(
    h: u64,
    msg: &Message<'_>,
    seg_name: &str,
    field_1: usize,
    rep_1: usize,
    comp_1: usize,
    sub_1: usize,
) -> u64 {
    if let Some(sub) = msg
        .segment(seg_name)
        .and_then(|s| s.field(field_1))
        .and_then(|f| f.repeat(rep_1))
        .and_then(|r| r.component(comp_1))
        .and_then(|c| c.subcomponent(sub_1))
    {
        let h = mix(h, 1);
        fold_subcomponent(h, sub.raw_value(), &msg.separators)
    } else {
        mix(h, 0)
    }
}

pub fn one_call(data: &[u8]) -> u64 {
    if data.is_empty() {
        return REJECTED;
    }

    let mut h = FNV_OFFSET;
    let mut msg_count: u64 = 0;
    let mut total_segments: u64 = 0;
    let mut total_fields: u64 = 0;

    for chunk in data.split(|&b| b == 0) {
        if chunk.is_empty() {
            return REJECTED;
        }
        let src = match core::str::from_utf8(chunk) {
            Ok(s) => s,
            Err(_) => return REJECTED,
        };
        let msg = match Message::parse(src) {
            Ok(m) => m,
            Err(_) => return REJECTED,
        };

        let n_segs = msg.segments.len() as u64;
        if n_segs == 0 {
            return REJECTED;
        }
        h = mix(h, n_segs);
        total_segments += n_segs;

        for seg in &msg.segments {
            h = fold_str(h, seg.name);
            let n_fields = seg.fields.len() as u64;
            h = mix(h, n_fields);
            total_fields += n_fields;

            let is_msh = seg.name == "MSH";
            for (fi, field) in seg.fields.iter().enumerate() {
                if is_msh && fi < 2 {
                    h = mix(mix(mix(h, 1), 1), 1);
                    h = fold_str(h, field.raw_value());
                } else {
                    h = mix(h, field.repeats.len() as u64);
                    for rep in &field.repeats {
                        h = mix(h, rep.components.len() as u64);
                        for comp in &rep.components {
                            h = mix(h, comp.subcomponents.len() as u64);
                            for sub in &comp.subcomponents {
                                h = fold_subcomponent(h, sub.raw_value(), &msg.separators);
                            }
                        }
                    }
                }
            }
        }

        // Key clinical field lookups (MSH-9.1, MSH-9.2, MSH-10, PID-3, PID-5.1/5.2, OBX-3/5)
        h = fold_lookup(h, &msg, "MSH", 9, 1, 1, 1);
        h = fold_lookup(h, &msg, "MSH", 9, 1, 2, 1);
        h = fold_lookup(h, &msg, "MSH", 10, 1, 1, 1);
        h = fold_lookup(h, &msg, "PID", 3, 1, 1, 1);
        h = fold_lookup(h, &msg, "PID", 3, 1, 4, 2);
        h = fold_lookup(h, &msg, "PID", 5, 1, 1, 1);
        h = fold_lookup(h, &msg, "PID", 5, 1, 2, 1);
        h = fold_lookup(h, &msg, "OBX", 3, 1, 1, 1);
        h = fold_lookup(h, &msg, "OBX", 5, 1, 1, 1);

        msg_count += 1;
    }

    mix(mix(mix(h, msg_count), total_segments), total_fields)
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

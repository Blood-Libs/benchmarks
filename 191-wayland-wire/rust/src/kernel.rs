use wayrs_proto_parser::{ArgType, Argument, Description, Enum, Message, Protocol};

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
fn fold_str(h: u64, s: &str) -> u64 {
    let bs = s.as_bytes();
    fold_bytes(mix(h, bs.len() as u64), bs)
}

#[inline(always)]
fn fold_opt_str(h: u64, opt: Option<&str>) -> u64 {
    match opt {
        Some(s) => fold_str(mix(h, 1), s),
        None => mix(h, 0),
    }
}

#[inline(always)]
fn fold_opt_u32(h: u64, opt: Option<u32>) -> u64 {
    match opt {
        Some(v) => mix(mix(h, 1), v as u64),
        None => mix(h, 0),
    }
}

#[inline(always)]
fn fold_opt_desc(h: u64, opt: Option<&Description<'_>>) -> u64 {
    match opt {
        None => mix(h, 0),
        Some(d) => {
            let mut acc = mix(h, 1);
            acc = fold_opt_str(acc, d.summary.as_deref());
            fold_opt_str(acc, d.text.as_deref())
        }
    }
}

fn fold_arg(h: u64, a: &Argument) -> u64 {
    let mut acc = fold_str(h, &a.name);
    match &a.arg_type {
        ArgType::Int => acc = mix(acc, 1),
        ArgType::Uint => acc = mix(acc, 2),
        ArgType::Enum(e) => {
            acc = mix(acc, 3);
            acc = fold_str(acc, e);
        }
        ArgType::Fixed => acc = mix(acc, 4),
        ArgType::String { allow_null } => {
            acc = mix(acc, 5);
            acc = mix(acc, if *allow_null { 1 } else { 0 });
        }
        ArgType::Object { allow_null, iface } => {
            acc = mix(acc, 6);
            acc = mix(acc, if *allow_null { 1 } else { 0 });
            acc = fold_opt_str(acc, iface.as_deref());
        }
        ArgType::NewId { iface } => {
            acc = mix(acc, 7);
            acc = fold_opt_str(acc, iface.as_deref());
        }
        ArgType::Array => acc = mix(acc, 8),
        ArgType::Fd => acc = mix(acc, 9),
    }
    fold_opt_str(acc, a.summary.as_deref())
}

fn fold_msg(h: u64, m: &Message<'_>) -> u64 {
    let mut acc = fold_str(h, &m.name);
    let is_destructor = m.kind.as_deref() == Some("destructor");
    acc = mix(acc, if is_destructor { 1 } else { 0 });
    acc = mix(acc, m.since as u64);
    acc = fold_opt_u32(acc, m.deprecated_since);
    acc = fold_opt_desc(acc, m.description.as_ref());
    acc = mix(acc, m.args.len() as u64);
    for arg in &m.args {
        acc = fold_arg(acc, arg);
    }
    acc
}

fn fold_enum(h: u64, en: &Enum<'_>) -> u64 {
    let mut acc = fold_str(h, &en.name);
    acc = mix(acc, if en.is_bitfield { 1 } else { 0 });
    acc = fold_opt_desc(acc, en.description.as_ref());
    acc = mix(acc, en.items.len() as u64);
    for item in &en.items {
        acc = fold_str(acc, &item.name);
        acc = mix(acc, item.value as u64);
        acc = mix(acc, item.since as u64);
        let sum = item.description.as_ref().and_then(|d| d.summary.as_deref());
        acc = fold_opt_str(acc, sum);
    }
    acc
}

fn fold_protocol(h: u64, proto: &Protocol<'_>) -> u64 {
    let mut acc = fold_str(h, &proto.name);
    acc = fold_opt_desc(acc, proto.description.as_ref());
    acc = mix(acc, proto.interfaces.len() as u64);
    for iface in &proto.interfaces {
        acc = fold_str(acc, &iface.name);
        acc = mix(acc, iface.version as u64);
        acc = fold_opt_desc(acc, iface.description.as_ref());

        acc = mix(acc, iface.requests.len() as u64);
        for req in &iface.requests {
            acc = fold_msg(acc, req);
        }

        acc = mix(acc, iface.events.len() as u64);
        for ev in &iface.events {
            acc = fold_msg(acc, ev);
        }

        acc = mix(acc, iface.enums.len() as u64);
        for en in &iface.enums {
            acc = fold_enum(acc, en);
        }
    }
    acc
}

pub fn one_call(data: &[u8]) -> u64 {
    let n = data.len();
    if n < 4 {
        return REJECTED;
    }
    let n_docs = u32::from_le_bytes([data[0], data[1], data[2], data[3]]) as usize;
    if n_docs == 0 {
        return REJECTED;
    }
    let mut pos: usize = 4;
    let mut h: u64 = mix(FNV_OFFSET, n_docs as u64);

    for _ in 0..n_docs {
        if n - pos < 4 {
            return REJECTED;
        }
        let doc_len =
            u32::from_le_bytes([data[pos], data[pos + 1], data[pos + 2], data[pos + 3]]) as usize;
        pos += 4;
        if doc_len == 0 || doc_len > n - pos {
            return REJECTED;
        }
        let blob = &data[pos..pos + doc_len];
        pos += doc_len;

        let xml_str = match std::str::from_utf8(blob) {
            Ok(s) => s,
            Err(_) => return REJECTED,
        };
        let proto = match wayrs_proto_parser::parse_protocol(xml_str) {
            Ok(p) => p,
            Err(_) => return REJECTED,
        };
        h = mix(h, doc_len as u64);
        h = fold_protocol(h, &proto);
    }

    if pos != n {
        return REJECTED;
    }
    h = mix(h, n_docs as u64);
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

use netlink_packet_core::{
    parse_i32, parse_u16, parse_u32, DoneBuffer, ErrorBuffer, NetlinkBuffer, NetlinkHeader,
    NlasIterator, Parseable,
};

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

const NLMSG_NOOP: u16 = 1;
const NLMSG_ERROR: u16 = 2;
const NLMSG_DONE: u16 = 3;
const NLMSG_OVERRUN: u16 = 4;

const RTM_NEWLINK: u16 = 16;
const RTM_NEWADDR: u16 = 20;
const RTM_NEWROUTE: u16 = 24;
const RTM_NEWNEIGH: u16 = 28;
const GENL_FAMILY_APP: u16 = 34;

#[inline]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(FNV_PRIME)
}

#[inline]
fn fold_bytes(mut h: u64, b: &[u8]) -> u64 {
    for &byte in b {
        h = (h ^ (byte as u64)).wrapping_mul(FNV_PRIME);
    }
    h
}

fn fold_nlas(mut h: u64, buf: &[u8], depth: u64) -> Option<(u64, u64)> {
    if depth > 8 {
        return None;
    }
    let iter = NlasIterator::new(buf).ok()?;
    let mut count: u64 = 0;
    for nla in iter {
        let is_nested = nla.is_nested();
        let is_net_bo = nla.is_network_byteorder();
        let val = nla.value();
        h = mix(h, nla.kind_bare() as u64);
        h = mix(h, if is_nested { 1 } else { 0 });
        h = mix(h, if is_net_bo { 1 } else { 0 });
        h = mix(h, val.len() as u64);
        count += 1;
        if is_nested {
            let (sub_h, sub_count) = fold_nlas(h, val, depth + 1)?;
            h = mix(sub_h, sub_count);
            count += sub_count;
        } else {
            h = fold_bytes(h, val);
        }
    }
    Some((h, count))
}

pub fn one_call(data: &[u8]) -> u64 {
    let n = data.len();
    let mut pos: usize = 0;
    let mut h: u64 = FNV_OFFSET;
    let mut msg_count: u64 = 0;
    let mut total_nlas: u64 = 0;

    while pos < n {
        let rem = n - pos;
        let Ok(nlbuf) = NetlinkBuffer::new(&data[pos..]) else {
            return REJECTED;
        };
        let Ok(hdr) = NetlinkHeader::parse(&nlbuf) else {
            return REJECTED;
        };
        let payload = nlbuf.payload();

        h = mix(h, hdr.length as u64);
        h = mix(h, hdr.message_type as u64);
        h = mix(h, hdr.flags as u64);
        h = mix(h, hdr.sequence_number as u64);
        h = mix(h, hdr.port_number as u64);

        match hdr.message_type {
            NLMSG_NOOP => {
                h = mix(h, 1);
                h = mix(h, payload.len() as u64);
            }
            NLMSG_ERROR => {
                let Ok(err) = ErrorBuffer::new(payload, hdr.flags) else {
                    return REJECTED;
                };
                let Ok(orig) = err.original_request() else {
                    return REJECTED;
                };
                let Ok(ext) = err.extended_ack() else {
                    return REJECTED;
                };
                h = mix(h, 2);
                h = mix(h, (err.code() as u32) as u64);
                h = mix(h, orig.len() as u64);
                h = fold_bytes(h, orig);
                h = mix(h, ext.len() as u64);
                if !ext.is_empty() {
                    let Some((nh, nc)) = fold_nlas(h, ext, 0) else {
                        return REJECTED;
                    };
                    h = mix(nh, nc);
                    total_nlas += nc;
                }
            }
            NLMSG_DONE => {
                let Ok(done) = DoneBuffer::new(payload) else {
                    return REJECTED;
                };
                let (has_code, code_u32): (u64, u64) = match done.code() {
                    Some(c) => (1, (c as u32) as u64),
                    None => (0, 0),
                };
                let ext = done.extended_ack();
                h = mix(h, 3);
                h = mix(h, has_code);
                h = mix(h, code_u32);
                h = mix(h, ext.len() as u64);
                if !ext.is_empty() {
                    let Some((nh, nc)) = fold_nlas(h, ext, 0) else {
                        return REJECTED;
                    };
                    h = mix(nh, nc);
                    total_nlas += nc;
                }
            }
            NLMSG_OVERRUN => {
                h = mix(h, 4);
                h = mix(h, payload.len() as u64);
                h = fold_bytes(h, payload);
            }
            RTM_NEWLINK => {
                if payload.len() < 16 {
                    return REJECTED;
                }
                let Ok(link_type) = parse_u16(&payload[2..4]) else {
                    return REJECTED;
                };
                let Ok(index) = parse_i32(&payload[4..8]) else {
                    return REJECTED;
                };
                let Ok(if_flags) = parse_u32(&payload[8..12]) else {
                    return REJECTED;
                };
                let Ok(change) = parse_u32(&payload[12..16]) else {
                    return REJECTED;
                };
                h = mix(h, payload[0] as u64);
                h = mix(h, payload[1] as u64);
                h = mix(h, link_type as u64);
                h = mix(h, (index as u32) as u64);
                h = mix(h, if_flags as u64);
                h = mix(h, change as u64);
                let Some((nh, nc)) = fold_nlas(h, &payload[16..], 0) else {
                    return REJECTED;
                };
                h = mix(nh, nc);
                total_nlas += nc;
            }
            RTM_NEWADDR => {
                if payload.len() < 8 {
                    return REJECTED;
                }
                let Ok(index) = parse_u32(&payload[4..8]) else {
                    return REJECTED;
                };
                h = mix(h, payload[0] as u64);
                h = mix(h, payload[1] as u64);
                h = mix(h, payload[2] as u64);
                h = mix(h, payload[3] as u64);
                h = mix(h, index as u64);
                let Some((nh, nc)) = fold_nlas(h, &payload[8..], 0) else {
                    return REJECTED;
                };
                h = mix(nh, nc);
                total_nlas += nc;
            }
            RTM_NEWROUTE => {
                if payload.len() < 12 {
                    return REJECTED;
                }
                let Ok(rt_flags) = parse_u32(&payload[8..12]) else {
                    return REJECTED;
                };
                for &b in &payload[..8] {
                    h = mix(h, b as u64);
                }
                h = mix(h, rt_flags as u64);
                let Some((nh, nc)) = fold_nlas(h, &payload[12..], 0) else {
                    return REJECTED;
                };
                h = mix(nh, nc);
                total_nlas += nc;
            }
            RTM_NEWNEIGH => {
                if payload.len() < 12 {
                    return REJECTED;
                }
                let Ok(pad2) = parse_u16(&payload[2..4]) else {
                    return REJECTED;
                };
                let Ok(ifindex) = parse_i32(&payload[4..8]) else {
                    return REJECTED;
                };
                let Ok(state) = parse_u16(&payload[8..10]) else {
                    return REJECTED;
                };
                h = mix(h, payload[0] as u64);
                h = mix(h, payload[1] as u64);
                h = mix(h, pad2 as u64);
                h = mix(h, (ifindex as u32) as u64);
                h = mix(h, state as u64);
                h = mix(h, payload[10] as u64);
                h = mix(h, payload[11] as u64);
                let Some((nh, nc)) = fold_nlas(h, &payload[12..], 0) else {
                    return REJECTED;
                };
                h = mix(nh, nc);
                total_nlas += nc;
            }
            GENL_FAMILY_APP => {
                if payload.len() < 4 {
                    return REJECTED;
                }
                let Ok(reserved) = parse_u16(&payload[2..4]) else {
                    return REJECTED;
                };
                h = mix(h, payload[0] as u64);
                h = mix(h, payload[1] as u64);
                h = mix(h, reserved as u64);
                let Some((nh, nc)) = fold_nlas(h, &payload[4..], 0) else {
                    return REJECTED;
                };
                h = mix(nh, nc);
                total_nlas += nc;
            }
            _ => return REJECTED,
        }

        msg_count += 1;
        let msg_len = hdr.length as usize;
        let Some(aligned_raw) = msg_len.checked_add(3) else {
            return REJECTED;
        };
        let step = aligned_raw & !3;
        if step <= rem {
            pos += step;
        } else if msg_len == rem {
            pos = n;
        } else {
            return REJECTED;
        }
    }

    if msg_count == 0 {
        return REJECTED;
    }
    h = mix(h, msg_count);
    h = mix(h, total_nlas);
    if h == REJECTED {
        h ^ 1
    } else {
        h
    }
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

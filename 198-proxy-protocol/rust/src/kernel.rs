use ppp::{v1, v2, HeaderResult};

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

#[inline(always)]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(FNV_PRIME)
}

#[inline(always)]
fn mix_bytes(mut h: u64, bs: &[u8]) -> u64 {
    for &b in bs {
        h = mix(h, b as u64);
    }
    h
}

pub fn one_call(data: &[u8]) -> u64 {
    let n = data.len();
    let mut pos: usize = 0;
    let mut h: u64 = FNV_OFFSET;
    let mut hdr_count: u64 = 0;
    let mut tlv_total: u64 = 0;

    while pos < n {
        match HeaderResult::parse(&data[pos..]) {
            HeaderResult::V1(Ok(v1_hdr)) => {
                let consumed = v1_hdr.header.len();
                h = mix(h, 1);
                h = mix(h, consumed as u64);
                match v1_hdr.addresses {
                    v1::Addresses::Unknown => {
                        h = mix(h, 0);
                    }
                    v1::Addresses::Tcp4(a) => {
                        h = mix(h, 1);
                        h = mix_bytes(h, &a.source_address.octets());
                        h = mix_bytes(h, &a.destination_address.octets());
                        h = mix(h, a.source_port as u64);
                        h = mix(h, a.destination_port as u64);
                    }
                    v1::Addresses::Tcp6(a) => {
                        h = mix(h, 2);
                        h = mix_bytes(h, &a.source_address.octets());
                        h = mix_bytes(h, &a.destination_address.octets());
                        h = mix(h, a.source_port as u64);
                        h = mix(h, a.destination_port as u64);
                    }
                }
                pos += consumed;
                hdr_count += 1;
            }
            HeaderResult::V2(Ok(v2_hdr)) => {
                let consumed = v2_hdr.len();
                h = mix(h, 2);
                h = mix(h, consumed as u64);
                let cmd_tag: u64 = match v2_hdr.command {
                    v2::Command::Local => 0,
                    v2::Command::Proxy => 1,
                };
                let fam_tag: u64 = match v2_hdr.address_family() {
                    v2::AddressFamily::Unspecified => 0,
                    v2::AddressFamily::IPv4 => 1,
                    v2::AddressFamily::IPv6 => 2,
                    v2::AddressFamily::Unix => 3,
                };
                let proto_tag: u64 = match v2_hdr.protocol {
                    v2::Protocol::Unspecified => 0,
                    v2::Protocol::Stream => 1,
                    v2::Protocol::Datagram => 2,
                };
                h = mix(h, cmd_tag);
                h = mix(h, fam_tag);
                h = mix(h, proto_tag);

                match v2_hdr.addresses {
                    v2::Addresses::Unspecified => {}
                    v2::Addresses::IPv4(a) => {
                        h = mix_bytes(h, &a.source_address.octets());
                        h = mix_bytes(h, &a.destination_address.octets());
                        h = mix(h, a.source_port as u64);
                        h = mix(h, a.destination_port as u64);
                    }
                    v2::Addresses::IPv6(a) => {
                        h = mix_bytes(h, &a.source_address.octets());
                        h = mix_bytes(h, &a.destination_address.octets());
                        h = mix(h, a.source_port as u64);
                        h = mix(h, a.destination_port as u64);
                    }
                    v2::Addresses::Unix(u) => {
                        h = mix_bytes(h, &u.source);
                        h = mix_bytes(h, &u.destination);
                    }
                }

                let mut tlv_count: u64 = 0;
                for tlv_res in v2_hdr.tlvs() {
                    let tlv = match tlv_res {
                        Ok(t) => t,
                        Err(_) => return REJECTED,
                    };
                    let val = tlv.value.as_ref();
                    h = mix(h, tlv.kind as u64);
                    h = mix(h, val.len() as u64);
                    h = mix_bytes(h, val);
                    tlv_count += 1;
                }
                h = mix(h, tlv_count);
                tlv_total += tlv_count;
                pos += consumed;
                hdr_count += 1;
            }
            HeaderResult::V1(Err(_)) | HeaderResult::V2(Err(_)) => return REJECTED,
        }
    }

    if hdr_count == 0 {
        return REJECTED;
    }
    h = mix(h, hdr_count);
    h = mix(h, tlv_total);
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

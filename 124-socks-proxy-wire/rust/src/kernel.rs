use ppp::v1;
use ppp::v2;
use ppp::HeaderResult;

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

const PP2_TYPE_CRC32C: u8 = 0x03;
const PP2_TYPE_SSL: u8 = 0x20;
const CRC32C_POLY: u32 = 0x82f6_3b78;

const fn make_crc32c_table() -> [u32; 256] {
    let mut table = [0u32; 256];
    let mut i = 0usize;
    while i < 256 {
        let mut c = i as u32;
        let mut j = 0;
        while j < 8 {
            if (c & 1) != 0 {
                c = (c >> 1) ^ CRC32C_POLY;
            } else {
                c >>= 1;
            }
            j += 1;
        }
        table[i] = c;
        i += 1;
    }
    table
}

const CRC32C_TABLE: [u32; 256] = make_crc32c_table();

#[inline]
fn crc32c_update(mut crc: u32, data: &[u8]) -> u32 {
    for &b in data {
        crc = CRC32C_TABLE[((crc ^ (b as u32)) & 0xff) as usize] ^ (crc >> 8);
    }
    crc
}

#[inline]
fn compute_v2_crc32c(pkt: &[u8], val_offset: usize) -> u32 {
    let mut c = 0xffff_ffffu32;
    c = crc32c_update(c, &pkt[..val_offset]);
    c = crc32c_update(c, &[0u8; 4]);
    c = crc32c_update(c, &pkt[val_offset + 4..]);
    c ^ 0xffff_ffffu32
}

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

pub fn one_call(data: &[u8]) -> u64 {
    let n = data.len();
    let mut pos: usize = 0;
    let mut count: u64 = 0;
    let mut h: u64 = FNV_OFFSET;

    while pos < n {
        if n - pos < 2 {
            return REJECTED;
        }
        let pkt_len = u16::from_be_bytes([data[pos], data[pos + 1]]) as usize;
        pos += 2;
        if pkt_len == 0 || n - pos < pkt_len {
            return REJECTED;
        }
        let pkt = &data[pos..pos + pkt_len];
        pos += pkt_len;

        match HeaderResult::parse(pkt) {
            HeaderResult::V1(Ok(h1)) => {
                if h1.header.len() != pkt_len {
                    return REJECTED;
                }
                h = mix(h, 1);
                h = mix(h, pkt_len as u64);
                match h1.addresses {
                    v1::Addresses::Unknown => {
                        h = mix(h, 0);
                    }
                    v1::Addresses::Tcp4(ip) => {
                        h = mix(h, 1);
                        h = fold_bytes(h, &ip.source_address.octets());
                        h = fold_bytes(h, &ip.destination_address.octets());
                        h = mix(h, ip.source_port as u64);
                        h = mix(h, ip.destination_port as u64);
                    }
                    v1::Addresses::Tcp6(ip) => {
                        h = mix(h, 2);
                        h = fold_bytes(h, &ip.source_address.octets());
                        h = fold_bytes(h, &ip.destination_address.octets());
                        h = mix(h, ip.source_port as u64);
                        h = mix(h, ip.destination_port as u64);
                    }
                }
            }
            HeaderResult::V2(Ok(h2)) => {
                if h2.len() != pkt_len {
                    return REJECTED;
                }
                h = mix(h, 2);
                h = mix(h, pkt_len as u64);
                h = mix(h, (h2.command as u8) as u64);
                h = mix(h, (h2.address_family() as u8) as u64);
                h = mix(h, (h2.protocol as u8) as u64);
                match &h2.addresses {
                    v2::Addresses::Unspecified => {
                        h = mix(h, 0);
                    }
                    v2::Addresses::IPv4(ip) => {
                        h = mix(h, 1);
                        h = fold_bytes(h, &ip.source_address.octets());
                        h = fold_bytes(h, &ip.destination_address.octets());
                        h = mix(h, ip.source_port as u64);
                        h = mix(h, ip.destination_port as u64);
                    }
                    v2::Addresses::IPv6(ip) => {
                        h = mix(h, 2);
                        h = fold_bytes(h, &ip.source_address.octets());
                        h = fold_bytes(h, &ip.destination_address.octets());
                        h = mix(h, ip.source_port as u64);
                        h = mix(h, ip.destination_port as u64);
                    }
                    v2::Addresses::Unix(u) => {
                        h = mix(h, 3);
                        h = fold_bytes(h, &u.source);
                        h = fold_bytes(h, &u.destination);
                    }
                }

                let mut tlv_cursor: usize = 16 + h2.addresses.len();
                let mut tlv_count: u64 = 0;
                for tlv_res in h2.tlvs() {
                    let Ok(tlv) = tlv_res else {
                        return REJECTED;
                    };
                    let val = tlv.value.as_ref();
                    let val_offset = tlv_cursor + 3;
                    tlv_cursor += 3 + val.len();

                    h = mix(h, tlv.kind as u64);
                    h = mix(h, val.len() as u64);
                    h = fold_bytes(h, val);

                    if tlv.kind == PP2_TYPE_CRC32C {
                        if val.len() != 4 || val_offset + 4 > pkt_len {
                            return REJECTED;
                        }
                        let expected = u32::from_be_bytes([val[0], val[1], val[2], val[3]]);
                        let actual = compute_v2_crc32c(pkt, val_offset);
                        if expected != actual {
                            return REJECTED;
                        }
                        h = mix(h, actual as u64);
                    } else if tlv.kind == PP2_TYPE_SSL {
                        if val.len() < 5 {
                            return REJECTED;
                        }
                        let client = val[0];
                        let verify = u32::from_be_bytes([val[1], val[2], val[3], val[4]]);
                        h = mix(h, client as u64);
                        h = mix(h, verify as u64);
                        let mut sub_count: u64 = 0;
                        for sub_res in v2::TypeLengthValues::from(&val[5..]) {
                            let Ok(sub) = sub_res else {
                                return REJECTED;
                            };
                            let sval = sub.value.as_ref();
                            h = mix(h, sub.kind as u64);
                            h = mix(h, sval.len() as u64);
                            h = fold_bytes(h, sval);
                            sub_count += 1;
                        }
                        h = mix(h, sub_count);
                    }
                    tlv_count += 1;
                }
                h = mix(h, tlv_count);
            }
            _ => return REJECTED,
        }
        count += 1;
    }

    if count == 0 {
        return REJECTED;
    }
    mix(h, count)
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

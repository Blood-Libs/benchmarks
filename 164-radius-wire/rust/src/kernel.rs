use std::net::Ipv4Addr;

use radius::core::code::Code;
use radius::core::packet::Packet;
use radius::core::{rfc2865, rfc2866, rfc2869};

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

const SHARED_SECRET: &[u8] = b"blood-radius-bench-secret-2026";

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
fn fold_str_avps(mut h: u64, atype: u8, vals: &[String], cnt: &mut u64) -> u64 {
    for s in vals {
        let b = s.as_bytes();
        h = mix(h, atype as u64);
        h = mix(h, b.len() as u64);
        h = fold_bytes(h, b);
        *cnt += 1;
    }
    h
}

#[inline(always)]
fn fold_bytes_avps(mut h: u64, atype: u8, vals: &[Vec<u8>], cnt: &mut u64) -> u64 {
    for b in vals {
        h = mix(h, atype as u64);
        h = mix(h, b.len() as u64);
        h = fold_bytes(h, b);
        *cnt += 1;
    }
    h
}

#[inline(always)]
fn fold_ipv4_avps(mut h: u64, atype: u8, vals: &[Ipv4Addr], cnt: &mut u64) -> u64 {
    for ip in vals {
        h = mix(h, atype as u64);
        h = fold_bytes(h, &ip.octets());
        *cnt += 1;
    }
    h
}

#[inline(always)]
fn fold_u32_avps(mut h: u64, atype: u8, vals: &[u32], cnt: &mut u64) -> u64 {
    for &v in vals {
        h = mix(h, atype as u64);
        h = mix(h, v as u64);
        *cnt += 1;
    }
    h
}

fn fold_vsa_avps(mut h: u64, pkt: &Packet, cnt: &mut u64) -> Option<u64> {
    for avp in pkt.lookup_all(rfc2865::VENDOR_SPECIFIC_TYPE) {
        let raw = avp.encode_bytes();
        if raw.len() < 4 {
            return None;
        }
        let vendor_id = u32::from_be_bytes([raw[0], raw[1], raw[2], raw[3]]);
        h = mix(h, rfc2865::VENDOR_SPECIFIC_TYPE as u64);
        h = mix(h, vendor_id as u64);

        let mut p: usize = 4;
        let mut sub_cnt: u64 = 0;
        while p < raw.len() {
            if raw.len() - p < 2 {
                return None;
            }
            let vtype = raw[p];
            let vlen = raw[p + 1] as usize;
            if vlen < 2 || p + vlen > raw.len() {
                return None;
            }
            let sval = &raw[p + 2..p + vlen];
            h = mix(h, vtype as u64);
            h = mix(h, sval.len() as u64);
            h = fold_bytes(h, sval);
            p += vlen;
            sub_cnt += 1;
        }
        h = mix(h, sub_cnt);
        *cnt += 1;
    }
    Some(h)
}

fn one_call_opt(data: &[u8]) -> Option<u64> {
    let n = data.len();
    let mut pos: usize = 0;
    let mut h: u64 = FNV_OFFSET;
    let mut last_req: Option<&[u8]> = None;

    let mut c_req: u64 = 0;
    let mut c_acc: u64 = 0;
    let mut c_acct: u64 = 0;
    let mut c_coa: u64 = 0;

    while pos < n {
        if n - pos < 2 {
            return None;
        }
        let plen = u16::from_be_bytes([data[pos], data[pos + 1]]) as usize;
        pos += 2;
        if !(20..=4096).contains(&plen) || plen > n - pos {
            return None;
        }
        let pkt_bytes = &data[pos..pos + plen];
        pos += plen;

        let hdr_len = u16::from_be_bytes([pkt_bytes[2], pkt_bytes[3]]) as usize;
        if hdr_len != plen {
            return None;
        }

        let pkt = Packet::decode(pkt_bytes, SHARED_SECRET).ok()?;
        let code = pkt.get_code();
        let code_u8 = code as u8;

        h = mix(h, plen as u64);
        h = mix(h, code_u8 as u64);
        h = mix(h, pkt.get_identifier() as u64);
        h = fold_bytes(h, pkt.get_authenticator());

        let mut avp_count: u64 = 0;
        match code {
            Code::AccessRequest => {
                if !Packet::is_authentic_request(pkt_bytes, SHARED_SECRET) {
                    return None;
                }
                last_req = Some(pkt_bytes);
                h = mix(h, 1);
                c_req += 1;

                // Strictly ascending AVP types: 1, 2, 4, 5, 6, 7, [24], 30, 31, 32, 61, 77, 80, 87
                h = fold_str_avps(h, 1, &rfc2865::lookup_all_user_name(&pkt).ok()?, &mut avp_count);
                h = fold_bytes_avps(h, 2, &rfc2865::lookup_all_user_password(&pkt).ok()?, &mut avp_count);
                h = fold_ipv4_avps(h, 4, &rfc2865::lookup_all_nas_ip_address(&pkt).ok()?, &mut avp_count);
                h = fold_u32_avps(h, 5, &rfc2865::lookup_all_nas_port(&pkt).ok()?, &mut avp_count);
                h = fold_u32_avps(h, 6, &rfc2865::lookup_all_service_type(&pkt).ok()?, &mut avp_count);
                h = fold_u32_avps(h, 7, &rfc2865::lookup_all_framed_protocol(&pkt).ok()?, &mut avp_count);
                h = fold_bytes_avps(h, 24, &rfc2865::lookup_all_state(&pkt), &mut avp_count);
                h = fold_str_avps(h, 30, &rfc2865::lookup_all_called_station_id(&pkt).ok()?, &mut avp_count);
                h = fold_str_avps(h, 31, &rfc2865::lookup_all_calling_station_id(&pkt).ok()?, &mut avp_count);
                h = fold_str_avps(h, 32, &rfc2865::lookup_all_nas_identifier(&pkt).ok()?, &mut avp_count);
                h = fold_u32_avps(h, 61, &rfc2865::lookup_all_nas_port_type(&pkt).ok()?, &mut avp_count);
                h = fold_str_avps(h, 77, &rfc2869::lookup_all_connect_info(&pkt).ok()?, &mut avp_count);
                h = fold_bytes_avps(h, 80, &rfc2869::lookup_all_message_authenticator(&pkt), &mut avp_count);
                h = fold_str_avps(h, 87, &rfc2869::lookup_all_nas_port_id(&pkt).ok()?, &mut avp_count);
            }
            Code::AccessAccept => {
                let req_bytes = last_req?;
                if !Packet::is_authentic_response(pkt_bytes, req_bytes, SHARED_SECRET) {
                    return None;
                }
                h = mix(h, 2);
                c_acc += 1;

                // Strictly ascending AVP types: 6, 7, 8, 9, 12, 18, 22, 25, 26, 27, 28, 80, 85, 88
                h = fold_u32_avps(h, 6, &rfc2865::lookup_all_service_type(&pkt).ok()?, &mut avp_count);
                h = fold_u32_avps(h, 7, &rfc2865::lookup_all_framed_protocol(&pkt).ok()?, &mut avp_count);
                h = fold_ipv4_avps(h, 8, &rfc2865::lookup_all_framed_ip_address(&pkt).ok()?, &mut avp_count);
                h = fold_ipv4_avps(h, 9, &rfc2865::lookup_all_framed_ip_netmask(&pkt).ok()?, &mut avp_count);
                h = fold_u32_avps(h, 12, &rfc2865::lookup_all_framed_mtu(&pkt).ok()?, &mut avp_count);
                h = fold_str_avps(h, 18, &rfc2865::lookup_all_reply_message(&pkt).ok()?, &mut avp_count);
                h = fold_str_avps(h, 22, &rfc2865::lookup_all_framed_route(&pkt).ok()?, &mut avp_count);
                h = fold_bytes_avps(h, 25, &rfc2865::lookup_all_class(&pkt), &mut avp_count);
                h = fold_vsa_avps(h, &pkt, &mut avp_count)?;
                h = fold_u32_avps(h, 27, &rfc2865::lookup_all_session_timeout(&pkt).ok()?, &mut avp_count);
                h = fold_u32_avps(h, 28, &rfc2865::lookup_all_idle_timeout(&pkt).ok()?, &mut avp_count);
                h = fold_bytes_avps(h, 80, &rfc2869::lookup_all_message_authenticator(&pkt), &mut avp_count);
                h = fold_u32_avps(h, 85, &rfc2869::lookup_all_acct_interim_interval(&pkt).ok()?, &mut avp_count);
                h = fold_str_avps(h, 88, &rfc2869::lookup_all_framed_pool(&pkt).ok()?, &mut avp_count);
            }
            Code::AccountingRequest => {
                if !Packet::is_authentic_request(pkt_bytes, SHARED_SECRET) {
                    return None;
                }
                h = mix(h, 4);
                c_acct += 1;

                // Strictly ascending AVP types:
                // 1, 4, 5, 8, 25, 30, 31, 32, 40, 41, 42, 43, 44, 45, 46, 47, 48, [49], 52, 53, 55, 61, 87
                h = fold_str_avps(h, 1, &rfc2865::lookup_all_user_name(&pkt).ok()?, &mut avp_count);
                h = fold_ipv4_avps(h, 4, &rfc2865::lookup_all_nas_ip_address(&pkt).ok()?, &mut avp_count);
                h = fold_u32_avps(h, 5, &rfc2865::lookup_all_nas_port(&pkt).ok()?, &mut avp_count);
                h = fold_ipv4_avps(h, 8, &rfc2865::lookup_all_framed_ip_address(&pkt).ok()?, &mut avp_count);
                h = fold_bytes_avps(h, 25, &rfc2865::lookup_all_class(&pkt), &mut avp_count);
                h = fold_str_avps(h, 30, &rfc2865::lookup_all_called_station_id(&pkt).ok()?, &mut avp_count);
                h = fold_str_avps(h, 31, &rfc2865::lookup_all_calling_station_id(&pkt).ok()?, &mut avp_count);
                h = fold_str_avps(h, 32, &rfc2865::lookup_all_nas_identifier(&pkt).ok()?, &mut avp_count);
                h = fold_u32_avps(h, 40, &rfc2866::lookup_all_acct_status_type(&pkt).ok()?, &mut avp_count);
                h = fold_u32_avps(h, 41, &rfc2866::lookup_all_acct_delay_time(&pkt).ok()?, &mut avp_count);
                h = fold_u32_avps(h, 42, &rfc2866::lookup_all_acct_input_octets(&pkt).ok()?, &mut avp_count);
                h = fold_u32_avps(h, 43, &rfc2866::lookup_all_acct_output_octets(&pkt).ok()?, &mut avp_count);
                h = fold_str_avps(h, 44, &rfc2866::lookup_all_acct_session_id(&pkt).ok()?, &mut avp_count);
                h = fold_u32_avps(h, 45, &rfc2866::lookup_all_acct_authentic(&pkt).ok()?, &mut avp_count);
                h = fold_u32_avps(h, 46, &rfc2866::lookup_all_acct_session_time(&pkt).ok()?, &mut avp_count);
                h = fold_u32_avps(h, 47, &rfc2866::lookup_all_acct_input_packets(&pkt).ok()?, &mut avp_count);
                h = fold_u32_avps(h, 48, &rfc2866::lookup_all_acct_output_packets(&pkt).ok()?, &mut avp_count);
                h = fold_u32_avps(h, 49, &rfc2866::lookup_all_acct_terminate_cause(&pkt).ok()?, &mut avp_count);
                h = fold_str_avps(h, 50, &rfc2866::lookup_all_acct_multi_session_id(&pkt).ok()?, &mut avp_count);
                h = fold_u32_avps(h, 52, &rfc2869::lookup_all_acct_input_gigawords(&pkt).ok()?, &mut avp_count);
                h = fold_u32_avps(h, 53, &rfc2869::lookup_all_acct_output_gigawords(&pkt).ok()?, &mut avp_count);
                for dt in rfc2869::lookup_all_event_timestamp(&pkt).ok()? {
                    h = mix(h, 55);
                    h = mix(h, (dt.timestamp() as u32) as u64);
                    avp_count += 1;
                }
                h = fold_u32_avps(h, 61, &rfc2865::lookup_all_nas_port_type(&pkt).ok()?, &mut avp_count);
                h = fold_str_avps(h, 77, &rfc2869::lookup_all_connect_info(&pkt).ok()?, &mut avp_count);
                h = fold_str_avps(h, 87, &rfc2869::lookup_all_nas_port_id(&pkt).ok()?, &mut avp_count);
            }
            Code::CoARequest => {
                if !Packet::is_authentic_request(pkt_bytes, SHARED_SECRET) {
                    return None;
                }
                h = mix(h, 43);
                c_coa += 1;

                // Strictly ascending AVP types: 1, 4, 8, 11, 25, 26, 27, 28, 32, 44, 55, 87
                h = fold_str_avps(h, 1, &rfc2865::lookup_all_user_name(&pkt).ok()?, &mut avp_count);
                h = fold_ipv4_avps(h, 4, &rfc2865::lookup_all_nas_ip_address(&pkt).ok()?, &mut avp_count);
                h = fold_ipv4_avps(h, 8, &rfc2865::lookup_all_framed_ip_address(&pkt).ok()?, &mut avp_count);
                h = fold_str_avps(h, 11, &rfc2865::lookup_all_filter_id(&pkt).ok()?, &mut avp_count);
                h = fold_bytes_avps(h, 25, &rfc2865::lookup_all_class(&pkt), &mut avp_count);
                h = fold_vsa_avps(h, &pkt, &mut avp_count)?;
                h = fold_u32_avps(h, 27, &rfc2865::lookup_all_session_timeout(&pkt).ok()?, &mut avp_count);
                h = fold_u32_avps(h, 28, &rfc2865::lookup_all_idle_timeout(&pkt).ok()?, &mut avp_count);
                h = fold_str_avps(h, 32, &rfc2865::lookup_all_nas_identifier(&pkt).ok()?, &mut avp_count);
                h = fold_str_avps(h, 44, &rfc2866::lookup_all_acct_session_id(&pkt).ok()?, &mut avp_count);
                for dt in rfc2869::lookup_all_event_timestamp(&pkt).ok()? {
                    h = mix(h, 55);
                    h = mix(h, (dt.timestamp() as u32) as u64);
                    avp_count += 1;
                }
                h = fold_str_avps(h, 87, &rfc2869::lookup_all_nas_port_id(&pkt).ok()?, &mut avp_count);
            }
            _ => return None,
        }
        h = mix(h, avp_count);
    }

    let total = c_req + c_acc + c_acct + c_coa;
    if total == 0 {
        return None;
    }
    h = mix(h, c_req);
    h = mix(h, c_acc);
    h = mix(h, c_acct);
    h = mix(h, c_coa);
    h = mix(h, total);
    Some(if h == REJECTED { h ^ 1 } else { h })
}

pub fn one_call(data: &[u8]) -> u64 {
    one_call_opt(data).unwrap_or(REJECTED)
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

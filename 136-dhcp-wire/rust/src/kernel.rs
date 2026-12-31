use std::net::Ipv6Addr;

use dhcproto::{Decodable, v4, v6};

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
pub const REJECTED: u64 = 0xdead_beef_dead_beef;

#[inline(always)]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(FNV_PRIME)
}

#[inline(always)]
fn fold_bytes(mut h: u64, b: &[u8]) -> u64 {
    for &x in b {
        h = (h ^ (x as u64)).wrapping_mul(FNV_PRIME);
    }
    h
}

#[inline(always)]
fn fold_ipv6(mut h: u64, ip: Ipv6Addr) -> u64 {
    let oct = ip.octets();
    let hi = u64::from_be_bytes([
        oct[0], oct[1], oct[2], oct[3], oct[4], oct[5], oct[6], oct[7],
    ]);
    let lo = u64::from_be_bytes([
        oct[8], oct[9], oct[10], oct[11], oct[12], oct[13], oct[14], oct[15],
    ]);
    h = mix(h, hi);
    mix(h, lo)
}

fn fold_v4_packet(mut h: u64, pkt: &[u8]) -> Option<u64> {
    if pkt.len() < 240 || pkt[236..240] != v4::MAGIC {
        return None;
    }
    let msg = v4::Message::from_bytes(pkt).ok()?;
    if msg.hlen() > 16 {
        return None;
    }
    h = mix(h, u8::from(msg.opcode()) as u64);
    h = mix(h, u8::from(msg.htype()) as u64);
    h = mix(h, msg.hlen() as u64);
    h = mix(h, msg.hops() as u64);
    h = mix(h, msg.xid() as u64);
    h = mix(h, msg.secs() as u64);
    h = mix(h, u16::from(msg.flags()) as u64);
    h = mix(h, u32::from(msg.ciaddr()) as u64);
    h = mix(h, u32::from(msg.yiaddr()) as u64);
    h = mix(h, u32::from(msg.siaddr()) as u64);
    h = mix(h, u32::from(msg.giaddr()) as u64);
    let ch = msg.chaddr();
    h = mix(h, ch.len() as u64);
    h = fold_bytes(h, ch);

    let mut opt_count: u64 = 0;
    for (code, opt) in msg.opts().iter() {
        h = mix(h, u8::from(*code) as u64);
        match opt {
            v4::DhcpOption::SubnetMask(ip)
            | v4::DhcpOption::BroadcastAddr(ip)
            | v4::DhcpOption::RequestedIpAddress(ip)
            | v4::DhcpOption::ServerIdentifier(ip) => {
                h = mix(h, u32::from(*ip) as u64);
            }
            v4::DhcpOption::Router(ips)
            | v4::DhcpOption::DomainNameServer(ips)
            | v4::DhcpOption::NtpServers(ips) => {
                h = mix(h, ips.len() as u64);
                for ip in ips {
                    h = mix(h, u32::from(*ip) as u64);
                }
            }
            v4::DhcpOption::Hostname(s) | v4::DhcpOption::DomainName(s) => {
                let b = s.as_bytes();
                h = mix(h, b.len() as u64);
                h = fold_bytes(h, b);
            }
            v4::DhcpOption::AddressLeaseTime(v)
            | v4::DhcpOption::Renewal(v)
            | v4::DhcpOption::Rebinding(v) => {
                h = mix(h, *v as u64);
            }
            v4::DhcpOption::MessageType(mt) => {
                h = mix(h, u8::from(*mt) as u64);
            }
            v4::DhcpOption::ParameterRequestList(codes) => {
                h = mix(h, codes.len() as u64);
                for c in codes {
                    h = mix(h, u8::from(*c) as u64);
                }
            }
            v4::DhcpOption::MaxMessageSize(v) => {
                h = mix(h, *v as u64);
            }
            v4::DhcpOption::ClassIdentifier(b) | v4::DhcpOption::ClientIdentifier(b) => {
                h = mix(h, b.len() as u64);
                h = fold_bytes(h, b);
            }
            v4::DhcpOption::RelayAgentInformation(rai) => {
                let mut sub_count: u64 = 0;
                for (scode, sub) in rai.iter() {
                    h = mix(h, u8::from(*scode) as u64);
                    match sub {
                        v4::relay::RelayInfo::AgentCircuitId(b)
                        | v4::relay::RelayInfo::AgentRemoteId(b) => {
                            h = mix(h, b.len() as u64);
                            h = fold_bytes(h, b);
                        }
                        v4::relay::RelayInfo::LinkSelection(ip) => {
                            h = mix(h, u32::from(*ip) as u64);
                        }
                        _ => return None,
                    }
                    sub_count += 1;
                }
                h = mix(h, sub_count);
            }
            _ => return None,
        }
        opt_count += 1;
    }
    Some(mix(h, opt_count))
}

fn fold_v6_packet(mut h: u64, pkt: &[u8]) -> Option<u64> {
    let msg = v6::Message::from_bytes(pkt).ok()?;
    h = mix(h, u8::from(msg.msg_type()) as u64);
    h = mix(h, msg.xid_num() as u64);

    let mut opt_count: u64 = 0;
    for opt in msg.opts().iter() {
        let code_u16: u16 = u16::from(v6::OptionCode::from(opt));
        h = mix(h, code_u16 as u64);
        match opt {
            v6::DhcpOption::ClientId(b) | v6::DhcpOption::ServerId(b) => {
                h = mix(h, b.len() as u64);
                h = fold_bytes(h, b);
            }
            v6::DhcpOption::IANA(ia) => {
                h = mix(h, ia.id as u64);
                h = mix(h, ia.t1 as u64);
                h = mix(h, ia.t2 as u64);
                let mut scount: u64 = 0;
                for sub in ia.opts.iter() {
                    let scode: u16 = u16::from(v6::OptionCode::from(sub));
                    h = mix(h, scode as u64);
                    match sub {
                        v6::DhcpOption::IAAddr(aa) => {
                            h = fold_ipv6(h, aa.addr);
                            h = mix(h, aa.preferred_life as u64);
                            h = mix(h, aa.valid_life as u64);
                        }
                        v6::DhcpOption::StatusCode(sc) => {
                            h = mix(h, u16::from(sc.status) as u64);
                            let mb = sc.msg.as_bytes();
                            h = mix(h, mb.len() as u64);
                            h = fold_bytes(h, mb);
                        }
                        _ => return None,
                    }
                    scount += 1;
                }
                h = mix(h, scount);
            }
            v6::DhcpOption::ORO(oro) => {
                h = mix(h, oro.opts.len() as u64);
                for c in &oro.opts {
                    h = mix(h, u16::from(*c) as u64);
                }
            }
            v6::DhcpOption::Preference(p) => {
                h = mix(h, *p as u64);
            }
            v6::DhcpOption::ElapsedTime(e) => {
                h = mix(h, *e as u64);
            }
            v6::DhcpOption::StatusCode(sc) => {
                h = mix(h, u16::from(sc.status) as u64);
                let mb = sc.msg.as_bytes();
                h = mix(h, mb.len() as u64);
                h = fold_bytes(h, mb);
            }
            v6::DhcpOption::RapidCommit => {
                h = mix(h, 1);
            }
            v6::DhcpOption::DomainNameServers(addrs) => {
                h = mix(h, addrs.len() as u64);
                for &ip in addrs {
                    h = fold_ipv6(h, ip);
                }
            }
            v6::DhcpOption::IAPD(pd) => {
                h = mix(h, pd.id as u64);
                h = mix(h, pd.t1 as u64);
                h = mix(h, pd.t2 as u64);
                let mut scount: u64 = 0;
                for sub in pd.opts.iter() {
                    let scode: u16 = u16::from(v6::OptionCode::from(sub));
                    h = mix(h, scode as u64);
                    match sub {
                        v6::DhcpOption::StatusCode(sc) => {
                            h = mix(h, u16::from(sc.status) as u64);
                            let mb = sc.msg.as_bytes();
                            h = mix(h, mb.len() as u64);
                            h = fold_bytes(h, mb);
                        }
                        v6::DhcpOption::IAPrefix(pf) => {
                            h = mix(h, pf.preferred_lifetime as u64);
                            h = mix(h, pf.valid_lifetime as u64);
                            h = mix(h, pf.prefix_len as u64);
                            h = fold_ipv6(h, pf.prefix_ip);
                        }
                        _ => return None,
                    }
                    scount += 1;
                }
                h = mix(h, scount);
            }
            _ => return None,
        }
        opt_count += 1;
    }
    Some(mix(h, opt_count))
}

fn one_call_inner(data: &[u8]) -> Option<u64> {
    let n = data.len();
    let mut pos: usize = 0;
    let mut count: u64 = 0;
    let mut h: u64 = FNV_OFFSET;

    while pos < n {
        if n - pos < 3 {
            return None;
        }
        let tag = data[pos];
        let plen = u16::from_be_bytes([data[pos + 1], data[pos + 2]]) as usize;
        pos += 3;
        if plen == 0 || n - pos < plen {
            return None;
        }
        let pkt = &data[pos..pos + plen];
        pos += plen;

        h = mix(h, tag as u64);
        h = mix(h, plen as u64);
        h = match tag {
            4 => fold_v4_packet(h, pkt)?,
            6 => fold_v6_packet(h, pkt)?,
            _ => return None,
        };
        count += 1;
    }

    if count == 0 {
        return None;
    }
    Some(mix(h, count))
}

pub fn one_call(data: &[u8]) -> u64 {
    one_call_inner(data).unwrap_or(REJECTED)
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

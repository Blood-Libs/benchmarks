use someip_parse::sd::{SdEntrySlice, SdOptionSlice, SdSlice};
use someip_parse::SomeipMsgsIterator;

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

#[inline(always)]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(FNV_PRIME)
}

#[inline(always)]
fn fold_bytes(mut h: u64, bytes: &[u8]) -> u64 {
    for &b in bytes {
        h = (h ^ (b as u64)).wrapping_mul(FNV_PRIME);
    }
    h
}

#[inline(always)]
fn fold_sd_option(mut h: u64, opt: SdOptionSlice<'_>) -> u64 {
    match opt {
        SdOptionSlice::Configuration(c) => {
            let cfg = c.configuration_string();
            h = mix(h, 0x01);
            h = mix(h, if c.discardable() { 1 } else { 0 });
            h = mix(h, cfg.len() as u64);
            fold_bytes(h, cfg)
        }
        SdOptionSlice::LoadBalancing(lb) => {
            h = mix(h, 0x02);
            h = mix(h, if lb.discardable() { 1 } else { 0 });
            h = mix(h, lb.priority() as u64);
            mix(h, lb.weight() as u64)
        }
        SdOptionSlice::Ipv4Endpoint(ep) => {
            let addr = ep.ipv4_address();
            h = mix(h, 0x04);
            h = fold_bytes(h, &addr);
            h = mix(h, u8::from(ep.transport_protocol()) as u64);
            mix(h, ep.port() as u64)
        }
        SdOptionSlice::Ipv6Endpoint(ep) => {
            let addr = ep.ipv6_address();
            h = mix(h, 0x06);
            h = fold_bytes(h, &addr);
            h = mix(h, u8::from(ep.transport_protocol()) as u64);
            mix(h, ep.port() as u64)
        }
        SdOptionSlice::Ipv4Multicast(mc) => {
            let addr = mc.ipv4_address();
            h = mix(h, 0x14);
            h = fold_bytes(h, &addr);
            h = mix(h, u8::from(mc.transport_protocol()) as u64);
            mix(h, mc.port() as u64)
        }
        SdOptionSlice::Ipv6Multicast(mc) => {
            let addr = mc.ipv6_address();
            h = mix(h, 0x16);
            h = fold_bytes(h, &addr);
            h = mix(h, u8::from(mc.transport_protocol()) as u64);
            mix(h, mc.port() as u64)
        }
        SdOptionSlice::Ipv4SdEndpoint(ep) => {
            let addr = ep.ipv4_address();
            h = mix(h, 0x24);
            h = fold_bytes(h, &addr);
            h = mix(h, u8::from(ep.transport_protocol()) as u64);
            mix(h, ep.port() as u64)
        }
        SdOptionSlice::Ipv6SdEndpoint(ep) => {
            let addr = ep.ipv6_address();
            h = mix(h, 0x26);
            h = fold_bytes(h, &addr);
            h = mix(h, u8::from(ep.transport_protocol()) as u64);
            mix(h, ep.port() as u64)
        }
        SdOptionSlice::Unknown(u) => {
            let raw = u.slice();
            h = mix(h, u.option_type() as u64);
            h = mix(h, if u.discardable() { 1 } else { 0 });
            h = mix(h, raw.len() as u64);
            fold_bytes(h, raw)
        }
    }
}

pub fn one_call(data: &[u8]) -> u64 {
    if data.is_empty() {
        return REJECTED;
    }

    let mut h = FNV_OFFSET;
    let mut msg_count: u64 = 0;
    let mut tp_count: u64 = 0;
    let mut sd_count: u64 = 0;

    for item in SomeipMsgsIterator::new(data) {
        let Ok(msg) = item else {
            return REJECTED;
        };
        msg_count += 1;

        h = mix(h, msg.message_id() as u64);
        h = mix(h, msg.service_id() as u64);
        h = mix(h, msg.event_or_method_id() as u64);
        h = mix(h, if msg.is_event() { 1 } else { 0 });
        h = mix(h, msg.length() as u64);
        h = mix(h, msg.request_id() as u64);
        h = mix(h, msg.protocol_version() as u64);
        h = mix(h, msg.interface_version() as u64);
        h = mix(h, msg.message_type_raw() as u64);
        h = mix(h, msg.return_code() as u64);

        if let Some(tp) = msg.tp_header() {
            tp_count += 1;
            h = mix(h, 0x5450);
            h = mix(h, tp.offset() as u64);
            h = mix(h, if tp.more_segment { 1 } else { 0 });
        }

        if msg.is_someip_sd() {
            let Ok(sd) = SdSlice::from_someip(&msg) else {
                return REJECTED;
            };
            sd_count += 1;
            let f = sd.flags();
            let fb: u64 = (if f.reboot { 4 } else { 0 })
                | (if f.unicast { 2 } else { 0 })
                | (if f.explicit_initial_data_control { 1 } else { 0 });
            h = mix(h, 0x5344);
            h = mix(h, fb);

            for ewo_res in sd.entries_with_options() {
                let Ok(ewo) = ewo_res else {
                    return REJECTED;
                };
                match ewo.entry() {
                    SdEntrySlice::Service(s) => {
                        h = mix(h, s.entry_type() as u8 as u64);
                        h = mix(h, s.start_index_options_1() as u64);
                        h = mix(h, s.start_index_options_2() as u64);
                        h = mix(h, s.number_of_options_1().value() as u64);
                        h = mix(h, s.number_of_options_2().value() as u64);
                        h = mix(h, s.service_id() as u64);
                        h = mix(h, s.instance_id() as u64);
                        h = mix(h, s.major_version() as u64);
                        h = mix(h, s.ttl().value() as u64);
                        h = mix(h, s.minor_version() as u64);
                    }
                    SdEntrySlice::Eventgroup(e) => {
                        h = mix(h, e.entry_type() as u8 as u64);
                        h = mix(h, e.index_first_option_run() as u64);
                        h = mix(h, e.index_second_option_run() as u64);
                        h = mix(h, e.number_of_options_1().value() as u64);
                        h = mix(h, e.number_of_options_2().value() as u64);
                        h = mix(h, e.service_id() as u64);
                        h = mix(h, e.instance_id() as u64);
                        h = mix(h, e.major_version() as u64);
                        h = mix(h, e.ttl().value() as u64);
                        h = mix(h, if e.initial_data_requested() { 1 } else { 0 });
                        h = mix(h, e.counter().value() as u64);
                        h = mix(h, e.eventgroup_id() as u64);
                    }
                }
                for opt in ewo.options_run_1() {
                    h = fold_sd_option(h, opt);
                }
                for opt in ewo.options_run_2() {
                    h = fold_sd_option(h, opt);
                }
            }
        } else {
            let p = msg.payload();
            h = mix(h, p.len() as u64);
            h = fold_bytes(h, p);
        }
    }

    if msg_count == 0 {
        return REJECTED;
    }
    h = mix(h, msg_count);
    h = mix(h, tp_count);
    h = mix(h, sd_count);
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

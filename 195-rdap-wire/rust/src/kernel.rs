use icann_rdap_common::prelude::{
    Autnum, Cidr0CidrPrefix, CommonFields, Domain, Entity, Event, HrefLang, Link, Nameserver,
    Network, NoticeOrRemark, ObjectCommonFields, PublicId, RdapResponse, SecureDns,
};

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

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
fn fold_str(h: u64, s: &str) -> u64 {
    let bs = s.as_bytes();
    fold_bytes(mix(h, bs.len() as u64), bs)
}

#[inline(always)]
fn fold_opt_str(h: u64, opt: Option<&str>) -> u64 {
    match opt {
        None => mix(h, 0),
        Some(s) => fold_str(mix(h, 1), s),
    }
}

#[inline(always)]
fn fold_opt_u64(h: u64, opt: Option<u64>) -> u64 {
    match opt {
        None => mix(h, 0),
        Some(v) => mix(mix(h, 1), v),
    }
}

#[inline(always)]
fn fold_opt_bool(h: u64, opt: Option<bool>) -> u64 {
    match opt {
        None => mix(h, 0),
        Some(v) => mix(mix(h, 1), if v { 1 } else { 0 }),
    }
}

fn fold_str_slice(mut h: u64, list: &[String]) -> u64 {
    h = mix(h, list.len() as u64);
    for s in list {
        h = fold_str(h, s.as_str());
    }
    h
}

fn fold_links(mut h: u64, list: &[Link]) -> u64 {
    h = mix(h, list.len() as u64);
    for l in list {
        h = fold_opt_str(h, l.value());
        h = fold_opt_str(h, l.rel());
        h = fold_opt_str(h, l.href());
        h = match l.hreflang() {
            None => mix(h, 0),
            Some(HrefLang::Lang(s)) => fold_str(mix(h, 1), s.as_str()),
            Some(HrefLang::Langs(vs)) => fold_str_slice(h, vs),
        };
        h = fold_opt_str(h, l.title());
        h = fold_opt_str(h, l.media());
        h = fold_opt_str(h, l.media_type());
    }
    h
}

fn fold_notice_or_remark(mut h: u64, nr: &NoticeOrRemark) -> u64 {
    h = fold_opt_str(h, nr.title());
    h = fold_opt_str(h, nr.nr_type());
    h = fold_str_slice(h, nr.description());
    fold_links(h, nr.links())
}

fn fold_common<T: CommonFields>(mut h: u64, obj: &T) -> u64 {
    let exts = obj.extensions();
    h = mix(h, exts.len() as u64);
    for ext in exts {
        h = fold_str(h, ext.as_str());
    }
    let notices = obj.notices();
    h = mix(h, notices.len() as u64);
    for n in notices {
        h = fold_notice_or_remark(h, n);
    }
    h
}

fn fold_events(mut h: u64, list: &[Event]) -> u64 {
    h = mix(h, list.len() as u64);
    for ev in list {
        h = fold_opt_str(h, ev.event_action());
        h = fold_opt_str(h, ev.event_actor());
        h = fold_opt_str(h, ev.event_date());
        h = fold_links(h, ev.links());
    }
    h
}

fn fold_public_ids(mut h: u64, list: &[PublicId]) -> u64 {
    h = mix(h, list.len() as u64);
    for pid in list {
        h = fold_opt_str(h, pid.id_type());
        h = fold_opt_str(h, pid.identifier());
    }
    h
}

fn fold_object_common<T: ObjectCommonFields>(mut h: u64, obj: &T) -> u64 {
    h = fold_opt_str(h, obj.handle());
    h = fold_str_slice(h, obj.status());
    h = fold_opt_str(h, obj.port_43().map(|s| s.as_str()));
    h = fold_events(h, obj.events());
    h = fold_links(h, obj.links());
    let remarks = obj.remarks();
    h = mix(h, remarks.len() as u64);
    for r in remarks {
        h = fold_notice_or_remark(h, r);
    }
    fold_entities(h, obj.entities())
}

fn fold_entities(mut h: u64, list: &[Entity]) -> u64 {
    h = mix(h, list.len() as u64);
    for e in list {
        h = fold_entity(h, e);
    }
    h
}

fn fold_entity(mut h: u64, e: &Entity) -> u64 {
    h = fold_common(h, e);
    h = fold_object_common(h, e);
    h = fold_str_slice(h, e.roles());
    h = fold_public_ids(h, e.public_ids());
    h = fold_events(h, e.as_event_actors());
    match e.contact() {
        None => mix(h, 0),
        Some(c) => {
            h = mix(h, 1);
            h = fold_opt_str(h, c.full_name());
            h = fold_opt_str(h, c.kind());
            h = fold_str_slice(h, c.organization_names());
            let emails = c.emails();
            h = mix(h, emails.len() as u64);
            for em in emails {
                h = fold_str(h, em.email());
            }
            let phones = c.phones();
            h = mix(h, phones.len() as u64);
            for ph in phones {
                h = fold_str(h, ph.phone());
            }
            h = fold_str_slice(h, c.contact_uris());
            let adrs = c.postal_addresses();
            h = mix(h, adrs.len() as u64);
            for a in adrs {
                h = fold_opt_str(h, a.full_address());
                h = fold_opt_str(h, a.locality());
                h = fold_opt_str(h, a.postal_code());
            }
            h
        }
    }
}

fn fold_nameserver(mut h: u64, ns: &Nameserver) -> u64 {
    h = fold_common(h, ns);
    h = fold_object_common(h, ns);
    h = fold_opt_str(h, ns.ldh_name());
    h = fold_opt_str(h, ns.unicode_name());
    match ns.ip_addresses() {
        None => mix(h, 0),
        Some(ips) => {
            h = mix(h, 1);
            h = fold_str_slice(h, ips.v4s());
            fold_str_slice(h, ips.v6s())
        }
    }
}

fn fold_secure_dns(mut h: u64, opt: Option<&SecureDns>) -> u64 {
    match opt {
        None => mix(h, 0),
        Some(sd) => {
            h = mix(h, 1);
            h = fold_opt_bool(h, sd.zone_signed());
            h = fold_opt_bool(h, sd.delegation_signed());
            h = fold_opt_u64(h, sd.max_sig_life());
            let ds = sd.ds_data();
            h = mix(h, ds.len() as u64);
            for d in ds {
                h = fold_opt_u64(h, d.key_tag().map(|v| v as u64));
                h = fold_opt_u64(h, d.algorithm().map(|v| v as u64));
                h = fold_opt_u64(h, d.digest_type().map(|v| v as u64));
                h = fold_opt_str(h, d.digest());
            }
            let kd = sd.key_data();
            h = mix(h, kd.len() as u64);
            for k in kd {
                h = fold_opt_u64(h, k.flags().map(|v| v as u64));
                h = fold_opt_u64(h, k.protocol().map(|v| v as u64));
                h = fold_opt_u64(h, k.algorithm().map(|v| v as u64));
                h = fold_opt_str(h, k.public_key());
            }
            h
        }
    }
}

fn fold_domain(mut h: u64, d: &Domain) -> u64 {
    h = fold_common(h, d);
    h = fold_object_common(h, d);
    h = fold_opt_str(h, d.ldh_name());
    h = fold_opt_str(h, d.unicode_name());
    let vars = d.variants();
    h = mix(h, vars.len() as u64);
    for v in vars {
        h = fold_str_slice(h, v.relations());
        h = fold_opt_str(h, v.idn_table());
        let vns = v.variant_names();
        h = mix(h, vns.len() as u64);
        for vn in vns {
            h = fold_opt_str(h, vn.ldh_name());
            h = fold_opt_str(h, vn.unicode_name());
        }
    }
    let nss = d.nameservers();
    h = mix(h, nss.len() as u64);
    for ns in nss {
        h = fold_nameserver(h, ns);
    }
    h = fold_secure_dns(h, d.secure_dns());
    fold_public_ids(h, d.public_ids())
}

fn fold_autnum(mut h: u64, a: &Autnum) -> u64 {
    h = fold_common(h, a);
    h = fold_object_common(h, a);
    h = fold_opt_u64(h, a.start_autnum().map(|v| v as u64));
    h = fold_opt_u64(h, a.end_autnum().map(|v| v as u64));
    h = fold_opt_str(h, a.name());
    h = fold_opt_str(h, a.autnum_type());
    fold_opt_str(h, a.country())
}

fn fold_network(mut h: u64, net: &Network) -> u64 {
    h = fold_common(h, net);
    h = fold_object_common(h, net);
    h = fold_opt_str(h, net.start_address());
    h = fold_opt_str(h, net.end_address());
    h = fold_opt_str(h, net.ip_version());
    h = fold_opt_str(h, net.name());
    h = fold_opt_str(h, net.network_type());
    h = fold_opt_str(h, net.country());
    h = fold_opt_str(h, net.parent_handle());
    let cidrs = net.cidr0_cidrs();
    h = mix(h, cidrs.len() as u64);
    for c in cidrs {
        h = match c.cidr0cidr_prefix() {
            Some(Cidr0CidrPrefix::V4Prefix(p)) => fold_str(mix(h, 4), p.as_str()),
            Some(Cidr0CidrPrefix::V6Prefix(p)) => fold_str(mix(h, 6), p.as_str()),
            None => mix(h, 0),
        };
        h = fold_opt_u64(h, c.length().map(|v| v as u64));
    }
    h
}

fn fold_response(h: u64, resp: &RdapResponse) -> Option<u64> {
    match resp {
        RdapResponse::Domain(d) => Some(fold_domain(mix(h, 1), d)),
        RdapResponse::Entity(e) => Some(fold_entity(mix(h, 2), e)),
        RdapResponse::Nameserver(ns) => Some(fold_nameserver(mix(h, 3), ns)),
        RdapResponse::Autnum(a) => Some(fold_autnum(mix(h, 4), a)),
        RdapResponse::Network(net) => Some(fold_network(mix(h, 5), net)),
        RdapResponse::DomainSearchResults(sr) => {
            let mut acc = fold_common(mix(h, 6), sr.as_ref());
            let items = sr.results();
            acc = mix(acc, items.len() as u64);
            for d in items {
                acc = fold_domain(acc, d);
            }
            Some(acc)
        }
        RdapResponse::EntitySearchResults(sr) => {
            let acc = fold_common(mix(h, 7), sr.as_ref());
            Some(fold_entities(acc, sr.results()))
        }
        RdapResponse::NameserverSearchResults(sr) => {
            let mut acc = fold_common(mix(h, 8), sr.as_ref());
            let items = sr.results();
            acc = mix(acc, items.len() as u64);
            for ns in items {
                acc = fold_nameserver(acc, ns);
            }
            Some(acc)
        }
        RdapResponse::ErrorResponse(er) => {
            let mut acc = fold_common(mix(h, 9), er.as_ref());
            acc = mix(acc, er.error_code() as u64);
            acc = fold_opt_str(acc, er.title());
            Some(fold_str_slice(acc, er.description()))
        }
        RdapResponse::Help(hlp) => Some(fold_common(mix(h, 10), hlp.as_ref())),
        _ => None,
    }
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
    let mut pos = 4usize;
    let mut h = mix(FNV_OFFSET, n_docs as u64);
    for _ in 0..n_docs {
        if n - pos < 4 {
            return REJECTED;
        }
        let dlen =
            u32::from_le_bytes([data[pos], data[pos + 1], data[pos + 2], data[pos + 3]]) as usize;
        pos += 4;
        if dlen == 0 || dlen > n - pos {
            return REJECTED;
        }
        let slice = &data[pos..pos + dlen];
        pos += dlen;
        let resp: RdapResponse = match serde_json::from_slice(slice) {
            Ok(r) => r,
            Err(_) => return REJECTED,
        };
        h = mix(h, dlen as u64);
        h = match fold_response(h, &resp) {
            Some(v) => v,
            None => return REJECTED,
        };
    }
    if pos != n {
        return REJECTED;
    }
    h = mix(h, n_docs as u64);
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

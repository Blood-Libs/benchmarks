use std::fmt::Write;

use sdp_types::{
    Candidate, CandidateAddress, CandidateType, Fingerprint, Group, RtpMap, Session, Setup, Ssrc,
};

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
fn fold_opt_str(h: u64, opt: Option<&str>) -> u64 {
    match opt {
        Some(s) => fold_str(mix(h, 1), s),
        None => mix(h, 0),
    }
}

pub fn one_call(data: &[u8]) -> u64 {
    if data.is_empty() {
        return REJECTED;
    }

    let mut h = FNV_OFFSET;
    let mut doc_count: u64 = 0;
    let mut total_media: u64 = 0;
    let mut ip_buf = String::with_capacity(48);

    for chunk in data.split(|&b| b == 0) {
        if chunk.is_empty() {
            return REJECTED;
        }
        let sdp = match Session::parse(chunk) {
            Ok(s) => s,
            Err(_) => return REJECTED,
        };

        // Origin
        h = fold_str(h, sdp.origin.username.as_deref().unwrap_or("-"));
        h = fold_str(h, &sdp.origin.sess_id);
        h = mix(h, sdp.origin.sess_version);
        h = fold_str(h, &sdp.origin.unicast_address);

        // Session name
        h = fold_str(h, &sdp.session_name);

        // Session connection
        match &sdp.connection {
            Some(c) => {
                h = mix(h, 1);
                h = fold_str(h, &c.connection_address);
            }
            None => {
                h = mix(h, 0);
            }
        }

        // Bandwidths
        h = mix(h, sdp.bandwidths.len() as u64);
        for bw in &sdp.bandwidths {
            h = fold_str(h, &bw.bwtype);
            h = mix(h, bw.bandwidth);
        }

        // Timings
        h = mix(h, sdp.times.len() as u64);
        for t in &sdp.times {
            h = mix(mix(h, t.start_time), t.stop_time);
        }

        // Session typed attributes: groups, fingerprint, ice-ufrag, ice-pwd
        let groups: Vec<Group> = match sdp.attributes_typed::<Group>().collect::<Result<Vec<_>, _>>() {
            Ok(gs) => gs,
            Err(_) => return REJECTED,
        };
        h = mix(h, groups.len() as u64);
        for g in &groups {
            h = fold_str(h, g.semantics.as_str());
            h = mix(h, g.mid_tags.len() as u64);
            for mid in &g.mid_tags {
                h = fold_str(h, mid);
            }
        }

        match sdp.get_first_attribute_typed::<Fingerprint>() {
            Some(Ok(fp)) => {
                h = mix(h, 1);
                h = fold_str(h, fp.hash_func.as_str());
                h = fold_bytes(mix(h, fp.fingerprint.len() as u64), &fp.fingerprint);
            }
            Some(Err(_)) => return REJECTED,
            None => {
                h = mix(h, 0);
            }
        }

        let ufrag = sdp.get_first_attribute_value("ice-ufrag").flatten();
        let pwd = sdp.get_first_attribute_value("ice-pwd").flatten();
        h = fold_opt_str(h, ufrag);
        h = fold_opt_str(h, pwd);

        // Media descriptions
        let n_media = sdp.medias.len() as u64;
        h = mix(h, n_media);
        for m in &sdp.medias {
            h = fold_str(h, &m.media);
            h = mix(h, m.port as u64);
            h = fold_str(h, &m.proto);

            let fmts: Vec<&str> = m.fmt.split(' ').filter(|s| !s.is_empty()).collect();
            h = mix(h, fmts.len() as u64);
            for fmt in fmts {
                h = fold_str(h, fmt);
            }

            h = mix(h, m.attributes.len() as u64);
            h = fold_opt_str(h, m.get_first_attribute_value("mid").flatten());
            h = mix(h, if m.has_attribute("rtcp-mux") { 1 } else { 0 });

            let setup_tag: u64 = match m.get_first_attribute_typed::<Setup>() {
                None => 0,
                Some(Ok(Setup::Active)) => 1,
                Some(Ok(Setup::Passive)) => 2,
                Some(Ok(Setup::ActPass)) => 3,
                Some(Ok(Setup::HoldConn)) => 4,
                Some(Err(_)) => return REJECTED,
            };
            h = mix(h, setup_tag);

            let rtpmaps: Vec<RtpMap> = match m.attributes_typed::<RtpMap>().collect::<Result<Vec<_>, _>>() {
                Ok(v) => v,
                Err(_) => return REJECTED,
            };
            h = mix(h, rtpmaps.len() as u64);
            for rm in &rtpmaps {
                h = mix(h, rm.payload_type as u64);
                h = fold_str(h, &rm.encoding_name);
                h = mix(h, rm.clock_rate as u64);
                let ch: u64 = match &rm.encoding_params {
                    Some(s) => match s.parse::<u32>() {
                        Ok(v) => v as u64,
                        Err(_) => return REJECTED,
                    },
                    None => 0,
                };
                h = mix(h, ch);
            }

            let cands: Vec<Candidate> = match m.attributes_typed::<Candidate>().collect::<Result<Vec<_>, _>>() {
                Ok(v) => v,
                Err(_) => return REJECTED,
            };
            h = mix(h, cands.len() as u64);
            for c in &cands {
                h = fold_str(h, &c.foundation);
                h = mix(h, c.component_id as u64);
                h = fold_str(h, &c.transport);
                h = mix(h, c.priority);
                match &c.address {
                    CandidateAddress::IpAddr(ip) => {
                        ip_buf.clear();
                        if write!(&mut ip_buf, "{ip}").is_err() {
                            return REJECTED;
                        }
                        h = fold_str(h, &ip_buf);
                    }
                    CandidateAddress::FQDN(host) => {
                        h = fold_str(h, host);
                    }
                }
                h = mix(h, c.port as u64);
                let ttag: u64 = match &c.typ {
                    CandidateType::Host => 1,
                    CandidateType::Srflx => 2,
                    CandidateType::Prflx => 3,
                    CandidateType::Relay => 4,
                    CandidateType::Other(_) => return REJECTED,
                };
                h = mix(h, ttag);
            }

            let ssrcs: Vec<Ssrc> = match m.attributes_typed::<Ssrc>().collect::<Result<Vec<_>, _>>() {
                Ok(v) => v,
                Err(_) => return REJECTED,
            };
            h = mix(h, ssrcs.len() as u64);
            for ss in &ssrcs {
                h = mix(h, ss.ssrc_id as u64);
                h = fold_str(h, ss.attribute.as_str());
                h = fold_opt_str(h, ss.value.as_deref());
            }
        }

        total_media += n_media;
        doc_count += 1;
    }

    mix(mix(h, doc_count), total_media)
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

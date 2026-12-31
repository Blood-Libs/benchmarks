use x509_parser::prelude::{
    ASN1Time, FromDer, GeneralName, ParsedCriAttribute, ParsedExtension,
    X509CertificationRequest, X509Name, parse_x509_certificate, parse_x509_crl,
};

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;
const REF_TS: i64 = 1_780_272_000; // 2026-06-01T00:00:00Z

const OID_CN: &[u8] = &[0x55, 0x04, 0x03];
const OID_C: &[u8] = &[0x55, 0x04, 0x06];
const OID_O: &[u8] = &[0x55, 0x04, 0x0a];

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
fn read_u32_le(data: &[u8], at: usize) -> usize {
    u32::from_le_bytes([data[at], data[at + 1], data[at + 2], data[at + 3]]) as usize
}

#[inline]
fn fold_name(mut h: u64, name: &X509Name<'_>) -> u64 {
    let mut count: u64 = 0;
    for attr in name.iter_attributes() {
        let ob = attr.attr_type().as_bytes();
        if ob == OID_CN || ob == OID_O || ob == OID_C {
            let vb = attr.as_slice();
            h = fold_bytes(h, ob);
            h = mix(h, vb.len() as u64);
            h = fold_bytes(h, vb);
        }
        count += 1;
    }
    mix(h, count)
}

#[inline]
fn fold_san(mut h: u64, gns: &[GeneralName<'_>]) -> u64 {
    let mut count: u64 = 0;
    for gn in gns {
        match gn {
            GeneralName::DNSName(s) => {
                let b = s.as_bytes();
                h = mix(h, 2);
                h = mix(h, b.len() as u64);
                h = fold_bytes(h, b);
            }
            GeneralName::RFC822Name(s) => {
                let b = s.as_bytes();
                h = mix(h, 1);
                h = mix(h, b.len() as u64);
                h = fold_bytes(h, b);
            }
            GeneralName::URI(s) => {
                let b = s.as_bytes();
                h = mix(h, 6);
                h = mix(h, b.len() as u64);
                h = fold_bytes(h, b);
            }
            GeneralName::IPAddress(b) => {
                h = mix(h, 7);
                h = mix(h, b.len() as u64);
                h = fold_bytes(h, b);
            }
            _ => {
                h = mix(h, 99);
            }
        }
        count += 1;
    }
    mix(h, count)
}

fn fold_cert(mut h: u64, rec: &[u8], ref_time: ASN1Time) -> Option<u64> {
    let (rem, cert) = parse_x509_certificate(rec).ok()?;
    if !rem.is_empty() {
        return None;
    }
    h = mix(h, cert.version().0 as u64);
    let ser = cert.raw_serial();
    h = mix(h, ser.len() as u64);
    h = fold_bytes(h, ser);

    let val = cert.validity();
    h = mix(h, val.not_before.timestamp() as u64);
    h = mix(h, val.not_after.timestamp() as u64);
    h = mix(h, if val.is_valid_at(ref_time) { 1 } else { 0 });

    h = fold_name(h, cert.issuer());
    h = fold_name(h, cert.subject());

    let spki = cert.public_key();
    let spki_oid = spki.algorithm.algorithm.as_bytes();
    let spki_key: &[u8] = spki.subject_public_key.data.as_ref();
    h = fold_bytes(h, spki_oid);
    h = mix(h, spki_key.len() as u64);
    h = fold_bytes(h, spki_key);

    for ext in cert.extensions() {
        h = fold_bytes(h, ext.oid.as_bytes());
        h = mix(h, if ext.critical { 1 } else { 0 });
        match ext.parsed_extension() {
            ParsedExtension::BasicConstraints(bc) => {
                h = mix(h, 1);
                h = mix(h, if bc.ca { 1 } else { 0 });
                let pl = bc.path_len_constraint.map(|p| p as u64 + 1).unwrap_or(0);
                h = mix(h, pl);
            }
            ParsedExtension::KeyUsage(ku) => {
                h = mix(h, 2);
                h = mix(h, ku.flags as u64);
            }
            ParsedExtension::ExtendedKeyUsage(eku) => {
                let mask: u64 = (if eku.any { 1 } else { 0 })
                    | (if eku.server_auth { 2 } else { 0 })
                    | (if eku.client_auth { 4 } else { 0 })
                    | (if eku.code_signing { 8 } else { 0 })
                    | (if eku.email_protection { 16 } else { 0 })
                    | (if eku.time_stamping { 32 } else { 0 })
                    | (if eku.ocsp_signing { 64 } else { 0 });
                h = mix(h, 3);
                h = mix(h, mask);
                h = mix(h, eku.other.len() as u64);
            }
            ParsedExtension::SubjectAlternativeName(san) => {
                h = mix(h, 4);
                h = fold_san(h, &san.general_names);
            }
            ParsedExtension::SubjectKeyIdentifier(ski) => {
                h = mix(h, 5);
                h = mix(h, ski.0.len() as u64);
                h = fold_bytes(h, ski.0);
            }
            ParsedExtension::AuthorityKeyIdentifier(aki) => {
                h = mix(h, 6);
                if let Some(ki) = &aki.key_identifier {
                    h = mix(h, ki.0.len() as u64);
                    h = fold_bytes(h, ki.0);
                } else {
                    h = mix(h, 0);
                }
            }
            ParsedExtension::AuthorityInfoAccess(aia) => {
                h = mix(h, 7);
                let mut ac: u64 = 0;
                for ad in &aia.accessdescs {
                    h = fold_bytes(h, ad.access_method.as_bytes());
                    if let GeneralName::URI(u) = ad.access_location {
                        h = fold_bytes(h, u.as_bytes());
                    }
                    ac += 1;
                }
                h = mix(h, ac);
            }
            _ => {
                h = mix(h, 9);
                h = mix(h, ext.value.len() as u64);
                h = fold_bytes(h, ext.value);
            }
        }
    }

    h = fold_bytes(h, cert.signature_algorithm.algorithm.as_bytes());
    h = mix(h, cert.signature_value.data.len() as u64);
    Some(h)
}

fn fold_crl(mut h: u64, rec: &[u8]) -> Option<u64> {
    let (rem, crl) = parse_x509_crl(rec).ok()?;
    if !rem.is_empty() {
        return None;
    }
    h = mix(h, crl.version().map(|v| v.0 as u64 + 1).unwrap_or(0));
    h = mix(h, crl.last_update().timestamp() as u64);
    h = mix(h, crl.next_update().map(|t| t.timestamp() as u64).unwrap_or(0));
    h = fold_name(h, crl.issuer());

    let mut rcnt: u64 = 0;
    for rev in crl.iter_revoked_certificates() {
        let sb = rev.raw_serial();
        h = mix(h, sb.len() as u64);
        h = fold_bytes(h, sb);
        h = mix(h, rev.revocation_date.timestamp() as u64);
        for ext in rev.extensions() {
            match ext.parsed_extension() {
                ParsedExtension::ReasonCode(rc) => {
                    h = mix(h, rc.0 as u64 + 1);
                }
                ParsedExtension::InvalidityDate(dt) => {
                    h = mix(h, dt.timestamp() as u64);
                }
                _ => {}
            }
        }
        rcnt += 1;
    }
    h = mix(h, rcnt);

    for ext in crl.extensions() {
        match ext.parsed_extension() {
            ParsedExtension::CRLNumber(num) => {
                let nb = num.to_bytes_be();
                h = mix(h, nb.len() as u64);
                h = fold_bytes(h, &nb);
            }
            ParsedExtension::AuthorityKeyIdentifier(aki) => {
                if let Some(ki) = &aki.key_identifier {
                    h = mix(h, ki.0.len() as u64);
                    h = fold_bytes(h, ki.0);
                }
            }
            _ => {}
        }
    }

    h = fold_bytes(h, crl.signature_algorithm.algorithm.as_bytes());
    h = mix(h, crl.signature_value.data.len() as u64);
    Some(h)
}

fn fold_csr(mut h: u64, rec: &[u8]) -> Option<u64> {
    let (rem, csr) = X509CertificationRequest::from_der(rec).ok()?;
    if !rem.is_empty() {
        return None;
    }
    let cri = &csr.certification_request_info;
    h = mix(h, cri.version.0 as u64);
    h = fold_name(h, &cri.subject);

    let spki = &cri.subject_pki;
    let spki_oid = spki.algorithm.algorithm.as_bytes();
    let spki_key: &[u8] = spki.subject_public_key.data.as_ref();
    h = fold_bytes(h, spki_oid);
    h = mix(h, spki_key.len() as u64);
    h = fold_bytes(h, spki_key);

    let mut acnt: u64 = 0;
    for attr in cri.attributes() {
        h = fold_bytes(h, attr.oid.as_bytes());
        match attr.parsed_attribute() {
            ParsedCriAttribute::ChallengePassword(pw) => {
                let pwb = pw.0.as_bytes();
                h = mix(h, pwb.len() as u64);
                h = fold_bytes(h, pwb);
            }
            ParsedCriAttribute::ExtensionRequest(er) => {
                for ext in &er.extensions {
                    if let ParsedExtension::SubjectAlternativeName(san) = ext.parsed_extension() {
                        h = fold_san(h, &san.general_names);
                    }
                }
            }
            _ => {}
        }
        acnt += 1;
    }
    h = mix(h, acnt);

    h = fold_bytes(h, csr.signature_algorithm.algorithm.as_bytes());
    h = mix(h, csr.signature_value.data.len() as u64);
    Some(h)
}

pub fn one_call(data: &[u8]) -> u64 {
    let n = data.len();
    if n < 8 || &data[0..4] != b"X509" {
        return REJECTED;
    }
    let count = read_u32_le(data, 4);
    if count == 0 {
        return REJECTED;
    }
    let ref_time = match ASN1Time::from_timestamp(REF_TS) {
        Ok(t) => t,
        Err(_) => return REJECTED,
    };

    let mut pos: usize = 8;
    let mut h: u64 = FNV_OFFSET;
    let mut ok_certs: u64 = 0;
    let mut ok_crls: u64 = 0;
    let mut ok_csrs: u64 = 0;
    let mut err_count: u64 = 0;

    for idx in 0..count {
        if pos + 5 > n {
            return REJECTED;
        }
        let kind = data[pos];
        let rlen = read_u32_le(data, pos + 1);
        pos += 5;
        if rlen > n - pos {
            return REJECTED;
        }
        let rec = &data[pos..(pos + rlen)];
        pos += rlen;

        match kind {
            0 => match fold_cert(h, rec, ref_time) {
                Some(nh) => {
                    h = nh;
                    ok_certs += 1;
                }
                None => {
                    err_count += 1;
                    h = mix(h, 0xE000u64 | (idx as u64));
                }
            },
            1 => match fold_crl(h, rec) {
                Some(nh) => {
                    h = nh;
                    ok_crls += 1;
                }
                None => {
                    err_count += 1;
                    h = mix(h, 0xE100u64 | (idx as u64));
                }
            },
            2 => match fold_csr(h, rec) {
                Some(nh) => {
                    h = nh;
                    ok_csrs += 1;
                }
                None => {
                    err_count += 1;
                    h = mix(h, 0xE200u64 | (idx as u64));
                }
            },
            _ => return REJECTED,
        }
    }

    if pos != n || ok_certs == 0 || ok_crls == 0 || ok_csrs == 0 || err_count == 0 {
        return REJECTED;
    }

    h = mix(h, ok_certs);
    h = mix(h, ok_crls);
    h = mix(h, ok_csrs);
    h = mix(h, err_count);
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

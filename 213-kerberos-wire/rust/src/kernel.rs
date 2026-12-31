use picky_asn1::bit_string::BitString;
use picky_asn1::date::GeneralizedTime;
use picky_asn1::wrapper::IntegerAsn1;
use picky_krb::data_types::{EncryptedData, PaData, PrincipalName, Ticket};
use picky_krb::messages::{ApRep, ApReq, AsRep, AsReq, KdcRep, KdcReq, KrbError, TgsRep, TgsReq};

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
fn fold_slice(h: u64, b: &[u8]) -> u64 {
    fold_bytes(mix(h, b.len() as u64), b)
}

#[inline(always)]
fn fold_opt_slice(h: u64, opt: Option<&[u8]>) -> u64 {
    match opt {
        Some(b) => fold_slice(mix(h, 1), b),
        None => mix(h, 0),
    }
}

#[inline(always)]
fn asn1_int_to_i32(n: &IntegerAsn1) -> Option<i32> {
    let bytes = n.as_signed_bytes_be();
    if bytes.is_empty() || bytes.len() > 4 {
        return None;
    }
    let mut acc: u32 = if (bytes[0] & 0x80) != 0 { 0xFFFF_FFFF } else { 0 };
    for &b in bytes {
        acc = (acc << 8) | (b as u32);
    }
    Some(acc as i32)
}

#[inline(always)]
fn asn1_int_to_u32(n: &IntegerAsn1) -> Option<u32> {
    if n.is_negative() {
        return None;
    }
    let bytes = n.as_unsigned_bytes_be();
    if bytes.len() > 4 {
        return None;
    }
    let mut acc: u32 = 0;
    for &b in bytes {
        acc = (acc << 8) | (b as u32);
    }
    Some(acc)
}

#[inline(always)]
fn flags_to_u32(bs: &BitString) -> Option<u32> {
    let p = bs.payload_view();
    if p.len() < 4 || (p.len() == 4 && bs.get_num_unused_bits() != 0) {
        return None;
    }
    Some(u32::from_be_bytes([p[0], p[1], p[2], p[3]]))
}

#[inline(always)]
fn fold_time(h: u64, t: &GeneralizedTime) -> u64 {
    let packed: u64 = (t.year() as u64) * 10_000_000_000
        + (t.month() as u64) * 100_000_000
        + (t.day() as u64) * 1_000_000
        + (t.hour() as u64) * 10_000
        + (t.minute() as u64) * 100
        + (t.second() as u64);
    mix(h, packed)
}

#[inline(always)]
fn fold_opt_time(h: u64, opt: Option<&GeneralizedTime>) -> u64 {
    match opt {
        Some(t) => fold_time(mix(h, 1), t),
        None => mix(h, 0),
    }
}

fn fold_principal(h0: u64, p: &PrincipalName) -> Option<u64> {
    let nt = asn1_int_to_i32(&p.name_type.0)?;
    let mut h = mix(h0, (nt as u32) as u64);
    let parts = &p.name_string.0.0;
    for comp in parts {
        h = fold_slice(h, comp.0.as_bytes());
    }
    Some(mix(h, parts.len() as u64))
}

fn fold_opt_principal(h0: u64, opt: Option<&PrincipalName>) -> Option<u64> {
    match opt {
        Some(p) => fold_principal(mix(h0, 1), p),
        None => Some(mix(h0, 0)),
    }
}

fn fold_enc_data(h0: u64, ed: &EncryptedData) -> Option<u64> {
    let etype = asn1_int_to_i32(&ed.etype.0)?;
    let mut h = mix(h0, (etype as u32) as u64);
    h = match &ed.kvno.0 {
        Some(kv) => mix(mix(h, 1), asn1_int_to_u32(&kv.0)? as u64),
        None => mix(h, 0),
    };
    Some(fold_slice(h, &ed.cipher.0.0))
}

fn fold_ticket(h0: u64, tkt: &Ticket) -> Option<u64> {
    let inner = &tkt.0;
    let vno = asn1_int_to_i32(&inner.tkt_vno.0)?;
    if vno != 5 {
        return None;
    }
    let mut h = mix(h0, (vno as u32) as u64);
    h = fold_slice(h, inner.realm.0.0.as_bytes());
    h = fold_principal(h, &inner.sname.0)?;
    fold_enc_data(h, &inner.enc_part.0)
}

fn fold_padata(mut h: u64, list: Option<&[PaData]>) -> Option<u64> {
    let slice = list.unwrap_or(&[]);
    for pa in slice {
        let ptype = asn1_int_to_i32(&pa.padata_type.0)?;
        h = mix(h, (ptype as u32) as u64);
        h = fold_slice(h, &pa.padata_data.0.0);
    }
    Some(mix(h, slice.len() as u64))
}

fn fold_kdc_req(h0: u64, req: &KdcReq, expected_msg_type: i32) -> Option<u64> {
    let pvno = asn1_int_to_i32(&req.pvno.0)?;
    let msg_type = asn1_int_to_i32(&req.msg_type.0)?;
    if pvno != 5 || msg_type != expected_msg_type {
        return None;
    }
    let mut h = mix(h0, (pvno as u32) as u64);
    h = mix(h, (msg_type as u32) as u64);
    h = fold_padata(h, req.padata.0.as_ref().map(|p| p.0.0.as_slice()))?;

    let body = &req.req_body.0;
    h = mix(h, flags_to_u32(&body.kdc_options.0.0)? as u64);
    h = fold_opt_principal(h, body.cname.0.as_ref().map(|c| &c.0))?;
    h = fold_slice(h, body.realm.0.0.as_bytes());
    h = fold_opt_principal(h, body.sname.0.as_ref().map(|s| &s.0))?;
    h = fold_opt_time(h, body.from.0.as_ref().map(|t| &t.0.0));
    h = fold_time(h, &body.till.0.0);
    h = fold_opt_time(h, body.rtime.0.as_ref().map(|t| &t.0.0));
    h = mix(h, asn1_int_to_u32(&body.nonce.0)? as u64);

    let etypes = &body.etype.0.0;
    for et in etypes {
        let v = asn1_int_to_i32(et)?;
        h = mix(h, (v as u32) as u64);
    }
    h = mix(h, etypes.len() as u64);

    let addrs: &[_] = body
        .addresses
        .0
        .as_ref()
        .map(|a| a.0.0.as_slice())
        .unwrap_or(&[]);
    for addr in addrs {
        let atype = asn1_int_to_i32(&addr.addr_type.0)?;
        h = mix(h, (atype as u32) as u64);
        h = fold_slice(h, &addr.address.0.0);
    }
    h = mix(h, addrs.len() as u64);

    h = match &body.enc_authorization_data.0 {
        Some(ed) => fold_enc_data(mix(h, 1), &ed.0)?,
        None => mix(h, 0),
    };

    let tkts: &[_] = body
        .additional_tickets
        .0
        .as_ref()
        .map(|t| t.0.0.as_slice())
        .unwrap_or(&[]);
    for tkt in tkts {
        h = fold_ticket(h, tkt)?;
    }
    Some(mix(h, tkts.len() as u64))
}

fn fold_kdc_rep(h0: u64, rep: &KdcRep, expected_msg_type: i32) -> Option<u64> {
    let pvno = asn1_int_to_i32(&rep.pvno.0)?;
    let msg_type = asn1_int_to_i32(&rep.msg_type.0)?;
    if pvno != 5 || msg_type != expected_msg_type {
        return None;
    }
    let mut h = mix(h0, (pvno as u32) as u64);
    h = mix(h, (msg_type as u32) as u64);
    h = fold_padata(h, rep.padata.0.as_ref().map(|p| p.0.0.as_slice()))?;
    h = fold_slice(h, rep.crealm.0.0.as_bytes());
    h = fold_principal(h, &rep.cname.0)?;
    h = fold_ticket(h, &rep.ticket.0)?;
    fold_enc_data(h, &rep.enc_part.0)
}

fn fold_ap_req(h0: u64, req: &ApReq) -> Option<u64> {
    let inner = &req.0;
    let pvno = asn1_int_to_i32(&inner.pvno.0)?;
    let msg_type = asn1_int_to_i32(&inner.msg_type.0)?;
    if pvno != 5 || msg_type != 14 {
        return None;
    }
    let mut h = mix(h0, (pvno as u32) as u64);
    h = mix(h, (msg_type as u32) as u64);
    h = mix(h, flags_to_u32(&inner.ap_options.0.0)? as u64);
    h = fold_ticket(h, &inner.ticket.0)?;
    fold_enc_data(h, &inner.authenticator.0)
}

fn fold_ap_rep(h0: u64, rep: &ApRep) -> Option<u64> {
    let inner = &rep.0;
    let pvno = asn1_int_to_i32(&inner.pvno.0)?;
    let msg_type = asn1_int_to_i32(&inner.msg_type.0)?;
    if pvno != 5 || msg_type != 15 {
        return None;
    }
    let mut h = mix(h0, (pvno as u32) as u64);
    h = mix(h, (msg_type as u32) as u64);
    fold_enc_data(h, &inner.enc_part.0)
}

fn fold_krb_error(h0: u64, err: &KrbError) -> Option<u64> {
    let inner = &err.0;
    let pvno = asn1_int_to_i32(&inner.pvno.0)?;
    let msg_type = asn1_int_to_i32(&inner.msg_type.0)?;
    if pvno != 5 || msg_type != 30 {
        return None;
    }
    let susec = asn1_int_to_u32(&inner.susec.0)?;
    if susec > 999_999 {
        return None;
    }
    let mut h = mix(h0, (pvno as u32) as u64);
    h = mix(h, (msg_type as u32) as u64);
    h = fold_opt_time(h, inner.ctime.0.as_ref().map(|t| &t.0.0));
    h = fold_time(h, &inner.stime.0.0);
    h = mix(h, susec as u64);
    h = mix(h, inner.error_code.0 as u64);
    h = fold_opt_slice(h, inner.crealm.0.as_ref().map(|r| r.0.0.as_bytes()));
    h = fold_opt_principal(h, inner.cname.0.as_ref().map(|c| &c.0))?;
    h = fold_slice(h, inner.realm.0.0.as_bytes());
    h = fold_principal(h, &inner.sname.0)?;
    h = fold_opt_slice(h, inner.e_text.0.as_ref().map(|t| t.0.0.as_bytes()));
    Some(fold_opt_slice(
        h,
        inner.e_data.0.as_ref().map(|d| d.0.0.as_slice()),
    ))
}

fn one_call_inner(data: &[u8]) -> Option<u64> {
    let n = data.len();
    let mut pos = 0usize;
    let mut h = FNV_OFFSET;
    let mut msg_count = 0u64;

    while pos < n {
        if n - pos < 4 {
            return None;
        }
        let mlen = u32::from_le_bytes([data[pos], data[pos + 1], data[pos + 2], data[pos + 3]])
            as usize;
        pos += 4;
        if mlen == 0 || mlen > n - pos {
            return None;
        }
        let raw = &data[pos..pos + mlen];
        pos += mlen;

        h = match raw[0] {
            0x6a => {
                let msg: AsReq = picky_asn1_der::from_bytes(raw).ok()?;
                fold_kdc_req(h, &msg.0, 10)?
            }
            0x6b => {
                let msg: AsRep = picky_asn1_der::from_bytes(raw).ok()?;
                fold_kdc_rep(h, &msg.0, 11)?
            }
            0x6c => {
                let msg: TgsReq = picky_asn1_der::from_bytes(raw).ok()?;
                fold_kdc_req(h, &msg.0, 12)?
            }
            0x6d => {
                let msg: TgsRep = picky_asn1_der::from_bytes(raw).ok()?;
                fold_kdc_rep(h, &msg.0, 13)?
            }
            0x6e => {
                let msg: ApReq = picky_asn1_der::from_bytes(raw).ok()?;
                fold_ap_req(h, &msg)?
            }
            0x6f => {
                let msg: ApRep = picky_asn1_der::from_bytes(raw).ok()?;
                fold_ap_rep(h, &msg)?
            }
            0x7e => {
                let msg: KrbError = picky_asn1_der::from_bytes(raw).ok()?;
                fold_krb_error(h, &msg)?
            }
            _ => return None,
        };
        msg_count += 1;
    }

    if msg_count == 0 {
        return None;
    }
    h = mix(h, msg_count);
    Some(if h == REJECTED { h ^ 1 } else { h })
}

pub fn one_call(data: &[u8]) -> u64 {
    one_call_inner(data).unwrap_or(REJECTED)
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

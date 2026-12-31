use der::asn1::{
    AnyRef, BitStringRef, ContextSpecific, ContextSpecificRef, GeneralizedTime, Ia5StringRef,
    IntRef, Null, ObjectIdentifier, OctetStringRef, PrintableStringRef, SetOfRef, UintRef,
    UtcTime, Utf8StringRef,
};
use der::{
    Decode, Encode, Error, ErrorKind, Header, Length, Reader, SliceReader, SliceWriter, Tag,
    TagMode, TagNumber,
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
    for &byte in b {
        h = (h ^ u64::from(byte)).wrapping_mul(FNV_PRIME);
    }
    h
}

#[inline(always)]
fn fold_len_bytes(h: u64, b: &[u8]) -> u64 {
    fold_bytes(mix(h, b.len() as u64), b)
}

#[inline(always)]
fn read_u32_le(data: &[u8], at: usize) -> usize {
    u32::from_le_bytes([data[at], data[at + 1], data[at + 2], data[at + 3]]) as usize
}

#[derive(Copy, Clone)]
enum NameAttrVal<'a> {
    Printable(PrintableStringRef<'a>),
    Utf8(Utf8StringRef<'a>),
}

impl<'a> NameAttrVal<'a> {
    fn encoded_len(&self) -> Result<Length, Error> {
        match self {
            NameAttrVal::Printable(s) => s.encoded_len(),
            NameAttrVal::Utf8(s) => s.encoded_len(),
        }
    }

    fn encode(&self, w: &mut SliceWriter<'_>) -> Result<(), Error> {
        match self {
            NameAttrVal::Printable(s) => w.encode(s),
            NameAttrVal::Utf8(s) => w.encode(s),
        }
    }

    fn as_bytes(&self) -> &[u8] {
        match self {
            NameAttrVal::Printable(s) => s.as_bytes(),
            NameAttrVal::Utf8(s) => s.as_bytes(),
        }
    }
}

#[derive(Copy, Clone)]
struct Atv<'a> {
    oid: ObjectIdentifier,
    val: NameAttrVal<'a>,
}

impl<'a> Atv<'a> {
    fn seq_body_len(&self) -> Result<Length, Error> {
        self.oid.encoded_len()? + self.val.encoded_len()?
    }

    fn seq_tlv_len(&self) -> Result<Length, Error> {
        self.seq_body_len()?.for_tlv(Tag::Sequence)
    }

    fn encode_seq(&self, w: &mut SliceWriter<'_>) -> Result<(), Error> {
        let blen = self.seq_body_len()?;
        w.sequence(blen, |sw| {
            sw.encode(&self.oid)?;
            self.val.encode(sw)
        })
    }
}

fn decode_rdn_name<'a>(
    r: &mut SliceReader<'a>,
    out: &mut [Atv<'a>; 2],
    h: &mut u64,
) -> Result<usize, Error> {
    let mut count = 0usize;
    r.sequence(|nr| {
        while !nr.is_finished() {
            let set: SetOfRef<'a, AnyRef<'a>> = nr.decode()?;
            for item in set.iter() {
                if count >= 2 {
                    return Err(Error::from(ErrorKind::Overlength));
                }
                let atv = item.sequence(|ar| {
                    let oid: ObjectIdentifier = ar.decode()?;
                    let hdr = Header::peek(ar)?;
                    let val = if hdr.tag() == Tag::PrintableString {
                        NameAttrVal::Printable(ar.decode::<PrintableStringRef<'a>>()?)
                    } else {
                        NameAttrVal::Utf8(ar.decode::<Utf8StringRef<'a>>()?)
                    };
                    Ok::<Atv<'a>, Error>(Atv { oid, val })
                })?;
                *h = fold_len_bytes(*h, atv.oid.as_bytes());
                *h = fold_len_bytes(*h, atv.val.as_bytes());
                out[count] = atv;
                count += 1;
            }
        }
        Ok(())
    })?;
    Ok(count)
}

fn encode_rdn_name(w: &mut SliceWriter<'_>, items: &[Atv<'_>]) -> Result<(), Error> {
    let mut set_body = Length::ZERO;
    for atv in items {
        set_body = (set_body + atv.seq_tlv_len()?)?;
    }
    let set_tlv = set_body.for_tlv(Tag::Set)?;
    w.sequence(set_tlv, |sw| {
        Header::new(Tag::Set, set_body).encode(sw)?;
        for atv in items {
            atv.encode_seq(sw)?;
        }
        Ok(())
    })
}

fn rdn_name_tlv_len(items: &[Atv<'_>]) -> Result<Length, Error> {
    let mut set_body = Length::ZERO;
    for atv in items {
        set_body = (set_body + atv.seq_tlv_len()?)?;
    }
    set_body.for_tlv(Tag::Set)?.for_tlv(Tag::Sequence)
}

fn process_kind0(
    payload: &[u8],
    sub: u8,
    enc_buf: &mut [u8; 2048],
    bc_buf: &mut [u8; 32],
    h0: u64,
) -> Result<u64, Error> {
    let mut h = mix(mix(h0, 0), u64::from(sub));
    let mut r = SliceReader::new(payload)?;

    let dummy_oid = ObjectIdentifier::new_unwrap("0.0");
    let dummy_atv = Atv {
        oid: dummy_oid,
        val: NameAttrVal::Utf8(Utf8StringRef::new("")?),
    };

    let mut ver: u8 = 0;
    let mut ser_opt: Option<UintRef<'_>> = None;
    let mut sig_oid = dummy_oid;
    let mut iss_atvs = [dummy_atv; 2];
    let mut iss_len = 0usize;
    let mut nb_opt: Option<UtcTime> = None;
    let mut na_opt: Option<GeneralizedTime> = None;
    let mut sub_atvs = [dummy_atv; 2];
    let mut sub_len = 0usize;
    let mut pk_oid = dummy_oid;
    let mut curve_oid = dummy_oid;
    let mut pk_bs_opt: Option<BitStringRef<'_>> = None;
    let mut e1_oid = dummy_oid;
    let mut e1_crit = false;
    let mut is_ca = false;
    let mut path_len: u8 = 0;
    let mut e2_oid = dummy_oid;
    let mut e2_bs_opt: Option<BitStringRef<'_>> = None;
    let mut e3_oid = dummy_oid;
    let mut dns_opt: Option<Ia5StringRef<'_>> = None;
    let mut outer_oid = dummy_oid;
    let mut sig_bs_opt: Option<BitStringRef<'_>> = None;

    r.sequence(|cr| {
        cr.sequence(|tr| {
            // [0] EXPLICIT version
            let v_ctx = ContextSpecific::<u8>::decode_explicit(tr, TagNumber(0))?
                .ok_or_else(|| Error::from(ErrorKind::TagUnexpected { expected: None, actual: Tag::Null }))?;
            ver = v_ctx.value;
            h = mix(h, u64::from(ver));

            // serialNumber
            let ser: UintRef<'_> = tr.decode()?;
            h = fold_len_bytes(h, ser.as_bytes());
            ser_opt = Some(ser);

            // signature AlgorithmIdentifier
            tr.sequence(|ar| {
                sig_oid = ar.decode()?;
                let _null: Null = ar.decode()?;
                Ok::<(), Error>(())
            })?;
            h = fold_len_bytes(h, sig_oid.as_bytes());

            // issuer Name
            iss_len = decode_rdn_name(tr, &mut iss_atvs, &mut h)?;

            // validity
            tr.sequence(|vr| {
                let nb: UtcTime = vr.decode()?;
                let na: GeneralizedTime = vr.decode()?;
                h = mix(h, nb.to_unix_duration().as_secs());
                h = mix(h, na.to_unix_duration().as_secs());
                nb_opt = Some(nb);
                na_opt = Some(na);
                Ok::<(), Error>(())
            })?;

            // subject Name
            sub_len = decode_rdn_name(tr, &mut sub_atvs, &mut h)?;

            // SubjectPublicKeyInfo
            tr.sequence(|sr| {
                sr.sequence(|sar| {
                    pk_oid = sar.decode()?;
                    curve_oid = sar.decode()?;
                    Ok::<(), Error>(())
                })?;
                h = fold_len_bytes(h, pk_oid.as_bytes());
                h = fold_len_bytes(h, curve_oid.as_bytes());
                let pk_bs: BitStringRef<'_> = sr.decode()?;
                h = mix(h, u64::from(pk_bs.unused_bits()));
                h = fold_len_bytes(h, pk_bs.raw_bytes());
                pk_bs_opt = Some(pk_bs);
                Ok::<(), Error>(())
            })?;

            // extensions [3] EXPLICIT SEQUENCE
            let exts_ctx = ContextSpecific::<AnyRef<'_>>::decode_explicit(tr, TagNumber(3))?
                .ok_or_else(|| Error::from(ErrorKind::TagUnexpected { expected: None, actual: Tag::Null }))?;
            exts_ctx.value.sequence(|er| {
                // Ext 1: BasicConstraints
                er.sequence(|e1r| {
                    e1_oid = e1r.decode()?;
                    e1_crit = e1r.decode()?;
                    let bc_os: &OctetStringRef = e1r.decode()?;
                    let mut bcr = SliceReader::new(bc_os.as_bytes())?;
                    bcr.sequence(|br| {
                        is_ca = br.decode()?;
                        path_len = br.decode()?;
                        Ok::<(), Error>(())
                    })?;
                    bcr.finish()?;
                    h = fold_len_bytes(h, e1_oid.as_bytes());
                    h = mix(h, if e1_crit { 1 } else { 0 });
                    h = mix(h, if is_ca { 1 } else { 0 });
                    h = mix(h, u64::from(path_len));
                    Ok::<(), Error>(())
                })?;
                // Ext 2: KeyUsage
                er.sequence(|e2r| {
                    e2_oid = e2r.decode()?;
                    let e2_bs: BitStringRef<'_> = e2r.decode()?;
                    h = fold_len_bytes(h, e2_oid.as_bytes());
                    h = mix(h, u64::from(e2_bs.unused_bits()));
                    h = mix(h, e2_bs.bit_len() as u64);
                    h = fold_len_bytes(h, e2_bs.raw_bytes());
                    e2_bs_opt = Some(e2_bs);
                    Ok::<(), Error>(())
                })?;
                // Ext 3: SAN
                er.sequence(|e3r| {
                    e3_oid = e3r.decode()?;
                    let dns_ctx = ContextSpecific::<Ia5StringRef<'_>>::decode_implicit(e3r, TagNumber(2))?
                        .ok_or_else(|| Error::from(ErrorKind::TagUnexpected { expected: None, actual: Tag::Null }))?;
                    h = fold_len_bytes(h, e3_oid.as_bytes());
                    h = fold_len_bytes(h, dns_ctx.value.as_bytes());
                    dns_opt = Some(dns_ctx.value);
                    Ok::<(), Error>(())
                })?;
                Ok::<(), Error>(())
            })?;
            Ok::<(), Error>(())
        })?;

        // Outer signatureAlgorithm & signatureValue
        cr.sequence(|sar| {
            outer_oid = sar.decode()?;
            Ok::<(), Error>(())
        })?;
        h = fold_len_bytes(h, outer_oid.as_bytes());
        let sig_bs: BitStringRef<'_> = cr.decode()?;
        h = mix(h, u64::from(sig_bs.unused_bits()));
        h = fold_len_bytes(h, sig_bs.raw_bytes());
        sig_bs_opt = Some(sig_bs);
        Ok::<(), Error>(())
    })?;
    r.finish()?;

    // Re-encode canonically into `enc_buf` using der::SliceWriter
    let ser = ser_opt.ok_or_else(|| Error::from(ErrorKind::Failed))?;
    let nb = nb_opt.ok_or_else(|| Error::from(ErrorKind::Failed))?;
    let na = na_opt.ok_or_else(|| Error::from(ErrorKind::Failed))?;
    let pk_bs = pk_bs_opt.ok_or_else(|| Error::from(ErrorKind::Failed))?;
    let e2_bs = e2_bs_opt.ok_or_else(|| Error::from(ErrorKind::Failed))?;
    let dns = dns_opt.ok_or_else(|| Error::from(ErrorKind::Failed))?;
    let sig_bs = sig_bs_opt.ok_or_else(|| Error::from(ErrorKind::Failed))?;

    // Encode BasicConstraints inner SEQUENCE into `bc_buf`
    let bc_body_len = (is_ca.encoded_len()? + path_len.encoded_len()?)?;
    let bc_bytes = {
        let mut wbc = SliceWriter::new(bc_buf);
        wbc.sequence(bc_body_len, |sw| {
            sw.encode(&is_ca)?;
            sw.encode(&path_len)
        })?;
        wbc.finish()?
    };
    let bc_os = OctetStringRef::new(bc_bytes)?;

    let ver_ctx = ContextSpecificRef {
        tag_number: TagNumber(0),
        tag_mode: TagMode::Explicit,
        value: &ver,
    };
    let alg_body_len = (sig_oid.encoded_len()? + Null.encoded_len()?)?;
    let alg_tlv_len = alg_body_len.for_tlv(Tag::Sequence)?;
    let iss_tlv_len = rdn_name_tlv_len(&iss_atvs[..iss_len])?;
    let val_body_len = (nb.encoded_len()? + na.encoded_len()?)?;
    let val_tlv_len = val_body_len.for_tlv(Tag::Sequence)?;
    let sub_tlv_len = rdn_name_tlv_len(&sub_atvs[..sub_len])?;
    let spki_alg_body_len = (pk_oid.encoded_len()? + curve_oid.encoded_len()?)?;
    let spki_body_len = (spki_alg_body_len.for_tlv(Tag::Sequence)? + pk_bs.encoded_len()?)?;
    let spki_tlv_len = spki_body_len.for_tlv(Tag::Sequence)?;

    let e1_body_len = (e1_oid.encoded_len()? + e1_crit.encoded_len()? + bc_os.encoded_len()?)?;
    let e2_body_len = (e2_oid.encoded_len()? + e2_bs.encoded_len()?)?;
    let dns_ctx = ContextSpecificRef {
        tag_number: TagNumber(2),
        tag_mode: TagMode::Implicit,
        value: &dns,
    };
    let e3_body_len = (e3_oid.encoded_len()? + dns_ctx.encoded_len()?)?;
    let exts_body_len = (e1_body_len.for_tlv(Tag::Sequence)?
        + e2_body_len.for_tlv(Tag::Sequence)?
        + e3_body_len.for_tlv(Tag::Sequence)?)?;
    let exts_seq_tlv_len = exts_body_len.for_tlv(Tag::Sequence)?;
    let exts_ctx_tag = Tag::ContextSpecific {
        constructed: true,
        number: TagNumber(3),
    };
    let exts_wrap_tlv_len = exts_seq_tlv_len.for_tlv(exts_ctx_tag)?;

    let tbs_body_len = (ver_ctx.encoded_len()?
        + ser.encoded_len()?
        + alg_tlv_len
        + iss_tlv_len
        + val_tlv_len
        + sub_tlv_len
        + spki_tlv_len
        + exts_wrap_tlv_len)?;
    let tbs_tlv_len = tbs_body_len.for_tlv(Tag::Sequence)?;
    let outer_alg_body_len = outer_oid.encoded_len()?;
    let outer_alg_tlv_len = outer_alg_body_len.for_tlv(Tag::Sequence)?;
    let cert_body_len = (tbs_tlv_len + outer_alg_tlv_len + sig_bs.encoded_len()?)?;

    let mut w = SliceWriter::new(enc_buf);
    w.sequence(cert_body_len, |cw| {
        cw.sequence(tbs_body_len, |tw| {
            tw.encode(&ver_ctx)?;
            tw.encode(&ser)?;
            tw.sequence(alg_body_len, |aw| {
                aw.encode(&sig_oid)?;
                aw.encode(&Null)
            })?;
            encode_rdn_name(tw, &iss_atvs[..iss_len])?;
            tw.sequence(val_body_len, |vw| {
                vw.encode(&nb)?;
                vw.encode(&na)
            })?;
            encode_rdn_name(tw, &sub_atvs[..sub_len])?;
            tw.sequence(spki_body_len, |sw| {
                sw.sequence(spki_alg_body_len, |saw| {
                    saw.encode(&pk_oid)?;
                    saw.encode(&curve_oid)
                })?;
                sw.encode(&pk_bs)
            })?;
            Header::new(exts_ctx_tag, exts_seq_tlv_len).encode(tw)?;
            tw.sequence(exts_body_len, |ew| {
                ew.sequence(e1_body_len, |e1w| {
                    e1w.encode(&e1_oid)?;
                    e1w.encode(&e1_crit)?;
                    e1w.encode(&bc_os)
                })?;
                ew.sequence(e2_body_len, |e2w| {
                    e2w.encode(&e2_oid)?;
                    e2w.encode(&e2_bs)
                })?;
                ew.sequence(e3_body_len, |e3w| {
                    e3w.encode(&e3_oid)?;
                    e3w.encode(&dns_ctx)
                })
            })
        })?;
        cw.sequence(outer_alg_body_len, |ow| ow.encode(&outer_oid))?;
        cw.encode(&sig_bs)
    })?;

    let re = w.finish()?;
    if re != payload {
        return Ok(REJECTED);
    }
    Ok(mix(h, re.len() as u64))
}

fn process_kind1(
    payload: &[u8],
    sub: u8,
    enc_buf: &mut [u8; 2048],
    h0: u64,
) -> Result<u64, Error> {
    let mut h = mix(mix(h0, 1), u64::from(sub));
    let mut r = SliceReader::new(payload)?;

    let dummy_oid = ObjectIdentifier::new_unwrap("0.0");
    let dummy_utf8 = Utf8StringRef::new("")?;
    let mut ver: u8 = 0;
    let mut alg_oid = dummy_oid;
    let mut param_oid_opt: Option<ObjectIdentifier> = None;
    let mut pk_os_opt: Option<&OctetStringRef> = None;
    let mut attrs: [(ObjectIdentifier, Utf8StringRef<'_>); 4] = [(dummy_oid, dummy_utf8); 4];
    let mut attr_len = 0usize;
    let mut pub_bs_opt: Option<BitStringRef<'_>> = None;

    r.sequence(|tr| {
        ver = tr.decode()?;
        h = mix(h, u64::from(ver));

        tr.sequence(|ar| {
            alg_oid = ar.decode()?;
            h = fold_len_bytes(h, alg_oid.as_bytes());
            if (sub & 1) == 1 {
                let p_oid: ObjectIdentifier = ar.decode()?;
                h = fold_len_bytes(h, p_oid.as_bytes());
                param_oid_opt = Some(p_oid);
            } else {
                let _n: Null = ar.decode()?;
                h = mix(h, 0x05);
            }
            Ok::<(), Error>(())
        })?;

        let pk_os: &OctetStringRef = tr.decode()?;
        h = fold_len_bytes(h, pk_os.as_bytes());
        pk_os_opt = Some(pk_os);

        // attributes [0] IMPLICIT SET OF SEQUENCE { OID, UTF8String }
        let attrs_ctx = ContextSpecific::<SetOfRef<'_, AnyRef<'_>>>::decode_implicit(tr, TagNumber(0))?
            .ok_or_else(|| Error::from(ErrorKind::TagUnexpected { expected: None, actual: Tag::Null }))?;
        for item in attrs_ctx.value.iter() {
            if attr_len >= 4 {
                return Err(Error::from(ErrorKind::Overlength));
            }
            let pair = item.sequence(|ir| {
                let a_oid: ObjectIdentifier = ir.decode()?;
                let a_val: Utf8StringRef<'_> = ir.decode()?;
                Ok::<(ObjectIdentifier, Utf8StringRef<'_>), Error>((a_oid, a_val))
            })?;
            h = fold_len_bytes(h, pair.0.as_bytes());
            h = fold_len_bytes(h, pair.1.as_bytes());
            attrs[attr_len] = pair;
            attr_len += 1;
        }

        // publicKey [1] IMPLICIT BIT STRING
        let pub_ctx = ContextSpecific::<BitStringRef<'_>>::decode_implicit(tr, TagNumber(1))?
            .ok_or_else(|| Error::from(ErrorKind::TagUnexpected { expected: None, actual: Tag::Null }))?;
        h = mix(h, u64::from(pub_ctx.value.unused_bits()));
        h = fold_len_bytes(h, pub_ctx.value.raw_bytes());
        pub_bs_opt = Some(pub_ctx.value);
        Ok::<(), Error>(())
    })?;
    r.finish()?;

    // Re-encode canonically
    let pk_os = pk_os_opt.ok_or_else(|| Error::from(ErrorKind::Failed))?;
    let pub_bs = pub_bs_opt.ok_or_else(|| Error::from(ErrorKind::Failed))?;
    let param_len = match param_oid_opt {
        Some(p) => p.encoded_len()?,
        None => Null.encoded_len()?,
    };
    let alg_body_len = (alg_oid.encoded_len()? + param_len)?;
    let alg_tlv_len = alg_body_len.for_tlv(Tag::Sequence)?;

    let mut attrs_body_len = Length::ZERO;
    for (a_oid, a_val) in &attrs[..attr_len] {
        let el = (a_oid.encoded_len()? + a_val.encoded_len()?)?.for_tlv(Tag::Sequence)?;
        attrs_body_len = (attrs_body_len + el)?;
    }
    let attrs_tag = Tag::ContextSpecific {
        constructed: true,
        number: TagNumber(0),
    };
    let attrs_tlv_len = attrs_body_len.for_tlv(attrs_tag)?;
    let pub_ctx = ContextSpecificRef {
        tag_number: TagNumber(1),
        tag_mode: TagMode::Implicit,
        value: &pub_bs,
    };
    let top_body_len = (ver.encoded_len()?
        + alg_tlv_len
        + pk_os.encoded_len()?
        + attrs_tlv_len
        + pub_ctx.encoded_len()?)?;

    let mut w = SliceWriter::new(enc_buf);
    w.sequence(top_body_len, |tw| {
        tw.encode(&ver)?;
        tw.sequence(alg_body_len, |aw| {
            aw.encode(&alg_oid)?;
            if let Some(p) = param_oid_opt {
                aw.encode(&p)
            } else {
                aw.encode(&Null)
            }
        })?;
        tw.encode(&pk_os)?;
        Header::new(attrs_tag, attrs_body_len).encode(tw)?;
        for (a_oid, a_val) in &attrs[..attr_len] {
            let el_body = (a_oid.encoded_len()? + a_val.encoded_len()?)?;
            tw.sequence(el_body, |ew| {
                ew.encode(a_oid)?;
                ew.encode(a_val)
            })?;
        }
        tw.encode(&pub_ctx)
    })?;

    let re = w.finish()?;
    if re != payload {
        return Ok(REJECTED);
    }
    Ok(mix(h, re.len() as u64))
}

#[derive(Copy, Clone)]
struct RevEntry<'a> {
    ser: UintRef<'a>,
    rdate: UtcTime,
    reason: i64,
    comment: Ia5StringRef<'a>,
}

fn process_kind2(
    payload: &[u8],
    sub: u8,
    enc_buf: &mut [u8; 2048],
    h0: u64,
) -> Result<u64, Error> {
    let mut h = mix(mix(h0, 2), u64::from(sub));
    let mut r = SliceReader::new(payload)?;

    let dummy_oid = ObjectIdentifier::new_unwrap("0.0");
    let mut ver: i64 = 0;
    let mut alg_oid = dummy_oid;
    let mut tu_opt: Option<UtcTime> = None;
    let mut nu_opt: Option<GeneralizedTime> = None;
    let mut revs: [Option<RevEntry<'_>>; 8] = [None; 8];
    let mut rcount = 0usize;
    let mut crl_num: u64 = 0;
    let mut delta: i64 = 0;
    let mut itag_opt: Option<Utf8StringRef<'_>> = None;

    r.sequence(|tr| {
        ver = tr.decode()?;
        h = mix(h, ver as u64);

        tr.sequence(|ar| {
            alg_oid = ar.decode()?;
            let _n: Null = ar.decode()?;
            Ok::<(), Error>(())
        })?;
        h = fold_len_bytes(h, alg_oid.as_bytes());

        let tu: UtcTime = tr.decode()?;
        let nu: GeneralizedTime = tr.decode()?;
        h = mix(h, tu.to_unix_duration().as_secs());
        h = mix(h, nu.to_unix_duration().as_secs());
        tu_opt = Some(tu);
        nu_opt = Some(nu);

        // revokedCerts
        h = mix(h, u64::from(sub));
        tr.sequence(|rr| {
            while !rr.is_finished() {
                if rcount >= 8 {
                    return Err(Error::from(ErrorKind::Overlength));
                }
                rr.sequence(|er| {
                    let ser: UintRef<'_> = er.decode()?;
                    let rdate: UtcTime = er.decode()?;
                    let reason: i64 = er.decode()?;
                    let comment: Ia5StringRef<'_> = er.decode()?;
                    h = fold_len_bytes(h, ser.as_bytes());
                    h = mix(h, rdate.to_unix_duration().as_secs());
                    h = mix(h, reason as u64);
                    h = fold_len_bytes(h, comment.as_bytes());
                    revs[rcount] = Some(RevEntry {
                        ser,
                        rdate,
                        reason,
                        comment,
                    });
                    rcount += 1;
                    Ok::<(), Error>(())
                })?;
            }
            Ok::<(), Error>(())
        })?;

        // crlExtensions [0] EXPLICIT SEQUENCE
        let ext_ctx = ContextSpecific::<AnyRef<'_>>::decode_explicit(tr, TagNumber(0))?
            .ok_or_else(|| Error::from(ErrorKind::TagUnexpected { expected: None, actual: Tag::Null }))?;
        ext_ctx.value.sequence(|er| {
            crl_num = er.decode()?;
            delta = er.decode()?;
            h = mix(h, crl_num);
            h = mix(h, delta as u64);
            let ht_ctx = ContextSpecific::<Utf8StringRef<'_>>::decode_explicit(er, TagNumber(35))?
                .ok_or_else(|| Error::from(ErrorKind::TagUnexpected { expected: None, actual: Tag::Null }))?;
            h = fold_len_bytes(h, ht_ctx.value.as_bytes());
            itag_opt = Some(ht_ctx.value);
            Ok::<(), Error>(())
        })?;
        Ok::<(), Error>(())
    })?;
    r.finish()?;

    if rcount != usize::from(sub) {
        return Ok(REJECTED);
    }

    // Re-encode canonically
    let tu = tu_opt.ok_or_else(|| Error::from(ErrorKind::Failed))?;
    let nu = nu_opt.ok_or_else(|| Error::from(ErrorKind::Failed))?;
    let itag = itag_opt.ok_or_else(|| Error::from(ErrorKind::Failed))?;

    let alg_body_len = (alg_oid.encoded_len()? + Null.encoded_len()?)?;
    let alg_tlv_len = alg_body_len.for_tlv(Tag::Sequence)?;

    let mut revs_body_len = Length::ZERO;
    for slot in &revs[..rcount] {
        let e = slot.ok_or_else(|| Error::from(ErrorKind::Failed))?;
        let eb = (e.ser.encoded_len()?
            + e.rdate.encoded_len()?
            + e.reason.encoded_len()?
            + e.comment.encoded_len()?)?;
        revs_body_len = (revs_body_len + eb.for_tlv(Tag::Sequence)?)?;
    }
    let revs_tlv_len = revs_body_len.for_tlv(Tag::Sequence)?;

    let ht_ctx = ContextSpecificRef {
        tag_number: TagNumber(35),
        tag_mode: TagMode::Explicit,
        value: &itag,
    };
    let ext_body_len = (crl_num.encoded_len()? + delta.encoded_len()? + ht_ctx.encoded_len()?)?;
    let ext_seq_tlv_len = ext_body_len.for_tlv(Tag::Sequence)?;
    let ext_ctx_tag = Tag::ContextSpecific {
        constructed: true,
        number: TagNumber(0),
    };
    let ext_wrap_tlv_len = ext_seq_tlv_len.for_tlv(ext_ctx_tag)?;

    let top_body_len = (ver.encoded_len()?
        + alg_tlv_len
        + tu.encoded_len()?
        + nu.encoded_len()?
        + revs_tlv_len
        + ext_wrap_tlv_len)?;

    let mut w = SliceWriter::new(enc_buf);
    w.sequence(top_body_len, |tw| {
        tw.encode(&ver)?;
        tw.sequence(alg_body_len, |aw| {
            aw.encode(&alg_oid)?;
            aw.encode(&Null)
        })?;
        tw.encode(&tu)?;
        tw.encode(&nu)?;
        tw.sequence(revs_body_len, |rw| {
            for slot in &revs[..rcount] {
                let e = slot.ok_or_else(|| Error::from(ErrorKind::Failed))?;
                let eb = (e.ser.encoded_len()?
                    + e.rdate.encoded_len()?
                    + e.reason.encoded_len()?
                    + e.comment.encoded_len()?)?;
                rw.sequence(eb, |ew| {
                    ew.encode(&e.ser)?;
                    ew.encode(&e.rdate)?;
                    ew.encode(&e.reason)?;
                    ew.encode(&e.comment)
                })?;
            }
            Ok(())
        })?;
        Header::new(ext_ctx_tag, ext_seq_tlv_len).encode(tw)?;
        tw.sequence(ext_body_len, |ew| {
            ew.encode(&crl_num)?;
            ew.encode(&delta)?;
            ew.encode(&ht_ctx)
        })
    })?;

    let re = w.finish()?;
    if re != payload {
        return Ok(REJECTED);
    }
    Ok(mix(h, re.len() as u64))
}

fn try_decode_malformed(payload: &[u8], sub: u8) -> Result<(), Error> {
    let mut r = SliceReader::new(payload)?;
    match sub {
        0 | 1 => {
            r.sequence(|sr| {
                let _: u8 = sr.decode()?;
                Ok::<(), Error>(())
            })?;
            r.finish()
        }
        2 => {
            let _: bool = r.decode()?;
            r.finish()
        }
        3 => {
            let _: IntRef<'_> = r.decode()?;
            r.finish()
        }
        4 => {
            let _: BitStringRef<'_> = r.decode()?;
            r.finish()
        }
        5 => {
            let _: ObjectIdentifier = r.decode()?;
            r.finish()
        }
        6 => {
            if payload.first() == Some(&0x13) {
                let _: PrintableStringRef<'_> = r.decode()?;
            } else {
                let _: Utf8StringRef<'_> = r.decode()?;
            }
            r.finish()
        }
        7 => {
            if payload.first() == Some(&0x17) {
                let _: UtcTime = r.decode()?;
            } else {
                let _: GeneralizedTime = r.decode()?;
            }
            r.finish()
        }
        8 => {
            let _ = Header::decode(&mut r)?;
            Ok(())
        }
        _ => {
            if payload.first() == Some(&0x31) {
                let _: SetOfRef<'_, AnyRef<'_>> = r.decode()?;
            } else {
                r.sequence(|sr| {
                    let _: u8 = sr.decode()?;
                    Ok::<(), Error>(())
                })?;
            }
            r.finish()
        }
    }
}

pub fn one_call(data: &[u8]) -> u64 {
    if data.len() < 16 || &data[0..4] != b"DER1" {
        return REJECTED;
    }
    let count = read_u32_le(data, 4);
    if count == 0 {
        return REJECTED;
    }

    let n = data.len();
    let mut pos = 16usize;
    let mut h = FNV_OFFSET;
    let mut enc_buf = [0u8; 2048];
    let mut bc_buf = [0u8; 32];

    for _ in 0..count {
        if pos + 6 > n {
            return REJECTED;
        }
        let kind = data[pos];
        let sub = data[pos + 1];
        let rlen = read_u32_le(data, pos + 2);
        pos += 6;
        if rlen > 2048 || pos + rlen > n {
            return REJECTED;
        }
        let payload = &data[pos..pos + rlen];
        pos += rlen;

        match kind {
            0 => match process_kind0(payload, sub, &mut enc_buf, &mut bc_buf, h) {
                Ok(next) => h = next,
                Err(_) => return REJECTED,
            },
            1 => match process_kind1(payload, sub, &mut enc_buf, h) {
                Ok(next) => h = next,
                Err(_) => return REJECTED,
            },
            2 => match process_kind2(payload, sub, &mut enc_buf, h) {
                Ok(next) => h = next,
                Err(_) => return REJECTED,
            },
            3 => {
                if try_decode_malformed(payload, sub).is_ok() {
                    return REJECTED;
                }
                h = mix(mix(h, 3), u64::from(sub));
                h = mix(h, 0x52_45_4a_00 | u64::from(sub));
                h = mix(h, rlen as u64);
            }
            _ => return REJECTED,
        }

        if h == REJECTED {
            return REJECTED;
        }
    }

    if pos != n {
        return REJECTED;
    }
    let out = mix(h, count as u64);
    if out == REJECTED { out ^ 1 } else { out }
}

pub fn run_kernel(data: &[u8], seed: u32, iters: u32) -> u64 {
    let mut h = 0u64;
    for i in 0..iters {
        let payload = one_call(data);
        if payload == REJECTED {
            return REJECTED;
        }
        h = h.wrapping_mul(FNV_PRIME) ^ (payload ^ u64::from(seed) ^ u64::from(i));
    }
    h
}

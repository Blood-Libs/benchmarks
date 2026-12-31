use chrono::{Datelike, Timelike};
use imap_codec::{
    decode::Decoder,
    imap_types::{
        auth::AuthMechanism,
        body::{BodyStructure, SpecificFields},
        core::{IString, NString},
        envelope::{Address, Envelope},
        extensions::uidplus::{UidElement, UidSet},
        fetch::{MessageDataItem, Part, Section},
        flag::{Flag, FlagFetch, FlagNameAttribute, FlagPerm},
        mailbox::Mailbox,
        response::{
            Bye, Capability, Code, CommandContinuationRequest, Data, Response, Status, StatusBody,
            StatusKind, Tagged,
        },
        status::StatusDataItem,
    },
    ResponseCodec,
};

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

#[inline]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(FNV_PRIME)
}

#[inline]
fn fold_bytes(h: u64, bs: &[u8]) -> u64 {
    let mut acc = mix(h, bs.len() as u64);
    for &b in bs {
        acc = (acc ^ (b as u64)).wrapping_mul(FNV_PRIME);
    }
    acc
}

fn fold_nstring(h: u64, ns: &NString<'_>) -> u64 {
    match &ns.0 {
        None => mix(h, 0),
        Some(s) => fold_bytes(mix(h, 1), s.as_ref()),
    }
}

fn fold_mailbox(h: u64, mbx: &Mailbox<'_>) -> u64 {
    match mbx {
        Mailbox::Inbox => fold_bytes(mix(h, 1), b"INBOX"),
        Mailbox::Other(other) => fold_bytes(mix(h, 2), other.as_ref()),
    }
}

fn fold_flag(h: u64, fl: &Flag<'_>) -> u64 {
    match fl {
        Flag::Answered => mix(h, 1),
        Flag::Deleted => mix(h, 2),
        Flag::Draft => mix(h, 3),
        Flag::Flagged => mix(h, 4),
        Flag::Seen => mix(h, 5),
        Flag::Extension(_) => {
            let s = fl.to_string();
            let bs = s.as_bytes();
            fold_bytes(mix(h, 8), bs.strip_prefix(b"\\").unwrap_or(bs))
        }
        Flag::Keyword(kw) => fold_bytes(mix(h, 9), kw.as_ref().as_bytes()),
    }
}

fn fold_flag_fetch(h: u64, fl: &FlagFetch<'_>) -> u64 {
    match fl {
        FlagFetch::Flag(f) => fold_flag(h, f),
        FlagFetch::Recent => mix(h, 6),
    }
}

fn fold_flag_perm(h: u64, fl: &FlagPerm<'_>) -> u64 {
    match fl {
        FlagPerm::Flag(f) => fold_flag(h, f),
        FlagPerm::Asterisk => mix(h, 7),
    }
}

fn fold_mbx_attr(h: u64, attr: &FlagNameAttribute<'_>) -> u64 {
    match attr {
        FlagNameAttribute::Noinferiors => fold_bytes(mix(h, 1), b"Noinferiors"),
        FlagNameAttribute::Noselect => fold_bytes(mix(h, 2), b"Noselect"),
        FlagNameAttribute::Marked => fold_bytes(mix(h, 3), b"Marked"),
        FlagNameAttribute::Unmarked => fold_bytes(mix(h, 4), b"Unmarked"),
        FlagNameAttribute::Extension(_) => {
            let s = attr.to_string();
            let bs = s.as_bytes();
            fold_bytes(mix(h, 5), bs.strip_prefix(b"\\").unwrap_or(bs))
        }
    }
}

fn fold_capability(h: u64, cap: &Capability<'_>) -> u64 {
    match cap {
        Capability::Imap4Rev1 => fold_bytes(h, b"IMAP4REV1"),
        Capability::Auth(AuthMechanism::Plain) => fold_bytes(h, b"AUTH=PLAIN"),
        Capability::Auth(AuthMechanism::Login) => fold_bytes(h, b"AUTH=LOGIN"),
        Capability::Auth(AuthMechanism::XOAuth2) => fold_bytes(h, b"AUTH=XOAUTH2"),
        Capability::LoginDisabled => fold_bytes(h, b"LOGINDISABLED"),
        Capability::Idle => fold_bytes(h, b"IDLE"),
        Capability::SaslIr => fold_bytes(h, b"SASL-IR"),
        Capability::Enable => fold_bytes(h, b"ENABLE"),
        Capability::LiteralPlus => fold_bytes(h, b"LITERAL+"),
        Capability::LiteralMinus => fold_bytes(h, b"LITERAL-"),
        Capability::Move => fold_bytes(h, b"MOVE"),
        Capability::Unselect => fold_bytes(h, b"UNSELECT"),
        Capability::Binary => fold_bytes(h, b"BINARY"),
        Capability::UidPlus => fold_bytes(h, b"UIDPLUS"),
        Capability::ListExtended => fold_bytes(h, b"LIST-EXTENDED"),
        other => fold_bytes(h, other.to_string().as_bytes()),
    }
}

fn fold_uid_set(h_in: u64, set: &UidSet) -> u64 {
    let slice = set.0.as_ref();
    let mut h = mix(h_in, slice.len() as u64);
    for elem in slice {
        h = match elem {
            UidElement::Single(u) => mix(mix(h, 1), u.get() as u64),
            UidElement::Range(a, b) => mix(mix(mix(h, 2), a.get() as u64), b.get() as u64),
        };
    }
    h
}

fn fold_code(h_in: u64, opt: Option<&Code<'_>>) -> u64 {
    match opt {
        None => mix(h_in, 0),
        Some(code) => {
            let mut h = mix(h_in, 1);
            match code {
                Code::Alert => mix(h, 1),
                Code::BadCharset { allowed } => {
                    h = mix(mix(h, 2), allowed.len() as u64);
                    for cs in allowed {
                        h = fold_bytes(h, cs.as_ref().as_bytes());
                    }
                    h
                }
                Code::Capability(caps) => {
                    let cs = caps.as_ref();
                    h = mix(mix(h, 3), cs.len() as u64);
                    for cap in cs {
                        h = fold_capability(h, cap);
                    }
                    h
                }
                Code::Parse => mix(h, 4),
                Code::PermanentFlags(fls) => {
                    h = mix(mix(h, 5), fls.len() as u64);
                    for f in fls {
                        h = fold_flag_perm(h, f);
                    }
                    h
                }
                Code::ReadOnly => mix(h, 6),
                Code::ReadWrite => mix(h, 7),
                Code::TryCreate => mix(h, 8),
                Code::UidNext(v) => mix(mix(h, 9), v.get() as u64),
                Code::UidValidity(v) => mix(mix(h, 10), v.get() as u64),
                Code::Unseen(v) => mix(mix(h, 11), v.get() as u64),
                Code::AppendUid { uid_validity, uid } => {
                    mix(mix(mix(h, 12), uid_validity.get() as u64), uid.get() as u64)
                }
                Code::CopyUid {
                    uid_validity,
                    source,
                    destination,
                } => {
                    let h1 = mix(mix(h, 13), uid_validity.get() as u64);
                    let h2 = fold_uid_set(h1, source);
                    fold_uid_set(h2, destination)
                }
                Code::UidNotSticky => mix(h, 14),
                Code::CompressionActive => mix(h, 15),
                Code::OverQuota => mix(h, 16),
                Code::TooBig => mix(h, 17),
                Code::UnknownCte => mix(h, 18),
                Code::Other(raw) => fold_bytes(mix(h, 99), raw.inner()),
            }
        }
    }
}

fn fold_status_kind(h: u64, kind: StatusKind) -> u64 {
    let tag: u64 = match kind {
        StatusKind::Ok => 1,
        StatusKind::No => 2,
        StatusKind::Bad => 3,
    };
    mix(h, tag)
}

fn fold_addr_list(h_in: u64, addrs: &[Address<'_>]) -> u64 {
    let mut h = mix(h_in, addrs.len() as u64);
    for a in addrs {
        h = fold_nstring(h, &a.name);
        h = fold_nstring(h, &a.adl);
        h = fold_nstring(h, &a.mailbox);
        h = fold_nstring(h, &a.host);
    }
    h
}

fn fold_envelope(h_in: u64, env: &Envelope<'_>) -> u64 {
    let mut h = fold_nstring(h_in, &env.date);
    h = fold_nstring(h, &env.subject);
    h = fold_addr_list(h, &env.from);
    h = fold_addr_list(h, &env.sender);
    h = fold_addr_list(h, &env.reply_to);
    h = fold_addr_list(h, &env.to);
    h = fold_addr_list(h, &env.cc);
    h = fold_addr_list(h, &env.bcc);
    h = fold_nstring(h, &env.in_reply_to);
    fold_nstring(h, &env.message_id)
}

fn fold_body_params(h_in: u64, params: &[(IString<'_>, IString<'_>)]) -> u64 {
    let mut h = mix(h_in, params.len() as u64);
    for (k, v) in params {
        h = fold_bytes(h, k.as_ref());
        h = fold_bytes(h, v.as_ref());
    }
    h
}

fn fold_body_structure(h_in: u64, bs: &BodyStructure<'_>) -> u64 {
    match bs {
        BodyStructure::Single {
            body,
            extension_data,
        } => {
            let mut h = mix(h_in, 1);
            h = match &body.specific {
                SpecificFields::Basic { r#type, subtype } => {
                    fold_bytes(fold_bytes(mix(h, 1), r#type.as_ref()), subtype.as_ref())
                }
                SpecificFields::Text {
                    subtype,
                    number_of_lines,
                } => mix(
                    fold_bytes(mix(h, 2), subtype.as_ref()),
                    *number_of_lines as u64,
                ),
                SpecificFields::Message {
                    envelope,
                    body_structure,
                    number_of_lines,
                } => {
                    let h1 = fold_envelope(mix(h, 3), envelope);
                    let h2 = fold_body_structure(h1, body_structure);
                    mix(h2, *number_of_lines as u64)
                }
            };
            h = fold_body_params(h, &body.basic.parameter_list);
            h = fold_nstring(h, &body.basic.id);
            h = fold_nstring(h, &body.basic.description);
            h = fold_bytes(h, body.basic.content_transfer_encoding.as_ref());
            h = mix(h, body.basic.size as u64);
            match extension_data {
                Some(ext) => fold_nstring(mix(h, 1), &ext.md5),
                None => mix(h, 0),
            }
        }
        BodyStructure::Multi {
            bodies,
            subtype,
            extension_data,
        } => {
            let slice = bodies.as_ref();
            let mut h = mix(mix(h_in, 2), slice.len() as u64);
            for part in slice {
                h = fold_body_structure(h, part);
            }
            h = fold_bytes(h, subtype.as_ref());
            match extension_data {
                Some(ext) => fold_body_params(mix(h, 1), &ext.parameter_list),
                None => mix(h, 0),
            }
        }
    }
}

fn fold_opt_part(h_in: u64, part: Option<&Part>) -> u64 {
    match part {
        None => mix(h_in, 0),
        Some(p) => {
            let slice = p.0.as_ref();
            let mut h = mix(h_in, slice.len() as u64);
            for n in slice {
                h = mix(h, n.get() as u64);
            }
            h
        }
    }
}

fn fold_section(h_in: u64, sec: Option<&Section<'_>>) -> u64 {
    match sec {
        None => mix(h_in, 0),
        Some(Section::Part(p)) => fold_opt_part(mix(h_in, 1), Some(p)),
        Some(Section::Header(p)) => fold_opt_part(mix(h_in, 2), p.as_ref()),
        Some(Section::HeaderFields(p, flds)) => {
            let mut h = fold_opt_part(mix(h_in, 3), p.as_ref());
            let slice = flds.as_ref();
            h = mix(h, slice.len() as u64);
            for f in slice {
                h = fold_bytes(h, f.as_ref());
            }
            h
        }
        Some(Section::HeaderFieldsNot(p, flds)) => {
            let mut h = fold_opt_part(mix(h_in, 4), p.as_ref());
            let slice = flds.as_ref();
            h = mix(h, slice.len() as u64);
            for f in slice {
                h = fold_bytes(h, f.as_ref());
            }
            h
        }
        Some(Section::Text(p)) => fold_opt_part(mix(h_in, 5), p.as_ref()),
        Some(Section::Mime(p)) => fold_opt_part(mix(h_in, 6), Some(p)),
    }
}

fn fold_fetch_item(h_in: u64, item: &MessageDataItem<'_>) -> u64 {
    match item {
        MessageDataItem::Flags(fls) => {
            let mut h = mix(mix(h_in, 1), fls.len() as u64);
            for f in fls {
                h = fold_flag_fetch(h, f);
            }
            h
        }
        MessageDataItem::Uid(u) => mix(mix(h_in, 2), u.get() as u64),
        MessageDataItem::Rfc822Size(sz) => mix(mix(h_in, 3), *sz as u64),
        MessageDataItem::InternalDate(dt) => {
            let c = dt.as_ref();
            let tz_shifted = (c.offset().local_minus_utc() as i64 + 86400) as u64;
            let mut h = mix(h_in, 4);
            h = mix(h, c.year() as u64);
            h = mix(h, c.month() as u64);
            h = mix(h, c.day() as u64);
            h = mix(h, c.hour() as u64);
            h = mix(h, c.minute() as u64);
            h = mix(h, c.second() as u64);
            mix(h, tz_shifted)
        }
        MessageDataItem::Envelope(env) => fold_envelope(mix(h_in, 5), env),
        MessageDataItem::Body(bs) => fold_body_structure(mix(h_in, 6), bs),
        MessageDataItem::BodyStructure(bs) => fold_body_structure(mix(h_in, 7), bs),
        MessageDataItem::BodyExt {
            section,
            origin,
            data,
        } => {
            let mut h = fold_section(mix(h_in, 8), section.as_ref());
            h = match origin {
                Some(o) => mix(mix(h, 1), *o as u64),
                None => mix(h, 0),
            };
            fold_nstring(h, data)
        }
        MessageDataItem::Rfc822(ns) => fold_nstring(mix(h_in, 9), ns),
        MessageDataItem::Rfc822Header(ns) => fold_nstring(mix(h_in, 10), ns),
        MessageDataItem::Rfc822Text(ns) => fold_nstring(mix(h_in, 11), ns),
        MessageDataItem::Binary { section, value } => {
            let mut h = mix(mix(h_in, 12), section.len() as u64);
            for n in section {
                h = mix(h, n.get() as u64);
            }
            match value {
                imap_codec::imap_types::core::NString8::NString(ns) => fold_nstring(h, ns),
                imap_codec::imap_types::core::NString8::Literal8(l8) => {
                    fold_bytes(mix(h, 1), l8.data.as_ref())
                }
            }
        }
        MessageDataItem::BinarySize { section, size } => {
            let mut h = mix(mix(h_in, 13), section.len() as u64);
            for n in section {
                h = mix(h, n.get() as u64);
            }
            mix(h, *size as u64)
        }
    }
}

pub fn one_call(data: &[u8]) -> u64 {
    if data.is_empty() {
        return REJECTED;
    }
    let codec = ResponseCodec::default();
    let mut rem = data;
    let mut h = FNV_OFFSET;
    let mut count: u64 = 0;

    while !rem.is_empty() {
        let (next_rem, resp) = match codec.decode(rem) {
            Ok(pair) => pair,
            Err(_) => return REJECTED,
        };
        if next_rem.len() == rem.len() {
            return REJECTED;
        }
        rem = next_rem;
        match resp {
            Response::Status(Status::Tagged(Tagged { tag, body })) => {
                h = fold_bytes(mix(h, 1), tag.inner().as_bytes());
                h = fold_status_kind(h, body.kind);
                h = fold_code(h, body.code.as_ref());
                h = fold_bytes(h, body.text.inner().as_bytes());
            }
            Response::Status(Status::Untagged(StatusBody { kind, code, text })) => {
                h = mix(h, 2);
                h = fold_status_kind(h, kind);
                h = fold_code(h, code.as_ref());
                h = fold_bytes(h, text.inner().as_bytes());
            }
            Response::Status(Status::Bye(Bye { code, text })) => {
                h = mix(mix(h, 2), 4);
                h = fold_code(h, code.as_ref());
                h = fold_bytes(h, text.inner().as_bytes());
            }
            Response::CommandContinuationRequest(CommandContinuationRequest::Basic(basic)) => {
                h = mix(mix(h, 3), 1);
                h = fold_code(h, basic.code());
                h = fold_bytes(h, basic.text().inner().as_bytes());
            }
            Response::CommandContinuationRequest(CommandContinuationRequest::Base64(bs)) => {
                h = fold_bytes(mix(mix(h, 3), 2), bs.as_ref());
            }
            Response::Data(d) => {
                h = mix(h, 4);
                match d {
                    Data::Capability(caps) => {
                        let cs = caps.as_ref();
                        h = mix(mix(h, 1), cs.len() as u64);
                        for cap in cs {
                            h = fold_capability(h, cap);
                        }
                    }
                    Data::List {
                        items,
                        delimiter,
                        mailbox,
                    } => {
                        h = mix(mix(h, 2), items.len() as u64);
                        for attr in &items {
                            h = fold_mbx_attr(h, attr);
                        }
                        h = match delimiter {
                            Some(q) => mix(mix(h, 1), q.inner() as u8 as u64),
                            None => mix(h, 0),
                        };
                        h = fold_mailbox(h, &mailbox);
                    }
                    Data::Lsub {
                        items,
                        delimiter,
                        mailbox,
                    } => {
                        h = mix(mix(h, 3), items.len() as u64);
                        for attr in &items {
                            h = fold_mbx_attr(h, attr);
                        }
                        h = match delimiter {
                            Some(q) => mix(mix(h, 1), q.inner() as u8 as u64),
                            None => mix(h, 0),
                        };
                        h = fold_mailbox(h, &mailbox);
                    }
                    Data::Status { mailbox, items } => {
                        h = fold_mailbox(mix(h, 4), &mailbox);
                        let slice = items.as_ref();
                        h = mix(h, slice.len() as u64);
                        for it in slice {
                            h = match it {
                                StatusDataItem::Messages(v) => mix(mix(h, 1), *v as u64),
                                StatusDataItem::Recent(v) => mix(mix(h, 2), *v as u64),
                                StatusDataItem::UidNext(v) => mix(mix(h, 3), v.get() as u64),
                                StatusDataItem::UidValidity(v) => mix(mix(h, 4), v.get() as u64),
                                StatusDataItem::Unseen(v) => mix(mix(h, 5), *v as u64),
                                StatusDataItem::Deleted(v) => mix(mix(h, 6), *v as u64),
                                StatusDataItem::DeletedStorage(v) => mix(mix(h, 7), *v),
                            };
                        }
                    }
                    Data::Search(ids) => {
                        h = mix(mix(h, 5), ids.len() as u64);
                        for id in ids {
                            h = mix(h, id.get() as u64);
                        }
                    }
                    Data::Flags(fls) => {
                        h = mix(mix(h, 6), fls.len() as u64);
                        for f in &fls {
                            h = fold_flag(h, f);
                        }
                    }
                    Data::Exists(v) => {
                        h = mix(mix(h, 7), v as u64);
                    }
                    Data::Recent(v) => {
                        h = mix(mix(h, 8), v as u64);
                    }
                    Data::Expunge(v) => {
                        h = mix(mix(h, 9), v.get() as u64);
                    }
                    Data::Fetch { seq, items } => {
                        let slice = items.as_ref();
                        h = mix(mix(mix(h, 10), seq.get() as u64), slice.len() as u64);
                        for it in slice {
                            h = fold_fetch_item(h, it);
                        }
                    }
                    Data::Enabled { capabilities } => {
                        h = mix(mix(h, 11), capabilities.len() as u64);
                        for cap in &capabilities {
                            h = fold_bytes(h, cap.to_string().as_bytes());
                        }
                    }
                    Data::Sort(_) | Data::Thread(_) | Data::Quota { .. } | Data::QuotaRoot { .. } => {
                        return REJECTED;
                    }
                }
            }
        }
        count += 1;
    }
    mix(h, count)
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

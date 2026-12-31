use std::io::Cursor;

use thrift::protocol::{
    TBinaryInputProtocol, TBinaryOutputProtocol, TCompactInputProtocol, TCompactOutputProtocol,
    TFieldIdentifier, TInputProtocol, TListIdentifier, TMapIdentifier, TMessageIdentifier,
    TMessageType, TOutputProtocol, TSetIdentifier, TStructIdentifier, TType,
};
use uuid::Uuid;

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;
const COMPACT_PROTOCOL_ID: u8 = 0x82;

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

struct SubMeta {
    verified: bool,
    retries: i32,
    source: String,
    latency_ms: f64,
}

struct RpcPayload {
    name: String,
    msg_type: TMessageType,
    seq_id: i32,
    active: bool,
    priority: i8,
    region_code: i16,
    event_id: i32,
    timestamp_delta: i64,
    score: f64,
    tenant: String,
    payload_blob: Vec<u8>,
    trace_id: Uuid,
    samples: Vec<i32>,
    tags: Vec<String>,
    counters: Vec<(String, i64)>,
    meta: SubMeta,
    flags: i32,
    terminal: bool,
}

impl RpcPayload {
    fn new() -> Self {
        Self {
            name: String::new(),
            msg_type: TMessageType::Call,
            seq_id: 0,
            active: false,
            priority: 0,
            region_code: 0,
            event_id: 0,
            timestamp_delta: 0,
            score: 0.0,
            tenant: String::new(),
            payload_blob: Vec::new(),
            trace_id: Uuid::nil(),
            samples: Vec::with_capacity(32),
            tags: Vec::with_capacity(8),
            counters: Vec::with_capacity(8),
            meta: SubMeta {
                verified: false,
                retries: 0,
                source: String::new(),
                latency_ms: 0.0,
            },
            flags: 0,
            terminal: false,
        }
    }

    fn reset(&mut self) {
        self.name.clear();
        self.msg_type = TMessageType::Call;
        self.seq_id = 0;
        self.active = false;
        self.priority = 0;
        self.region_code = 0;
        self.event_id = 0;
        self.timestamp_delta = 0;
        self.score = 0.0;
        self.tenant.clear();
        self.payload_blob.clear();
        self.trace_id = Uuid::nil();
        self.samples.clear();
        self.tags.clear();
        self.counters.clear();
        self.meta.verified = false;
        self.meta.retries = 0;
        self.meta.source.clear();
        self.meta.latency_ms = 0.0;
        self.flags = 0;
        self.terminal = false;
    }
}

fn decode_msg<P: TInputProtocol>(proto: &mut P, out: &mut RpcPayload) -> thrift::Result<()> {
    out.reset();
    let hdr = proto.read_message_begin()?;
    out.name = hdr.name;
    out.msg_type = hdr.message_type;
    out.seq_id = hdr.sequence_number;

    proto.read_struct_begin()?;
    loop {
        let fh = proto.read_field_begin()?;
        if fh.field_type == TType::Stop {
            break;
        }
        match fh.id {
            Some(1) => out.active = proto.read_bool()?,
            Some(2) => out.priority = proto.read_i8()?,
            Some(3) => out.region_code = proto.read_i16()?,
            Some(4) => out.event_id = proto.read_i32()?,
            Some(5) => out.timestamp_delta = proto.read_i64()?,
            Some(6) => out.score = proto.read_double()?,
            Some(7) => out.tenant = proto.read_string()?,
            Some(8) => out.payload_blob = proto.read_bytes()?,
            Some(9) => out.trace_id = proto.read_uuid()?,
            Some(10) => {
                let lh = proto.read_list_begin()?;
                for _ in 0..lh.size {
                    out.samples.push(proto.read_i32()?);
                }
                proto.read_list_end()?;
            }
            Some(11) => {
                let sh = proto.read_set_begin()?;
                for _ in 0..sh.size {
                    out.tags.push(proto.read_string()?);
                }
                proto.read_set_end()?;
            }
            Some(12) => {
                let mh = proto.read_map_begin()?;
                for _ in 0..mh.size {
                    let k = proto.read_string()?;
                    let v = proto.read_i64()?;
                    out.counters.push((k, v));
                }
                proto.read_map_end()?;
            }
            Some(13) => {
                proto.read_struct_begin()?;
                loop {
                    let sfh = proto.read_field_begin()?;
                    if sfh.field_type == TType::Stop {
                        break;
                    }
                    match sfh.id {
                        Some(1) => out.meta.verified = proto.read_bool()?,
                        Some(2) => out.meta.retries = proto.read_i32()?,
                        Some(4) => out.meta.source = proto.read_string()?,
                        Some(22) => out.meta.latency_ms = proto.read_double()?,
                        _ => proto.skip(sfh.field_type)?,
                    }
                    proto.read_field_end()?;
                }
                proto.read_struct_end()?;
            }
            Some(31) => out.flags = proto.read_i32()?,
            Some(99) => out.terminal = proto.read_bool()?,
            _ => proto.skip(fh.field_type)?,
        }
        proto.read_field_end()?;
    }
    proto.read_struct_end()?;
    proto.read_message_end()?;
    Ok(())
}

fn encode_msg<P: TOutputProtocol>(p: &RpcPayload, proto: &mut P) -> thrift::Result<()> {
    let msg_id = TMessageIdentifier {
        name: p.name.clone(),
        message_type: p.msg_type,
        sequence_number: p.seq_id,
    };
    proto.write_message_begin(&msg_id)?;
    let empty_struct = TStructIdentifier {
        name: String::new(),
    };
    proto.write_struct_begin(&empty_struct)?;

    proto.write_field_begin(&TFieldIdentifier {
        name: None,
        field_type: TType::Bool,
        id: Some(1),
    })?;
    proto.write_bool(p.active)?;
    proto.write_field_end()?;

    proto.write_field_begin(&TFieldIdentifier {
        name: None,
        field_type: TType::I08,
        id: Some(2),
    })?;
    proto.write_i8(p.priority)?;
    proto.write_field_end()?;

    proto.write_field_begin(&TFieldIdentifier {
        name: None,
        field_type: TType::I16,
        id: Some(3),
    })?;
    proto.write_i16(p.region_code)?;
    proto.write_field_end()?;

    proto.write_field_begin(&TFieldIdentifier {
        name: None,
        field_type: TType::I32,
        id: Some(4),
    })?;
    proto.write_i32(p.event_id)?;
    proto.write_field_end()?;

    proto.write_field_begin(&TFieldIdentifier {
        name: None,
        field_type: TType::I64,
        id: Some(5),
    })?;
    proto.write_i64(p.timestamp_delta)?;
    proto.write_field_end()?;

    proto.write_field_begin(&TFieldIdentifier {
        name: None,
        field_type: TType::Double,
        id: Some(6),
    })?;
    proto.write_double(p.score)?;
    proto.write_field_end()?;

    proto.write_field_begin(&TFieldIdentifier {
        name: None,
        field_type: TType::String,
        id: Some(7),
    })?;
    proto.write_string(&p.tenant)?;
    proto.write_field_end()?;

    proto.write_field_begin(&TFieldIdentifier {
        name: None,
        field_type: TType::String,
        id: Some(8),
    })?;
    proto.write_bytes(&p.payload_blob)?;
    proto.write_field_end()?;

    proto.write_field_begin(&TFieldIdentifier {
        name: None,
        field_type: TType::Uuid,
        id: Some(9),
    })?;
    proto.write_uuid(&p.trace_id)?;
    proto.write_field_end()?;

    proto.write_field_begin(&TFieldIdentifier {
        name: None,
        field_type: TType::List,
        id: Some(10),
    })?;
    proto.write_list_begin(&TListIdentifier {
        element_type: TType::I32,
        size: p.samples.len() as i32,
    })?;
    for &s in &p.samples {
        proto.write_i32(s)?;
    }
    proto.write_list_end()?;
    proto.write_field_end()?;

    proto.write_field_begin(&TFieldIdentifier {
        name: None,
        field_type: TType::Set,
        id: Some(11),
    })?;
    proto.write_set_begin(&TSetIdentifier {
        element_type: TType::String,
        size: p.tags.len() as i32,
    })?;
    for tag in &p.tags {
        proto.write_string(tag)?;
    }
    proto.write_set_end()?;
    proto.write_field_end()?;

    proto.write_field_begin(&TFieldIdentifier {
        name: None,
        field_type: TType::Map,
        id: Some(12),
    })?;
    proto.write_map_begin(&TMapIdentifier {
        key_type: Some(TType::String),
        value_type: Some(TType::I64),
        size: p.counters.len() as i32,
    })?;
    for (k, v) in &p.counters {
        proto.write_string(k)?;
        proto.write_i64(*v)?;
    }
    proto.write_map_end()?;
    proto.write_field_end()?;

    proto.write_field_begin(&TFieldIdentifier {
        name: None,
        field_type: TType::Struct,
        id: Some(13),
    })?;
    proto.write_struct_begin(&empty_struct)?;

    proto.write_field_begin(&TFieldIdentifier {
        name: None,
        field_type: TType::Bool,
        id: Some(1),
    })?;
    proto.write_bool(p.meta.verified)?;
    proto.write_field_end()?;

    proto.write_field_begin(&TFieldIdentifier {
        name: None,
        field_type: TType::I32,
        id: Some(2),
    })?;
    proto.write_i32(p.meta.retries)?;
    proto.write_field_end()?;

    proto.write_field_begin(&TFieldIdentifier {
        name: None,
        field_type: TType::String,
        id: Some(4),
    })?;
    proto.write_string(&p.meta.source)?;
    proto.write_field_end()?;

    proto.write_field_begin(&TFieldIdentifier {
        name: None,
        field_type: TType::Double,
        id: Some(22),
    })?;
    proto.write_double(p.meta.latency_ms)?;
    proto.write_field_end()?;

    proto.write_field_stop()?;
    proto.write_struct_end()?;
    proto.write_field_end()?;

    proto.write_field_begin(&TFieldIdentifier {
        name: None,
        field_type: TType::I32,
        id: Some(31),
    })?;
    proto.write_i32(p.flags)?;
    proto.write_field_end()?;

    proto.write_field_begin(&TFieldIdentifier {
        name: None,
        field_type: TType::Bool,
        id: Some(99),
    })?;
    proto.write_bool(p.terminal)?;
    proto.write_field_end()?;

    proto.write_field_stop()?;
    proto.write_struct_end()?;
    proto.write_message_end()?;
    proto.flush()?;
    Ok(())
}

fn fold_decoded_and_wire(mut h: u64, p: &RpcPayload, reencoded: &[u8]) -> u64 {
    let mt_u8: u8 = p.msg_type.into();
    h = mix(h, mt_u8 as u64);
    h = mix(h, (p.seq_id as u32) as u64);
    h = fold_bytes(h, p.name.as_bytes());
    h = mix(h, p.active as u64);
    h = mix(h, (p.priority as u8) as u64);
    h = mix(h, (p.region_code as u16) as u64);
    h = mix(h, (p.event_id as u32) as u64);
    h = mix(h, p.timestamp_delta as u64);
    h = mix(h, p.score.to_bits());
    h = fold_bytes(h, p.tenant.as_bytes());
    h = fold_bytes(h, &p.payload_blob);
    h = fold_bytes(h, p.trace_id.as_bytes());

    h = mix(h, p.samples.len() as u64);
    for &s in &p.samples {
        h = mix(h, (s as u32) as u64);
    }

    h = mix(h, p.tags.len() as u64);
    for tag in &p.tags {
        h = fold_bytes(h, tag.as_bytes());
    }

    h = mix(h, p.counters.len() as u64);
    for (k, v) in &p.counters {
        h = fold_bytes(h, k.as_bytes());
        h = mix(h, *v as u64);
    }

    h = mix(h, p.meta.verified as u64);
    h = mix(h, (p.meta.retries as u32) as u64);
    h = fold_bytes(h, p.meta.source.as_bytes());
    h = mix(h, p.meta.latency_ms.to_bits());
    h = mix(h, (p.flags as u32) as u64);
    h = mix(h, p.terminal as u64);
    h = mix(h, reencoded.len() as u64);
    fold_bytes(h, reencoded)
}

pub fn one_call(data: &[u8]) -> u64 {
    let n = data.len();
    let mut pos: usize = 0;
    let mut count: u64 = 0;
    let mut h: u64 = FNV_OFFSET;
    let mut payload = RpcPayload::new();
    let mut out_buf: Vec<u8> = Vec::with_capacity(512);

    while pos < n {
        if n - pos < 4 {
            return REJECTED;
        }
        let msg_len = u32::from_le_bytes([data[pos], data[pos + 1], data[pos + 2], data[pos + 3]])
            as usize;
        pos += 4;
        if msg_len == 0 || n - pos < msg_len {
            return REJECTED;
        }
        let msg = &data[pos..pos + msg_len];
        pos += msg_len;

        let first = msg[0];
        out_buf.clear();
        if first == COMPACT_PROTOCOL_ID {
            let mut cursor = Cursor::new(msg);
            {
                let mut i_prot = TCompactInputProtocol::new(&mut cursor);
                if decode_msg(&mut i_prot, &mut payload).is_err() {
                    return REJECTED;
                }
            }
            if cursor.position() as usize != msg_len {
                return REJECTED;
            }
            {
                let mut o_prot = TBinaryOutputProtocol::new(&mut out_buf, true);
                if encode_msg(&payload, &mut o_prot).is_err() {
                    return REJECTED;
                }
            }
            h = fold_decoded_and_wire(h, &payload, &out_buf);
        } else if first == 0x80 {
            let mut cursor = Cursor::new(msg);
            {
                let mut i_prot = TBinaryInputProtocol::new(&mut cursor, true);
                if decode_msg(&mut i_prot, &mut payload).is_err() {
                    return REJECTED;
                }
            }
            if cursor.position() as usize != msg_len {
                return REJECTED;
            }
            {
                let mut o_prot = TCompactOutputProtocol::new(&mut out_buf);
                if encode_msg(&payload, &mut o_prot).is_err() {
                    return REJECTED;
                }
            }
            h = fold_decoded_and_wire(h, &payload, &out_buf);
        } else {
            return REJECTED;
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

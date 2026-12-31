use std::net::IpAddr;

use bytes::Bytes;
use scylla_cql::deserialize::FrameSlice;
use scylla_cql::deserialize::result::RawRowIterator;
use scylla_cql::frame::parse_response_body_extensions;
use scylla_cql::frame::protocol_features::ProtocolFeatures;
use scylla_cql::frame::request::query::PagingStateResponse;
use scylla_cql::frame::response::error::DbError;
use scylla_cql::frame::response::event::{
    Event, SchemaChangeEvent, SchemaChangeType, StatusChangeEvent, TopologyChangeEvent,
};
use scylla_cql::frame::response::result::{self, CollectionType, ColumnType, NativeType};
use scylla_cql::frame::response::{Response, ResponseOpcode};

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

#[inline(always)]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(FNV_PRIME)
}

#[inline(always)]
fn fold_bytes(mut h: u64, b: &[u8]) -> u64 {
    h = mix(h, b.len() as u64);
    for &byte in b {
        h = mix(h, byte as u64);
    }
    h
}

#[inline(always)]
fn col_type_wire_id(typ: &ColumnType<'_>) -> u16 {
    match typ {
        ColumnType::Native(nt) => match nt {
            NativeType::Ascii => 0x0001,
            NativeType::BigInt => 0x0002,
            NativeType::Blob => 0x0003,
            NativeType::Boolean => 0x0004,
            NativeType::Counter => 0x0005,
            NativeType::Decimal => 0x0006,
            NativeType::Double => 0x0007,
            NativeType::Float => 0x0008,
            NativeType::Int => 0x0009,
            NativeType::Timestamp => 0x000B,
            NativeType::Uuid => 0x000C,
            NativeType::Text => 0x000D,
            NativeType::Varint => 0x000E,
            NativeType::Timeuuid => 0x000F,
            NativeType::Inet => 0x0010,
            NativeType::Date => 0x0011,
            NativeType::Time => 0x0012,
            NativeType::SmallInt => 0x0013,
            NativeType::TinyInt => 0x0014,
            NativeType::Duration => 0x0015,
            _ => 0xFFFF,
        },
        ColumnType::Collection { typ, .. } => match typ {
            CollectionType::List(_) => 0x0020,
            CollectionType::Map(_, _) => 0x0021,
            CollectionType::Set(_) => 0x0022,
            _ => 0xFFFF,
        },
        ColumnType::UserDefinedType { .. } => 0x0030,
        ColumnType::Tuple(_) => 0x0031,
        _ => 0xFFFF,
    }
}

#[inline(always)]
fn schema_change_type_id(t: &SchemaChangeType) -> u64 {
    match t {
        SchemaChangeType::Created => 1,
        SchemaChangeType::Updated => 2,
        SchemaChangeType::Dropped => 3,
        _ => 0,
    }
}

fn fold_schema_change(mut h: u64, ev: &SchemaChangeEvent) -> u64 {
    match ev {
        SchemaChangeEvent::Keyspace {
            change_type,
            keyspace_name,
        } => {
            h = mix(h, schema_change_type_id(change_type));
            h = mix(h, 1);
            fold_bytes(h, keyspace_name.as_bytes())
        }
        SchemaChangeEvent::Table {
            change_type,
            keyspace_name,
            object_name,
        } => {
            h = mix(h, schema_change_type_id(change_type));
            h = mix(h, 2);
            h = fold_bytes(h, keyspace_name.as_bytes());
            fold_bytes(h, object_name.as_bytes())
        }
        SchemaChangeEvent::Type {
            change_type,
            keyspace_name,
            type_name,
        } => {
            h = mix(h, schema_change_type_id(change_type));
            h = mix(h, 3);
            h = fold_bytes(h, keyspace_name.as_bytes());
            fold_bytes(h, type_name.as_bytes())
        }
        SchemaChangeEvent::Function {
            change_type,
            keyspace_name,
            function_name,
            ..
        } => {
            h = mix(h, schema_change_type_id(change_type));
            h = mix(h, 4);
            h = fold_bytes(h, keyspace_name.as_bytes());
            fold_bytes(h, function_name.as_bytes())
        }
        SchemaChangeEvent::Aggregate {
            change_type,
            keyspace_name,
            aggregate_name,
            ..
        } => {
            h = mix(h, schema_change_type_id(change_type));
            h = mix(h, 5);
            h = fold_bytes(h, keyspace_name.as_bytes());
            fold_bytes(h, aggregate_name.as_bytes())
        }
        _ => h,
    }
}

fn fold_socket_addr(mut h: u64, addr: std::net::SocketAddr) -> u64 {
    match addr.ip() {
        IpAddr::V4(v4) => {
            let octets = v4.octets();
            h = fold_bytes(h, &octets);
        }
        IpAddr::V6(v6) => {
            let octets = v6.octets();
            h = fold_bytes(h, &octets);
        }
    }
    mix(h, addr.port() as u64)
}

fn one_call_opt(data: &[u8]) -> Option<u64> {
    let features = ProtocolFeatures::default();
    let n = data.len();
    let mut pos: usize = 0;
    let mut h: u64 = FNV_OFFSET;
    let mut frame_count: u64 = 0;
    let mut total_rows: u64 = 0;
    let mut total_cells: u64 = 0;

    while pos < n {
        if n - pos < 9 {
            return None;
        }
        let raw_version = data[pos];
        if raw_version != 0x84 {
            return None;
        }
        let flags = data[pos + 1];
        let stream_u16 = u16::from_be_bytes([data[pos + 2], data[pos + 3]]);
        let opcode_u8 = data[pos + 4];
        let length = u32::from_be_bytes([
            data[pos + 5],
            data[pos + 6],
            data[pos + 7],
            data[pos + 8],
        ]);
        pos += 9;
        let len_usize = length as usize;
        if len_usize > n - pos {
            return None;
        }
        let body_bytes = Bytes::copy_from_slice(&data[pos..pos + len_usize]);
        pos += len_usize;

        h = mix(h, raw_version as u64);
        h = mix(h, flags as u64);
        h = mix(h, stream_u16 as u64);
        h = mix(h, opcode_u8 as u64);
        h = mix(h, length as u64);

        let opcode = ResponseOpcode::try_from(opcode_u8).ok()?;
        let ext = parse_response_body_extensions(flags, None, body_bytes).ok()?;

        match ext.trace_id {
            Some(tid) => {
                h = mix(h, 1);
                h = fold_bytes(h, tid.as_bytes());
            }
            None => {
                h = mix(h, 0);
            }
        }
        h = mix(h, ext.warnings.len() as u64);
        for w in &ext.warnings {
            h = fold_bytes(h, w.as_bytes());
        }
        let custom_len = ext.custom_payload.as_ref().map_or(0usize, |m| m.len());
        h = mix(h, custom_len as u64);

        let resp = Response::deserialize(&features, opcode, ext.body, None).ok()?;
        match resp {
            Response::Ready => {
                h = mix(h, 0x0200);
            }
            Response::Supported(sup) => {
                h = mix(h, 0x0600);
                h = mix(h, sup.options.len() as u64);
                let mut acc_xor: u64 = 0;
                let mut acc_sum: u64 = 0;
                for (k, vals) in &sup.options {
                    let mut eh = fold_bytes(FNV_OFFSET, k.as_bytes());
                    eh = mix(eh, vals.len() as u64);
                    for v in vals {
                        eh = fold_bytes(eh, v.as_bytes());
                    }
                    acc_xor ^= eh;
                    acc_sum = acc_sum.wrapping_add(eh);
                }
                h = mix(h, acc_xor);
                h = mix(h, acc_sum);
            }
            Response::Error(err) => {
                h = mix(h, 0x0000);
                let code = err.error.code(&features) as u32;
                h = mix(h, code as u64);
                h = fold_bytes(h, err.reason.as_bytes());
                if let DbError::Unavailable {
                    consistency,
                    required,
                    alive,
                } = err.error
                {
                    h = mix(h, (consistency as u16) as u64);
                    h = mix(h, (required as u32) as u64);
                    h = mix(h, (alive as u32) as u64);
                }
            }
            Response::Event(ev) => {
                h = mix(h, 0x0C00);
                match ev {
                    Event::TopologyChange(tc) => {
                        h = mix(h, 1);
                        match tc {
                            TopologyChangeEvent::NewNode(addr) => {
                                h = mix(h, 1);
                                h = fold_socket_addr(h, addr);
                            }
                            TopologyChangeEvent::RemovedNode(addr) => {
                                h = mix(h, 2);
                                h = fold_socket_addr(h, addr);
                            }
                            _ => return None,
                        }
                    }
                    Event::StatusChange(sc) => {
                        h = mix(h, 2);
                        match sc {
                            StatusChangeEvent::Up(addr) => {
                                h = mix(h, 1);
                                h = fold_socket_addr(h, addr);
                            }
                            StatusChangeEvent::Down(addr) => {
                                h = mix(h, 2);
                                h = fold_socket_addr(h, addr);
                            }
                            _ => return None,
                        }
                    }
                    Event::SchemaChange(sc) => {
                        h = mix(h, 3);
                        h = fold_schema_change(h, &sc);
                    }
                    Event::ClientRoutesChange(_) => {
                        h = mix(h, 4);
                    }
                    _ => return None,
                }
            }
            Response::Result(res) => match res {
                result::Result::Void => {
                    h = mix(h, 0x0801);
                }
                result::Result::SetKeyspace(sk) => {
                    h = mix(h, 0x0803);
                    h = fold_bytes(h, sk.keyspace_name.as_bytes());
                }
                result::Result::SchemaChange(sc) => {
                    h = mix(h, 0x0805);
                    h = fold_schema_change(h, &sc.event);
                }
                result::Result::Prepared(_) => {
                    h = mix(h, 0x0804);
                }
                result::Result::Rows((rows, paging_state)) => {
                    h = mix(h, 0x0802);
                    match paging_state {
                        PagingStateResponse::HasMorePages { state } => {
                            h = mix(h, 1);
                            if let Some(ps) = state.as_bytes_slice() {
                                h = fold_bytes(h, ps.as_ref());
                            }
                        }
                        PagingStateResponse::NoMorePages => {
                            h = mix(h, 0);
                        }
                    }
                    let specs = rows.metadata().col_specs();
                    h = mix(h, specs.len() as u64);
                    for spec in specs {
                        h = fold_bytes(h, spec.table_spec().ks_name().as_bytes());
                        h = fold_bytes(h, spec.table_spec().table_name().as_bytes());
                        h = fold_bytes(h, spec.name().as_bytes());
                        h = mix(h, col_type_wire_id(spec.typ()) as u64);
                    }
                    h = mix(h, rows.rows_count() as u64);
                    let row_iter = RawRowIterator::new(
                        rows.rows_count(),
                        specs,
                        FrameSlice::new(rows.raw_rows()),
                    );
                    for row_res in row_iter {
                        let col_iter = row_res.ok()?;
                        for col_res in col_iter {
                            let col = col_res.ok()?;
                            match col.slice {
                                None => {
                                    h = mix(h, 0);
                                }
                                Some(fs) => {
                                    h = mix(h, 1);
                                    h = fold_bytes(h, fs.as_slice());
                                }
                            }
                            total_cells += 1;
                        }
                        total_rows += 1;
                    }
                }
            },
            _ => return None,
        }

        frame_count += 1;
    }

    if frame_count == 0 {
        return None;
    }
    h = mix(h, frame_count);
    h = mix(h, total_rows);
    h = mix(h, total_cells);
    Some(if h == REJECTED { h ^ 1 } else { h })
}

pub fn one_call(data: &[u8]) -> u64 {
    one_call_opt(data).unwrap_or(REJECTED)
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

use std::sync::Arc;

use mysql_common::{
    io::ParseBuf,
    packets::{
        Column, CommonOkPacket, ErrPacket, HandshakePacket, OkPacketDeserializer, OldEofPacket,
        ResultSetTerminator,
    },
    proto::{Binary, MyDeserialize, Text},
    row::RowDeserializer,
    value::{ServerSide, Value},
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
fn fold_len_bytes(h: u64, b: &[u8]) -> u64 {
    fold_bytes(mix(h, b.len() as u64), b)
}

#[inline(always)]
fn next_packet<'a>(stream: &mut ParseBuf<'a>) -> Option<(u8, &'a [u8])> {
    let hdr = stream.checked_eat(4)?;
    let len = u32::from_le_bytes([hdr[0], hdr[1], hdr[2], 0]) as usize;
    let seq = hdr[3];
    let payload = stream.checked_eat(len)?;
    Some((seq, payload))
}

fn one_call_inner(data: &[u8]) -> Option<u64> {
    let mut sr = ParseBuf(data);
    let mut h = FNV_OFFSET;

    // 1. HandshakePacket v10
    let (hs_seq, hs_payload) = next_packet(&mut sr)?;
    h = mix(h, hs_seq as u64);
    let mut hs_buf = ParseBuf(hs_payload);
    let hs = HandshakePacket::deserialize((), &mut hs_buf).ok()?;
    if !hs_buf.is_empty() || hs.protocol_version() != 10 {
        return None;
    }
    let caps = hs.capabilities();
    h = mix(h, hs.protocol_version() as u64);
    h = fold_len_bytes(h, hs.server_version_ref());
    h = mix(h, hs.connection_id() as u64);
    h = fold_bytes(h, hs.scramble_1_ref());
    match hs.scramble_2_ref() {
        Some(s2) => h = fold_len_bytes(h, s2),
        None => h = mix(h, 0),
    }
    h = mix(h, caps.bits() as u64);
    h = mix(h, hs.default_collation() as u64);
    h = mix(h, hs.status_flags().bits() as u64);
    match hs.auth_plugin_name_ref() {
        Some(name) => h = fold_len_bytes(h, name),
        None => h = mix(h, 0),
    }

    // 2. OkPacket (0x00, with CLIENT_SESSION_TRACK info + session_state_changes)
    let (ok_seq, ok_payload) = next_packet(&mut sr)?;
    h = mix(h, ok_seq as u64);
    let mut ok_buf = ParseBuf(ok_payload);
    let ok = OkPacketDeserializer::<CommonOkPacket>::deserialize(caps, &mut ok_buf)
        .ok()?
        .into_inner();
    if !ok_buf.is_empty() {
        return None;
    }
    h = mix(h, ok.affected_rows());
    h = mix(h, ok.last_insert_id().unwrap_or(0));
    h = mix(h, ok.status_flags().bits() as u64);
    h = mix(h, ok.warnings() as u64);
    h = fold_len_bytes(h, ok.info_ref().unwrap_or(&[]));
    h = fold_len_bytes(h, ok.session_state_info_ref().unwrap_or(&[]));

    // 3. ErrPacket (0xFF, Protocol 4.1)
    let (err_seq, err_payload) = next_packet(&mut sr)?;
    h = mix(h, err_seq as u64);
    let mut err_buf = ParseBuf(err_payload);
    let err = ErrPacket::deserialize(caps, &mut err_buf).ok()?;
    if !err_buf.is_empty() || !err.is_error() {
        return None;
    }
    let se = err.server_error();
    h = mix(h, se.error_code() as u64);
    let sql_state = se.sql_state_ref()?;
    h = fold_bytes(h, &sql_state.as_bytes());
    h = fold_len_bytes(h, se.message_ref());

    // 4. EofPacket (0xFE)
    let (eof_seq, eof_payload) = next_packet(&mut sr)?;
    h = mix(h, eof_seq as u64);
    let mut eof_buf = ParseBuf(eof_payload);
    let eof1 = OkPacketDeserializer::<OldEofPacket>::deserialize(caps, &mut eof_buf)
        .ok()?
        .into_inner();
    if !eof_buf.is_empty() {
        return None;
    }
    h = mix(h, eof1.warnings() as u64);
    h = mix(h, eof1.status_flags().bits() as u64);

    // 5. Column count packet + ColumnDefinition41 packets + EofPacket
    let (cc_seq, cc_payload) = next_packet(&mut sr)?;
    h = mix(h, cc_seq as u64);
    let mut cc_buf = ParseBuf(cc_payload);
    let num_cols = cc_buf.checked_eat_lenenc_int()? as usize;
    if !cc_buf.is_empty() || num_cols == 0 {
        return None;
    }
    h = mix(h, num_cols as u64);

    let mut cols_vec = Vec::with_capacity(num_cols);
    for _ in 0..num_cols {
        let (col_seq, col_payload) = next_packet(&mut sr)?;
        h = mix(h, col_seq as u64);
        let mut col_buf = ParseBuf(col_payload);
        let col = Column::deserialize((), &mut col_buf).ok()?;
        if !col_buf.is_empty() {
            return None;
        }
        h = fold_len_bytes(h, col.schema_ref());
        h = fold_len_bytes(h, col.table_ref());
        h = fold_len_bytes(h, col.org_table_ref());
        h = fold_len_bytes(h, col.name_ref());
        h = fold_len_bytes(h, col.org_name_ref());
        h = mix(h, col.character_set() as u64);
        h = mix(h, col.column_length() as u64);
        h = mix(h, col.column_type() as u8 as u64);
        h = mix(h, col.flags().bits() as u64);
        h = mix(h, col.decimals() as u64);
        cols_vec.push(col);
    }
    let columns: Arc<[Column]> = cols_vec.into();

    let (ceof_seq, ceof_payload) = next_packet(&mut sr)?;
    h = mix(h, ceof_seq as u64);
    let mut ceof_buf = ParseBuf(ceof_payload);
    let col_eof = OkPacketDeserializer::<OldEofPacket>::deserialize(caps, &mut ceof_buf)
        .ok()?
        .into_inner();
    if !ceof_buf.is_empty() {
        return None;
    }
    h = mix(h, col_eof.warnings() as u64);
    h = mix(h, col_eof.status_flags().bits() as u64);

    // 6. Binary ResultSet rows until 5-byte EOF packet
    let mut bin_rows: u64 = 0;
    loop {
        let (seq, payload) = next_packet(&mut sr)?;
        if payload.len() == 5 && payload[0] == 0xFE {
            h = mix(h, seq as u64);
            let mut ebuf = ParseBuf(payload);
            let end_eof = OkPacketDeserializer::<OldEofPacket>::deserialize(caps, &mut ebuf)
                .ok()?
                .into_inner();
            if !ebuf.is_empty() {
                return None;
            }
            h = mix(h, end_eof.warnings() as u64);
            h = mix(h, end_eof.status_flags().bits() as u64);
            break;
        }
        if payload.first().copied() != Some(0x00) {
            return None;
        }
        h = mix(h, seq as u64);
        let mut rbuf = ParseBuf(payload);
        let row = RowDeserializer::<ServerSide, Binary>::deserialize(Arc::clone(&columns), &mut rbuf)
            .ok()?
            .into_inner();
        if !rbuf.is_empty() {
            return None;
        }
        for c in 0..num_cols {
            match row.as_ref(c)? {
                Value::NULL => h = mix(h, 0),
                Value::Int(v) => h = mix(mix(h, 1), *v as u64),
                Value::UInt(v) => h = mix(mix(h, 1), *v),
                Value::Float(f) => h = mix(mix(h, 2), f.to_bits() as u64),
                Value::Double(d) => h = mix(mix(h, 3), d.to_bits()),
                Value::Bytes(b) => h = fold_len_bytes(mix(h, 4), b),
                Value::Date(y, mo, d, hh, mm, ss, us) => {
                    let packed = ((*y as u64) << 48)
                        | ((*mo as u64) << 40)
                        | ((*d as u64) << 32)
                        | ((*hh as u64) << 24)
                        | ((*mm as u64) << 16)
                        | ((*ss as u64) << 8);
                    h = mix(mix(mix(h, 5), packed), *us as u64);
                }
                Value::Time(neg, days, hh, mm, ss, us) => {
                    let neg_bit = if *neg { 1u64 } else { 0u64 };
                    let packed = (neg_bit << 56)
                        | ((*days as u64) << 24)
                        | ((*hh as u64) << 16)
                        | ((*mm as u64) << 8)
                        | (*ss as u64);
                    h = mix(mix(mix(h, 6), packed), *us as u64);
                }
            }
        }
        bin_rows += 1;
    }
    h = mix(h, bin_rows);

    // 7. Text ResultSet rows until 7-byte ResultSetTerminator OK packet (0xFE)
    let mut txt_rows: u64 = 0;
    loop {
        let (seq, payload) = next_packet(&mut sr)?;
        if payload.len() >= 7 && payload[0] == 0xFE {
            h = mix(h, seq as u64);
            let mut tbuf = ParseBuf(payload);
            let term_ok = OkPacketDeserializer::<ResultSetTerminator>::deserialize(caps, &mut tbuf)
                .ok()?
                .into_inner();
            if !tbuf.is_empty() {
                return None;
            }
            h = mix(h, term_ok.status_flags().bits() as u64);
            h = mix(h, term_ok.warnings() as u64);
            break;
        }
        h = mix(h, seq as u64);
        let mut rbuf = ParseBuf(payload);
        let row = RowDeserializer::<ServerSide, Text>::deserialize(Arc::clone(&columns), &mut rbuf)
            .ok()?
            .into_inner();
        if !rbuf.is_empty() {
            return None;
        }
        for c in 0..num_cols {
            match row.as_ref(c)? {
                Value::NULL => h = mix(h, 0),
                Value::Bytes(b) => h = fold_len_bytes(mix(h, 7), b),
                _ => return None,
            }
        }
        txt_rows += 1;
    }

    if !sr.is_empty() || bin_rows == 0 || txt_rows == 0 {
        return None;
    }
    Some(mix(h, txt_rows))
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

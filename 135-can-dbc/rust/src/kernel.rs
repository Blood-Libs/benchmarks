use can_dbc::{ByteOrder, Dbc, MultiplexIndicator, ValueType};

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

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

#[inline]
fn fold_str(h0: u64, s: &str) -> u64 {
    let b = s.as_bytes();
    let h = mix(h0, b.len() as u64);
    fold_bytes(h, b)
}

fn fold_dbc(h0: u64, dbc: &Dbc) -> u64 {
    let mut h = fold_str(h0, &dbc.version.0);
    h = mix(h, dbc.nodes.len() as u64);
    for node in &dbc.nodes {
        h = fold_str(h, &node.0);
    }

    h = mix(h, dbc.messages.len() as u64);
    for msg in &dbc.messages {
        h = mix(h, msg.id.raw() as u64);
        h = fold_str(h, &msg.name);
        h = mix(h, msg.size);
        match &msg.transmitter {
            Some(tx) => {
                h = mix(h, 1);
                h = fold_str(h, tx);
            }
            None => {
                h = mix(h, 0);
            }
        }
        h = mix(h, msg.signals.len() as u64);
        for sig in &msg.signals {
            h = fold_str(h, &sig.name);
            match sig.multiplexer_indicator {
                MultiplexIndicator::Plain => h = mix(h, 0),
                MultiplexIndicator::Multiplexor => h = mix(h, 1),
                MultiplexIndicator::MultiplexedSignal(n) => {
                    h = mix(h, 2);
                    h = mix(h, n);
                }
                MultiplexIndicator::MultiplexorAndMultiplexedSignal(n) => {
                    h = mix(h, 3);
                    h = mix(h, n);
                }
            }
            h = mix(h, sig.start_bit);
            h = mix(h, sig.size);
            let bo = match sig.byte_order {
                ByteOrder::BigEndian => 0u64,
                ByteOrder::LittleEndian => 1u64,
            };
            h = mix(h, bo);
            let vt = match sig.value_type {
                ValueType::Signed => 0u64,
                ValueType::Unsigned => 1u64,
            };
            h = mix(h, vt);
            h = mix(h, sig.factor.to_bits());
            h = mix(h, sig.offset.to_bits());
            h = fold_str(h, &sig.unit);
            h = mix(h, sig.receivers.len() as u64);
            for rx in &sig.receivers {
                h = fold_str(h, rx);
            }
        }
    }

    h = mix(h, dbc.comments.len() as u64);
    h = mix(h, dbc.attribute_definitions.len() as u64);
    h = mix(h, dbc.attribute_defaults.len() as u64);
    let ba_total = dbc.attribute_values_database.len()
        + dbc.attribute_values_node.len()
        + dbc.attribute_values_message.len()
        + dbc.attribute_values_signal.len()
        + dbc.attribute_values_env.len();
    h = mix(h, ba_total as u64);
    h = mix(h, dbc.value_descriptions.len() as u64);
    h = mix(h, dbc.signal_extended_value_type_list.len() as u64);
    h = mix(h, dbc.message_transmitters.len() as u64);
    h = mix(h, dbc.signal_groups.len() as u64);
    h = mix(h, dbc.extended_multiplex.len() as u64);
    h
}

pub fn one_call(data: &[u8]) -> u64 {
    let n = data.len();
    let mut pos: usize = 0;
    let mut doc_count: u64 = 0;
    let mut h: u64 = FNV_OFFSET;

    while pos < n {
        if n - pos < 4 {
            return REJECTED;
        }
        let doc_len =
            u32::from_be_bytes([data[pos], data[pos + 1], data[pos + 2], data[pos + 3]]) as usize;
        pos += 4;
        if doc_len == 0 || n - pos < doc_len {
            return REJECTED;
        }
        let doc_slice = &data[pos..pos + doc_len];
        pos += doc_len;

        let Ok(doc_str) = std::str::from_utf8(doc_slice) else {
            return REJECTED;
        };
        let Ok(dbc) = doc_str.parse::<Dbc>() else {
            return REJECTED;
        };
        h = fold_dbc(h, &dbc);
        doc_count += 1;
    }

    if doc_count == 0 {
        return REJECTED;
    }
    mix(h, doc_count)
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

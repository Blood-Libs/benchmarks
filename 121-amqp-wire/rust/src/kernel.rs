use amq_protocol::frame::{AMQPFrame, WriteContext, gen_frame, parse_frame};
use amq_protocol::protocol::{
    AMQPClass, BasicProperties, access, basic, channel, confirm, connection, exchange, queue,
};
use amq_protocol::types::{AMQPValue, FieldTable, ShortString};

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
pub const REJECTED: u64 = 0xdead_beef_dead_beef;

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
fn fold_str(h: u64, s: &str) -> u64 {
    let b = s.as_bytes();
    fold_bytes(mix(h, b.len() as u64), b)
}

#[inline(always)]
fn fold_bin(h: u64, b: &[u8]) -> u64 {
    fold_bytes(mix(h, b.len() as u64), b)
}

#[inline(always)]
fn fold_bool(h: u64, b: bool) -> u64 {
    mix(h, if b { 1 } else { 0 })
}

fn fold_value(h0: u64, v: &AMQPValue) -> u64 {
    match v {
        AMQPValue::Boolean(b) => fold_bool(mix(h0, 116), *b),
        AMQPValue::ShortShortInt(x) => mix(mix(h0, 98), (*x as u8) as u64),
        AMQPValue::ShortShortUInt(x) => mix(mix(h0, 66), *x as u64),
        AMQPValue::ShortInt(x) => mix(mix(h0, 115), (*x as u16) as u64),
        AMQPValue::ShortUInt(x) => mix(mix(h0, 117), *x as u64),
        AMQPValue::LongInt(x) => mix(mix(h0, 73), (*x as u32) as u64),
        AMQPValue::LongUInt(x) => mix(mix(h0, 105), *x as u64),
        AMQPValue::LongLongInt(x) => mix(mix(h0, 108), *x as u64),
        AMQPValue::Float(x) => mix(mix(h0, 102), x.to_bits() as u64),
        AMQPValue::Double(x) => mix(mix(h0, 100), x.to_bits()),
        AMQPValue::DecimalValue(d) => mix(mix(mix(h0, 68), d.scale as u64), d.value as u64),
        AMQPValue::ShortString(s) => fold_str(mix(h0, 95), s.as_str()),
        AMQPValue::LongString(b) => fold_bin(mix(h0, 83), b.as_bytes()),
        AMQPValue::FieldArray(arr) => {
            let items = arr.as_slice();
            let mut h = mix(mix(h0, 65), items.len() as u64);
            for item in items {
                h = fold_value(h, item);
            }
            h
        }
        AMQPValue::Timestamp(ts) => mix(mix(h0, 84), *ts),
        AMQPValue::FieldTable(tbl) => fold_table(mix(h0, 70), tbl),
        AMQPValue::ByteArray(b) => fold_bin(mix(h0, 120), b.as_slice()),
        AMQPValue::Void => mix(h0, 86),
    }
}

fn fold_table(h0: u64, tbl: &FieldTable) -> u64 {
    let inner = tbl.inner();
    let mut h = mix(h0, inner.len() as u64);
    for (k, v) in inner {
        h = fold_str(h, k.as_str());
        h = fold_value(h, v);
    }
    h
}

#[inline(always)]
fn fold_opt_str(h0: u64, o: &Option<ShortString>) -> u64 {
    match o {
        Some(s) => fold_str(mix(h0, 1), s.as_str()),
        None => mix(h0, 0),
    }
}

#[inline(always)]
fn fold_opt_u8(h0: u64, o: &Option<u8>) -> u64 {
    match o {
        Some(v) => mix(mix(h0, 1), *v as u64),
        None => mix(h0, 0),
    }
}

#[inline(always)]
fn fold_opt_u64(h0: u64, o: &Option<u64>) -> u64 {
    match o {
        Some(v) => mix(mix(h0, 1), *v),
        None => mix(h0, 0),
    }
}

#[inline(always)]
fn fold_opt_table(h0: u64, o: &Option<FieldTable>) -> u64 {
    match o {
        Some(t) => fold_table(mix(h0, 1), t),
        None => mix(h0, 0),
    }
}

fn fold_properties(h0: u64, p: &BasicProperties) -> u64 {
    let mut h = mix(h0, p.bitmask() as u64);
    h = fold_opt_str(h, p.content_type());
    h = fold_opt_str(h, p.content_encoding());
    h = fold_opt_table(h, p.headers());
    h = fold_opt_u8(h, p.delivery_mode());
    h = fold_opt_u8(h, p.priority());
    h = fold_opt_str(h, p.correlation_id());
    h = fold_opt_str(h, p.reply_to());
    h = fold_opt_str(h, p.expiration());
    h = fold_opt_str(h, p.message_id());
    h = fold_opt_u64(h, p.timestamp());
    h = fold_opt_str(h, p.kind());
    h = fold_opt_str(h, p.user_id());
    h = fold_opt_str(h, p.app_id());
    fold_opt_str(h, p.cluster_id())
}

fn fold_method(h0: u64, class: &AMQPClass) -> u64 {
    let mut h = mix(
        mix(h0, class.get_amqp_class_id() as u64),
        class.get_amqp_method_id() as u64,
    );
    match class {
        AMQPClass::Connection(cm) => match cm {
            connection::AMQPMethod::Start(m) => {
                h = mix(h, m.version_major as u64);
                h = mix(h, m.version_minor as u64);
                h = fold_table(h, &m.server_properties);
                h = fold_bin(h, m.mechanisms.as_bytes());
                fold_bin(h, m.locales.as_bytes())
            }
            connection::AMQPMethod::StartOk(m) => {
                h = fold_table(h, &m.client_properties);
                h = fold_str(h, m.mechanism.as_str());
                h = fold_bin(h, m.response.as_bytes());
                fold_str(h, m.locale.as_str())
            }
            connection::AMQPMethod::Secure(m) => fold_bin(h, m.challenge.as_bytes()),
            connection::AMQPMethod::SecureOk(m) => fold_bin(h, m.response.as_bytes()),
            connection::AMQPMethod::Tune(m) => mix(
                mix(mix(h, m.channel_max as u64), m.frame_max as u64),
                m.heartbeat as u64,
            ),
            connection::AMQPMethod::TuneOk(m) => mix(
                mix(mix(h, m.channel_max as u64), m.frame_max as u64),
                m.heartbeat as u64,
            ),
            connection::AMQPMethod::Open(m) => fold_str(h, m.virtual_host.as_str()),
            connection::AMQPMethod::OpenOk(_) => h,
            connection::AMQPMethod::Close(m) => mix(
                mix(
                    fold_str(mix(h, m.reply_code as u64), m.reply_text.as_str()),
                    m.class_id as u64,
                ),
                m.method_id as u64,
            ),
            connection::AMQPMethod::CloseOk(_) => h,
            connection::AMQPMethod::Blocked(m) => fold_str(h, m.reason.as_str()),
            connection::AMQPMethod::Unblocked(_) => h,
            connection::AMQPMethod::UpdateSecret(m) => {
                fold_str(fold_bin(h, m.new_secret.as_bytes()), m.reason.as_str())
            }
            connection::AMQPMethod::UpdateSecretOk(_) => h,
        },
        AMQPClass::Channel(ch) => match ch {
            channel::AMQPMethod::Open(_) => h,
            channel::AMQPMethod::OpenOk(_) => h,
            channel::AMQPMethod::Flow(m) => fold_bool(h, m.active),
            channel::AMQPMethod::FlowOk(m) => fold_bool(h, m.active),
            channel::AMQPMethod::Close(m) => mix(
                mix(
                    fold_str(mix(h, m.reply_code as u64), m.reply_text.as_str()),
                    m.class_id as u64,
                ),
                m.method_id as u64,
            ),
            channel::AMQPMethod::CloseOk(_) => h,
        },
        AMQPClass::Access(ac) => match ac {
            access::AMQPMethod::Request(m) => {
                h = fold_str(h, m.realm.as_str());
                h = fold_bool(h, m.exclusive);
                h = fold_bool(h, m.passive);
                h = fold_bool(h, m.active);
                h = fold_bool(h, m.write);
                fold_bool(h, m.read)
            }
            access::AMQPMethod::RequestOk(_) => h,
        },
        AMQPClass::Exchange(ex) => match ex {
            exchange::AMQPMethod::Declare(m) => {
                h = fold_str(h, m.exchange.as_str());
                h = fold_str(h, m.kind.as_str());
                h = fold_bool(h, m.passive);
                h = fold_bool(h, m.durable);
                h = fold_bool(h, m.auto_delete);
                h = fold_bool(h, m.internal);
                h = fold_bool(h, m.nowait);
                fold_table(h, &m.arguments)
            }
            exchange::AMQPMethod::DeclareOk(_) => h,
            exchange::AMQPMethod::Delete(m) => {
                fold_bool(fold_bool(fold_str(h, m.exchange.as_str()), m.if_unused), m.nowait)
            }
            exchange::AMQPMethod::DeleteOk(_) => h,
            exchange::AMQPMethod::Bind(m) => {
                h = fold_str(h, m.destination.as_str());
                h = fold_str(h, m.source.as_str());
                h = fold_str(h, m.routing_key.as_str());
                h = fold_bool(h, m.nowait);
                fold_table(h, &m.arguments)
            }
            exchange::AMQPMethod::BindOk(_) => h,
            exchange::AMQPMethod::Unbind(m) => {
                h = fold_str(h, m.destination.as_str());
                h = fold_str(h, m.source.as_str());
                h = fold_str(h, m.routing_key.as_str());
                h = fold_bool(h, m.nowait);
                fold_table(h, &m.arguments)
            }
            exchange::AMQPMethod::UnbindOk(_) => h,
        },
        AMQPClass::Queue(q) => match q {
            queue::AMQPMethod::Declare(m) => {
                h = fold_str(h, m.queue.as_str());
                h = fold_bool(h, m.passive);
                h = fold_bool(h, m.durable);
                h = fold_bool(h, m.exclusive);
                h = fold_bool(h, m.auto_delete);
                h = fold_bool(h, m.nowait);
                fold_table(h, &m.arguments)
            }
            queue::AMQPMethod::DeclareOk(m) => mix(
                mix(fold_str(h, m.queue.as_str()), m.message_count as u64),
                m.consumer_count as u64,
            ),
            queue::AMQPMethod::Bind(m) => {
                h = fold_str(h, m.queue.as_str());
                h = fold_str(h, m.exchange.as_str());
                h = fold_str(h, m.routing_key.as_str());
                h = fold_bool(h, m.nowait);
                fold_table(h, &m.arguments)
            }
            queue::AMQPMethod::BindOk(_) => h,
            queue::AMQPMethod::Purge(m) => fold_bool(fold_str(h, m.queue.as_str()), m.nowait),
            queue::AMQPMethod::PurgeOk(m) => mix(h, m.message_count as u64),
            queue::AMQPMethod::Delete(m) => fold_bool(
                fold_bool(
                    fold_bool(fold_str(h, m.queue.as_str()), m.if_unused),
                    m.if_empty,
                ),
                m.nowait,
            ),
            queue::AMQPMethod::DeleteOk(m) => mix(h, m.message_count as u64),
            queue::AMQPMethod::Unbind(m) => {
                h = fold_str(h, m.queue.as_str());
                h = fold_str(h, m.exchange.as_str());
                h = fold_str(h, m.routing_key.as_str());
                fold_table(h, &m.arguments)
            }
            queue::AMQPMethod::UnbindOk(_) => h,
        },
        AMQPClass::Basic(b) => match b {
            basic::AMQPMethod::Qos(m) => fold_bool(mix(h, m.prefetch_count as u64), m.global),
            basic::AMQPMethod::QosOk(_) => h,
            basic::AMQPMethod::Consume(m) => {
                h = fold_str(h, m.queue.as_str());
                h = fold_str(h, m.consumer_tag.as_str());
                h = fold_bool(h, m.no_local);
                h = fold_bool(h, m.no_ack);
                h = fold_bool(h, m.exclusive);
                h = fold_bool(h, m.nowait);
                fold_table(h, &m.arguments)
            }
            basic::AMQPMethod::ConsumeOk(m) => fold_str(h, m.consumer_tag.as_str()),
            basic::AMQPMethod::Cancel(m) => fold_bool(fold_str(h, m.consumer_tag.as_str()), m.nowait),
            basic::AMQPMethod::CancelOk(m) => fold_str(h, m.consumer_tag.as_str()),
            basic::AMQPMethod::Publish(m) => fold_bool(
                fold_bool(
                    fold_str(fold_str(h, m.exchange.as_str()), m.routing_key.as_str()),
                    m.mandatory,
                ),
                m.immediate,
            ),
            basic::AMQPMethod::Return(m) => fold_str(
                fold_str(
                    fold_str(mix(h, m.reply_code as u64), m.reply_text.as_str()),
                    m.exchange.as_str(),
                ),
                m.routing_key.as_str(),
            ),
            basic::AMQPMethod::Deliver(m) => fold_str(
                fold_str(
                    fold_bool(
                        mix(fold_str(h, m.consumer_tag.as_str()), m.delivery_tag),
                        m.redelivered,
                    ),
                    m.exchange.as_str(),
                ),
                m.routing_key.as_str(),
            ),
            basic::AMQPMethod::Get(m) => fold_bool(fold_str(h, m.queue.as_str()), m.no_ack),
            basic::AMQPMethod::GetOk(m) => mix(
                fold_str(
                    fold_str(
                        fold_bool(mix(h, m.delivery_tag), m.redelivered),
                        m.exchange.as_str(),
                    ),
                    m.routing_key.as_str(),
                ),
                m.message_count as u64,
            ),
            basic::AMQPMethod::GetEmpty(_) => h,
            basic::AMQPMethod::Ack(m) => fold_bool(mix(h, m.delivery_tag), m.multiple),
            basic::AMQPMethod::Reject(m) => fold_bool(mix(h, m.delivery_tag), m.requeue),
            basic::AMQPMethod::RecoverAsync(m) => fold_bool(h, m.requeue),
            basic::AMQPMethod::Recover(m) => fold_bool(h, m.requeue),
            basic::AMQPMethod::RecoverOk(_) => h,
            basic::AMQPMethod::Nack(m) => {
                fold_bool(fold_bool(mix(h, m.delivery_tag), m.multiple), m.requeue)
            }
        },
        AMQPClass::Confirm(cf) => match cf {
            confirm::AMQPMethod::Select(m) => fold_bool(h, m.nowait),
            confirm::AMQPMethod::SelectOk(_) => h,
        },
        AMQPClass::Tx(_) => h,
    }
}

fn fold_frame(h0: u64, frame: &AMQPFrame, wire: &[u8]) -> u64 {
    let h = match frame {
        AMQPFrame::ProtocolHeader(v) => mix(
            mix(mix(mix(h0, 0), v.major as u64), v.minor as u64),
            v.revision as u64,
        ),
        AMQPFrame::Method(channel, method) => {
            fold_method(mix(mix(h0, 1), *channel as u64), method)
        }
        AMQPFrame::Header(channel, class_id, header) => {
            let h1 = mix(
                mix(mix(mix(h0, 2), *channel as u64), *class_id as u64),
                header.body_size,
            );
            fold_properties(h1, &header.properties)
        }
        AMQPFrame::Body(channel, payload) => {
            fold_bin(mix(mix(h0, 3), *channel as u64), payload.as_slice())
        }
        AMQPFrame::Heartbeat(channel) => mix(mix(h0, 8), *channel as u64),
    };
    fold_bytes(mix(h, wire.len() as u64), wire)
}

pub fn one_call(data: &[u8]) -> u64 {
    if data.is_empty() {
        return REJECTED;
    }
    let mut rest = data;
    let mut count: u64 = 0;
    let mut h: u64 = FNV_OFFSET;
    let mut enc_buf: Vec<u8> = Vec::with_capacity(2048);

    while !rest.is_empty() {
        let (next, frame) = match parse_frame(rest) {
            Ok(pair) => pair,
            Err(_) => return REJECTED,
        };
        enc_buf.clear();
        let ctx = match gen_frame(&frame)(WriteContext::from(enc_buf)) {
            Ok(c) => c,
            Err(_) => return REJECTED,
        };
        let (buf_back, _) = ctx.into_inner();
        enc_buf = buf_back;
        h = fold_frame(h, &frame, enc_buf.as_slice());
        rest = next;
        count += 1;
    }

    if count == 0 {
        return REJECTED;
    }
    mix(h, count)
}

pub fn run_kernel(data: &[u8], seed: u32, iters: u32) -> u64 {
    let mut h: u64 = 0;
    let mut i: u32 = 0;
    while i < iters {
        let payload = one_call(data);
        if payload == REJECTED {
            return REJECTED;
        }
        h = h
            .wrapping_mul(FNV_PRIME)
            ^ (payload ^ (seed as u64) ^ (i as u64));
        i += 1;
    }
    h
}

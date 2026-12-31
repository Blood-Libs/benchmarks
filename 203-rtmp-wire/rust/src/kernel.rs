use rml_rtmp::chunk_io::ChunkDeserializer;
use rml_rtmp::messages::{PeerBandwidthLimitType, RtmpMessage, UserControlEventType};
use rml_rtmp::rml_amf0::Amf0Value;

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

fn fold_amf0(mut h: u64, val: &Amf0Value) -> u64 {
    match val {
        Amf0Value::Number(f) => {
            h = mix(h, 0);
            mix(h, f.to_bits())
        }
        Amf0Value::Boolean(b) => {
            h = mix(h, 1);
            mix(h, if *b { 1 } else { 0 })
        }
        Amf0Value::Utf8String(s) => {
            h = mix(h, 2);
            fold_bytes(h, s.as_bytes())
        }
        Amf0Value::Object(map) => {
            h = mix(h, 3);
            let mut acc_xor: u64 = 0;
            let mut acc_sum: u64 = 0;
            for (k, v) in map {
                let mut eh = fold_bytes(FNV_OFFSET, k.as_bytes());
                eh = fold_amf0(eh, v);
                acc_xor ^= eh;
                acc_sum = acc_sum.wrapping_add(eh);
            }
            h = mix(h, map.len() as u64);
            h = mix(h, acc_xor);
            mix(h, acc_sum)
        }
        Amf0Value::Null => mix(h, 5),
        Amf0Value::Undefined => mix(h, 6),
        Amf0Value::StrictArray(elems) => {
            h = mix(h, 10);
            h = mix(h, elems.len() as u64);
            for e in elems {
                h = fold_amf0(h, e);
            }
            h
        }
    }
}

fn one_call_opt(data: &[u8]) -> Option<u64> {
    if data.is_empty() {
        return None;
    }
    let mut deserializer = ChunkDeserializer::new();
    let mut h: u64 = FNV_OFFSET;
    let mut total_msgs: u64 = 0;
    let mut video_msgs: u64 = 0;
    let mut audio_msgs: u64 = 0;
    let mut amf_msgs: u64 = 0;
    let mut first = true;

    loop {
        let slice = if first {
            first = false;
            data
        } else {
            &[]
        };
        let payload = match deserializer.get_next_message(slice).ok()? {
            Some(p) => p,
            None => break,
        };

        h = mix(h, payload.timestamp.value as u64);
        h = mix(h, payload.message_stream_id as u64);
        h = mix(h, payload.type_id as u64);

        let msg = payload.to_rtmp_message().ok()?;
        match msg {
            RtmpMessage::SetChunkSize { size } => {
                h = mix(h, 0x0100);
                h = mix(h, size as u64);
                deserializer.set_max_chunk_size(size as usize).ok()?;
            }
            RtmpMessage::Abort { stream_id } => {
                h = mix(h, 0x0200);
                h = mix(h, stream_id as u64);
            }
            RtmpMessage::Acknowledgement { sequence_number } => {
                h = mix(h, 0x0300);
                h = mix(h, sequence_number as u64);
            }
            RtmpMessage::UserControl {
                event_type,
                stream_id,
                buffer_length,
                timestamp,
            } => {
                h = mix(h, 0x0400);
                match event_type {
                    UserControlEventType::StreamBegin => {
                        h = mix(h, 0);
                        h = mix(h, stream_id? as u64);
                    }
                    UserControlEventType::StreamEof => {
                        h = mix(h, 1);
                        h = mix(h, stream_id? as u64);
                    }
                    UserControlEventType::StreamDry => {
                        h = mix(h, 2);
                        h = mix(h, stream_id? as u64);
                    }
                    UserControlEventType::SetBufferLength => {
                        h = mix(h, 3);
                        h = mix(h, stream_id? as u64);
                        h = mix(h, buffer_length? as u64);
                    }
                    UserControlEventType::StreamIsRecorded => {
                        h = mix(h, 4);
                        h = mix(h, stream_id? as u64);
                    }
                    UserControlEventType::PingRequest => {
                        h = mix(h, 6);
                        h = mix(h, timestamp?.value as u64);
                    }
                    UserControlEventType::PingResponse => {
                        h = mix(h, 7);
                        h = mix(h, timestamp?.value as u64);
                    }
                    UserControlEventType::BufferEmpty => {
                        h = mix(h, 31);
                        h = mix(h, stream_id? as u64);
                    }
                    UserControlEventType::BufferReady => {
                        h = mix(h, 32);
                        h = mix(h, stream_id? as u64);
                    }
                }
            }
            RtmpMessage::WindowAcknowledgement { size } => {
                h = mix(h, 0x0500);
                h = mix(h, size as u64);
            }
            RtmpMessage::SetPeerBandwidth { size, limit_type } => {
                h = mix(h, 0x0600);
                h = mix(h, size as u64);
                let lt: u64 = match limit_type {
                    PeerBandwidthLimitType::Hard => 0,
                    PeerBandwidthLimitType::Soft => 1,
                    PeerBandwidthLimitType::Dynamic => 2,
                };
                h = mix(h, lt);
            }
            RtmpMessage::AudioData { data } => {
                h = mix(h, 0x0800);
                h = fold_bytes(h, &data);
                audio_msgs += 1;
            }
            RtmpMessage::VideoData { data } => {
                h = mix(h, 0x0900);
                h = fold_bytes(h, &data);
                video_msgs += 1;
            }
            RtmpMessage::Amf0Data { values } => {
                h = mix(h, 0x1200);
                h = mix(h, values.len() as u64);
                for v in &values {
                    h = fold_amf0(h, v);
                }
                amf_msgs += 1;
            }
            RtmpMessage::Amf0Command {
                command_name,
                transaction_id,
                command_object,
                additional_arguments,
            } => {
                h = mix(h, 0x1400);
                h = fold_bytes(h, command_name.as_bytes());
                h = mix(h, transaction_id.to_bits());
                h = fold_amf0(h, &command_object);
                h = mix(h, additional_arguments.len() as u64);
                for arg in &additional_arguments {
                    h = fold_amf0(h, arg);
                }
                amf_msgs += 1;
            }
            RtmpMessage::Unknown { .. } => return None,
        }

        total_msgs += 1;
    }

    if total_msgs == 0 {
        return None;
    }
    h = mix(h, total_msgs);
    h = mix(h, video_msgs);
    h = mix(h, audio_msgs);
    h = mix(h, amf_msgs);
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

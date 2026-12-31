use bytes::{Buf, Bytes};
use kafka_protocol::messages::{
    ApiVersionsResponse, FetchResponse, MetadataResponse, ProduceRequest, ProduceResponse,
    RequestHeader, ResponseHeader,
};
use kafka_protocol::protocol::Decodable;
use kafka_protocol::records::{Compression, RecordBatchDecoder, TimestampType};

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

#[inline(always)]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(FNV_PRIME)
}

#[inline(always)]
fn mix_i16(h: u64, x: i16) -> u64 {
    mix(h, x as u16 as u64)
}

#[inline(always)]
fn mix_i32(h: u64, x: i32) -> u64 {
    mix(h, x as u32 as u64)
}

#[inline(always)]
fn mix_i64(h: u64, x: i64) -> u64 {
    mix(h, x as u64)
}

#[inline(always)]
fn mix_bool(h: u64, b: bool) -> u64 {
    mix(h, if b { 1 } else { 0 })
}

#[inline(always)]
fn fold_bytes(h0: u64, b: &[u8]) -> u64 {
    let mut h = mix(h0, b.len() as u64);
    for &byte in b {
        h = (h ^ byte as u64).wrapping_mul(FNV_PRIME);
    }
    h
}

#[inline(always)]
fn fold_opt_bytes(h0: u64, opt: Option<&[u8]>) -> u64 {
    match opt {
        None => mix(h0, 0),
        Some(b) => fold_bytes(mix(h0, 1), b),
    }
}

fn fold_record_batches(h0: u64, opt: Option<Bytes>) -> Option<u64> {
    let mut raw = match opt {
        None => return Some(mix(h0, 0)),
        Some(b) => b,
    };
    let mut h = mix(h0, 1);
    let mut batch_count: u64 = 0;
    while raw.has_remaining() {
        let rs = RecordBatchDecoder::decode(&mut raw).ok()?;
        let comp_u64 = match rs.compression {
            Compression::None => 0u64,
            Compression::Gzip => 1u64,
            Compression::Snappy => 2u64,
            Compression::Lz4 => 3u64,
            Compression::Zstd => 4u64,
        };
        h = mix(h, rs.version as u8 as u64);
        h = mix(h, comp_u64);
        h = mix(h, rs.records.len() as u64);

        for rec in &rs.records {
            let ts_type_u64 = match rec.timestamp_type {
                TimestampType::Creation => 0u64,
                TimestampType::LogAppend => 1u64,
            };
            h = mix_bool(h, rec.transactional);
            h = mix_bool(h, rec.control);
            h = mix_bool(h, rec.delete_horizon);
            h = mix_i32(h, rec.partition_leader_epoch);
            h = mix_i64(h, rec.producer_id);
            h = mix_i16(h, rec.producer_epoch);
            h = mix(h, ts_type_u64);
            h = mix_i64(h, rec.offset);
            h = mix_i32(h, rec.sequence);
            h = mix_i64(h, rec.timestamp);
            h = fold_opt_bytes(h, rec.key.as_deref());
            h = fold_opt_bytes(h, rec.value.as_deref());
            h = mix(h, rec.headers.len() as u64);
            for (hk, hv) in &rec.headers {
                h = fold_bytes(h, hk.as_bytes());
                h = fold_opt_bytes(h, hv.as_deref());
            }
        }
        batch_count += 1;
    }
    Some(mix(h, batch_count))
}

fn fold_api_versions_resp_v3(h0: u64, mut frame: Bytes) -> Option<u64> {
    let rh = ResponseHeader::decode(&mut frame, 0).ok()?;
    let resp = ApiVersionsResponse::decode(&mut frame, 3).ok()?;
    if frame.has_remaining() {
        return None;
    }
    let mut h = mix_i32(h0, rh.correlation_id);
    h = mix_i16(h, resp.error_code);
    h = mix(h, resp.api_keys.len() as u64);
    for k in &resp.api_keys {
        h = mix_i16(h, k.api_key);
        h = mix_i16(h, k.min_version);
        h = mix_i16(h, k.max_version);
    }
    h = mix_i32(h, resp.throttle_time_ms);
    h = mix(h, resp.supported_features.len() as u64);
    for sf in &resp.supported_features {
        h = fold_bytes(h, sf.name.as_bytes());
        h = mix_i16(h, sf.min_version);
        h = mix_i16(h, sf.max_version);
    }
    h = mix_i64(h, resp.finalized_features_epoch);
    Some(mix_bool(h, resp.zk_migration_ready))
}

fn fold_metadata_resp_v9(h0: u64, mut frame: Bytes) -> Option<u64> {
    let rh = ResponseHeader::decode(&mut frame, 1).ok()?;
    let resp = MetadataResponse::decode(&mut frame, 9).ok()?;
    if frame.has_remaining() {
        return None;
    }
    let mut h = mix_i32(h0, rh.correlation_id);
    h = mix_i32(h, resp.throttle_time_ms);
    h = mix(h, resp.brokers.len() as u64);
    for b in &resp.brokers {
        h = mix_i32(h, b.node_id.0);
        h = fold_bytes(h, b.host.as_bytes());
        h = mix_i32(h, b.port);
        h = fold_opt_bytes(h, b.rack.as_deref().map(str::as_bytes));
    }
    h = fold_opt_bytes(h, resp.cluster_id.as_deref().map(str::as_bytes));
    h = mix_i32(h, resp.controller_id.0);
    h = mix(h, resp.topics.len() as u64);
    for t in &resp.topics {
        h = mix_i16(h, t.error_code);
        h = fold_opt_bytes(h, t.name.as_ref().map(|n| n.0.as_bytes()));
        h = mix_bool(h, t.is_internal);
        h = mix(h, t.partitions.len() as u64);
        for p in &t.partitions {
            h = mix_i16(h, p.error_code);
            h = mix_i32(h, p.partition_index);
            h = mix_i32(h, p.leader_id.0);
            h = mix_i32(h, p.leader_epoch);
            h = mix(h, p.replica_nodes.len() as u64);
            for r in &p.replica_nodes {
                h = mix_i32(h, r.0);
            }
            h = mix(h, p.isr_nodes.len() as u64);
            for r in &p.isr_nodes {
                h = mix_i32(h, r.0);
            }
            h = mix(h, p.offline_replicas.len() as u64);
            for r in &p.offline_replicas {
                h = mix_i32(h, r.0);
            }
        }
        h = mix_i32(h, t.topic_authorized_operations);
    }
    Some(mix_i32(h, resp.cluster_authorized_operations))
}

fn fold_produce_req_v9(h0: u64, mut frame: Bytes) -> Option<u64> {
    let rh = RequestHeader::decode(&mut frame, 2).ok()?;
    let req = ProduceRequest::decode(&mut frame, 9).ok()?;
    if frame.has_remaining() {
        return None;
    }
    let mut h = mix_i16(h0, rh.request_api_key);
    h = mix_i16(h, rh.request_api_version);
    h = mix_i32(h, rh.correlation_id);
    h = fold_opt_bytes(h, rh.client_id.as_deref().map(str::as_bytes));
    h = fold_opt_bytes(h, req.transactional_id.as_ref().map(|t| t.0.as_bytes()));
    h = mix_i16(h, req.acks);
    h = mix_i32(h, req.timeout_ms);
    h = mix(h, req.topic_data.len() as u64);
    for td in req.topic_data {
        h = fold_bytes(h, td.name.0.as_bytes());
        h = mix(h, td.partition_data.len() as u64);
        for pd in td.partition_data {
            h = mix_i32(h, pd.index);
            h = fold_record_batches(h, pd.records)?;
        }
    }
    Some(h)
}

fn fold_produce_resp_v9(h0: u64, mut frame: Bytes) -> Option<u64> {
    let rh = ResponseHeader::decode(&mut frame, 1).ok()?;
    let resp = ProduceResponse::decode(&mut frame, 9).ok()?;
    if frame.has_remaining() {
        return None;
    }
    let mut h = mix_i32(h0, rh.correlation_id);
    h = mix(h, resp.responses.len() as u64);
    for tr in &resp.responses {
        h = fold_bytes(h, tr.name.0.as_bytes());
        h = mix(h, tr.partition_responses.len() as u64);
        for pr in &tr.partition_responses {
            h = mix_i32(h, pr.index);
            h = mix_i16(h, pr.error_code);
            h = mix_i64(h, pr.base_offset);
            h = mix_i64(h, pr.log_append_time_ms);
            h = mix_i64(h, pr.log_start_offset);
            h = mix(h, pr.record_errors.len() as u64);
            for re in &pr.record_errors {
                h = mix_i32(h, re.batch_index);
                h = fold_opt_bytes(h, re.batch_index_error_message.as_deref().map(str::as_bytes));
            }
            h = fold_opt_bytes(h, pr.error_message.as_deref().map(str::as_bytes));
        }
    }
    Some(mix_i32(h, resp.throttle_time_ms))
}

fn fold_fetch_resp_v11(h0: u64, mut frame: Bytes) -> Option<u64> {
    let rh = ResponseHeader::decode(&mut frame, 0).ok()?;
    let resp = FetchResponse::decode(&mut frame, 11).ok()?;
    if frame.has_remaining() {
        return None;
    }
    let mut h = mix_i32(h0, rh.correlation_id);
    h = mix_i32(h, resp.throttle_time_ms);
    h = mix_i16(h, resp.error_code);
    h = mix_i32(h, resp.session_id);
    h = mix(h, resp.responses.len() as u64);
    for tr in resp.responses {
        h = fold_bytes(h, tr.topic.0.as_bytes());
        h = mix(h, tr.partitions.len() as u64);
        for p in tr.partitions {
            h = mix_i32(h, p.partition_index);
            h = mix_i16(h, p.error_code);
            h = mix_i64(h, p.high_watermark);
            h = mix_i64(h, p.last_stable_offset);
            h = mix_i64(h, p.log_start_offset);
            match &p.aborted_transactions {
                None => {
                    h = mix(h, 0);
                }
                Some(ab_list) => {
                    h = mix(h, 1);
                    h = mix(h, ab_list.len() as u64);
                    for ab in ab_list {
                        h = mix_i64(h, ab.producer_id.0);
                        h = mix_i64(h, ab.first_offset);
                    }
                }
            }
            h = mix_i32(h, p.preferred_read_replica.0);
            h = fold_record_batches(h, p.records)?;
        }
    }
    Some(h)
}

pub fn one_call(data: &[u8]) -> u64 {
    one_call_inner(data).unwrap_or(REJECTED)
}

fn one_call_inner(data: &[u8]) -> Option<u64> {
    // One upfront Bytes copy allows every decoded StrBytes, Bytes, and RecordBatch slice
    // inside kafka-protocol-rs to be zero-copy refcount-sliced instead of copied per field.
    let mut stream = Bytes::copy_from_slice(data);
    let mut h = FNV_OFFSET;
    let mut frame_count: u64 = 0;

    while stream.has_remaining() {
        if stream.remaining() < 8 {
            return None;
        }
        let kind = stream.get_u8();
        let api_version = stream.get_u8();
        let reserved = stream.get_u16();
        if reserved != 0 {
            return None;
        }
        let frame_len = stream.get_u32() as usize;
        if frame_len == 0 || stream.remaining() < frame_len {
            return None;
        }
        let frame = stream.split_to(frame_len);
        h = mix(h, kind as u64);
        h = mix(h, api_version as u64);

        h = match (kind, api_version) {
            (0, 3) => fold_api_versions_resp_v3(h, frame)?,
            (1, 9) => fold_metadata_resp_v9(h, frame)?,
            (2, 9) => fold_produce_req_v9(h, frame)?,
            (3, 9) => fold_produce_resp_v9(h, frame)?,
            (4, 11) => fold_fetch_resp_v11(h, frame)?,
            _ => return None,
        };
        frame_count += 1;
    }

    if frame_count == 0 {
        return None;
    }
    Some(mix(h, frame_count))
}

pub fn run_kernel(data: &[u8], seed: u32, iters: u32) -> u64 {
    let mut h: u64 = 0;
    let mut i: u32 = 0;
    while i < iters {
        let payload = one_call(data);
        if payload == REJECTED {
            return REJECTED;
        }
        h = h.wrapping_mul(FNV_PRIME) ^ (payload ^ (seed as u64) ^ (i as u64));
        i += 1;
    }
    h
}

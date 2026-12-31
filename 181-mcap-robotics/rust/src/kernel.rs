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

fn one_call_inner(data: &[u8]) -> Option<u64> {
    // Phase 1: Summary via mcap::Summary::read (O(1) seek via Footer.summary_start)
    let summary = mcap::Summary::read(data).ok()??;
    let stats = summary.stats.as_ref()?;

    let mut h: u64 = FNV_OFFSET;
    h = mix(h, stats.message_count);
    h = mix(h, stats.schema_count as u64);
    h = mix(h, stats.channel_count as u64);
    h = mix(h, stats.attachment_count as u64);
    h = mix(h, stats.metadata_count as u64);
    h = mix(h, stats.chunk_count as u64);
    h = mix(h, stats.message_start_time);
    h = mix(h, stats.message_end_time);

    let mut cmc_count: u64 = 0;
    for (&cid, &cnt) in &stats.channel_message_counts {
        h = mix(h, cid as u64);
        h = mix(h, cnt);
        cmc_count += 1;
    }
    h = mix(h, cmc_count);

    // Phase 1b: Schemas sorted by ascending schema.id
    let mut schema_ids: Vec<u16> = summary.schemas.keys().copied().collect();
    schema_ids.sort_unstable();
    for sid in &schema_ids {
        let s = summary.schemas.get(sid)?;
        h = mix(h, s.id as u64);
        let nb = s.name.as_bytes();
        h = mix(h, nb.len() as u64);
        h = fold_bytes(h, nb);
        let eb = s.encoding.as_bytes();
        h = mix(h, eb.len() as u64);
        h = fold_bytes(h, eb);
        let db = s.data.as_ref();
        h = mix(h, db.len() as u64);
        h = fold_bytes(h, db);
    }
    h = mix(h, schema_ids.len() as u64);

    // Phase 1c: Channels sorted by ascending channel.id
    let mut channel_ids: Vec<u16> = summary.channels.keys().copied().collect();
    channel_ids.sort_unstable();
    for cid in &channel_ids {
        let c = summary.channels.get(cid)?;
        h = mix(h, c.id as u64);
        let schema_id = c.schema.as_ref().map_or(0u16, |s| s.id);
        h = mix(h, schema_id as u64);
        let tb = c.topic.as_bytes();
        h = mix(h, tb.len() as u64);
        h = fold_bytes(h, tb);
        let eb = c.message_encoding.as_bytes();
        h = mix(h, eb.len() as u64);
        h = fold_bytes(h, eb);

        let mut meta_count: u64 = 0;
        for (k, v) in &c.metadata {
            let kb = k.as_bytes();
            h = mix(h, kb.len() as u64);
            h = fold_bytes(h, kb);
            let vb = v.as_bytes();
            h = mix(h, vb.len() as u64);
            h = fold_bytes(h, vb);
            meta_count += 1;
        }
        h = mix(h, meta_count);
    }
    h = mix(h, channel_ids.len() as u64);

    // Phase 1d: ChunkIndexes in file order
    for ci in &summary.chunk_indexes {
        h = mix(h, ci.message_start_time);
        h = mix(h, ci.message_end_time);
        h = mix(h, ci.chunk_start_offset);
        h = mix(h, ci.chunk_length);
        h = mix(h, ci.message_index_length);
        let cb = ci.compression.as_bytes();
        h = mix(h, cb.len() as u64);
        h = fold_bytes(h, cb);
        h = mix(h, ci.compressed_size);
        h = mix(h, ci.uncompressed_size);

        let mut mio_count: u64 = 0;
        for (&cid, &off) in &ci.message_index_offsets {
            h = mix(h, cid as u64);
            h = mix(h, off);
            mio_count += 1;
        }
        h = mix(h, mio_count);
    }
    h = mix(h, summary.chunk_indexes.len() as u64);

    // Phase 1e: AttachmentIndexes in file order
    for ai in &summary.attachment_indexes {
        h = mix(h, ai.offset);
        h = mix(h, ai.length);
        h = mix(h, ai.log_time);
        h = mix(h, ai.create_time);
        h = mix(h, ai.data_size);
        let nb = ai.name.as_bytes();
        h = mix(h, nb.len() as u64);
        h = fold_bytes(h, nb);
        let mb = ai.media_type.as_bytes();
        h = mix(h, mb.len() as u64);
        h = fold_bytes(h, mb);
    }
    h = mix(h, summary.attachment_indexes.len() as u64);

    // Phase 1f: MetadataIndexes in file order
    for mi in &summary.metadata_indexes {
        h = mix(h, mi.offset);
        h = mix(h, mi.length);
        let nb = mi.name.as_bytes();
        h = mix(h, nb.len() as u64);
        h = fold_bytes(h, nb);
    }
    h = mix(h, summary.metadata_indexes.len() as u64);

    // Phase 2: Stream all messages with Chunk CRC-32 validation via mcap::MessageStream
    let stream = mcap::MessageStream::new_with_options(
        data,
        enumset::enum_set!(mcap::read::Options::ValidateChunkCrcs),
    )
    .ok()?;

    let mut msg_count: u64 = 0;
    for msg_res in stream {
        let msg = msg_res.ok()?;
        h = mix(h, msg.channel.id as u64);
        let tb = msg.channel.topic.as_bytes();
        h = mix(h, tb.len() as u64);
        h = fold_bytes(h, tb);
        h = mix(h, msg.sequence as u64);
        h = mix(h, msg.log_time);
        h = mix(h, msg.publish_time);
        let db = msg.data.as_ref();
        h = mix(h, db.len() as u64);
        h = fold_bytes(h, db);
        msg_count += 1;
    }

    if msg_count == 0 || msg_count != stats.message_count {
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
    for i in 0..iters {
        let payload = one_call(data);
        if payload == REJECTED {
            return REJECTED;
        }
        h = h.wrapping_mul(FNV_PRIME) ^ (payload ^ (seed as u64) ^ (i as u64));
    }
    h
}

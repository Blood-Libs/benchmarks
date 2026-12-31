use raft::eraftpb::{Entry, Message};
use raft::storage::MemStorage;
use raft::{Config, RawNode};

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

fn make_node(id: u64, logger: &slog::Logger) -> raft::Result<RawNode<MemStorage>> {
    let store = MemStorage::new_with_conf_state((vec![1u64, 2u64, 3u64], vec![]));
    let mut cfg = Config::new(id);
    cfg.election_tick = 10;
    cfg.heartbeat_tick = 2;
    cfg.max_size_per_msg = 1_048_576;
    cfg.max_inflight_msgs = 256;
    cfg.pre_vote = false;
    RawNode::new(&cfg, store, logger)
}

fn process_ready(
    rn: &mut RawNode<MemStorage>,
    outbox: &mut Vec<Message>,
    applied: &mut Vec<Entry>,
) -> raft::Result<bool> {
    if !rn.has_ready() {
        return Ok(false);
    }
    let mut rd = rn.ready();

    outbox.extend(rd.take_messages());
    applied.extend(rd.take_committed_entries());

    if !rd.entries().is_empty() {
        rn.mut_store().wl().append(rd.entries())?;
    }

    if let Some(hs) = rd.hs() {
        rn.mut_store().wl().set_hardstate(hs.clone());
    }

    outbox.extend(rd.take_persisted_messages());

    let mut lr = rn.advance(rd);

    if let Some(commit) = lr.commit_index() {
        rn.mut_store().wl().mut_hard_state().commit = commit;
    }

    outbox.extend(lr.take_messages());
    applied.extend(lr.take_committed_entries());

    rn.advance_apply();
    Ok(true)
}

fn drain_cluster(
    nodes: &mut [RawNode<MemStorage>],
    applied: &mut [Vec<Entry>],
) -> raft::Result<bool> {
    let mut outbox: Vec<Message> = Vec::new();
    for _round in 0..512 {
        let mut progressed = false;
        for i in 0..3 {
            if process_ready(&mut nodes[i], &mut outbox, &mut applied[i])? {
                progressed = true;
            }
        }
        if outbox.is_empty() {
            if !progressed {
                return Ok(true);
            }
            continue;
        }
        let batch = std::mem::take(&mut outbox);
        for m in batch {
            let dest = m.to;
            if (1..=3).contains(&dest) {
                nodes[(dest - 1) as usize].step(m)?;
            }
        }
    }
    Ok(false)
}

pub fn one_call(data: &[u8]) -> u64 {
    let n = data.len();
    if n < 4 {
        return REJECTED;
    }
    let count = u32::from_le_bytes([data[0], data[1], data[2], data[3]]) as usize;
    if count == 0 {
        return REJECTED;
    }

    let mut proposals: Vec<&[u8]> = Vec::with_capacity(count);
    let mut pos: usize = 4;
    for _ in 0..count {
        if pos + 2 > n {
            return REJECTED;
        }
        let plen = u16::from_le_bytes([data[pos], data[pos + 1]]) as usize;
        pos += 2;
        if pos + plen > n {
            return REJECTED;
        }
        proposals.push(&data[pos..pos + plen]);
        pos += plen;
    }
    if pos != n {
        return REJECTED;
    }

    let logger = slog::Logger::root(slog::Discard, slog::o!());
    let mut nodes: Vec<RawNode<MemStorage>> = Vec::with_capacity(3);
    let mut applied: [Vec<Entry>; 3] = [
        Vec::with_capacity(count + 1),
        Vec::with_capacity(count + 1),
        Vec::with_capacity(count + 1),
    ];
    for id in 1u64..=3u64 {
        match make_node(id, &logger) {
            Ok(rn) => nodes.push(rn),
            Err(_) => return REJECTED,
        }
    }

    // Explicitly elect node 1 and drain until leader_id == 1 on all 3 nodes
    if nodes[0].campaign().is_err() {
        return REJECTED;
    }
    match drain_cluster(&mut nodes, &mut applied) {
        Ok(true) => {}
        _ => return REJECTED,
    }
    for node in &nodes {
        if node.raft.leader_id != 1 {
            return REJECTED;
        }
    }

    // Propose all entries on leader (node 1) in batches of 5
    for chunk in proposals.chunks(5) {
        for payload in chunk {
            if nodes[0].propose(Vec::new(), payload.to_vec()).is_err() {
                return REJECTED;
            }
        }
        match drain_cluster(&mut nodes, &mut applied) {
            Ok(true) => {}
            _ => return REJECTED,
        }
    }

    // Verify all 3 nodes committed and applied 1 election no-op + count proposals
    let expected_total = (count as u64) + 1;
    let mut h = FNV_OFFSET;
    for i in 0..3 {
        let term = nodes[i].raft.term;
        let committed = nodes[i].raft.raft_log.committed;
        let entry_count = applied[i].len() as u64;
        if committed != expected_total || entry_count != expected_total {
            return REJECTED;
        }
        h = mix(h, (i as u64) + 1);
        h = mix(h, term);
        h = mix(h, committed);
        h = mix(h, entry_count);
        for ent in &applied[i] {
            h = mix(h, ent.index);
            h = mix(h, ent.term);
            let eb: &[u8] = ent.data.as_ref();
            h = fold_bytes(mix(h, eb.len() as u64), eb);
        }
    }

    mix(h, count as u64)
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

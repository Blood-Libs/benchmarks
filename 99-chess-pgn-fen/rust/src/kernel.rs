use cozy_chess::Board;

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

#[inline]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(FNV_PRIME)
}

fn perft(board: &Board, depth: u8) -> u64 {
    if depth == 0 {
        return 1;
    }
    let mut nodes: u64 = 0;
    if depth == 1 {
        board.generate_moves(|moves| {
            nodes += moves.len() as u64;
            false
        });
        return nodes;
    }
    board.generate_moves(|moves| {
        for mv in moves {
            let mut next = board.clone();
            next.play_unchecked(mv);
            nodes += perft(&next, depth - 1);
        }
        false
    });
    nodes
}

pub fn one_call(data: &[u8]) -> u64 {
    let n = data.len();
    if n < 8 || &data[0..4] != b"CHES" {
        return REJECTED;
    }

    let n_entries = u32::from_le_bytes([data[4], data[5], data[6], data[7]]) as usize;
    if n_entries == 0 {
        return REJECTED;
    }

    let mut pos = 8usize;
    let mut h = mix(FNV_OFFSET, n_entries as u64);
    let mut total_nodes: u64 = 0;

    for _ in 0..n_entries {
        if pos + 3 > n {
            return REJECTED;
        }
        let depth = data[pos];
        let fen_len = u16::from_le_bytes([data[pos + 1], data[pos + 2]]) as usize;
        pos += 3;

        if depth == 0 || depth > 5 || fen_len == 0 || fen_len > n - pos {
            return REJECTED;
        }
        let fen = match core::str::from_utf8(&data[pos..pos + fen_len]) {
            Ok(s) => s,
            Err(_) => return REJECTED,
        };
        pos += fen_len;

        let board = match Board::from_fen(fen, false) {
            Ok(b) => b,
            Err(_) => return REJECTED,
        };

        let nodes = perft(&board, depth);
        h = mix(h, depth as u64);
        h = mix(h, nodes);
        total_nodes = total_nodes.wrapping_add(nodes);
    }

    if pos != n {
        return REJECTED;
    }

    mix(h, total_nodes)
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

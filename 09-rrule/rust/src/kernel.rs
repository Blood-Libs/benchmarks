use rrule::RRuleSet;

const P: u64 = 0x0100_0000_01b3;
const FNV0: u64 = 0xcbf2_9ce4_8422_2325;
pub const REJECTED: u64 = 0xdead_beef_dead_beef;

#[inline]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(P)
}

fn process_block(block: &[u8], h: u64) -> Option<u64> {
    let text = std::str::from_utf8(block).ok()?;
    let set: RRuleSet = text.parse().ok()?;
    let res = set.all(200);
    let mut acc = mix(h, res.dates.len() as u64);
    for dt in &res.dates {
        acc = mix(acc, dt.timestamp() as u64);
    }
    Some(acc)
}

pub fn one_call(data: &[u8]) -> u64 {
    let n = data.len();
    if n == 0 {
        return REJECTED;
    }
    let mut h = FNV0;
    let mut blocks: u64 = 0;
    let mut start: usize = 0;
    for i in 0..n {
        if data[i] == 0 {
            if i > start {
                match process_block(&data[start..i], h) {
                    Some(nh) => h = nh,
                    None => return REJECTED,
                }
                blocks += 1;
            }
            start = i + 1;
        }
    }
    if n > start {
        match process_block(&data[start..n], h) {
            Some(nh) => h = nh,
            None => return REJECTED,
        }
        blocks += 1;
    }
    if blocks == 0 {
        return REJECTED;
    }
    h = mix(h, blocks);
    if h == REJECTED { h ^ 1 } else { h }
}

pub fn run_kernel(data: &[u8], seed: u32, iters: u32) -> u64 {
    let mut h: u64 = 0;
    let seed64 = seed as u64;
    for i in 0..(iters as u64) {
        let payload = one_call(data);
        if payload == REJECTED {
            return REJECTED;
        }
        h = h.wrapping_mul(P) ^ (payload ^ seed64 ^ i);
    }
    h
}

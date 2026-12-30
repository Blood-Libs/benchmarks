use feed_rs::parser as feed_parser;
use texting_robots::Robot;

const P: u64 = 0x100000001b3;
const FNV0: u64 = 0xcbf29ce484222325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

#[inline]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(P)
}

#[inline]
fn fold_bytes(mut h: u64, bs: &[u8]) -> u64 {
    for &b in bs {
        h = (h ^ (b as u64)).wrapping_mul(P);
    }
    h
}

#[inline]
fn fold_str(h: u64, s: &str) -> u64 {
    let bs = s.as_bytes();
    let acc = mix(h, bs.len() as u64);
    fold_bytes(acc, bs)
}

#[inline]
fn outer_step(h: u64, payload: u64, seed: u64, i: u64) -> u64 {
    h.wrapping_mul(P) ^ (payload ^ seed ^ i)
}

fn fold_feed(mut h: u64, raw: &[u8]) -> Option<u64> {
    let feed = feed_parser::parse(raw).ok()?;
    let title_str = feed.title.as_ref().map_or("", |t| t.content.as_str());
    h = fold_str(h, title_str);
    h = mix(h, feed.entries.len() as u64);
    for entry in &feed.entries {
        h = fold_str(h, entry.id.as_str());
        let etitle = entry.title.as_ref().map_or("", |t| t.content.as_str());
        h = fold_str(h, etitle);
        h = mix(h, entry.links.len() as u64);
    }
    Some(h)
}

pub fn one_call(data: &[u8]) -> u64 {
    let n = data.len();
    if n == 0 {
        return REJECTED;
    }

    let mut blocks: [&[u8]; 5] = [&[]; 5];
    let mut bcount: usize = 0;
    let mut cur_start: usize = 0;
    let mut pos: usize = 0;
    while pos <= n {
        let is_sep = pos == n || data[pos] == 0;
        if is_sep {
            if bcount >= 5 {
                return REJECTED;
            }
            blocks[bcount] = &data[cur_start..pos];
            bcount += 1;
            cur_start = pos + 1;
        }
        pos += 1;
    }
    if bcount != 5 {
        return REJECTED;
    }

    let mut h = FNV0;

    // Blocks 0, 1, 2: RSS 2.0, Atom 1.0, JSON Feed 1.1
    for block in &blocks[0..3] {
        if block.is_empty() {
            return REJECTED;
        }
        let Some(h_next) = fold_feed(h, block) else {
            return REJECTED;
        };
        h = h_next;
    }

    // Block 3: robots.txt
    let robots_bytes = blocks[3];
    if robots_bytes.is_empty() {
        return REJECTED;
    }
    let Ok(bot0) = Robot::new("Googlebot", robots_bytes) else {
        return REJECTED;
    };
    let Ok(bot1) = Robot::new("Bingbot", robots_bytes) else {
        return REJECTED;
    };
    let Ok(bot2) = Robot::new("ArchiveBot", robots_bytes) else {
        return REJECTED;
    };

    // Block 4: URLs (1 per line)
    let urls_bytes = blocks[4];
    if urls_bytes.is_empty() {
        return REJECTED;
    }
    let Ok(urls_str) = std::str::from_utf8(urls_bytes) else {
        return REJECTED;
    };

    let mut url_count: u64 = 0;
    for raw_line in urls_str.lines() {
        let line = raw_line.trim();
        if !line.is_empty() {
            h = mix(h, if bot0.allowed(line) { 1 } else { 0 });
            h = mix(h, if bot1.allowed(line) { 1 } else { 0 });
            h = mix(h, if bot2.allowed(line) { 1 } else { 0 });
            url_count += 1;
        }
    }
    if url_count == 0 {
        return REJECTED;
    }
    h = mix(h, url_count);
    if h == REJECTED { h ^ 1 } else { h }
}

pub fn run_kernel(data: &[u8], seed: u32, iters: u32) -> u64 {
    let mut h: u64 = 0;
    let s = seed as u64;
    for i in 0..(iters as u64) {
        let payload = one_call(data);
        if payload == REJECTED {
            return REJECTED;
        }
        h = outer_step(h, payload, s, i);
    }
    h
}

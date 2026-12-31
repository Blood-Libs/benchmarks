use id3::frame::Content;
use id3::{Tag, TagLike};
use std::io::Cursor;

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

#[inline]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(FNV_PRIME)
}

#[inline]
fn fold_bytes(mut h: u64, bs: &[u8]) -> u64 {
    for &b in bs {
        h = (h ^ (b as u64)).wrapping_mul(FNV_PRIME);
    }
    h
}

#[inline]
fn fold_str(h: u64, s: &str) -> u64 {
    let bs = s.as_bytes();
    fold_bytes(mix(h, bs.len() as u64), bs)
}

#[inline]
fn fold_opt_str(h: u64, opt: Option<&str>) -> u64 {
    match opt {
        None => mix(h, 0),
        Some(s) => fold_str(mix(h, 1), s),
    }
}

#[inline]
fn fold_opt_u32(h: u64, opt: Option<u32>) -> u64 {
    match opt {
        None => mix(h, 0),
        Some(v) => mix(mix(h, 1), v as u64),
    }
}

#[inline]
fn read_u32_le(data: &[u8], pos: usize) -> usize {
    u32::from_le_bytes([data[pos], data[pos + 1], data[pos + 2], data[pos + 3]]) as usize
}

pub fn one_call(data: &[u8]) -> u64 {
    let n = data.len();
    if n < 4 {
        return REJECTED;
    }

    let mut h = FNV_OFFSET;
    let mut tag_count: u64 = 0;
    let mut total_frames: u64 = 0;
    let mut pos: usize = 0;

    while pos < n {
        if n - pos < 4 {
            return REJECTED;
        }
        let tag_len = read_u32_le(data, pos);
        pos += 4;
        if tag_len == 0 || tag_len > n - pos {
            return REJECTED;
        }
        let raw_tag = &data[pos..pos + tag_len];
        pos += tag_len;

        let tag = match Tag::read_from2(Cursor::new(raw_tag)) {
            Ok(t) => t,
            Err(_) => return REJECTED,
        };

        h = mix(h, tag.version().minor() as u64);
        let fcount = tag.frames().count() as u64;
        h = mix(h, fcount);
        h = fold_opt_str(h, tag.title());
        h = fold_opt_str(h, tag.artist());
        h = fold_opt_str(h, tag.album());
        h = fold_opt_str(h, tag.genre());
        h = fold_opt_u32(h, tag.track());
        h = fold_opt_u32(h, tag.total_tracks());
        h = fold_opt_u32(h, tag.disc());
        h = fold_opt_u32(h, tag.total_discs());

        for frame in tag.frames() {
            h = fold_str(h, frame.id());
            h = match frame.content() {
                Content::Text(s) => fold_str(mix(h, 1), s),
                Content::ExtendedText(et) => {
                    let h1 = fold_str(mix(h, 2), &et.description);
                    fold_str(h1, &et.value)
                }
                Content::Comment(c) => {
                    let h1 = fold_str(mix(h, 3), &c.lang);
                    let h2 = fold_str(h1, &c.description);
                    fold_str(h2, &c.text)
                }
                Content::Lyrics(l) => {
                    let h1 = fold_str(mix(h, 4), &l.lang);
                    let h2 = fold_str(h1, &l.description);
                    fold_str(h2, &l.text)
                }
                Content::ExtendedLink(el) => {
                    let h1 = fold_str(mix(h, 5), &el.description);
                    fold_str(h1, &el.link)
                }
                Content::Link(url) => fold_str(mix(h, 6), url),
                Content::Popularimeter(pm) => {
                    let h1 = fold_str(mix(h, 7), &pm.user);
                    mix(mix(h1, pm.rating as u64), pm.counter)
                }
                Content::Picture(p) => {
                    let h1 = fold_str(mix(h, 8), &p.mime_type);
                    let h2 = mix(h1, u8::from(p.picture_type) as u64);
                    let h3 = fold_str(h2, &p.description);
                    let h4 = mix(h3, p.data.len() as u64);
                    fold_bytes(h4, &p.data)
                }
                _ => mix(h, 0),
            };
        }

        total_frames += fcount;
        tag_count += 1;
    }

    if tag_count == 0 {
        return REJECTED;
    }
    mix(mix(h, tag_count), total_frames)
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

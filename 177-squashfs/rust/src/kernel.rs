use std::io::{Cursor, Read};

use backhand::{FilesystemReader, InnerNode};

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

fn fold_squashfs(mut h: u64, blob: &[u8], file_buf: &mut Vec<u8>) -> Option<u64> {
    let fs = FilesystemReader::from_reader(Cursor::new(blob)).ok()?;

    h = mix(h, fs.block_size as u64);
    h = mix(h, fs.block_log as u64);
    h = mix(h, fs.mod_time as u64);
    h = mix(h, fs.id_table.len() as u64);
    for id in &fs.id_table {
        h = mix(h, id.num as u64);
    }
    let frag_count = fs.fragments.as_ref().map_or(0usize, |f| f.len());
    h = mix(h, frag_count as u64);

    let mut node_count: u64 = 0;
    for node in fs.files() {
        let path_bytes = node.fullpath.to_str()?.as_bytes();
        h = mix(h, path_bytes.len() as u64);
        h = fold_bytes(h, path_bytes);
        h = mix(h, node.header.permissions as u64);
        h = mix(h, node.header.uid as u64);
        h = mix(h, node.header.gid as u64);
        h = mix(h, node.header.mtime as u64);

        match &node.inner {
            InnerNode::Dir(_) => {
                h = mix(h, 1);
            }
            InnerNode::File(f) => {
                h = mix(h, 2);
                let expected_len = f.file_len();
                file_buf.clear();
                let mut reader = fs.file(f).reader_checked().ok()?;
                let nread = reader.read_to_end(file_buf).ok()?;
                if nread != expected_len || file_buf.len() != expected_len {
                    return None;
                }
                h = mix(h, file_buf.len() as u64);
                h = fold_bytes(h, file_buf);
            }
            InnerNode::Symlink(s) => {
                h = mix(h, 3);
                let target_bytes = s.link.to_str()?.as_bytes();
                h = mix(h, target_bytes.len() as u64);
                h = fold_bytes(h, target_bytes);
            }
            InnerNode::BlockDevice(d) => {
                h = mix(h, 4);
                h = mix(h, d.device_number as u64);
            }
            InnerNode::CharacterDevice(d) => {
                h = mix(h, 5);
                h = mix(h, d.device_number as u64);
            }
            InnerNode::NamedPipe => {
                h = mix(h, 6);
            }
            InnerNode::Socket => {
                h = mix(h, 7);
            }
        }
        node_count += 1;
    }

    if node_count == 0 {
        return None;
    }
    Some(mix(h, node_count))
}

pub fn one_call(data: &[u8]) -> u64 {
    let n = data.len();
    let mut pos: usize = 0;
    let mut h: u64 = FNV_OFFSET;
    let mut img_count: u64 = 0;
    let mut file_buf: Vec<u8> = Vec::with_capacity(65_536);

    while pos < n {
        if n - pos < 4 {
            return REJECTED;
        }
        let blen = u32::from_be_bytes([
            data[pos],
            data[pos + 1],
            data[pos + 2],
            data[pos + 3],
        ]) as usize;
        pos += 4;
        if blen == 0 || blen > n - pos {
            return REJECTED;
        }
        let blob = &data[pos..pos + blen];
        pos += blen;

        h = mix(h, blen as u64);
        h = match fold_squashfs(h, blob, &mut file_buf) {
            Some(v) => v,
            None => return REJECTED,
        };
        img_count += 1;
    }

    if img_count == 0 {
        return REJECTED;
    }
    h = mix(h, img_count);
    if h == REJECTED { h ^ 1 } else { h }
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

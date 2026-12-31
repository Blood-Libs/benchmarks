use bytes::Bytes;
use pmtiles::{Compression, DirEntry, Directory, Header, TileCoord, TileId, TileType};

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;
const HEADER_SIZE: usize = 127;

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
fn read_u32_le(data: &[u8], off: usize) -> Option<u32> {
    let bytes: [u8; 4] = data.get(off..off + 4)?.try_into().ok()?;
    Some(u32::from_le_bytes(bytes))
}

#[inline(always)]
fn section_range(off: u64, len: u64, total: usize) -> Option<std::ops::Range<usize>> {
    let start = usize::try_from(off).ok()?;
    let length = usize::try_from(len).ok()?;
    let end = start.checked_add(length)?;
    if end > total {
        return None;
    }
    Some(start..end)
}

fn one_call_inner(data: &[u8]) -> Option<u64> {
    if data.len() < 8 {
        return None;
    }
    let pm_len = read_u32_le(data, 0)? as usize;
    if pm_len < HEADER_SIZE {
        return None;
    }
    let q_hdr_off = 4usize.checked_add(pm_len)?;
    let q_data_off = q_hdr_off.checked_add(4)?;
    if q_data_off > data.len() {
        return None;
    }
    let num_queries = read_u32_le(data, q_hdr_off)? as usize;
    if num_queries == 0 || num_queries > 1_000_000 {
        return None;
    }
    let expected_total = q_data_off.checked_add(num_queries.checked_mul(9)?)?;
    if expected_total != data.len() {
        return None;
    }

    let pm = &data[4..q_hdr_off];
    let header = Header::try_from_bytes(Bytes::copy_from_slice(&pm[..HEADER_SIZE])).ok()?;
    if header.spec_version() != 3
        || header.internal_compression() != Compression::None
        || header.tile_compression != Compression::None
        || header.tile_type != TileType::Mvt
    {
        return None;
    }

    let root_range = section_range(header.root_offset(), header.root_length(), pm.len())?;
    let _meta_range = section_range(header.metadata_offset(), header.metadata_length(), pm.len())?;
    let _leaf_range = section_range(header.leaf_offset(), header.leaf_length(), pm.len())?;
    let _data_range = section_range(header.data_offset(), header.data_length(), pm.len())?;

    let mut h = FNV_OFFSET;
    h = mix(h, u64::from(header.spec_version()));
    h = mix(h, header.root_length());
    h = mix(h, header.leaf_length());
    h = mix(h, header.data_length());
    h = mix(h, header.n_addressed_tiles().map_or(0, |v| v.get()));
    h = mix(h, header.n_tile_entries().map_or(0, |v| v.get()));
    h = mix(h, header.n_tile_contents().map_or(0, |v| v.get()));
    h = mix(h, u64::from(header.clustered()));
    h = mix(h, u64::from(header.min_zoom));
    h = mix(h, u64::from(header.max_zoom));

    let root_dir = Directory::try_from(Bytes::copy_from_slice(&pm[root_range])).ok()?;
    let mut leaf_cache: Vec<(u64, u32, Directory)> = Vec::with_capacity(32);

    let mut found_count: u64 = 0;
    let mut miss_count: u64 = 0;
    let mut total_tile_bytes: u64 = 0;

    for q in 0..num_queries {
        let base = q_data_off + q * 9;
        let z = data[base];
        let x = read_u32_le(data, base + 1)?;
        let y = read_u32_le(data, base + 5)?;

        let coord = TileCoord::new(z, x, y).ok()?;
        let tid = TileId::from(coord);
        let tile_id = tid.value();
        let back = TileCoord::from(tid);
        if back.z() != z || back.x() != x || back.y() != y {
            return None;
        }

        h = mix(h, tile_id);

        let resolved: Option<DirEntry> = match root_dir.find_tile_id(tid) {
            None => None,
            Some(re) if !re.is_leaf() => Some(*re),
            Some(re) => {
                let loff = re.offset();
                let llen = re.length();
                let cached_idx = if let Some(idx) = leaf_cache
                    .iter()
                    .position(|(off, len, _)| *off == loff && *len == llen)
                {
                    idx
                } else {
                    if leaf_cache.len() >= 32 {
                        return None;
                    }
                    let rel_end = loff.checked_add(u64::from(llen))?;
                    if rel_end > header.leaf_length() {
                        return None;
                    }
                    let abs_off = header.leaf_offset().checked_add(loff)?;
                    let lrange = section_range(abs_off, u64::from(llen), pm.len())?;
                    let leaf_dir =
                        Directory::try_from(Bytes::copy_from_slice(&pm[lrange])).ok()?;
                    leaf_cache.push((loff, llen, leaf_dir));
                    leaf_cache.len() - 1
                };
                match leaf_cache[cached_idx].2.find_tile_id(tid) {
                    None => None,
                    Some(le) if le.is_leaf() => return None,
                    Some(le) => Some(*le),
                }
            }
        };

        if let Some(te) = resolved {
            let rel_end = te.offset().checked_add(u64::from(te.length()))?;
            if rel_end > header.data_length() {
                return None;
            }
            let abs_off = header.data_offset().checked_add(te.offset())?;
            let trange = section_range(abs_off, u64::from(te.length()), pm.len())?;
            let tile_bytes = &pm[trange];
            h = mix(h, 1);
            h = mix(h, te.offset());
            h = mix(h, u64::from(te.length()));
            h = fold_bytes(h, tile_bytes);
            found_count += 1;
            total_tile_bytes += u64::from(te.length());
        } else {
            h = mix(h, 0);
            miss_count += 1;
        }
    }

    if found_count == 0 {
        return None;
    }

    h = mix(h, num_queries as u64);
    h = mix(h, found_count);
    h = mix(h, miss_count);
    h = mix(h, leaf_cache.len() as u64);
    h = mix(h, total_tile_bytes);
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

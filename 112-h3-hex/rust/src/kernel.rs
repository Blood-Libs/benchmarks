use h3o::{CellIndex, LatLng, Resolution};

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

#[inline]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(FNV_PRIME)
}

#[inline]
fn round_i64_bits(v: f64) -> u64 {
    (v.round() as i64) as u64
}

pub fn one_call(data: &[u8]) -> u64 {
    let n = data.len();
    if n < 8 || &data[0..4] != b"H3HX" {
        return REJECTED;
    }

    let n_recs = u32::from_le_bytes([data[4], data[5], data[6], data[7]]) as usize;
    if n_recs == 0 {
        return REJECTED;
    }
    let Some(body_bytes) = n_recs.checked_mul(32) else {
        return REJECTED;
    };
    if 8usize.checked_add(body_bytes) != Some(n) {
        return REJECTED;
    }

    let mut h = mix(FNV_OFFSET, n_recs as u64);
    let mut disk: Vec<CellIndex> = Vec::with_capacity(19);
    let mut pos = 8usize;

    for _ in 0..n_recs {
        let lat_deg = f64::from_le_bytes([
            data[pos],
            data[pos + 1],
            data[pos + 2],
            data[pos + 3],
            data[pos + 4],
            data[pos + 5],
            data[pos + 6],
            data[pos + 7],
        ]);
        let lon_deg = f64::from_le_bytes([
            data[pos + 8],
            data[pos + 9],
            data[pos + 10],
            data[pos + 11],
            data[pos + 12],
            data[pos + 13],
            data[pos + 14],
            data[pos + 15],
        ]);
        let res_u8 = data[pos + 16];
        let disk_k = data[pos + 17];
        let parent_u8 = data[pos + 18];
        let child_u8 = data[pos + 19];
        pos += 32;

        if disk_k > 2 {
            return REJECTED;
        }

        let Ok(res) = Resolution::try_from(res_u8) else {
            return REJECTED;
        };
        let Ok(parent_res) = Resolution::try_from(parent_u8) else {
            return REJECTED;
        };
        let Ok(child_res) = Resolution::try_from(child_u8) else {
            return REJECTED;
        };
        let Ok(ll) = LatLng::new(lat_deg, lon_deg) else {
            return REJECTED;
        };

        // 1. Forward LatLng -> CellIndex
        let cell = ll.to_cell(res);
        h = mix(h, u64::from(cell));
        h = mix(h, if cell.is_pentagon() { 1u64 } else { 0u64 });

        // 2. Inverse CellIndex -> LatLng (quantized to 1e-5 degrees)
        let ctr = LatLng::from(cell);
        h = mix(h, round_i64_bits(ctr.lat() * 100_000.0));
        h = mix(h, round_i64_bits(ctr.lng() * 100_000.0));

        // 3. Hierarchy: parent
        let Some(par) = cell.parent(parent_res) else {
            return REJECTED;
        };
        h = mix(h, u64::from(par));

        // 4. Hierarchy: children (res or res+1, canonical order)
        let ch_n = cell.children_count(child_res);
        h = mix(h, ch_n);
        for child in cell.children(child_res) {
            h = mix(h, u64::from(child));
        }

        // 5. Grid traversal: grid_disk(k=1,2), sorted by raw u64 for traversal-order invariance
        disk.clear();
        let dk = u32::from(disk_k);
        if cell.grid_disk_fast(dk).all(|item| {
            if let Some(c) = item {
                disk.push(c);
                true
            } else {
                false
            }
        }) {
            // Fast path succeeded without hitting pentagon distortion
        } else {
            disk.clear();
            disk.extend(cell.grid_disk_safe(dk));
        }
        disk.sort_unstable_by_key(|&c| u64::from(c));
        let dn = disk.len();
        h = mix(h, dn as u64);
        for &c in &disk {
            h = mix(h, u64::from(c));
        }

        // 6. Grid distance to two deterministic targets from sorted disk
        let target_lo = disk[0];
        let target_hi = disk[dn - 1];
        let d_lo = cell.grid_distance(target_lo).unwrap_or(-1);
        let d_hi = cell.grid_distance(target_hi).unwrap_or(-1);
        h = mix(h, (d_lo as i64) as u64);
        h = mix(h, (d_hi as i64) as u64);
    }

    mix(h, n_recs as u64)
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

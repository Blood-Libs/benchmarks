use std::io::Cursor;

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

#[inline]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(FNV_PRIME)
}

#[inline]
fn f32_bits_clean(v: f32) -> u64 {
    let b = v.to_bits();
    if (b & 0x7fff_ffff) == 0 {
        0
    } else {
        b as u64
    }
}

#[inline]
fn fold_vec3(h: u64, v: [f32; 3]) -> u64 {
    let h1 = mix(h, f32_bits_clean(v[0]));
    let h2 = mix(h1, f32_bits_clean(v[1]));
    mix(h2, f32_bits_clean(v[2]))
}

pub fn one_call(data: &[u8]) -> u64 {
    let n = data.len();
    if n < 8 || &data[0..4] != b"STLB" {
        return REJECTED;
    }

    let n_meshes = u32::from_le_bytes([data[4], data[5], data[6], data[7]]) as usize;
    if n_meshes == 0 {
        return REJECTED;
    }

    let mut h = mix(FNV_OFFSET, n_meshes as u64);
    let mut total_tris: u64 = 0;
    let mut pos: usize = 8;

    for _ in 0..n_meshes {
        if pos + 4 > n {
            return REJECTED;
        }
        let mlen = u32::from_le_bytes([data[pos], data[pos + 1], data[pos + 2], data[pos + 3]])
            as usize;
        pos += 4;
        if mlen < 84 || pos + mlen > n {
            return REJECTED;
        }

        let mut cursor = Cursor::new(&data[pos..pos + mlen]);
        pos += mlen;

        let reader = match stl_io::create_stl_reader(&mut cursor) {
            Ok(r) => r,
            Err(_) => return REJECTED,
        };
        let tris: Vec<stl_io::Triangle> = match reader.collect::<Result<Vec<_>, _>>() {
            Ok(v) => v,
            Err(_) => return REJECTED,
        };

        let tri_count = tris.len() as u64;
        if tri_count == 0 {
            return REJECTED;
        }
        h = mix(h, tri_count);

        let f0 = tris[0].vertices[0].0;
        let mut min_x = f0[0];
        let mut min_y = f0[1];
        let mut min_z = f0[2];
        let mut max_x = min_x;
        let mut max_y = min_y;
        let mut max_z = min_z;

        for t in &tris {
            h = fold_vec3(h, t.normal.0);
            h = fold_vec3(h, t.vertices[0].0);
            h = fold_vec3(h, t.vertices[1].0);
            h = fold_vec3(h, t.vertices[2].0);

            for v in &t.vertices {
                let [x, y, z] = v.0;
                if x < min_x { min_x = x; }
                if y < min_y { min_y = y; }
                if z < min_z { min_z = z; }
                if x > max_x { max_x = x; }
                if y > max_y { max_y = y; }
                if z > max_z { max_z = z; }
            }
        }

        h = mix(h, f32_bits_clean(min_x));
        h = mix(h, f32_bits_clean(min_y));
        h = mix(h, f32_bits_clean(min_z));
        h = mix(h, f32_bits_clean(max_x));
        h = mix(h, f32_bits_clean(max_y));
        h = mix(h, f32_bits_clean(max_z));
        total_tris += tri_count;
    }

    if pos != n {
        return REJECTED;
    }

    mix(h, total_tris)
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

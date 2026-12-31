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

fn fold_ktx2(mut h: u64, blob: &[u8]) -> Option<u64> {
    let reader = ktx2::Reader::new(blob).ok()?;
    let hdr = reader.header();

    h = mix(h, hdr.format.map_or(0u32, |f| f.value()) as u64);
    h = mix(h, hdr.type_size as u64);
    h = mix(h, hdr.pixel_width as u64);
    h = mix(h, hdr.pixel_height as u64);
    h = mix(h, hdr.pixel_depth as u64);
    h = mix(h, hdr.layer_count as u64);
    h = mix(h, hdr.face_count as u64);
    h = mix(h, hdr.level_count as u64);
    h = mix(
        h,
        hdr.supercompression_scheme.map_or(0u32, |s| s.value()) as u64,
    );

    let mut dfd_count: u64 = 0;
    for block in reader.dfd_blocks() {
        match block {
            ktx2::dfd::Block::Basic(basic) => {
                h = mix(h, 1);
                h = mix(h, basic.color_model.map_or(0u8, |c| c.value()) as u64);
                h = mix(h, basic.color_primaries.map_or(0u8, |c| c.value()) as u64);
                h = mix(
                    h,
                    basic.transfer_function.map_or(0u8, |t| t.value()) as u64,
                );
                h = mix(h, basic.flags.bits() as u64);
                for dim in basic.texel_block_dimensions {
                    h = mix(h, dim.get() as u64);
                }
                for plane in basic.bytes_planes {
                    h = mix(h, plane as u64);
                }
                let mut s_count: u64 = 0;
                for s in &basic.sample_information {
                    h = mix(h, s.bit_offset as u64);
                    h = mix(h, s.bit_length.get() as u64);
                    h = mix(h, s.channel_type as u64);
                    h = mix(h, s.channel_type_qualifiers.bits() as u64);
                    for p in s.sample_positions {
                        h = mix(h, p as u64);
                    }
                    h = mix(h, s.lower as u64);
                    h = mix(h, s.upper as u64);
                    s_count += 1;
                }
                h = mix(h, s_count);
            }
            ktx2::dfd::Block::Unknown { header, data } => {
                h = mix(h, 2);
                h = mix(h, header.vendor_id as u64);
                h = mix(h, header.descriptor_type as u64);
                h = mix(h, header.version_number as u64);
                h = mix(h, data.len() as u64);
                h = fold_bytes(h, data);
            }
        }
        dfd_count += 1;
    }
    h = mix(h, dfd_count);

    let mut kvd_count: u64 = 0;
    for (key, value) in reader.key_value_data() {
        let kb = key.as_bytes();
        h = mix(h, kb.len() as u64);
        h = fold_bytes(h, kb);
        h = mix(h, value.len() as u64);
        h = fold_bytes(h, value);
        kvd_count += 1;
    }
    h = mix(h, kvd_count);

    let sgd = reader.supercompression_global_data();
    h = mix(h, sgd.len() as u64);
    h = fold_bytes(h, sgd);

    let mut lvl_count: u64 = 0;
    for lvl in reader.levels() {
        h = mix(h, lvl.uncompressed_byte_length);
        h = mix(h, lvl.data.len() as u64);
        h = fold_bytes(h, lvl.data);
        lvl_count += 1;
    }
    Some(mix(h, lvl_count))
}

fn fold_dds(mut h: u64, blob: &[u8]) -> Option<u64> {
    let mut slice = blob;
    let dds = ddsfile::Dds::read(&mut slice).ok()?;
    let num_layers = dds.get_num_array_layers();

    h = mix(h, dds.get_width() as u64);
    h = mix(h, dds.get_height() as u64);
    h = mix(h, dds.get_depth() as u64);
    h = mix(h, dds.get_num_mipmap_levels() as u64);
    h = mix(h, num_layers as u64);

    let dxgi_raw = dds.get_dxgi_format().map_or(0u32, |f| f as u32) as u64;
    let has_d3d = if dds.get_d3d_format().is_some() { 1u64 } else { 0u64 };
    h = mix(h, dxgi_raw);
    h = mix(h, has_d3d);

    if let Some(ref h10) = dds.header10 {
        h = mix(h, 1);
        h = mix(h, h10.dxgi_format as u32 as u64);
        h = mix(h, h10.resource_dimension as u32 as u64);
        h = mix(h, h10.misc_flag.bits() as u64);
        h = mix(h, h10.array_size as u64);
        h = mix(h, h10.alpha_mode as u32 as u64);
    } else {
        let fcc = dds.header.spf.fourcc.as_ref().map_or(0u32, |c| c.0) as u64;
        let bpp = dds.header.spf.rgb_bit_count.unwrap_or(0u32) as u64;
        h = mix(h, 0);
        h = mix(h, fcc);
        h = mix(h, bpp);
    }

    for layer in 0..num_layers {
        let layer_bytes = dds.get_data(layer).ok()?;
        h = mix(h, layer_bytes.len() as u64);
        h = fold_bytes(h, layer_bytes);
    }
    Some(h)
}

pub fn one_call(data: &[u8]) -> u64 {
    let n = data.len();
    let mut pos: usize = 0;
    let mut h: u64 = FNV_OFFSET;
    let mut ktx2_count: u64 = 0;
    let mut dds_count: u64 = 0;

    while pos < n {
        if n - pos < 5 {
            return REJECTED;
        }
        let kind = data[pos];
        let blen = u32::from_be_bytes([
            data[pos + 1],
            data[pos + 2],
            data[pos + 3],
            data[pos + 4],
        ]) as usize;
        pos += 5;
        if blen == 0 || blen > n - pos {
            return REJECTED;
        }
        let blob = &data[pos..pos + blen];
        pos += blen;

        h = mix(h, kind as u64);
        h = mix(h, blen as u64);
        if kind == 0 {
            h = match fold_ktx2(h, blob) {
                Some(v) => v,
                None => return REJECTED,
            };
            ktx2_count += 1;
        } else if kind == 1 {
            h = match fold_dds(h, blob) {
                Some(v) => v,
                None => return REJECTED,
            };
            dds_count += 1;
        } else {
            return REJECTED;
        }
    }

    let total = ktx2_count + dds_count;
    if total == 0 {
        return REJECTED;
    }
    h = mix(h, ktx2_count);
    h = mix(h, dds_count);
    h = mix(h, total);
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

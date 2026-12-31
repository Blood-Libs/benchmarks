use bytemuck::{bytes_of, from_bytes};
use gpt_disk_io::{BlockIo, BlockIoAdapter, Disk};
use gpt_disk_types::{
    BlockSize, Crc32, GptHeader, GptHeaderRevision, Lba, MasterBootRecord, crc,
};

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;
const CRC32_GPT: crc::Crc<u32> = crc::Crc::<u32>::new(&Crc32::ALGORITHM);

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
fn validate_header(hdr: &GptHeader, expected_lba: u64) -> bool {
    hdr.is_signature_valid()
        && hdr.revision == GptHeaderRevision::VERSION_1_0
        && hdr.header_size.to_u32() == 92
        && hdr.reserved.to_u32() == 0
        && hdr.my_lba.to_u64() == expected_lba
        && hdr.first_usable_lba.to_u64() <= hdr.last_usable_lba.to_u64()
        && hdr.calculate_header_crc32() == hdr.header_crc32
}

fn fold_disk(h0: u64, bs_raw: u32, disk: &[u8]) -> Option<(u64, u64)> {
    if bs_raw != 512 && bs_raw != 4096 {
        return None;
    }
    let bs = BlockSize::new(bs_raw)?;
    let bs_usize = bs.to_usize()?;
    if disk.is_empty() || disk.len() % bs_usize != 0 {
        return None;
    }
    let total_blocks = (disk.len() / bs_usize) as u64;
    if total_blocks < 6 {
        return None;
    }

    let mut block_buf = [0u8; 4096];
    let block_slice = &mut block_buf[..bs_usize];

    // 1. Read & verify Protective MBR at LBA 0 via BlockIoAdapter.
    let mut mbr_io = BlockIoAdapter::new(disk, bs);
    mbr_io.read_blocks(Lba(0), block_slice).ok()?;
    let (mbr_disk_sig, mbr_unknown, mbr_sig, p0) = {
        let mbr: &MasterBootRecord = from_bytes(&block_slice[..512]);
        if mbr.signature != [0x55, 0xaa] {
            return None;
        }
        let p0 = mbr.partitions[0];
        if p0.os_indicator != 0xee
            || p0.starting_lba.to_u32() != 1
            || p0.size_in_lba.to_u32() == 0
            || mbr.partitions[1].os_indicator != 0
            || mbr.partitions[2].os_indicator != 0
            || mbr.partitions[3].os_indicator != 0
        {
            return None;
        }
        (
            u32::from_le_bytes(mbr.unique_mbr_disk_signature),
            u16::from_le_bytes(mbr.unknown),
            u16::from_le_bytes(mbr.signature),
            p0,
        )
    };

    // 2. Read & verify Primary and Backup GPT Headers via gpt_disk_io::Disk.
    let mut gpt_disk = Disk::new(BlockIoAdapter::new(disk, bs)).ok()?;
    let pri = gpt_disk.read_primary_gpt_header(block_slice).ok()?;
    let bak = gpt_disk.read_secondary_gpt_header(block_slice).ok()?;

    if !validate_header(&pri, 1) || !validate_header(&bak, total_blocks - 1) {
        return None;
    }
    if pri.alternate_lba != bak.my_lba
        || bak.alternate_lba != pri.my_lba
        || { pri.disk_guid } != { bak.disk_guid }
        || pri.first_usable_lba != bak.first_usable_lba
        || pri.last_usable_lba != bak.last_usable_lba
        || pri.number_of_partition_entries != bak.number_of_partition_entries
        || pri.size_of_partition_entry != bak.size_of_partition_entry
        || pri.partition_entry_array_crc32 != bak.partition_entry_array_crc32
    {
        return None;
    }

    let pri_layout = pri.get_partition_entry_array_layout().ok()?;
    let bak_layout = bak.get_partition_entry_array_layout().ok()?;
    if pri_layout.entry_size.to_u32() != 128 {
        return None;
    }

    // Verify Backup Partition Entry Array CRC-32.
    let bak_arr_bytes = bak_layout.num_bytes_exact_as_usize()?;
    let bak_arr_off = usize::try_from(bak_layout.start_lba.to_u64()).ok()?.checked_mul(bs_usize)?;
    let bak_arr_slice = disk.get(bak_arr_off..bak_arr_off.checked_add(bak_arr_bytes)?)?;
    let mut bak_crc = CRC32_GPT.digest();
    bak_crc.update(bak_arr_slice);
    if bak_crc.finalize() != bak.partition_entry_array_crc32.0.to_u32() {
        return None;
    }

    let mut h = mix(h0, bs_raw as u64);
    h = mix(h, disk.len() as u64);

    // Protective MBR fields
    h = mix(h, mbr_disk_sig as u64);
    h = mix(h, mbr_unknown as u64);
    h = mix(h, mbr_sig as u64);
    h = mix(h, p0.os_indicator as u64);
    h = mix(h, p0.starting_lba.to_u32() as u64);
    h = mix(h, p0.size_in_lba.to_u32() as u64);

    // Primary GPT Header
    let pri_disk_guid = pri.disk_guid;
    h = mix(h, pri.header_size.to_u32() as u64);
    h = mix(h, pri.header_crc32.0.to_u32() as u64);
    h = mix(h, pri.my_lba.to_u64());
    h = mix(h, pri.alternate_lba.to_u64());
    h = mix(h, pri.first_usable_lba.to_u64());
    h = mix(h, pri.last_usable_lba.to_u64());
    h = fold_bytes(h, &pri_disk_guid.to_bytes());
    h = mix(h, pri.partition_entry_lba.to_u64());
    h = mix(h, pri.number_of_partition_entries.to_u32() as u64);
    h = mix(h, pri.size_of_partition_entry.to_u32() as u64);
    h = mix(h, pri.partition_entry_array_crc32.0.to_u32() as u64);

    // Backup GPT Header
    h = mix(h, bak.header_crc32.0.to_u32() as u64);
    h = mix(h, bak.my_lba.to_u64());
    h = mix(h, bak.alternate_lba.to_u64());
    h = mix(h, bak.partition_entry_lba.to_u64());
    h = mix(h, bak.partition_entry_array_crc32.0.to_u32() as u64);

    // 3. Stream Primary Partition Entry Array via gpt_partition_entry_array_iter
    //    while verifying the full Primary Partition Entry Array CRC-32.
    let first_u = pri.first_usable_lba.to_u64();
    let last_u = pri.last_usable_lba.to_u64();
    let mut arr_crc = CRC32_GPT.digest();
    let mut active: u64 = 0;
    let mut name_buf = [0u8; 144];
    let mut char_buf = [0u8; 4];

    {
        let iter = gpt_disk
            .gpt_partition_entry_array_iter(pri_layout, block_slice)
            .ok()?;
        for (slot, entry_res) in iter.enumerate() {
            let entry = entry_res.ok()?;
            arr_crc.update(bytes_of(&entry));
            if !entry.is_used() {
                continue;
            }
            let start_lba = entry.starting_lba.to_u64();
            let end_lba = entry.ending_lba.to_u64();
            if start_lba > end_lba || start_lba < first_u || end_lba > last_u {
                return None;
            }
            let tg = entry.partition_type_guid;
            let ug = entry.unique_partition_guid;
            let name = entry.name;
            let mut nlen: usize = 0;
            for ch in name.chars() {
                let s = ch.encode_utf8(&mut char_buf);
                let bytes = s.as_bytes();
                if nlen + bytes.len() > name_buf.len() {
                    return None;
                }
                name_buf[nlen..nlen + bytes.len()].copy_from_slice(bytes);
                nlen += bytes.len();
            }

            h = mix(h, slot as u64);
            h = fold_bytes(h, &tg.0.to_bytes());
            h = fold_bytes(h, &ug.to_bytes());
            h = mix(h, start_lba);
            h = mix(h, end_lba);
            h = mix(h, entry.attributes.0.to_u64());
            h = mix(h, nlen as u64);
            h = fold_bytes(h, &name_buf[..nlen]);
            active += 1;
        }
    }

    if arr_crc.finalize() != pri.partition_entry_array_crc32.0.to_u32() {
        return None;
    }

    h = mix(h, active);
    Some((h, active))
}

pub fn one_call(data: &[u8]) -> u64 {
    let n = data.len();
    let mut pos: usize = 0;
    let mut h: u64 = FNV_OFFSET;
    let mut disk_count: u64 = 0;
    let mut total_active: u64 = 0;

    while pos < n {
        if n - pos < 8 {
            return REJECTED;
        }
        let bs_raw = u32::from_le_bytes([data[pos], data[pos + 1], data[pos + 2], data[pos + 3]]);
        let dlen = u32::from_le_bytes([
            data[pos + 4],
            data[pos + 5],
            data[pos + 6],
            data[pos + 7],
        ]) as usize;
        pos += 8;
        if dlen == 0 || dlen > n - pos {
            return REJECTED;
        }
        let disk = &data[pos..pos + dlen];
        pos += dlen;

        match fold_disk(h, bs_raw, disk) {
            Some((h_next, active)) => {
                h = h_next;
                total_active += active;
                disk_count += 1;
            }
            None => return REJECTED,
        }
    }

    if disk_count == 0 {
        return REJECTED;
    }
    h = mix(h, disk_count);
    h = mix(h, total_active);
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

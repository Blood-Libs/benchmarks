use delharc::{LhaDecodeReader, Read};

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

#[inline(always)]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(FNV_PRIME)
}

#[inline(always)]
fn mix_bytes(mut h: u64, bytes: &[u8]) -> u64 {
    h = mix(h, bytes.len() as u64);
    for &b in bytes {
        h = mix(h, b as u64);
    }
    h
}

pub fn one_call(data: &[u8]) -> u64 {
    if data.len() < 24 {
        return REJECTED;
    }
    let mut reader = match LhaDecodeReader::new(data) {
        Ok(r) => r,
        Err(_) => return REJECTED,
    };

    let mut h: u64 = FNV_OFFSET;
    let mut entry_count: u64 = 0;
    let mut buf: Vec<u8> = Vec::with_capacity(32_768);

    loop {
        let header = reader.header();
        let path = header.parse_pathname_to_str();
        let method = header.compression;
        let orig_size = header.original_size;
        let file_crc = header.file_crc;
        let is_dir = header.is_directory();

        buf.clear();
        if !is_dir {
            if !reader.is_decoder_supported() {
                return REJECTED;
            }
            let sz = match usize::try_from(orig_size) {
                Ok(n) if n <= 64 * 1024 * 1024 => n,
                _ => return REJECTED,
            };
            buf.resize(sz, 0);
            if reader.read_exact(&mut buf).is_err() {
                return REJECTED;
            }
            if reader.crc_check().is_err() {
                return REJECTED;
            }
        }

        h = mix_bytes(h, path.as_bytes());
        h = mix_bytes(h, &method);
        h = mix(h, orig_size);
        h = mix(h, u64::from(file_crc));
        h = mix_bytes(h, &buf);
        entry_count += 1;

        match reader.next_file() {
            Ok(true) => {}
            Ok(false) => break,
            Err(_) => return REJECTED,
        }
    }

    if entry_count == 0 {
        return REJECTED;
    }
    h = mix(h, entry_count);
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

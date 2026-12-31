use binrw::io::{Error, ErrorKind, Read, Result as IoResult, Seek, SeekFrom};
use ntfs::{Ntfs, NtfsFile, NtfsReadSeek};

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;
const MAX_WALK_DEPTH: u32 = 16;

/// Zero-copy `binrw::io::{Read, Seek}` cursor over an in-memory `&[u8]` (`no_std` compatible,
/// 0 host imports on freestanding `wasm32-unknown-unknown`).
struct SliceCursor<'a> {
    data: &'a [u8],
    pos: u64,
}

impl<'a> SliceCursor<'a> {
    #[inline(always)]
    fn new(data: &'a [u8]) -> Self {
        Self { data, pos: 0 }
    }
}

impl<'a> Read for SliceCursor<'a> {
    #[inline(always)]
    fn read(&mut self, buf: &mut [u8]) -> IoResult<usize> {
        let len = self.data.len() as u64;
        if self.pos >= len {
            return Ok(0);
        }
        let start = self.pos as usize;
        let avail = self.data.len() - start;
        let n = avail.min(buf.len());
        buf[..n].copy_from_slice(&self.data[start..start + n]);
        self.pos += n as u64;
        Ok(n)
    }
}

impl<'a> Seek for SliceCursor<'a> {
    #[inline(always)]
    fn seek(&mut self, pos: SeekFrom) -> IoResult<u64> {
        let (base, delta): (u64, i64) = match pos {
            SeekFrom::Start(n) => {
                self.pos = n;
                return Ok(n);
            }
            SeekFrom::End(n) => (self.data.len() as u64, n),
            SeekFrom::Current(n) => (self.pos, n),
        };
        let next = if delta >= 0 {
            base.checked_add(delta as u64)
        } else {
            base.checked_sub(delta.wrapping_neg() as u64)
        };
        match next {
            Some(p) => {
                self.pos = p;
                Ok(p)
            }
            None => Err(Error::new(ErrorKind::InvalidInput, "invalid seek")),
        }
    }
}

#[derive(Default)]
struct WalkStats {
    dirs: u64,
    files: u64,
    total_file_bytes: u64,
}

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

fn decode_u16_iter_to_utf8(
    iter: impl Iterator<Item = u16>,
    dst: &mut [u8],
) -> Option<usize> {
    let mut len = 0usize;
    for ch_res in core::char::decode_utf16(iter) {
        let ch = ch_res.unwrap_or('\u{FFFD}');
        let mut enc = [0u8; 4];
        let s = ch.encode_utf8(&mut enc);
        let b = s.as_bytes();
        if len + b.len() > dst.len() {
            return None;
        }
        dst[len..len + b.len()].copy_from_slice(b);
        len += b.len();
    }
    Some(len)
}

fn walk_dir(
    ntfs: &Ntfs,
    cur: &mut SliceCursor<'_>,
    dir_file: &NtfsFile<'_>,
    depth: u32,
    mut h: u64,
    name_buf: &mut [u8; 768],
    scratch: &mut [u8; 1024],
    stats: &mut WalkStats,
) -> Option<u64> {
    if depth > MAX_WALK_DEPTH {
        return None;
    }
    let index = dir_file.directory_index(cur).ok()?;
    let mut iter = index.entries();

    while let Some(entry_res) = iter.next(cur) {
        let entry = entry_res.ok()?;
        let rec_num = entry.file_reference().file_record_number();
        let fn_key = entry.key()?.ok()?;
        let fn_is_dir = fn_key.is_directory();
        drop(entry);

        let name_len = decode_u16_iter_to_utf8(fn_key.name().u16_iter(), name_buf)?;

        let child_file = ntfs.file(cur, rec_num).ok()?;
        let is_dir = child_file.is_directory();
        if is_dir != fn_is_dir {
            return None;
        }
        let std_info = child_file.info().ok()?;
        let file_attrs = std_info.file_attributes().bits();

        if is_dir {
            h = mix(h, depth as u64);
            h = mix(h, rec_num);
            h = mix(h, name_len as u64);
            h = fold_bytes(h, &name_buf[..name_len]);
            h = mix(h, 1);
            h = mix(h, 0);
            h = mix(h, file_attrs as u64);
            stats.dirs += 1;
            h = walk_dir(
                ntfs,
                cur,
                &child_file,
                depth + 1,
                h,
                name_buf,
                scratch,
                stats,
            )?;
        } else {
            let data_size = if let Some(data_item_res) = child_file.data(cur, "") {
                let data_item = data_item_res.ok()?;
                let data_attr = data_item.to_attribute().ok()?;
                let len = data_attr.value_length();

                h = mix(h, depth as u64);
                h = mix(h, rec_num);
                h = mix(h, name_len as u64);
                h = fold_bytes(h, &name_buf[..name_len]);
                h = mix(h, 0);
                h = mix(h, len);
                h = mix(h, file_attrs as u64);

                let mut data_val = data_attr.value(cur).ok()?;
                let mut total_read: u64 = 0;
                loop {
                    let n = data_val.read(cur, scratch).ok()?;
                    if n == 0 {
                        break;
                    }
                    h = fold_bytes(h, &scratch[..n]);
                    total_read += n as u64;
                }
                if total_read != len {
                    return None;
                }
                len
            } else {
                h = mix(h, depth as u64);
                h = mix(h, rec_num);
                h = mix(h, name_len as u64);
                h = fold_bytes(h, &name_buf[..name_len]);
                h = mix(h, 0);
                h = mix(h, 0);
                h = mix(h, file_attrs as u64);
                0
            };
            stats.files += 1;
            stats.total_file_bytes += data_size;
        }
    }

    Some(h)
}

fn one_call_inner(data: &[u8]) -> Option<u64> {
    // Match Microsoft NTFS OEM ID check explicitly before handing to `Ntfs::new`.
    if data.len() < 512 || &data[3..11] != b"NTFS    " {
        return None;
    }

    let mut cur = SliceCursor::new(data);
    let ntfs = Ntfs::new(&mut cur).ok()?;

    let mut h: u64 = FNV_OFFSET;
    h = mix(h, ntfs.cluster_size() as u64);
    h = mix(h, ntfs.sector_size() as u64);
    h = mix(h, ntfs.file_record_size() as u64);
    h = mix(h, ntfs.serial_number());

    let vi = ntfs.volume_info(&mut cur).ok()?;
    h = mix(h, vi.major_version() as u64);
    h = mix(h, vi.minor_version() as u64);
    h = mix(h, vi.flags().bits() as u64);

    let mut name_buf = [0u8; 768];
    let vn_len = match ntfs.volume_name(&mut cur) {
        Some(Ok(vn)) => decode_u16_iter_to_utf8(vn.name().u16_iter(), &mut name_buf)?,
        Some(Err(_)) => return None,
        None => 0,
    };
    h = mix(h, vn_len as u64);
    h = fold_bytes(h, &name_buf[..vn_len]);

    let root = ntfs.root_directory(&mut cur).ok()?;
    let mut scratch = [0u8; 1024];
    let mut stats = WalkStats::default();
    h = walk_dir(
        &ntfs,
        &mut cur,
        &root,
        0,
        h,
        &mut name_buf,
        &mut scratch,
        &mut stats,
    )?;
    if stats.files == 0 {
        return None;
    }
    h = mix(h, stats.dirs);
    h = mix(h, stats.files);
    h = mix(h, stats.total_file_bytes);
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

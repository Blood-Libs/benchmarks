use std::io::{self, Cursor, Read, Seek, SeekFrom, Write};

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

/// Zero-copy read-only adapter over `&[u8]` satisfying `fatfs 0.3.6`'s `ReadWriteSeek` bound
/// without copying the image buffer into a `Vec<u8>`. Read-only traversal (`FsOptions::new()`,
/// `update_accessed_date = false`) never calls `write`; `flush` is a no-op.
struct ReadOnlyCursor<'a>(Cursor<&'a [u8]>);

impl<'a> ReadOnlyCursor<'a> {
    #[inline(always)]
    fn new(data: &'a [u8]) -> Self {
        Self(Cursor::new(data))
    }
}

impl<'a> Read for ReadOnlyCursor<'a> {
    #[inline(always)]
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        self.0.read(buf)
    }
}

impl<'a> Seek for ReadOnlyCursor<'a> {
    #[inline(always)]
    fn seek(&mut self, pos: SeekFrom) -> io::Result<u64> {
        self.0.seek(pos)
    }
}

impl<'a> Write for ReadOnlyCursor<'a> {
    fn write(&mut self, _buf: &[u8]) -> io::Result<usize> {
        Err(io::Error::new(io::ErrorKind::PermissionDenied, "read-only image"))
    }

    #[inline(always)]
    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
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

fn walk_dir<'a, T: fatfs::ReadWriteSeek + 'a>(
    dir: &fatfs::Dir<'a, T>,
    depth: u64,
    mut h: u64,
    scratch: &mut [u8; 4096],
) -> Option<(u64, u64, u64)> {
    if depth > 32 {
        return None;
    }
    let mut dirs: u64 = 0;
    let mut files: u64 = 0;

    for item in dir.iter() {
        let entry = item.ok()?;
        let sfn = entry.short_file_name_as_bytes();
        if sfn == b"." || sfn == b".." {
            continue;
        }
        let name = entry.file_name();
        let nb = name.as_bytes();
        let is_dir = entry.is_dir();
        let attrs = (entry.attributes().bits() & 0x3F) as u64;
        let file_size = entry.len();

        h = mix(h, depth);
        h = mix(h, if is_dir { 1 } else { 0 });
        h = mix(h, attrs);
        h = mix(h, file_size);
        h = mix(h, nb.len() as u64);
        h = fold_bytes(h, nb);

        if is_dir {
            dirs += 1;
            let sub = entry.to_dir();
            let (sh, sd, sf) = walk_dir(&sub, depth + 1, h, scratch)?;
            h = sh;
            dirs += sd;
            files += sf;
        } else {
            files += 1;
            let mut file = entry.to_file();
            let mut read_total: u64 = 0;
            loop {
                let n = file.read(scratch).ok()?;
                if n == 0 {
                    break;
                }
                h = fold_bytes(h, &scratch[..n]);
                read_total += n as u64;
            }
            if read_total != file_size {
                return None;
            }
        }
    }
    Some((h, dirs, files))
}

fn fold_fat_image(
    mut h: u64,
    blob: &[u8],
    scratch: &mut [u8; 4096],
) -> Option<(u64, u64, u64)> {
    let fs = fatfs::FileSystem::new(ReadOnlyCursor::new(blob), fatfs::FsOptions::new()).ok()?;
    let fat_tag: u64 = match fs.fat_type() {
        fatfs::FatType::Fat12 => 12,
        fatfs::FatType::Fat16 => 16,
        fatfs::FatType::Fat32 => 32,
    };
    h = mix(h, fat_tag);
    h = mix(h, fs.cluster_size() as u64);
    h = mix(h, fs.volume_id() as u64);
    let vlab = fs.volume_label_as_bytes();
    h = mix(h, vlab.len() as u64);
    h = fold_bytes(h, vlab);

    let root = fs.root_dir();
    let (h1, dir_count, file_count) = walk_dir(&root, 0, h, scratch)?;
    if file_count == 0 {
        return None;
    }
    h = mix(h1, dir_count);
    h = mix(h, file_count);
    Some((h, dir_count, file_count))
}

pub fn one_call(data: &[u8]) -> u64 {
    let n = data.len();
    let mut pos: usize = 0;
    let mut h: u64 = FNV_OFFSET;
    let mut img_count: u64 = 0;
    let mut total_dirs: u64 = 0;
    let mut total_files: u64 = 0;
    let mut scratch = [0u8; 4096];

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
        let Some((nh, dc, fc)) = fold_fat_image(h, blob, &mut scratch) else {
            return REJECTED;
        };
        h = nh;
        img_count += 1;
        total_dirs += dc;
        total_files += fc;
    }

    if img_count == 0 {
        return REJECTED;
    }
    h = mix(h, img_count);
    h = mix(h, total_dirs);
    h = mix(h, total_files);
    if h == REJECTED { h ^ 1 } else { h }
}

pub fn run_kernel(data: &[u8], seed: u32, iters: u32) -> u64 {
    let mut h: u64 = 0;
    for i in 0..iters {
        let payload = one_call(data);
        if payload == REJECTED {
            return REJECTED;
        }
        h = h
            .wrapping_mul(FNV_PRIME)
            ^ (payload ^ (seed as u64) ^ (i as u64));
    }
    h
}

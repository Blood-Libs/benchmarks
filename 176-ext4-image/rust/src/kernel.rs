use ext4_view::{Ext4, Ext4Read, FileType, Path};

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;
const MAX_WALK_DEPTH: u32 = 16;

#[derive(Debug)]
struct SliceOob;

impl core::fmt::Display for SliceOob {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        f.write_str("slice read out of bounds")
    }
}

impl core::error::Error for SliceOob {}

/// Zero-copy `Ext4Read` adapter over an immutable `&[u8]` scoped strictly inside `one_call`.
struct SliceReader {
    ptr: *const u8,
    len: usize,
}

impl Ext4Read for SliceReader {
    fn read(
        &mut self,
        start_byte: u64,
        dst: &mut [u8],
    ) -> Result<(), Box<dyn core::error::Error + Send + Sync + 'static>> {
        let oob = || -> Box<dyn core::error::Error + Send + Sync + 'static> { Box::new(SliceOob) };
        let start = usize::try_from(start_byte).map_err(|_| oob())?;
        let end = start.checked_add(dst.len()).ok_or_else(oob)?;
        if end > self.len {
            return Err(oob());
        }
        // SAFETY: `SliceReader` is only constructed inside `one_call(data: &[u8])` and the
        // owning `Ext4` is dropped before `one_call` returns.
        let src = unsafe { core::slice::from_raw_parts(self.ptr.add(start), dst.len()) };
        dst.copy_from_slice(src);
        Ok(())
    }
}

#[derive(Default)]
struct WalkStats {
    dirs: u64,
    files: u64,
    symlinks: u64,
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

#[inline(always)]
fn file_type_tag(ft: FileType) -> u64 {
    match ft {
        FileType::Regular => 1,
        FileType::Directory => 2,
        FileType::CharacterDevice => 3,
        FileType::BlockDevice => 4,
        FileType::Fifo => 5,
        FileType::Socket => 6,
        FileType::Symlink => 7,
    }
}

fn walk_dir(
    fs: &Ext4,
    dir_path: Path<'_>,
    depth: u32,
    mut h: u64,
    scratch: &mut [u8; 1024],
    stats: &mut WalkStats,
) -> Option<u64> {
    if depth > MAX_WALK_DEPTH {
        return None;
    }
    let iter = fs.read_dir(dir_path).ok()?;
    for entry_res in iter {
        let entry = entry_res.ok()?;
        let file_name = entry.file_name();
        let name_bytes: &[u8] = file_name.as_ref();
        if name_bytes == b"." || name_bytes == b".." {
            continue;
        }
        let ft = entry.file_type().ok()?;
        let meta = entry.metadata().ok()?;
        if meta.file_type() != ft {
            return None;
        }

        h = mix(h, depth as u64);
        h = mix(h, name_bytes.len() as u64);
        h = fold_bytes(h, name_bytes);
        h = mix(h, file_type_tag(ft));
        h = mix(h, meta.mode() as u64);
        h = mix(h, meta.uid() as u64);
        h = mix(h, meta.gid() as u64);
        h = mix(h, meta.len());
        h = mix(h, meta.modified().seconds() as u64);

        let entry_path = entry.path();
        match ft {
            FileType::Regular => {
                let mut file = fs.open(entry_path.as_path()).ok()?;
                let mut total_read: u64 = 0;
                loop {
                    let n = file.read_bytes(scratch).ok()?;
                    if n == 0 {
                        break;
                    }
                    h = fold_bytes(h, &scratch[..n]);
                    total_read += n as u64;
                }
                if total_read != meta.len() {
                    return None;
                }
                stats.files += 1;
                stats.total_file_bytes += meta.len();
            }
            FileType::Symlink => {
                let target = fs.read_link(entry_path.as_path()).ok()?;
                let tb: &[u8] = target.as_ref();
                h = mix(h, tb.len() as u64);
                h = fold_bytes(h, tb);
                stats.symlinks += 1;
            }
            FileType::Directory => {
                stats.dirs += 1;
                h = walk_dir(fs, entry_path.as_path(), depth + 1, h, scratch, stats)?;
            }
            _ => {}
        }
    }
    Some(h)
}

fn one_call_inner(data: &[u8]) -> Option<u64> {
    let reader = SliceReader {
        ptr: data.as_ptr(),
        len: data.len(),
    };
    let fs = Ext4::load(Box::new(reader)).ok()?;

    let mut h: u64 = FNV_OFFSET;
    h = fold_bytes(h, fs.uuid().as_bytes());
    h = fold_bytes(h, fs.label().as_bytes());

    let root_path = Path::new("/");
    let root_meta = fs.metadata(root_path).ok()?;
    h = mix(h, root_meta.mode() as u64);
    h = mix(h, root_meta.uid() as u64);
    h = mix(h, root_meta.gid() as u64);
    h = mix(h, root_meta.len());
    h = mix(h, root_meta.modified().seconds() as u64);

    let mut scratch = [0u8; 1024];
    let mut stats = WalkStats::default();
    h = walk_dir(&fs, root_path, 0, h, &mut scratch, &mut stats)?;
    if stats.files == 0 {
        return None;
    }
    h = mix(h, stats.dirs);
    h = mix(h, stats.files);
    h = mix(h, stats.symlinks);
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

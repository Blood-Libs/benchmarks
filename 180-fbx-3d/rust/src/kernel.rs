use std::io::{self, BufRead, Cursor, Read};

use fbxcel::pull_parser::{
    any::AnyParser,
    v7400::{Event, LoadAttribute},
    Result as ParserResult,
};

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

/// Streaming zero-Vec-per-array `LoadAttribute` visitor folding all 13 FBX property
/// types directly into the FNV-1a 64-bit checksum and total element counter.
#[derive(Debug)]
struct FnvLoader<'a> {
    h: u64,
    elem_count: u64,
    scratch: &'a mut Vec<u8>,
}

impl<'a> LoadAttribute for FnvLoader<'a> {
    type Output = (u64, u64);

    fn expecting(&self) -> String {
        String::new()
    }

    #[inline]
    fn load_bool(self, v: bool) -> ParserResult<Self::Output> {
        let h = mix(mix(self.h, 0x43), if v { 1 } else { 0 });
        Ok((h, self.elem_count))
    }

    #[inline]
    fn load_i16(self, v: i16) -> ParserResult<Self::Output> {
        let h = mix(mix(self.h, 0x59), (v as u16) as u64);
        Ok((h, self.elem_count))
    }

    #[inline]
    fn load_i32(self, v: i32) -> ParserResult<Self::Output> {
        let h = mix(mix(self.h, 0x49), (v as u32) as u64);
        Ok((h, self.elem_count))
    }

    #[inline]
    fn load_i64(self, v: i64) -> ParserResult<Self::Output> {
        let h = mix(mix(self.h, 0x4c), v as u64);
        Ok((h, self.elem_count))
    }

    #[inline]
    fn load_f32(self, v: f32) -> ParserResult<Self::Output> {
        let h = mix(mix(self.h, 0x46), v.to_bits() as u64);
        Ok((h, self.elem_count))
    }

    #[inline]
    fn load_f64(self, v: f64) -> ParserResult<Self::Output> {
        let h = mix(mix(self.h, 0x44), v.to_bits());
        Ok((h, self.elem_count))
    }

    #[inline]
    fn load_seq_bool(
        self,
        iter: impl Iterator<Item = ParserResult<bool>>,
        len: usize,
    ) -> ParserResult<Self::Output> {
        let mut h = mix(mix(self.h, 0x62), len as u64);
        let mut count = self.elem_count;
        for item in iter {
            let v = item?;
            h = mix(h, if v { 1 } else { 0 });
            count += 1;
        }
        Ok((h, count))
    }

    #[inline]
    fn load_seq_i32(
        self,
        iter: impl Iterator<Item = ParserResult<i32>>,
        len: usize,
    ) -> ParserResult<Self::Output> {
        let mut h = mix(mix(self.h, 0x69), len as u64);
        let mut count = self.elem_count;
        for item in iter {
            let v = item?;
            h = mix(h, (v as u32) as u64);
            count += 1;
        }
        Ok((h, count))
    }

    #[inline]
    fn load_seq_i64(
        self,
        iter: impl Iterator<Item = ParserResult<i64>>,
        len: usize,
    ) -> ParserResult<Self::Output> {
        let mut h = mix(mix(self.h, 0x6c), len as u64);
        let mut count = self.elem_count;
        for item in iter {
            let v = item?;
            h = mix(h, v as u64);
            count += 1;
        }
        Ok((h, count))
    }

    #[inline]
    fn load_seq_f32(
        self,
        iter: impl Iterator<Item = ParserResult<f32>>,
        len: usize,
    ) -> ParserResult<Self::Output> {
        let mut h = mix(mix(self.h, 0x66), len as u64);
        let mut count = self.elem_count;
        for item in iter {
            let v = item?;
            h = mix(h, v.to_bits() as u64);
            count += 1;
        }
        Ok((h, count))
    }

    #[inline]
    fn load_seq_f64(
        self,
        iter: impl Iterator<Item = ParserResult<f64>>,
        len: usize,
    ) -> ParserResult<Self::Output> {
        let mut h = mix(mix(self.h, 0x64), len as u64);
        let mut count = self.elem_count;
        for item in iter {
            let v = item?;
            h = mix(h, v.to_bits());
            count += 1;
        }
        Ok((h, count))
    }

    #[inline]
    fn load_binary(self, mut reader: impl Read, len: u64) -> ParserResult<Self::Output> {
        self.scratch.clear();
        reader.read_to_end(self.scratch)?;
        if self.scratch.len() as u64 != len {
            return Err(io::Error::new(io::ErrorKind::UnexpectedEof, "truncated binary").into());
        }
        let h = fold_bytes(mix(mix(self.h, 0x52), len), self.scratch);
        Ok((h, self.elem_count))
    }

    #[inline]
    fn load_binary_buffered(
        self,
        mut reader: impl BufRead,
        len: u64,
    ) -> ParserResult<Self::Output> {
        let mut h = mix(mix(self.h, 0x52), len);
        let mut read_total: u64 = 0;
        loop {
            let buf = reader.fill_buf()?;
            if buf.is_empty() {
                break;
            }
            let n = buf.len();
            h = fold_bytes(h, buf);
            read_total += n as u64;
            reader.consume(n);
        }
        if read_total != len {
            return Err(io::Error::new(io::ErrorKind::UnexpectedEof, "truncated binary").into());
        }
        Ok((h, self.elem_count))
    }

    #[inline]
    fn load_string(self, mut reader: impl Read, len: u64) -> ParserResult<Self::Output> {
        self.scratch.clear();
        reader.read_to_end(self.scratch)?;
        if self.scratch.len() as u64 != len {
            return Err(io::Error::new(io::ErrorKind::UnexpectedEof, "truncated string").into());
        }
        if std::str::from_utf8(self.scratch).is_err() {
            return Err(io::Error::new(io::ErrorKind::InvalidData, "invalid utf8").into());
        }
        let h = fold_bytes(mix(mix(self.h, 0x53), len), self.scratch);
        Ok((h, self.elem_count))
    }

    #[inline]
    fn load_string_buffered(
        self,
        mut reader: impl BufRead,
        len: u64,
    ) -> ParserResult<Self::Output> {
        let fast = {
            let first = reader.fill_buf()?;
            if first.len() as u64 == len {
                if std::str::from_utf8(first).is_err() {
                    return Err(io::Error::new(io::ErrorKind::InvalidData, "invalid utf8").into());
                }
                let h = fold_bytes(mix(mix(self.h, 0x53), len), first);
                Some((h, first.len()))
            } else {
                None
            }
        };
        if let Some((h, n)) = fast {
            reader.consume(n);
            return Ok((h, self.elem_count));
        }
        self.scratch.clear();
        reader.read_to_end(self.scratch)?;
        if self.scratch.len() as u64 != len {
            return Err(io::Error::new(io::ErrorKind::UnexpectedEof, "truncated string").into());
        }
        if std::str::from_utf8(self.scratch).is_err() {
            return Err(io::Error::new(io::ErrorKind::InvalidData, "invalid utf8").into());
        }
        let h = fold_bytes(mix(mix(self.h, 0x53), len), self.scratch);
        Ok((h, self.elem_count))
    }
}

fn fold_fbx(mut h: u64, blob: &[u8], scratch: &mut Vec<u8>) -> Option<u64> {
    let mut parser = match AnyParser::from_seekable_reader(Cursor::new(blob)).ok()? {
        AnyParser::V7400(p) => p,
        _ => return None,
    };
    let ver = parser.fbx_version();
    h = mix(h, ver.major() as u64);
    h = mix(h, ver.minor() as u64);

    let mut node_count: u64 = 0;
    let mut prop_count: u64 = 0;
    let mut elem_count: u64 = 0;
    let mut saw_end = false;

    loop {
        match parser.next_event().ok()? {
            Event::StartNode(start) => {
                let name = start.name().as_bytes();
                h = mix(h, 1);
                h = mix(h, name.len() as u64);
                h = fold_bytes(h, name);
                node_count += 1;

                let mut attrs = start.attributes();
                while let Some((nh, ec)) = attrs
                    .load_next_buffered(FnvLoader {
                        h,
                        elem_count,
                        scratch,
                    })
                    .ok()?
                {
                    h = nh;
                    elem_count = ec;
                    prop_count += 1;
                }
            }
            Event::EndNode => {
                h = mix(h, 2);
            }
            Event::EndFbx(footer_res) => {
                let footer = footer_res.ok()?;
                h = mix(h, 3);
                h = mix(h, footer.fbx_version.major() as u64);
                h = mix(h, footer.fbx_version.minor() as u64);
                h = mix(h, footer.padding_len as u64);
                h = fold_bytes(h, &footer.unknown3);
                saw_end = true;
                break;
            }
        }
    }

    if !saw_end {
        return None;
    }
    h = mix(h, node_count);
    h = mix(h, prop_count);
    Some(mix(h, elem_count))
}

pub fn one_call(data: &[u8]) -> u64 {
    let n = data.len();
    let mut pos: usize = 0;
    let mut h: u64 = FNV_OFFSET;
    let mut scene_count: u64 = 0;
    let mut scratch: Vec<u8> = Vec::with_capacity(256);

    while pos < n {
        if n - pos < 4 {
            return REJECTED;
        }
        let blen = u32::from_be_bytes([data[pos], data[pos + 1], data[pos + 2], data[pos + 3]])
            as usize;
        pos += 4;
        if blen == 0 || blen > n - pos {
            return REJECTED;
        }
        let blob = &data[pos..pos + blen];
        pos += blen;

        h = mix(h, blen as u64);
        h = match fold_fbx(h, blob, &mut scratch) {
            Some(v) => v,
            None => return REJECTED,
        };
        scene_count += 1;
    }

    if scene_count == 0 {
        return REJECTED;
    }
    h = mix(h, scene_count);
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

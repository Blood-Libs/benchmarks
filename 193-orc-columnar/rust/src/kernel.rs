use std::io;

use arrow::array::{
    Array, BooleanArray, Float32Array, Float64Array, Int32Array, Int64Array, StringArray,
};
use bytes::{Buf, Bytes};
use orc_rust::arrow_reader::ArrowReaderBuilder;
use orc_rust::reader::ChunkReader;

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;
const CANONICAL_F32_NAN: u32 = 0x7FC0_0000;
const CANONICAL_F64_NAN: u64 = 0x7FF8_0000_0000_0000;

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

/// Bounds-checked zero-copy `Bytes` ChunkReader: avoids `Bytes`'s default per-stream Vec copy
/// and returns `UnexpectedEof` instead of panicking on malformed/short inputs.
struct ZeroCopyBytesReader(Bytes);

impl ChunkReader for ZeroCopyBytesReader {
    type T = bytes::buf::Reader<Bytes>;

    fn len(&self) -> u64 {
        self.0.len() as u64
    }

    fn get_read(&self, offset_from_start: u64) -> io::Result<Self::T> {
        let off = usize::try_from(offset_from_start)
            .map_err(|_| io::Error::new(io::ErrorKind::InvalidInput, "offset overflow"))?;
        if off > self.0.len() {
            return Err(io::Error::new(
                io::ErrorKind::UnexpectedEof,
                "offset out of bounds",
            ));
        }
        Ok(self.0.slice(off..).reader())
    }

    fn get_bytes(&self, offset_from_start: u64, length: u64) -> io::Result<Bytes> {
        let off = usize::try_from(offset_from_start)
            .map_err(|_| io::Error::new(io::ErrorKind::InvalidInput, "offset overflow"))?;
        let len = usize::try_from(length)
            .map_err(|_| io::Error::new(io::ErrorKind::InvalidInput, "length overflow"))?;
        let end = off
            .checked_add(len)
            .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "range overflow"))?;
        if end > self.0.len() {
            return Err(io::Error::new(
                io::ErrorKind::UnexpectedEof,
                "range out of bounds",
            ));
        }
        Ok(self.0.slice(off..end))
    }
}

pub fn one_call(data: &[u8]) -> u64 {
    if data.len() < 4 {
        return REJECTED;
    }
    let reader_src = ZeroCopyBytesReader(Bytes::copy_from_slice(data));
    let reader = match ArrowReaderBuilder::try_new(reader_src) {
        Ok(b) => b.build(),
        Err(_) => return REJECTED,
    };

    let mut h: u64 = FNV_OFFSET;
    let mut total_rows: u64 = 0;

    for batch_res in reader {
        let batch = match batch_res {
            Ok(b) => b,
            Err(_) => return REJECTED,
        };
        if batch.num_columns() != 8 {
            return REJECTED;
        }
        let rows = batch.num_rows();

        let id_col = match batch.column(0).as_any().downcast_ref::<Int64Array>() {
            Some(c) => c,
            None => return REJECTED,
        };
        let ts_col = match batch.column(1).as_any().downcast_ref::<Int64Array>() {
            Some(c) => c,
            None => return REJECTED,
        };
        let reg_col = match batch.column(2).as_any().downcast_ref::<StringArray>() {
            Some(c) => c,
            None => return REJECTED,
        };
        let met_col = match batch.column(3).as_any().downcast_ref::<Float64Array>() {
            Some(c) => c,
            None => return REJECTED,
        };
        let sco_col = match batch.column(4).as_any().downcast_ref::<Float32Array>() {
            Some(c) => c,
            None => return REJECTED,
        };
        let flg_col = match batch.column(5).as_any().downcast_ref::<Int32Array>() {
            Some(c) => c,
            None => return REJECTED,
        };
        let act_col = match batch.column(6).as_any().downcast_ref::<BooleanArray>() {
            Some(c) => c,
            None => return REJECTED,
        };
        let lbl_col = match batch.column(7).as_any().downcast_ref::<StringArray>() {
            Some(c) => c,
            None => return REJECTED,
        };

        for r in 0..rows {
            // 1. id
            if id_col.is_null(r) {
                h = mix(h, 0);
            } else {
                h = mix(h, 1);
                h = mix(h, id_col.value(r) as u64);
            }

            // 2. ts_ms
            if ts_col.is_null(r) {
                h = mix(h, 0);
            } else {
                h = mix(h, 1);
                h = mix(h, ts_col.value(r) as u64);
            }

            // 3. region (DICTIONARY_V2 cast to Utf8 StringArray by orc-rust)
            if reg_col.is_null(r) {
                h = mix(h, 0);
            } else {
                h = mix(h, 1);
                h = mix_bytes(h, reg_col.value(r).as_bytes());
            }

            // 4. metric
            if met_col.is_null(r) {
                h = mix(h, 0);
            } else {
                h = mix(h, 1);
                let v = met_col.value(r);
                let bits = if v.is_nan() {
                    CANONICAL_F64_NAN
                } else {
                    v.to_bits()
                };
                h = mix(h, bits);
            }

            // 5. score
            if sco_col.is_null(r) {
                h = mix(h, 0);
            } else {
                h = mix(h, 1);
                let v = sco_col.value(r);
                let bits = if v.is_nan() {
                    CANONICAL_F32_NAN
                } else {
                    v.to_bits()
                };
                h = mix(h, bits as u64);
            }

            // 6. flags (zero-extended 32-bit two's complement pattern)
            if flg_col.is_null(r) {
                h = mix(h, 0);
            } else {
                h = mix(h, 1);
                h = mix(h, (flg_col.value(r) as u32) as u64);
            }

            // 7. active
            if act_col.is_null(r) {
                h = mix(h, 0);
            } else {
                h = mix(h, 1);
                h = mix(h, u64::from(act_col.value(r)));
            }

            // 8. label (DIRECT_V2 StringArray)
            if lbl_col.is_null(r) {
                h = mix(h, 0);
            } else {
                h = mix(h, 1);
                h = mix_bytes(h, lbl_col.value(r).as_bytes());
            }
        }
        total_rows += rows as u64;
    }

    if total_rows == 0 {
        return REJECTED;
    }
    h = mix(h, total_rows);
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

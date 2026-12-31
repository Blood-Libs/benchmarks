use std::io::{Cursor, Read};

use msi::{ColumnType, Package, PackageType, Select, Value};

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

#[inline(always)]
fn fold_opt_str(h: u64, opt: Option<&str>) -> u64 {
    match opt {
        None => mix(h, 0),
        Some(s) => {
            let b = s.as_bytes();
            let h = mix(h, 1);
            let h = mix(h, b.len() as u64);
            fold_bytes(h, b)
        }
    }
}

#[inline(always)]
fn fold_opt_i32(h: u64, opt: Option<i32>) -> u64 {
    match opt {
        None => mix(h, 0),
        Some(v) => {
            let h = mix(h, 1);
            mix(h, (v as u32) as u64)
        }
    }
}

fn one_call_inner(data: &[u8]) -> Option<u64> {
    let mut pkg = Package::open(Cursor::new(data)).ok()?;
    let mut h: u64 = FNV_OFFSET;

    let ptag: u64 = match pkg.package_type() {
        PackageType::Installer => 1,
        PackageType::Patch => 2,
        PackageType::Transform => 3,
    };
    h = mix(h, ptag);
    h = mix(h, pkg.database_codepage().id() as u32 as u64);

    {
        let sum = pkg.summary_info();
        h = fold_opt_str(h, sum.title());
        h = fold_opt_str(h, sum.subject());
        h = fold_opt_str(h, sum.author());
        h = fold_opt_str(h, sum.comments());
        h = fold_opt_str(h, sum.creating_application());
        h = fold_opt_str(h, sum.arch());
        h = fold_opt_i32(h, sum.page_count());
        h = fold_opt_i32(h, sum.word_count());
    }

    let mut table_names: Vec<String> = pkg.tables().map(|t| t.name().to_string()).collect();
    table_names.sort();
    h = mix(h, table_names.len() as u64);

    let mut total_rows: u64 = 0;
    for tname in &table_names {
        let tb = tname.as_bytes();
        h = mix(h, tb.len() as u64);
        h = fold_bytes(h, tb);

        let col_count: usize = {
            let table = pkg.get_table(tname.as_str())?;
            let cols = table.columns();
            h = mix(h, cols.len() as u64);
            for c in cols {
                let cb = c.name().as_bytes();
                h = mix(h, cb.len() as u64);
                h = fold_bytes(h, cb);
                match c.coltype() {
                    ColumnType::Int16 => h = mix(h, 1),
                    ColumnType::Int32 => h = mix(h, 2),
                    ColumnType::Str(max_len) => {
                        h = mix(h, 3);
                        h = mix(h, max_len as u64);
                    }
                    ColumnType::Binary => h = mix(h, 4),
                }
                let fl: u64 = (if c.is_nullable() { 1 } else { 0 })
                    | (if c.is_localizable() { 2 } else { 0 })
                    | (if c.is_primary_key() { 4 } else { 0 });
                h = mix(h, fl);
            }
            cols.len()
        };

        let rows = pkg.select_rows(Select::table(tname.as_str())).ok()?;
        let row_count = rows.len() as u64;
        h = mix(h, row_count);
        total_rows += row_count;

        for row in rows {
            for ci in 0..col_count {
                match &row[ci] {
                    Value::Null => h = mix(h, 0),
                    Value::Int(v) => {
                        h = mix(h, 1);
                        h = mix(h, (*v as u32) as u64);
                    }
                    Value::Str(s) => {
                        let sb = s.as_bytes();
                        h = mix(h, 2);
                        h = mix(h, sb.len() as u64);
                        h = fold_bytes(h, sb);
                    }
                    Value::Binary => h = mix(h, 3),
                }
            }
        }
    }
    h = mix(h, total_rows);

    let mut stream_names: Vec<String> = pkg.streams().collect();
    stream_names.sort();
    h = mix(h, stream_names.len() as u64);

    let mut scratch = [0u8; 4096];
    let mut total_stream_bytes: u64 = 0;
    for sname in &stream_names {
        let sb = sname.as_bytes();
        h = mix(h, sb.len() as u64);
        h = fold_bytes(h, sb);

        let mut reader = pkg.read_stream(sname.as_str()).ok()?;
        let mut slen: u64 = 0;
        loop {
            let n = reader.read(&mut scratch).ok()?;
            if n == 0 {
                break;
            }
            h = fold_bytes(h, &scratch[..n]);
            slen += n as u64;
        }
        h = mix(h, slen);
        total_stream_bytes += slen;
    }
    h = mix(h, total_stream_bytes);

    if total_rows == 0 || stream_names.is_empty() {
        return None;
    }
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

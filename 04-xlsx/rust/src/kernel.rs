use std::io::Cursor;

use calamine::{Data, Reader, Xlsx};
use rust_xlsxwriter::Workbook;

const FNV_PRIME: u64 = 0x0000_0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
pub const REJECTED: u64 = 0xdead_beef_dead_beef;

#[inline]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(FNV_PRIME)
}

#[inline]
fn fold_bytes(mut h: u64, bytes: &[u8]) -> u64 {
    for &b in bytes {
        h = (h ^ (b as u64)).wrapping_mul(FNV_PRIME);
    }
    h
}

#[inline]
fn round_x100_u64(x: f64) -> u64 {
    ((x * 100.0).round() as i64) as u64
}

fn fold_workbook(h0: u64, phase_tag: u64, bytes: &[u8]) -> Option<(u64, u64)> {
    let mut wb: Xlsx<Cursor<&[u8]>> = Xlsx::new(Cursor::new(bytes)).ok()?;
    let names = wb.sheet_names();
    let sheet_count = names.len() as u64;
    if sheet_count == 0 {
        return None;
    }

    let mut h = mix(h0, phase_tag);
    h = mix(h, sheet_count);

    for (s_idx, sname) in names.iter().enumerate() {
        let range = wb.worksheet_range(sname).ok()?;
        let sb = sname.as_bytes();
        h = mix(h, s_idx as u64);
        h = fold_bytes(h, sb);
        h = mix(h, sb.len() as u64);

        let height = range.height() as u32;
        let width = range.width() as u32;
        h = mix(h, height as u64);
        h = mix(h, width as u64);

        let (start_r, start_c) = range.start().unwrap_or((0, 0));

        for (rel_r, row) in range.rows().enumerate() {
            let abs_r = (start_r + rel_r as u32) as u64;
            for (rel_c, cell) in row.iter().enumerate() {
                let abs_c = (start_c + rel_c as u32) as u64;
                h = mix(h, s_idx as u64);
                h = mix(h, abs_r);
                h = mix(h, abs_c);
                match cell {
                    Data::Empty => {
                        h = mix(h, 0);
                        h = mix(h, 0);
                    }
                    Data::String(s) => {
                        let cb = s.as_bytes();
                        h = mix(h, 1);
                        h = fold_bytes(h, cb);
                        h = mix(h, cb.len() as u64);
                    }
                    Data::Int(n) => {
                        h = mix(h, 2);
                        h = mix(h, n.wrapping_mul(100) as u64);
                    }
                    Data::Float(x) => {
                        h = mix(h, 2);
                        h = mix(h, round_x100_u64(*x));
                    }
                    Data::Bool(b) => {
                        h = mix(h, 3);
                        h = mix(h, if *b { 1 } else { 0 });
                    }
                    _ => return None,
                }
            }
        }
    }
    Some((h, sheet_count))
}

fn build_summary_xlsx(read_sheets: u64) -> Option<Vec<u8>> {
    let mut wb = Workbook::new();
    let ws = wb.add_worksheet();
    ws.set_name("Summary").ok()?;
    ws.write_string(0, 0, "RowID").ok()?;
    ws.write_string(0, 1, "Code").ok()?;
    ws.write_string(0, 2, "Units").ok()?;
    ws.write_string(0, 3, "Amount").ok()?;
    ws.write_string(0, 4, "Verified").ok()?;

    for r in 1u32..150u32 {
        let ru = r as u64;
        let code_num = 1000u64 + ru;
        let code_str = if ru % 2 == 0 {
            format!("REC-{code_num}_A&B")
        } else {
            format!("REC-{code_num}_OK")
        };
        let units = ((ru * 7 + read_sheets * 13) % 500) as i64;
        let amount_tenths = 25u64 + ((ru * 37 + read_sheets * 11) % 9500);
        let amount = (amount_tenths as f64) / 10.0;
        let verified = ru % 3 == 0;

        ws.write_number(r, 0, ru as f64).ok()?;
        ws.write_string(r, 1, code_str).ok()?;
        ws.write_number(r, 2, units as f64).ok()?;
        ws.write_number(r, 3, amount).ok()?;
        ws.write_boolean(r, 4, verified).ok()?;
    }

    wb.save_to_buffer().ok()
}

pub fn one_call(data: &[u8]) -> u64 {
    if data.is_empty() {
        return REJECTED;
    }
    let Some((h1, read_sheets)) = fold_workbook(FNV_OFFSET, 1, data) else {
        return REJECTED;
    };
    let Some(written_bytes) = build_summary_xlsx(read_sheets) else {
        return REJECTED;
    };
    let Some((h2, _)) = fold_workbook(h1, 2, &written_bytes) else {
        return REJECTED;
    };
    if h2 == REJECTED { h2 ^ 1 } else { h2 }
}

pub fn run_kernel(data: &[u8], seed: u32, iters: u32) -> u64 {
    let mut h: u64 = 0;
    let s = seed as u64;
    for i in 0..(iters as u64) {
        let payload = one_call(data);
        if payload == REJECTED {
            return REJECTED;
        }
        h = h.wrapping_mul(FNV_PRIME) ^ (payload ^ s ^ i);
    }
    h
}

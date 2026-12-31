use std::io::{Cursor, Read};

use fitsrs::card::{Card, Value};
use fitsrs::hdu::header::{Bitpix, Header};
use fitsrs::{DataValue, Fits, Pixels, HDU};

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

fn fold_header_cards<X: fitsrs::hdu::header::Xtension + core::fmt::Debug>(
    mut h: u64,
    hdr: &Header<X>,
) -> Option<u64> {
    let mut count: u64 = 0;
    for card in hdr.cards() {
        match card {
            Card::Value { name, value } => {
                h = mix(h, 1);
                let nb = name.as_bytes();
                h = mix(h, nb.len() as u64);
                h = fold_bytes(h, nb);
                match value {
                    Value::Logical { value, .. } => {
                        h = mix(h, 10);
                        h = mix(h, if *value { 1 } else { 0 });
                    }
                    Value::Integer { value, .. } => {
                        h = mix(h, 11);
                        h = mix(h, *value as u64);
                    }
                    Value::Float { value, .. } => {
                        h = mix(h, 12);
                        h = mix(h, value.to_bits());
                    }
                    Value::String { value, .. } => {
                        let vb = value.as_bytes();
                        h = mix(h, 13);
                        h = mix(h, vb.len() as u64);
                        h = fold_bytes(h, vb);
                    }
                    Value::Undefined => {
                        h = mix(h, 14);
                    }
                    Value::Invalid(_) => return None,
                }
            }
            Card::Xtension { x, .. } => {
                let nb = b"XTENSION";
                let vb = x.as_str().as_bytes();
                h = mix(h, 1);
                h = mix(h, nb.len() as u64);
                h = fold_bytes(h, nb);
                h = mix(h, 13);
                h = mix(h, vb.len() as u64);
                h = fold_bytes(h, vb);
            }
            Card::Comment(s) => {
                let tb = s.as_bytes();
                h = mix(h, 2);
                h = mix(h, tb.len() as u64);
                h = fold_bytes(h, tb);
            }
            Card::History(s) => {
                let tb = s.as_bytes();
                h = mix(h, 3);
                h = mix(h, tb.len() as u64);
                h = fold_bytes(h, tb);
            }
            Card::Space => {
                h = mix(h, 4);
            }
            Card::End => {
                h = mix(h, 5);
            }
            Card::Continuation { string, .. } => {
                let sb = string.as_deref().unwrap_or("").as_bytes();
                h = mix(h, 6);
                h = mix(h, sb.len() as u64);
                h = fold_bytes(h, sb);
            }
            Card::Undefined(s) | Card::Hierarch { name: s, .. } => {
                let sb = s.as_bytes();
                h = mix(h, 7);
                h = mix(h, sb.len() as u64);
                h = fold_bytes(h, sb);
            }
        }
        count += 1;
    }
    Some(mix(h, count))
}

#[inline(always)]
fn bitpix_raw(bp: Bitpix) -> u64 {
    match bp {
        Bitpix::U8 => 8i64 as u64,
        Bitpix::I16 => 16i64 as u64,
        Bitpix::I32 => 32i64 as u64,
        Bitpix::I64 => 64i64 as u64,
        Bitpix::F32 => (-32i64) as u64,
        Bitpix::F64 => (-64i64) as u64,
    }
}

fn fold_image_pixels(
    mut h: u64,
    bp: Bitpix,
    axes: &[u64],
    num_px: u64,
    pixels: Pixels<&mut Cursor<&[u8]>>,
) -> Option<u64> {
    h = mix(h, bitpix_raw(bp));
    h = mix(h, axes.len() as u64);
    for &ax in axes {
        h = mix(h, ax);
    }
    h = mix(h, num_px);

    let mut px_count: u64 = 0;
    match pixels {
        Pixels::U8(it) => {
            for v in it {
                h = mix(h, v as u64);
                px_count += 1;
            }
        }
        Pixels::I16(it) => {
            for v in it {
                h = mix(h, (v as u16) as u64);
                px_count += 1;
            }
        }
        Pixels::I32(it) => {
            for v in it {
                h = mix(h, (v as u32) as u64);
                px_count += 1;
            }
        }
        Pixels::I64(it) => {
            for v in it {
                h = mix(h, v as u64);
                px_count += 1;
            }
        }
        Pixels::F32(it) => {
            for v in it {
                h = mix(h, v.to_bits() as u64);
                px_count += 1;
            }
        }
        Pixels::F64(it) => {
            for v in it {
                h = mix(h, v.to_bits());
                px_count += 1;
            }
        }
    }
    if px_count != num_px {
        return None;
    }
    Some(mix(h, px_count))
}

pub fn one_call(data: &[u8]) -> u64 {
    if data.is_empty() {
        return REJECTED;
    }
    let reader = Cursor::new(data);
    let mut hdu_list = Fits::from_reader(reader);
    let mut h: u64 = FNV_OFFSET;
    let mut hdu_count: u64 = 0;

    while let Some(hdu_res) = hdu_list.next() {
        let hdu = match hdu_res {
            Ok(x) => x,
            Err(_) => return REJECTED,
        };
        let data_off = hdu.get_data_unit_byte_offset();
        let data_len = hdu.get_data_unit_byte_size();

        match hdu {
            HDU::Primary(img_hdu) => {
                h = mix(h, 0);
                h = mix(h, data_off);
                h = mix(h, data_len);
                let hdr = img_hdu.get_header();
                h = match fold_header_cards(h, hdr) {
                    Some(v) => v,
                    None => return REJECTED,
                };
                let xt = hdr.get_xtension();
                let bp = xt.get_bitpix();
                let axes = xt.get_naxis();
                let num_px = xt.get_num_pixels();
                let pixels = hdu_list.get_data(&img_hdu).pixels();
                h = match fold_image_pixels(h, bp, axes, num_px, pixels) {
                    Some(v) => v,
                    None => return REJECTED,
                };
            }
            HDU::XImage(img_hdu) => {
                h = mix(h, 1);
                h = mix(h, data_off);
                h = mix(h, data_len);
                let hdr = img_hdu.get_header();
                h = match fold_header_cards(h, hdr) {
                    Some(v) => v,
                    None => return REJECTED,
                };
                let xt = hdr.get_xtension();
                let bp = xt.get_bitpix();
                let axes = xt.get_naxis();
                let num_px = xt.get_num_pixels();
                let pixels = hdu_list.get_data(&img_hdu).pixels();
                h = match fold_image_pixels(h, bp, axes, num_px, pixels) {
                    Some(v) => v,
                    None => return REJECTED,
                };
            }
            HDU::XBinaryTable(bt_hdu) => {
                h = mix(h, 2);
                h = mix(h, data_off);
                h = mix(h, data_len);
                let hdr = bt_hdu.get_header();
                h = match fold_header_cards(h, hdr) {
                    Some(v) => v,
                    None => return REJECTED,
                };
                let xt = hdr.get_xtension();
                let num_cols = xt.get_num_cols() as u64;
                let num_rows = xt.get_num_rows() as u64;
                h = mix(h, num_cols);
                h = mix(h, num_rows);

                let table = hdu_list.get_data(&bt_hdu).table_data();
                let mut cell_count: u64 = 0;
                for cell in table {
                    match cell {
                        DataValue::Logical { value, .. } => {
                            h = mix(h, 101);
                            h = mix(h, if value { 1 } else { 0 });
                        }
                        DataValue::UnsignedByte { value, .. } => {
                            h = mix(h, 102);
                            h = mix(h, value as u64);
                        }
                        DataValue::Short { value, .. } => {
                            h = mix(h, 103);
                            h = mix(h, (value as u16) as u64);
                        }
                        DataValue::Integer { value, .. } => {
                            h = mix(h, 104);
                            h = mix(h, (value as u32) as u64);
                        }
                        DataValue::Long { value, .. } => {
                            h = mix(h, 105);
                            h = mix(h, value as u64);
                        }
                        DataValue::Character { value, .. } => {
                            h = mix(h, 106);
                            h = mix(h, (value as u32) as u64);
                        }
                        DataValue::Float { value, .. } => {
                            h = mix(h, 107);
                            h = mix(h, value.to_bits() as u64);
                        }
                        DataValue::Double { value, .. } => {
                            h = mix(h, 108);
                            h = mix(h, value.to_bits());
                        }
                        DataValue::ComplexFloat { real, imag, .. } => {
                            h = mix(h, 109);
                            h = mix(h, real.to_bits() as u64);
                            h = mix(h, imag.to_bits() as u64);
                        }
                        DataValue::ComplexDouble { real, imag, .. } => {
                            h = mix(h, 110);
                            h = mix(h, real.to_bits());
                            h = mix(h, imag.to_bits());
                        }
                        DataValue::Bit { .. }
                        | DataValue::VariableLengthArray32 { .. }
                        | DataValue::VariableLengthArray64 { .. } => return REJECTED,
                    }
                    cell_count += 1;
                }
                h = mix(h, cell_count);
            }
            HDU::XASCIITable(at_hdu) => {
                h = mix(h, 3);
                h = mix(h, data_off);
                h = mix(h, data_len);
                let hdr = at_hdu.get_header();
                h = match fold_header_cards(h, hdr) {
                    Some(v) => v,
                    None => return REJECTED,
                };
                let xt = hdr.get_xtension();
                h = mix(h, xt.get_num_cols() as u64);
                h = mix(h, xt.get_num_rows() as u64);
                let mut cnt: u64 = 0;
                for byte_res in hdu_list.get_data(&at_hdu).bytes() {
                    let b = match byte_res {
                        Ok(x) => x,
                        Err(_) => return REJECTED,
                    };
                    h = mix(h, b as u64);
                    cnt += 1;
                }
                h = mix(h, cnt);
            }
        }
        hdu_count += 1;
    }

    if hdu_count == 0 {
        return REJECTED;
    }
    h = mix(h, hdu_count);
    if h == REJECTED { h ^ 1 } else { h }
}

pub fn run_kernel(data: &[u8], seed: u32, iters: u32) -> u64 {
    let mut h: u64 = 0;
    let s: u64 = seed as u64;
    for i in 0..(iters as u64) {
        let payload = one_call(data);
        if payload == REJECTED {
            return REJECTED;
        }
        h = h.wrapping_mul(FNV_PRIME) ^ (payload ^ s ^ i);
    }
    h
}

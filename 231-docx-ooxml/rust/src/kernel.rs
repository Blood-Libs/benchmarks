use std::fmt;

use docx_rs::{
    Bold, Break, BreakType, DocumentChild, Italic, Paragraph, ParagraphChild, Run, RunChild,
    Table, TableCellContent, TableChild, TableRowChild,
};
use serde::ser::{Error as SerError, Impossible, Serialize, Serializer};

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
fn fold_str(h: u64, b: &[u8]) -> u64 {
    fold_bytes(mix(h, b.len() as u64), b)
}

#[inline(always)]
fn fold_opt_str(h: u64, opt: Option<&str>) -> u64 {
    match opt {
        Some(s) => fold_str(mix(h, 1), s.as_bytes()),
        None => mix(h, 0),
    }
}

// ---------------------------------------------------------------------------
// Zero-allocation `serde::Serializer` to read `docx-rs` private fields
// (`Sz.val`, `Color.val`, `Underline.val`) directly into the FNV-1a state.
// ---------------------------------------------------------------------------
#[derive(Debug)]
struct NoErr;

impl fmt::Display for NoErr {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("serialize error")
    }
}

impl std::error::Error for NoErr {}

impl SerError for NoErr {
    fn custom<T: fmt::Display>(_msg: T) -> Self {
        NoErr
    }
}

struct FnvValueFolder<'a>(&'a mut u64);

impl<'a> Serializer for FnvValueFolder<'a> {
    type Ok = ();
    type Error = NoErr;
    type SerializeSeq = Impossible<(), NoErr>;
    type SerializeTuple = Impossible<(), NoErr>;
    type SerializeTupleStruct = Impossible<(), NoErr>;
    type SerializeTupleVariant = Impossible<(), NoErr>;
    type SerializeMap = Impossible<(), NoErr>;
    type SerializeStruct = Impossible<(), NoErr>;
    type SerializeStructVariant = Impossible<(), NoErr>;

    fn serialize_bool(self, v: bool) -> Result<(), NoErr> {
        *self.0 = mix(*self.0, v as u64);
        Ok(())
    }
    fn serialize_i8(self, v: i8) -> Result<(), NoErr> {
        *self.0 = mix(*self.0, v as u64);
        Ok(())
    }
    fn serialize_i16(self, v: i16) -> Result<(), NoErr> {
        *self.0 = mix(*self.0, v as u64);
        Ok(())
    }
    fn serialize_i32(self, v: i32) -> Result<(), NoErr> {
        *self.0 = mix(*self.0, v as u64);
        Ok(())
    }
    fn serialize_i64(self, v: i64) -> Result<(), NoErr> {
        *self.0 = mix(*self.0, v as u64);
        Ok(())
    }
    fn serialize_u8(self, v: u8) -> Result<(), NoErr> {
        *self.0 = mix(*self.0, v as u64);
        Ok(())
    }
    fn serialize_u16(self, v: u16) -> Result<(), NoErr> {
        *self.0 = mix(*self.0, v as u64);
        Ok(())
    }
    fn serialize_u32(self, v: u32) -> Result<(), NoErr> {
        *self.0 = mix(*self.0, v as u64);
        Ok(())
    }
    fn serialize_u64(self, v: u64) -> Result<(), NoErr> {
        *self.0 = mix(*self.0, v);
        Ok(())
    }
    fn serialize_f32(self, _v: f32) -> Result<(), NoErr> {
        Err(NoErr)
    }
    fn serialize_f64(self, _v: f64) -> Result<(), NoErr> {
        Err(NoErr)
    }
    fn serialize_char(self, v: char) -> Result<(), NoErr> {
        *self.0 = mix(*self.0, v as u64);
        Ok(())
    }
    fn serialize_str(self, v: &str) -> Result<(), NoErr> {
        *self.0 = fold_str(*self.0, v.as_bytes());
        Ok(())
    }
    fn serialize_bytes(self, v: &[u8]) -> Result<(), NoErr> {
        *self.0 = fold_str(*self.0, v);
        Ok(())
    }
    fn serialize_none(self) -> Result<(), NoErr> {
        Err(NoErr)
    }
    fn serialize_some<T: ?Sized + Serialize>(self, value: &T) -> Result<(), NoErr> {
        value.serialize(self)
    }
    fn serialize_unit(self) -> Result<(), NoErr> {
        Err(NoErr)
    }
    fn serialize_unit_struct(self, _name: &'static str) -> Result<(), NoErr> {
        Err(NoErr)
    }
    fn serialize_unit_variant(
        self,
        _name: &'static str,
        _variant_index: u32,
        _variant: &'static str,
    ) -> Result<(), NoErr> {
        Err(NoErr)
    }
    fn serialize_newtype_struct<T: ?Sized + Serialize>(
        self,
        _name: &'static str,
        value: &T,
    ) -> Result<(), NoErr> {
        value.serialize(self)
    }
    fn serialize_newtype_variant<T: ?Sized + Serialize>(
        self,
        _name: &'static str,
        _variant_index: u32,
        _variant: &'static str,
        value: &T,
    ) -> Result<(), NoErr> {
        value.serialize(self)
    }
    fn serialize_seq(self, _len: Option<usize>) -> Result<Self::SerializeSeq, NoErr> {
        Err(NoErr)
    }
    fn serialize_tuple(self, _len: usize) -> Result<Self::SerializeTuple, NoErr> {
        Err(NoErr)
    }
    fn serialize_tuple_struct(
        self,
        _name: &'static str,
        _len: usize,
    ) -> Result<Self::SerializeTupleStruct, NoErr> {
        Err(NoErr)
    }
    fn serialize_tuple_variant(
        self,
        _name: &'static str,
        _variant_index: u32,
        _variant: &'static str,
        _len: usize,
    ) -> Result<Self::SerializeTupleVariant, NoErr> {
        Err(NoErr)
    }
    fn serialize_map(self, _len: Option<usize>) -> Result<Self::SerializeMap, NoErr> {
        Err(NoErr)
    }
    fn serialize_struct(
        self,
        _name: &'static str,
        _len: usize,
    ) -> Result<Self::SerializeStruct, NoErr> {
        Err(NoErr)
    }
    fn serialize_struct_variant(
        self,
        _name: &'static str,
        _variant_index: u32,
        _variant: &'static str,
        _len: usize,
    ) -> Result<Self::SerializeStructVariant, NoErr> {
        Err(NoErr)
    }
}

#[inline(always)]
fn fold_opt_serialized<T: Serialize>(mut h: u64, opt: Option<&T>) -> u64 {
    match opt {
        Some(v) => {
            h = mix(h, 1);
            let _ = v.serialize(FnvValueFolder(&mut h));
            h
        }
        None => mix(h, 0),
    }
}

fn fold_run(mut h: u64, run: &Run, total_runs: &mut u64) -> u64 {
    *total_runs += 1;
    let rp = &run.run_property;
    let f_bold: u64 = if rp.bold.as_ref().is_some_and(|b| *b == Bold::new()) {
        1
    } else {
        0
    };
    let f_italic: u64 = if rp.italic.as_ref().is_some_and(|it| *it == Italic::new()) {
        2
    } else {
        0
    };
    let f_strike: u64 = if rp.strike.as_ref().is_some_and(|s| s.val) {
        4
    } else {
        0
    };
    h = mix(h, f_bold | f_italic | f_strike);
    h = fold_opt_serialized(h, rp.sz.as_ref());
    h = fold_opt_serialized(h, rp.color.as_ref());
    h = fold_opt_serialized(h, rp.underline.as_ref());

    for ch in &run.children {
        match ch {
            RunChild::Text(t) => {
                h = fold_str(mix(h, 1), t.text.as_bytes());
            }
            RunChild::Tab(_) => {
                h = mix(h, 2);
            }
            RunChild::Break(br) => {
                let code: u64 = if *br == Break::new(BreakType::Page) {
                    1
                } else if *br == Break::new(BreakType::Column) {
                    2
                } else {
                    0
                };
                h = mix(mix(h, 3), code);
            }
            _ => {}
        }
    }
    mix(h, 0xffff_0003)
}

fn fold_paragraph(
    mut h: u64,
    para: &Paragraph,
    total_paragraphs: &mut u64,
    total_runs: &mut u64,
) -> u64 {
    *total_paragraphs += 1;
    h = fold_opt_str(h, para.property.style.as_ref().map(|s| s.val.as_str()));
    h = fold_opt_str(h, para.property.alignment.as_ref().map(|a| a.val.as_str()));
    for ch in &para.children {
        match ch {
            ParagraphChild::Run(r) => {
                h = fold_run(mix(h, 10), r, total_runs);
            }
            ParagraphChild::Hyperlink(hl) => {
                h = mix(h, 11);
                for hch in &hl.children {
                    if let ParagraphChild::Run(r) = hch {
                        h = fold_run(mix(h, 10), r, total_runs);
                    }
                }
            }
            _ => {}
        }
    }
    mix(h, 0xffff_0001)
}

fn fold_table(
    mut h: u64,
    tbl: &Table,
    total_paragraphs: &mut u64,
    total_tables: &mut u64,
    total_cells: &mut u64,
    total_runs: &mut u64,
) -> u64 {
    *total_tables += 1;
    h = mix(h, tbl.rows.len() as u64);
    for row_child in &tbl.rows {
        let TableChild::TableRow(row) = row_child;
        h = mix(h, row.cells.len() as u64);
        for cell_child in &row.cells {
            let TableRowChild::TableCell(cell) = cell_child;
            *total_cells += 1;
            for content in &cell.children {
                if let TableCellContent::Paragraph(p) = content {
                    h = fold_paragraph(mix(h, 20), p, total_paragraphs, total_runs);
                }
            }
            h = mix(h, 0xffff_0002);
        }
    }
    h
}

pub fn one_call(data: &[u8]) -> u64 {
    if data.len() < 22 {
        return REJECTED;
    }
    let docx = match docx_rs::read_docx(data) {
        Ok(d) if !d.document.children.is_empty() => d,
        _ => return REJECTED,
    };

    let mut h: u64 = FNV_OFFSET;
    let mut total_paragraphs: u64 = 0;
    let mut total_tables: u64 = 0;
    let mut total_cells: u64 = 0;
    let mut total_runs: u64 = 0;

    for el in &docx.document.children {
        match el {
            DocumentChild::Paragraph(p) => {
                h = fold_paragraph(mix(h, 100), p, &mut total_paragraphs, &mut total_runs);
            }
            DocumentChild::Table(t) => {
                h = fold_table(
                    mix(h, 200),
                    t,
                    &mut total_paragraphs,
                    &mut total_tables,
                    &mut total_cells,
                    &mut total_runs,
                );
            }
            _ => {}
        }
    }

    h = mix(h, total_paragraphs);
    h = mix(h, total_tables);
    h = mix(h, total_cells);
    h = mix(h, total_runs);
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

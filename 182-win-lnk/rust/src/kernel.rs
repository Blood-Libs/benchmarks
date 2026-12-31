use std::fmt;
use std::io::Cursor;

use lnk::encoding::WINDOWS_1252;
use lnk::extradata::{ExtraData, ExtraDataBlock};
use lnk::{LinkFlags, LinkInfo, LinkTargetIdList, ShellLinkHeader, StringData};
use serde::ser::{
    self, Serialize, SerializeMap, SerializeSeq, SerializeStruct, SerializeStructVariant,
    SerializeTuple, SerializeTupleStruct, SerializeTupleVariant, Serializer,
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

#[inline(always)]
fn fold_str(h: u64, s: &str) -> u64 {
    let b = s.as_bytes();
    fold_bytes(mix(h, b.len() as u64), b)
}

#[inline(always)]
fn fold_opt_str(h: u64, opt: Option<&str>) -> u64 {
    match opt {
        Some(s) => fold_str(mix(h, 1), s),
        None => mix(h, 0),
    }
}

// Minimal serde::Serializer to extract private fields of `lnk::extradata::tracker_data::TrackerDataBlock`
// (which derives `Serialize` in `lnk 0.7.0` without public field getters: `length: u32`, `version: u32`,
// `machine_id: String`, `droid: [Guid; 2]`, `droid_birth: [Guid; 2]`).
#[derive(Debug)]
struct FoldSerError;

impl fmt::Display for FoldSerError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("fold serializer error")
    }
}

impl std::error::Error for FoldSerError {}

impl ser::Error for FoldSerError {
    fn custom<T: fmt::Display>(_msg: T) -> Self {
        FoldSerError
    }
}

struct FnvFoldSerializer {
    h: u64,
}

impl<'a> Serializer for &'a mut FnvFoldSerializer {
    type Ok = ();
    type Error = FoldSerError;
    type SerializeSeq = Self;
    type SerializeTuple = Self;
    type SerializeTupleStruct = Self;
    type SerializeTupleVariant = Self;
    type SerializeMap = Self;
    type SerializeStruct = Self;
    type SerializeStructVariant = Self;

    fn serialize_bool(self, v: bool) -> Result<(), FoldSerError> {
        self.h = mix(self.h, if v { 1 } else { 0 });
        Ok(())
    }
    fn serialize_i8(self, v: i8) -> Result<(), FoldSerError> {
        self.h = mix(self.h, (v as u8) as u64);
        Ok(())
    }
    fn serialize_i16(self, v: i16) -> Result<(), FoldSerError> {
        self.h = mix(self.h, (v as u16) as u64);
        Ok(())
    }
    fn serialize_i32(self, v: i32) -> Result<(), FoldSerError> {
        self.h = mix(self.h, (v as u32) as u64);
        Ok(())
    }
    fn serialize_i64(self, v: i64) -> Result<(), FoldSerError> {
        self.h = mix(self.h, v as u64);
        Ok(())
    }
    fn serialize_u8(self, v: u8) -> Result<(), FoldSerError> {
        self.h = mix(self.h, v as u64);
        Ok(())
    }
    fn serialize_u16(self, v: u16) -> Result<(), FoldSerError> {
        self.h = mix(self.h, v as u64);
        Ok(())
    }
    fn serialize_u32(self, v: u32) -> Result<(), FoldSerError> {
        self.h = mix(self.h, v as u64);
        Ok(())
    }
    fn serialize_u64(self, v: u64) -> Result<(), FoldSerError> {
        self.h = mix(self.h, v);
        Ok(())
    }
    fn serialize_f32(self, v: f32) -> Result<(), FoldSerError> {
        self.h = mix(self.h, v.to_bits() as u64);
        Ok(())
    }
    fn serialize_f64(self, v: f64) -> Result<(), FoldSerError> {
        self.h = mix(self.h, v.to_bits());
        Ok(())
    }
    fn serialize_char(self, v: char) -> Result<(), FoldSerError> {
        self.h = mix(self.h, v as u64);
        Ok(())
    }
    fn serialize_str(self, v: &str) -> Result<(), FoldSerError> {
        self.h = fold_str(self.h, v);
        Ok(())
    }
    fn serialize_bytes(self, v: &[u8]) -> Result<(), FoldSerError> {
        self.h = fold_bytes(mix(self.h, v.len() as u64), v);
        Ok(())
    }
    fn serialize_none(self) -> Result<(), FoldSerError> {
        self.h = mix(self.h, 0);
        Ok(())
    }
    fn serialize_some<T: ?Sized + Serialize>(self, value: &T) -> Result<(), FoldSerError> {
        self.h = mix(self.h, 1);
        value.serialize(self)
    }
    fn serialize_unit(self) -> Result<(), FoldSerError> {
        Ok(())
    }
    fn serialize_unit_struct(self, _name: &'static str) -> Result<(), FoldSerError> {
        Ok(())
    }
    fn serialize_unit_variant(
        self,
        _name: &'static str,
        variant_index: u32,
        _variant: &'static str,
    ) -> Result<(), FoldSerError> {
        self.h = mix(self.h, variant_index as u64);
        Ok(())
    }
    fn serialize_newtype_struct<T: ?Sized + Serialize>(
        self,
        _name: &'static str,
        value: &T,
    ) -> Result<(), FoldSerError> {
        value.serialize(self)
    }
    fn serialize_newtype_variant<T: ?Sized + Serialize>(
        self,
        _name: &'static str,
        _variant_index: u32,
        _variant: &'static str,
        value: &T,
    ) -> Result<(), FoldSerError> {
        value.serialize(self)
    }
    fn serialize_seq(self, _len: Option<usize>) -> Result<Self::SerializeSeq, FoldSerError> {
        Ok(self)
    }
    fn serialize_tuple(self, _len: usize) -> Result<Self::SerializeTuple, FoldSerError> {
        Ok(self)
    }
    fn serialize_tuple_struct(
        self,
        _name: &'static str,
        _len: usize,
    ) -> Result<Self::SerializeTupleStruct, FoldSerError> {
        Ok(self)
    }
    fn serialize_tuple_variant(
        self,
        _name: &'static str,
        _variant_index: u32,
        _variant: &'static str,
        _len: usize,
    ) -> Result<Self::SerializeTupleVariant, FoldSerError> {
        Ok(self)
    }
    fn serialize_map(self, _len: Option<usize>) -> Result<Self::SerializeMap, FoldSerError> {
        Ok(self)
    }
    fn serialize_struct(
        self,
        _name: &'static str,
        _len: usize,
    ) -> Result<Self::SerializeStruct, FoldSerError> {
        Ok(self)
    }
    fn serialize_struct_variant(
        self,
        _name: &'static str,
        _variant_index: u32,
        _variant: &'static str,
        _len: usize,
    ) -> Result<Self::SerializeStructVariant, FoldSerError> {
        Ok(self)
    }
}

impl<'a> SerializeSeq for &'a mut FnvFoldSerializer {
    type Ok = ();
    type Error = FoldSerError;
    fn serialize_element<T: ?Sized + Serialize>(&mut self, value: &T) -> Result<(), FoldSerError> {
        value.serialize(&mut **self)
    }
    fn end(self) -> Result<(), FoldSerError> {
        Ok(())
    }
}

impl<'a> SerializeTuple for &'a mut FnvFoldSerializer {
    type Ok = ();
    type Error = FoldSerError;
    fn serialize_element<T: ?Sized + Serialize>(&mut self, value: &T) -> Result<(), FoldSerError> {
        value.serialize(&mut **self)
    }
    fn end(self) -> Result<(), FoldSerError> {
        Ok(())
    }
}

impl<'a> SerializeTupleStruct for &'a mut FnvFoldSerializer {
    type Ok = ();
    type Error = FoldSerError;
    fn serialize_field<T: ?Sized + Serialize>(&mut self, value: &T) -> Result<(), FoldSerError> {
        value.serialize(&mut **self)
    }
    fn end(self) -> Result<(), FoldSerError> {
        Ok(())
    }
}

impl<'a> SerializeTupleVariant for &'a mut FnvFoldSerializer {
    type Ok = ();
    type Error = FoldSerError;
    fn serialize_field<T: ?Sized + Serialize>(&mut self, value: &T) -> Result<(), FoldSerError> {
        value.serialize(&mut **self)
    }
    fn end(self) -> Result<(), FoldSerError> {
        Ok(())
    }
}

impl<'a> SerializeMap for &'a mut FnvFoldSerializer {
    type Ok = ();
    type Error = FoldSerError;
    fn serialize_key<T: ?Sized + Serialize>(&mut self, key: &T) -> Result<(), FoldSerError> {
        key.serialize(&mut **self)
    }
    fn serialize_value<T: ?Sized + Serialize>(&mut self, value: &T) -> Result<(), FoldSerError> {
        value.serialize(&mut **self)
    }
    fn end(self) -> Result<(), FoldSerError> {
        Ok(())
    }
}

impl<'a> SerializeStruct for &'a mut FnvFoldSerializer {
    type Ok = ();
    type Error = FoldSerError;
    fn serialize_field<T: ?Sized + Serialize>(
        &mut self,
        _key: &'static str,
        value: &T,
    ) -> Result<(), FoldSerError> {
        value.serialize(&mut **self)
    }
    fn end(self) -> Result<(), FoldSerError> {
        Ok(())
    }
}

impl<'a> SerializeStructVariant for &'a mut FnvFoldSerializer {
    type Ok = ();
    type Error = FoldSerError;
    fn serialize_field<T: ?Sized + Serialize>(
        &mut self,
        _key: &'static str,
        value: &T,
    ) -> Result<(), FoldSerError> {
        value.serialize(&mut **self)
    }
    fn end(self) -> Result<(), FoldSerError> {
        Ok(())
    }
}

fn fold_lnk(mut h: u64, blob: &[u8]) -> Option<u64> {
    let mut cursor = Cursor::new(blob);

    // Parse all 5 [MS-SHLLINK] sections in-memory using the exact same `binrw::BinReaderExt`
    // calls as `lnk::ShellLink::open` (without touching `std::fs::File`).
    let hdr: ShellLinkHeader = binrw::BinReaderExt::read_le(&mut cursor).ok()?;
    let link_flags = *hdr.link_flags();

    let id_list: Option<LinkTargetIdList> =
        if link_flags.contains(LinkFlags::HAS_LINK_TARGET_ID_LIST) {
            Some(binrw::BinReaderExt::read_le(&mut cursor).ok()?)
        } else {
            None
        };

    let link_info: Option<LinkInfo> = if link_flags.contains(LinkFlags::HAS_LINK_INFO) {
        Some(binrw::BinReaderExt::read_le_args(&mut cursor, (WINDOWS_1252,)).ok()?)
    } else {
        None
    };

    let string_data: StringData =
        binrw::BinReaderExt::read_le_args(&mut cursor, (link_flags, WINDOWS_1252)).ok()?;
    let extra_data: ExtraData =
        binrw::BinReaderExt::read_le_args(&mut cursor, (WINDOWS_1252,)).ok()?;

    // 1. Header fields
    h = mix(h, *hdr.header_size() as u64);
    h = mix(h, link_flags.bits() as u64);
    h = mix(h, hdr.file_attributes().bits() as u64);
    h = mix(h, u64::from(hdr.creation_time().clone()));
    h = mix(h, u64::from(hdr.access_time().clone()));
    h = mix(h, u64::from(hdr.write_time().clone()));
    h = mix(h, *hdr.file_size() as u64);
    h = mix(h, (*hdr.icon_index() as u32) as u64);
    h = mix(h, (*hdr.show_command() as u32) as u64);
    h = mix(h, (*hdr.hotkey().key() as u8) as u64);
    h = mix(h, hdr.hotkey().modifiers().bits() as u64);

    // 2. LinkTargetIDList
    if let Some(ref idl) = id_list {
        h = mix(h, 1);
        h = mix(h, idl.size as u64);
        let items = idl.id_list();
        for item in items {
            h = mix(h, *item.size() as u64);
            let data = item.data();
            h = mix(h, data.len() as u64);
            h = fold_bytes(h, data);
        }
        h = mix(h, items.len() as u64);
    } else {
        h = mix(h, 0);
    }

    // 3. LinkInfo
    if let Some(ref li) = link_info {
        h = mix(h, 1);
        h = mix(h, *li.link_info_size() as u64);
        h = mix(h, *li.link_info_header_size() as u64);
        h = mix(h, li.link_info_flags().bits() as u64);

        if let Some(ref vol) = *li.volume_id() {
            h = mix(h, 1);
            h = mix(h, *vol.volume_id_size() as u64);
            h = mix(h, (vol.drive_type().clone() as u32) as u64);
            h = mix(h, *vol.drive_serial_number() as u64);
            h = fold_str(h, vol.volume_label());
        } else {
            h = mix(h, 0);
        }

        h = fold_opt_str(h, li.local_base_path());
        h = fold_opt_str(h, li.local_base_path_unicode().as_deref());

        if let Some(ref cnrl) = *li.common_network_relative_link() {
            h = mix(h, 1);
            let resolved = cnrl.name();
            h = fold_str(h, &resolved);
        } else {
            h = mix(h, 0);
        }

        h = fold_str(h, li.common_path_suffix());
        h = fold_opt_str(h, li.common_path_suffix_unicode().as_deref());
    } else {
        h = mix(h, 0);
    }

    // 4. StringData (all 5 fields in UTF-8)
    h = fold_opt_str(h, string_data.name_string().as_deref());
    h = fold_opt_str(h, string_data.relative_path().as_deref());
    h = fold_opt_str(h, string_data.working_dir().as_deref());
    h = fold_opt_str(h, string_data.command_line_arguments().as_deref());
    h = fold_opt_str(h, string_data.icon_location().as_deref());

    // 5. ExtraData blocks
    let blocks = extra_data.blocks();
    for blk in blocks {
        match blk {
            ExtraDataBlock::EnvironmentProps(ev) => {
                h = mix(h, 0xa000_0001);
                h = fold_str(h, ev.target_ansi());
                h = fold_opt_str(h, ev.target_unicode().as_deref());
            }
            ExtraDataBlock::ConsoleProps(c) => {
                h = mix(h, 0xa000_0002);
                h = mix(h, c.fill_attributes().bits() as u64);
                h = mix(h, c.popup_fill_attributes().bits() as u64);
                h = mix(h, (*c.screen_buffer_size_x() as u16) as u64);
                h = mix(h, (*c.screen_buffer_size_y() as u16) as u64);
                h = mix(h, (*c.window_size_x() as u16) as u64);
                h = mix(h, (*c.window_size_y() as u16) as u64);
                h = mix(h, (*c.window_origin_x() as u16) as u64);
                h = mix(h, (*c.window_origin_y() as u16) as u64);
                h = mix(h, *c.font_size() as u64);
                h = mix(h, c.font_family().bits() as u64);
                h = mix(h, *c.font_weight() as u64);
                h = fold_str(h, c.face_name());
                h = mix(h, *c.cursor_size() as u64);
                h = mix(h, if *c.full_screen() { 1 } else { 0 });
                h = mix(h, if *c.quick_edit() { 1 } else { 0 });
                h = mix(h, if *c.insert_mode() { 1 } else { 0 });
                h = mix(h, if *c.auto_position() { 1 } else { 0 });
                h = mix(h, *c.history_buffer_size() as u64);
                h = mix(h, *c.number_of_history_buffers() as u64);
                h = mix(h, if *c.history_no_dup() { 1 } else { 0 });
                for &col in c.color_table() {
                    h = mix(h, col as u64);
                }
            }
            ExtraDataBlock::TrackerProps(tr) => {
                h = mix(h, 0xa000_0003);
                let mut ser = FnvFoldSerializer { h };
                tr.serialize(&mut ser).ok()?;
                h = ser.h;
            }
            ExtraDataBlock::ConsoleFeProps(fe) => {
                h = mix(h, 0xa000_0004);
                h = mix(h, *fe.code_page() as u64);
            }
            ExtraDataBlock::SpecialFolderProps(sf) => {
                h = mix(h, 0xa000_0005);
                h = mix(h, *sf.special_folder_id() as u64);
                h = mix(h, *sf.offset() as u64);
            }
            ExtraDataBlock::DarwinProps(dw) => {
                h = mix(h, 0xa000_0006);
                h = fold_str(h, dw.darwin_data_ansi());
                h = fold_opt_str(h, dw.darwin_data_unicode().as_deref());
            }
            ExtraDataBlock::IconEnvironmentProps(ie) => {
                h = mix(h, 0xa000_0007);
                h = fold_str(h, ie.target_ansi());
                h = fold_opt_str(h, ie.target_unicode().as_deref());
            }
            ExtraDataBlock::ShimProps(sh) => {
                h = mix(h, 0xa000_0008);
                h = fold_str(h, sh.layer_name());
            }
            ExtraDataBlock::PropertyStoreProps(ps) => {
                h = mix(h, 0xa000_0009);
                let data = ps.property_store();
                h = mix(h, data.len() as u64);
                h = fold_bytes(h, data);
            }
            ExtraDataBlock::KnownFolderProps(kf) => {
                h = mix(h, 0xa000_000b);
                let gstr = kf.known_folder_id().to_string();
                h = fold_str(h, &gstr);
                h = mix(h, *kf.offset() as u64);
            }
            ExtraDataBlock::VistaAndAboveIdListProps(vi) => {
                h = mix(h, 0xa000_000a);
                let items = vi.id_list().item_id_list();
                for item in items {
                    h = mix(h, *item.size() as u64);
                    let data = item.data();
                    h = mix(h, data.len() as u64);
                    h = fold_bytes(h, data);
                }
                h = mix(h, items.len() as u64);
            }
            ExtraDataBlock::ShellItemIdentifiers(si) => {
                h = mix(h, 0xa000_000c);
                let items = si.items().item_id_list();
                for item in items {
                    h = mix(h, *item.size() as u64);
                    let data = item.data();
                    h = mix(h, data.len() as u64);
                    h = fold_bytes(h, data);
                }
                h = mix(h, items.len() as u64);
            }
        }
    }
    h = mix(h, blocks.len() as u64);
    Some(h)
}

pub fn one_call(data: &[u8]) -> u64 {
    let n = data.len();
    let mut pos: usize = 0;
    let mut h: u64 = FNV_OFFSET;
    let mut count: u64 = 0;

    while pos < n {
        if n - pos < 4 {
            return REJECTED;
        }
        let blen =
            u32::from_be_bytes([data[pos], data[pos + 1], data[pos + 2], data[pos + 3]]) as usize;
        pos += 4;
        if blen == 0 || blen > n - pos {
            return REJECTED;
        }
        let blob = &data[pos..pos + blen];
        pos += blen;

        h = mix(h, blen as u64);
        h = match fold_lnk(h, blob) {
            Some(v) => v,
            None => return REJECTED,
        };
        count += 1;
    }

    if count == 0 {
        return REJECTED;
    }
    h = mix(h, count);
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

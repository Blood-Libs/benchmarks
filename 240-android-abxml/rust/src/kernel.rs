use apk_info_axml::structs::{ResTableConfig, ResTableEntry, ResourceValueType};
use apk_info_axml::{ARSC, AXML};
use apk_info_xml::Element;

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

#[inline(always)]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(FNV_PRIME)
}

#[inline(always)]
fn fold_bytes(h0: u64, b: &[u8]) -> u64 {
    let mut h = mix(h0, b.len() as u64);
    for &byte in b {
        h = (h ^ u64::from(byte)).wrapping_mul(FNV_PRIME);
    }
    h
}

#[inline(always)]
fn read_u32_le(data: &[u8], off: usize) -> Option<u32> {
    let sl = data.get(off..off.checked_add(4)?)?;
    Some(u32::from_le_bytes([sl[0], sl[1], sl[2], sl[3]]))
}

#[inline(always)]
fn value_type_u8(vt: &ResourceValueType) -> u8 {
    match *vt {
        ResourceValueType::Null => 0x00,
        ResourceValueType::Reference => 0x01,
        ResourceValueType::Attribute => 0x02,
        ResourceValueType::String => 0x03,
        ResourceValueType::Float => 0x04,
        ResourceValueType::Dimension => 0x05,
        ResourceValueType::Fraction => 0x06,
        ResourceValueType::DynamicReference => 0x07,
        ResourceValueType::DynamicAttribute => 0x08,
        ResourceValueType::Dec => 0x10,
        ResourceValueType::Hex => 0x11,
        ResourceValueType::Boolean => 0x12,
        ResourceValueType::ColorArgb8 => 0x1c,
        ResourceValueType::ColorRgb8 => 0x1d,
        ResourceValueType::ColorArgb4 => 0x1e,
        ResourceValueType::ColorRgb4 => 0x1f,
        ResourceValueType::Unknown(b) => b,
    }
}

fn walk_element(
    el: &Element,
    is_root: bool,
    mut h: u64,
    total_elements: &mut u64,
    total_attrs: &mut u64,
) -> u64 {
    *total_elements += 1;
    h = fold_bytes(h, el.name().as_bytes());

    // `apk-info-axml` prepends a synthetic `xmlns:android` attribute as item 0 on the root element.
    let skip = usize::from(is_root);
    let raw_count = el.attributes().count();
    let real_count = raw_count.saturating_sub(skip);
    h = mix(h, real_count as u64);

    for attr in el.attributes().skip(skip) {
        *total_attrs += 1;
        h = fold_bytes(h, attr.name().as_bytes());
        h = fold_bytes(h, attr.value().as_bytes());
    }

    for child in el.childrens() {
        h = walk_element(child, false, h, total_elements, total_attrs);
    }
    h
}

fn one_call_inner(data: &[u8]) -> Option<u64> {
    // 1. Validate ABXM framing header
    if data.len() < 12 || &data[0..4] != b"ABXM" {
        return None;
    }
    let arsc_len = read_u32_le(data, 4)? as usize;
    let arsc_end = 8usize.checked_add(arsc_len)?;
    if arsc_end.checked_add(4)? > data.len() {
        return None;
    }
    let mut arsc_slice = &data[8..arsc_end];
    let xml_count = read_u32_le(data, arsc_end)? as usize;
    if xml_count == 0 {
        return None;
    }

    let mut h = FNV_OFFSET;
    h = mix(h, arsc_len as u64);
    h = mix(h, xml_count as u64);

    // 2. Decode `resources.arsc` via `apk-info-axml`
    let arsc = ARSC::new(&mut arsc_slice).ok()?;
    let pkg = arsc.packages().find(|p| (p.header.id & 0xff) == 0x7f)?;
    let pkg_name = pkg.header.name();

    h = mix(h, u64::from(pkg.header.id));
    h = fold_bytes(h, pkg_name.as_bytes());
    h = mix(h, pkg.type_strings.len() as u64);
    h = mix(h, pkg.key_strings.len() as u64);

    let default_cfg = ResTableConfig::default();
    let default_types = pkg.resources.get(&default_cfg)?;
    let mut total_simple_res: u64 = 0;
    let mut total_complex_res: u64 = 0;

    let type_count = pkg.type_strings.len();
    for tid_usize in 1..=type_count {
        let tid = tid_usize as u8;
        let Some(te) = default_types.get(&tid) else {
            continue;
        };
        let entry_count = te.entries.len();
        h = mix(h, u64::from(tid));
        h = mix(h, entry_count as u64);

        for (pos, entry) in te.entries.iter().enumerate() {
            if matches!(entry, ResTableEntry::NoEntry) {
                continue;
            }
            let eid = match &te.entry_ids {
                Some(ids) => *ids.get(pos)?,
                None => pos as u16,
            };
            let rid = ((pkg.header.id & 0xff) << 24) | (u32::from(tid) << 16) | u32::from(eid);
            h = mix(h, u64::from(rid));
            let full_name = arsc.get_resource_name(rid)?;
            h = fold_bytes(h, full_name.as_bytes());

            match entry {
                ResTableEntry::Default(_) | ResTableEntry::Compact(_) => {
                    let val_str = arsc.get_resource_value(rid)?;
                    h = mix(h, 1);
                    h = fold_bytes(h, val_str.as_bytes());
                    total_simple_res += 1;
                }
                ResTableEntry::Complex(c) => {
                    h = mix(h, 2);
                    h = mix(h, u64::from(c.parent));
                    h = mix(h, u64::from(c.count));
                    for item in &c.values {
                        h = mix(h, u64::from(item.name));
                        h = mix(h, u64::from(value_type_u8(&item.value.data_type)));
                        h = mix(h, u64::from(item.value.data));
                    }
                    total_complex_res += 1;
                }
                ResTableEntry::NoEntry => {}
            }
        }
    }

    // 3. Decode every AXML document with ARSC resolution via `apk-info-axml`
    let mut pos = arsc_end + 4;
    let mut total_elements: u64 = 0;
    let mut total_attrs: u64 = 0;
    for di in 0..xml_count {
        let doc_len = read_u32_le(data, pos)? as usize;
        pos = pos.checked_add(4)?;
        let doc_end = pos.checked_add(doc_len)?;
        let mut xslice = data.get(pos..doc_end)?;
        pos = doc_end;
        h = mix(h, di as u64);
        h = mix(h, doc_len as u64);

        let axml = AXML::new(&mut xslice, Some(&arsc)).ok()?;
        h = walk_element(&axml.root, true, h, &mut total_elements, &mut total_attrs);
    }

    if pos != data.len()
        || total_elements == 0
        || total_attrs == 0
        || total_simple_res == 0
        || total_complex_res == 0
    {
        return None;
    }

    h = mix(h, total_simple_res);
    h = mix(h, total_complex_res);
    h = mix(h, total_elements);
    h = mix(h, total_attrs);
    Some(if h == REJECTED { h ^ 1 } else { h })
}

pub fn one_call(data: &[u8]) -> u64 {
    one_call_inner(data).unwrap_or(REJECTED)
}

pub fn run_kernel(data: &[u8], seed: u32, iters: u32) -> u64 {
    let mut h: u64 = 0;
    let s = u64::from(seed);
    for i in 0..u64::from(iters) {
        let payload = one_call(data);
        if payload == REJECTED {
            return REJECTED;
        }
        h = h.wrapping_mul(FNV_PRIME) ^ (payload ^ s ^ i);
    }
    h
}

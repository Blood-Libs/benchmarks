use std::io::Cursor;

use pdb::{ClassKind, FallibleIterator, MachineType, SymbolData, TypeData, Variant};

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
fn variant_to_u64(v: Variant) -> u64 {
    match v {
        Variant::U8(x) => x as u64,
        Variant::U16(x) => x as u64,
        Variant::U32(x) => x as u64,
        Variant::U64(x) => x,
        Variant::I8(x) => (x as i64) as u64,
        Variant::I16(x) => (x as i64) as u64,
        Variant::I32(x) => (x as i64) as u64,
        Variant::I64(x) => x as u64,
    }
}

#[inline(always)]
fn fold_opt_name(h0: u64, opt: Option<pdb::RawString<'_>>) -> u64 {
    match opt {
        Some(nm) => {
            let b = nm.as_bytes();
            let h = mix(h0, 1);
            let h = mix(h, b.len() as u64);
            fold_bytes(h, b)
        }
        None => mix(h0, 0),
    }
}

fn one_call_inner(data: &[u8]) -> Option<u64> {
    let mut pdb = pdb::PDB::open(Cursor::new(data)).ok()?;
    let mut h: u64 = FNV_OFFSET;

    // 1. Stream 1 — PDB Info (signature, age, RFC-4122 GUID, named streams)
    let info = pdb.pdb_information().ok()?;
    h = mix(h, info.signature as u64);
    h = mix(h, info.age as u64);
    h = fold_bytes(h, info.guid.as_bytes());
    let stream_names = info.stream_names().ok()?;
    let mut ns_count: u64 = 0;
    for ns in stream_names.iter() {
        h = mix(h, ns.stream_id.0 as u64);
        h = fold_bytes(h, ns.name.as_bytes());
        ns_count += 1;
    }
    h = mix(h, ns_count);

    // 2. Stream 3 — DBI (machine type, age, all ModInfo entries)
    let dbi = pdb.debug_information().ok()?;
    match dbi.machine_type().ok()? {
        MachineType::Amd64 => h = mix(h, 0x8664),
        _ => return None,
    }
    h = mix(h, dbi.age().unwrap_or(0) as u64);
    let mut modules = dbi.modules().ok()?;
    let mut mod_count: u64 = 0;
    while let Some(m) = modules.next().ok()? {
        let mn = m.module_name();
        let on = m.object_file_name();
        let mnb = mn.as_bytes();
        let onb = on.as_bytes();
        h = mix(h, mnb.len() as u64);
        h = fold_bytes(h, mnb);
        h = mix(h, onb.len() as u64);
        h = fold_bytes(h, onb);
        mod_count += 1;
    }
    if mod_count == 0 {
        return None;
    }
    h = mix(h, mod_count);

    // 3. Stream 2 — TPI (header length + decode all CodeView TypeData records & FieldLists)
    let tpi = pdb.type_information().ok()?;
    h = mix(h, tpi.len() as u64);
    let mut types = tpi.iter();
    let mut type_count: u64 = 0;
    while let Some(rec) = types.next().ok()? {
        h = mix(h, rec.index().0 as u64);
        h = mix(h, rec.raw_kind() as u64);
        let td = rec.parse().ok()?;
        match td {
            TypeData::Modifier(m) => {
                let flags = (if m.constant { 1u64 } else { 0 })
                    | (if m.volatile { 2u64 } else { 0 })
                    | (if m.unaligned { 4u64 } else { 0 });
                h = mix(h, 1);
                h = mix(h, m.underlying_type.0 as u64);
                h = mix(h, flags);
            }
            TypeData::Pointer(p) => {
                let pflags = (if p.attributes.is_const() { 1u64 } else { 0 })
                    | (if p.attributes.is_volatile() { 2u64 } else { 0 })
                    | (if p.attributes.is_reference() { 4u64 } else { 0 });
                let cc = p.containing_class.map(|c| c.0 as u64).unwrap_or(0);
                h = mix(h, 2);
                h = mix(h, p.underlying_type.0 as u64);
                h = mix(h, p.attributes.size() as u64);
                h = mix(h, pflags);
                h = mix(h, cc);
            }
            TypeData::Procedure(p) => {
                let rt = p.return_type.map(|r| r.0 as u64).unwrap_or(0);
                h = mix(h, 3);
                h = mix(h, rt);
                h = mix(h, p.attributes.calling_convention() as u64);
                h = mix(h, p.parameter_count as u64);
                h = mix(h, p.argument_list.0 as u64);
            }
            TypeData::MemberFunction(mf) => {
                let tpt = mf.this_pointer_type.map(|t| t.0 as u64).unwrap_or(0);
                h = mix(h, 4);
                h = mix(h, mf.return_type.0 as u64);
                h = mix(h, mf.class_type.0 as u64);
                h = mix(h, tpt);
                h = mix(h, mf.attributes.calling_convention() as u64);
                h = mix(h, mf.parameter_count as u64);
                h = mix(h, mf.argument_list.0 as u64);
                h = mix(h, mf.this_adjustment as u64);
            }
            TypeData::ArgumentList(al) => {
                h = mix(h, 5);
                h = mix(h, al.arguments.len() as u64);
                for a in al.arguments {
                    h = mix(h, a.0 as u64);
                }
            }
            TypeData::Array(arr) => {
                h = mix(h, 6);
                h = mix(h, arr.element_type.0 as u64);
                h = mix(h, arr.indexing_type.0 as u64);
                h = mix(h, arr.stride.unwrap_or(0) as u64);
                h = mix(h, arr.dimensions.len() as u64);
                for d in arr.dimensions {
                    h = mix(h, d as u64);
                }
            }
            TypeData::Bitfield(bf) => {
                h = mix(h, 7);
                h = mix(h, bf.underlying_type.0 as u64);
                h = mix(h, bf.length as u64);
                h = mix(h, bf.position as u64);
            }
            TypeData::Class(c) => {
                let ck = match c.kind {
                    ClassKind::Class => 1u64,
                    ClassKind::Struct => 2u64,
                    ClassKind::Interface => 3u64,
                };
                let fl = c.fields.map(|f| f.0 as u64).unwrap_or(0);
                let nb = c.name.as_bytes();
                h = mix(h, 8);
                h = mix(h, ck);
                h = mix(h, c.count as u64);
                h = mix(h, fl);
                h = mix(h, c.size);
                h = mix(h, nb.len() as u64);
                h = fold_bytes(h, nb);
                h = fold_opt_name(h, c.unique_name);
            }
            TypeData::Union(u) => {
                let nb = u.name.as_bytes();
                h = mix(h, 9);
                h = mix(h, u.count as u64);
                h = mix(h, u.fields.0 as u64);
                h = mix(h, u.size);
                h = mix(h, nb.len() as u64);
                h = fold_bytes(h, nb);
                h = fold_opt_name(h, u.unique_name);
            }
            TypeData::Enumeration(e) => {
                let nb = e.name.as_bytes();
                h = mix(h, 10);
                h = mix(h, e.count as u64);
                h = mix(h, e.underlying_type.0 as u64);
                h = mix(h, e.fields.0 as u64);
                h = mix(h, nb.len() as u64);
                h = fold_bytes(h, nb);
                h = fold_opt_name(h, e.unique_name);
            }
            TypeData::FieldList(fl) => {
                h = mix(h, 11);
                let mut fcnt: u64 = 0;
                for f in fl.fields {
                    match f {
                        TypeData::Member(m) => {
                            let nb = m.name.as_bytes();
                            h = mix(h, 1);
                            h = mix(h, m.attributes.access() as u64);
                            h = mix(h, m.field_type.0 as u64);
                            h = mix(h, m.offset);
                            h = mix(h, nb.len() as u64);
                            h = fold_bytes(h, nb);
                        }
                        TypeData::Enumerate(e) => {
                            let nb = e.name.as_bytes();
                            h = mix(h, 2);
                            h = mix(h, e.attributes.access() as u64);
                            h = mix(h, variant_to_u64(e.value));
                            h = mix(h, nb.len() as u64);
                            h = fold_bytes(h, nb);
                        }
                        TypeData::StaticMember(sm) => {
                            let nb = sm.name.as_bytes();
                            h = mix(h, 3);
                            h = mix(h, sm.attributes.access() as u64);
                            h = mix(h, sm.field_type.0 as u64);
                            h = mix(h, nb.len() as u64);
                            h = fold_bytes(h, nb);
                        }
                        TypeData::BaseClass(bc) => {
                            h = mix(h, 4);
                            h = mix(h, bc.attributes.access() as u64);
                            h = mix(h, bc.base_class.0 as u64);
                            h = mix(h, bc.offset as u64);
                        }
                        _ => return None,
                    }
                    fcnt += 1;
                }
                h = mix(h, fcnt);
            }
            _ => return None,
        }
        type_count += 1;
    }
    if type_count == 0 {
        return None;
    }
    h = mix(h, type_count);

    // 4. Stream 5 — Global Symbol Table (`dbi.symbol_records_stream`)
    let sym_table = pdb.global_symbols().ok()?;
    let mut syms = sym_table.iter();
    let mut sym_count: u64 = 0;
    while let Some(sr) = syms.next().ok()? {
        h = mix(h, sr.index().0 as u64);
        h = mix(h, sr.raw_kind() as u64);
        let sd = sr.parse().ok()?;
        match sd {
            SymbolData::Public(p) => {
                let fl = (if p.code { 1u64 } else { 0 })
                    | (if p.function { 2u64 } else { 0 })
                    | (if p.managed { 4u64 } else { 0 })
                    | (if p.msil { 8u64 } else { 0 });
                let nb = p.name.as_bytes();
                h = mix(h, 1);
                h = mix(h, fl);
                h = mix(h, p.offset.section as u64);
                h = mix(h, p.offset.offset as u64);
                h = mix(h, nb.len() as u64);
                h = fold_bytes(h, nb);
            }
            SymbolData::Data(d) => {
                let nb = d.name.as_bytes();
                h = mix(h, 2);
                h = mix(h, if d.global { 1 } else { 0 });
                h = mix(h, d.type_index.0 as u64);
                h = mix(h, d.offset.section as u64);
                h = mix(h, d.offset.offset as u64);
                h = mix(h, nb.len() as u64);
                h = fold_bytes(h, nb);
            }
            SymbolData::Procedure(p) => {
                let pf = (if p.flags.nofpo { 0x01u64 } else { 0 })
                    | (if p.flags.int { 0x02u64 } else { 0 })
                    | (if p.flags.far { 0x04u64 } else { 0 })
                    | (if p.flags.never { 0x08u64 } else { 0 })
                    | (if p.flags.notreached { 0x10u64 } else { 0 })
                    | (if p.flags.cust_call { 0x20u64 } else { 0 })
                    | (if p.flags.noinline { 0x40u64 } else { 0 })
                    | (if p.flags.optdbginfo { 0x80u64 } else { 0 });
                let nb = p.name.as_bytes();
                h = mix(h, 3);
                h = mix(h, if p.global { 1 } else { 0 });
                h = mix(h, p.len as u64);
                h = mix(h, p.dbg_start_offset as u64);
                h = mix(h, p.dbg_end_offset as u64);
                h = mix(h, p.type_index.0 as u64);
                h = mix(h, p.offset.section as u64);
                h = mix(h, p.offset.offset as u64);
                h = mix(h, pf);
                h = mix(h, nb.len() as u64);
                h = fold_bytes(h, nb);
            }
            SymbolData::UserDefinedType(u) => {
                let nb = u.name.as_bytes();
                h = mix(h, 4);
                h = mix(h, u.type_index.0 as u64);
                h = mix(h, nb.len() as u64);
                h = fold_bytes(h, nb);
            }
            SymbolData::Constant(c) => {
                let nb = c.name.as_bytes();
                h = mix(h, 5);
                h = mix(h, c.type_index.0 as u64);
                h = mix(h, variant_to_u64(c.value));
                h = mix(h, nb.len() as u64);
                h = fold_bytes(h, nb);
            }
            _ => return None,
        }
        sym_count += 1;
    }
    if sym_count == 0 {
        return None;
    }
    h = mix(h, sym_count);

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
        h = h
            .wrapping_mul(FNV_PRIME)
            ^ (payload ^ (seed as u64) ^ (i as u64));
    }
    h
}

use std::borrow::Cow;

use wasm_encoder::{
    BlockType, CodeSection, ConstExpr, DataCountSection, DataSection, ElementSection, Elements,
    EntityType, ExportKind, ExportSection, Function, FunctionSection, GlobalSection, GlobalType,
    HeapType, Ieee32, Ieee64, ImportSection, IndirectNameMap, MemArg, MemArgTarget, MemorySection,
    MemoryType, Module, NameMap, NameSection, ProducersField, ProducersSection, RefType,
    StartSection, TableSection, TableType, TypeSection, ValType,
};

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

const SHUFFLE_LANES: [u8; 16] = [0, 4, 8, 12, 1, 5, 9, 13, 2, 6, 10, 14, 3, 7, 11, 15];

#[inline]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(FNV_PRIME)
}

#[inline]
fn fold_bytes(mut h: u64, b: &[u8]) -> u64 {
    for &byte in b {
        h = (h ^ (byte as u64)).wrapping_mul(FNV_PRIME);
    }
    h
}

struct Reader<'a> {
    data: &'a [u8],
    pos: usize,
}

impl<'a> Reader<'a> {
    #[inline]
    fn u8(&mut self) -> Option<u8> {
        let b = *self.data.get(self.pos)?;
        self.pos += 1;
        Some(b)
    }

    #[inline]
    fn u16(&mut self) -> Option<u16> {
        let s = self.data.get(self.pos..self.pos + 2)?;
        self.pos += 2;
        Some(u16::from_le_bytes([s[0], s[1]]))
    }

    #[inline]
    fn i16_as_i32(&mut self) -> Option<i32> {
        Some(self.u16()? as i16 as i32)
    }

    #[inline]
    fn u32(&mut self) -> Option<u32> {
        let s = self.data.get(self.pos..self.pos + 4)?;
        self.pos += 4;
        Some(u32::from_le_bytes([s[0], s[1], s[2], s[3]]))
    }

    #[inline]
    fn i32(&mut self) -> Option<i32> {
        Some(self.u32()? as i32)
    }

    #[inline]
    fn u64(&mut self) -> Option<u64> {
        let s = self.data.get(self.pos..self.pos + 8)?;
        self.pos += 8;
        Some(u64::from_le_bytes([
            s[0], s[1], s[2], s[3], s[4], s[5], s[6], s[7],
        ]))
    }

    #[inline]
    fn i64(&mut self) -> Option<i64> {
        Some(self.u64()? as i64)
    }

    #[inline]
    fn slice(&mut self, n: usize) -> Option<&'a [u8]> {
        let s = self.data.get(self.pos..self.pos + n)?;
        self.pos += n;
        Some(s)
    }

    #[inline]
    fn str8(&mut self) -> Option<&'a str> {
        let n = self.u8()? as usize;
        let s = self.slice(n)?;
        core::str::from_utf8(s).ok()
    }
}

#[inline]
fn decode_vt(code: u8) -> Option<ValType> {
    Some(match code {
        0 => ValType::I32,
        1 => ValType::I64,
        2 => ValType::F32,
        3 => ValType::F64,
        4 => ValType::V128,
        5 => ValType::FUNCREF,
        6 => ValType::EXTERNREF,
        _ => return None,
    })
}

#[inline]
fn memarg(offset: u64, align: u32) -> MemArg {
    MemArg {
        offset,
        align,
        target: MemArgTarget::Memory(0),
        ordering: None,
    }
}

#[inline]
fn seed_to_f64_bits(seed: u32) -> u64 {
    let s = seed as u64;
    let exp = 0x3f0u64 + (s & 0x1f);
    let mant = ((s >> 5) & 0x07ff_ffff) << 25;
    (exp << 52) | mant
}

#[inline]
fn seed_to_v128(seed: u32) -> i128 {
    let s = seed as u64;
    let lo = s.wrapping_mul(0x9e37_79b9_7f4a_7c15);
    let hi = (s ^ 0x5bf0_3635).wrapping_mul(0xbf58_476d_1ce4_e5b9);
    ((lo as u128) | ((hi as u128) << 64)) as i128
}

fn read_name_map(r: &mut Reader<'_>, count: u32) -> Option<NameMap> {
    let mut nm = NameMap::new();
    for _ in 0..count {
        let idx = r.u32()?;
        let name = r.str8()?;
        nm.append(idx, name);
    }
    Some(nm)
}

fn one_call_inner(data: &[u8]) -> Option<u64> {
    let mut r = Reader { data, pos: 0 };
    if r.slice(4)? != b"WENC" {
        return None;
    }
    if r.u16()? != 1 {
        return None;
    }
    let mod_count = r.u16()?;
    if mod_count == 0 {
        return None;
    }
    let _reserved = r.u32()?;

    let mut params_buf: Vec<ValType> = Vec::with_capacity(8);
    let mut results_buf: Vec<ValType> = Vec::with_capacity(8);
    let mut fn_types: Vec<u32> = Vec::with_capacity(32);
    let mut elem_idxs: Vec<u32> = Vec::with_capacity(16);
    let mut loc_types: Vec<ValType> = Vec::with_capacity(16);

    let mut h: u64 = FNV_OFFSET;
    let mut total_wasm_bytes: u64 = 0;

    for _ in 0..mod_count {
        let mut module = Module::new();
        let mod_name = r.str8()?;

        // 1. TypeSection
        let type_count = r.u16()?;
        let mut types = TypeSection::new();
        for _ in 0..type_count {
            params_buf.clear();
            let np = r.u8()?;
            for _ in 0..np {
                params_buf.push(decode_vt(r.u8()?)?);
            }
            results_buf.clear();
            let nr = r.u8()?;
            for _ in 0..nr {
                results_buf.push(decode_vt(r.u8()?)?);
            }
            types
                .ty()
                .function(params_buf.iter().copied(), results_buf.iter().copied());
        }
        module.section(&types);

        // 2. ImportSection
        let imp_count = r.u16()?;
        let mut imports = ImportSection::new();
        for _ in 0..imp_count {
            let mn = r.str8()?;
            let nn = r.str8()?;
            let kind = r.u8()?;
            match kind {
                0 => {
                    imports.import(mn, nn, EntityType::Function(r.u32()?));
                }
                1 => {
                    let min_p = r.u32()? as u64;
                    let has_max = r.u8()? != 0;
                    let max_p = r.u32()? as u64;
                    imports.import(
                        mn,
                        nn,
                        MemoryType {
                            minimum: min_p,
                            maximum: if has_max { Some(max_p) } else { None },
                            memory64: false,
                            shared: false,
                            page_size_log2: None,
                        },
                    );
                }
                2 => {
                    let min_e = r.u32()? as u64;
                    let has_max = r.u8()? != 0;
                    let max_e = r.u32()? as u64;
                    imports.import(
                        mn,
                        nn,
                        TableType {
                            element_type: RefType::FUNCREF,
                            table64: false,
                            minimum: min_e,
                            maximum: if has_max { Some(max_e) } else { None },
                            shared: false,
                        },
                    );
                }
                3 => {
                    let vt = decode_vt(r.u8()?)?;
                    let mutable = r.u8()? != 0;
                    imports.import(
                        mn,
                        nn,
                        GlobalType {
                            val_type: vt,
                            mutable,
                            shared: false,
                        },
                    );
                }
                _ => return None,
            }
        }
        if !imports.is_empty() {
            module.section(&imports);
        }

        // 3. FunctionSection
        let func_count = r.u16()?;
        fn_types.clear();
        let mut funcs = FunctionSection::new();
        for _ in 0..func_count {
            let fty = r.u32()?;
            fn_types.push(fty);
            funcs.function(fty);
        }
        module.section(&funcs);

        // 4. TableSection
        let tbl_count = r.u8()?;
        let mut tables = TableSection::new();
        for _ in 0..tbl_count {
            let ek = r.u8()?;
            let min_e = r.u32()? as u64;
            let has_max = r.u8()? != 0;
            let max_e = r.u32()? as u64;
            tables.table(TableType {
                element_type: if ek == 0 {
                    RefType::FUNCREF
                } else {
                    RefType::EXTERNREF
                },
                table64: false,
                minimum: min_e,
                maximum: if has_max { Some(max_e) } else { None },
                shared: false,
            });
        }
        if !tables.is_empty() {
            module.section(&tables);
        }

        // 5. MemorySection
        let mem_count = r.u8()?;
        let mut mems = MemorySection::new();
        for _ in 0..mem_count {
            let min_p = r.u32()? as u64;
            let has_max = r.u8()? != 0;
            let max_p = r.u32()? as u64;
            mems.memory(MemoryType {
                minimum: min_p,
                maximum: if has_max { Some(max_p) } else { None },
                memory64: false,
                shared: false,
                page_size_log2: None,
            });
        }
        if !mems.is_empty() {
            module.section(&mems);
        }

        // 6. GlobalSection
        let glob_count = r.u16()?;
        let mut globals = GlobalSection::new();
        for _ in 0..glob_count {
            let vt = decode_vt(r.u8()?)?;
            let mutable = r.u8()? != 0;
            let ik = r.u8()?;
            let init = match ik {
                0 => ConstExpr::i32_const(r.i32()?),
                1 => ConstExpr::i64_const(r.i64()?),
                2 => ConstExpr::f32_const(Ieee32::new(r.u32()?)),
                3 => ConstExpr::f64_const(Ieee64::new(r.u64()?)),
                4 => {
                    let lo = r.u64()?;
                    let hi = r.u64()?;
                    ConstExpr::v128_const(((lo as u128) | ((hi as u128) << 64)) as i128)
                }
                5 => ConstExpr::ref_null(HeapType::FUNC),
                6 => ConstExpr::global_get(r.u32()?),
                _ => return None,
            };
            globals.global(
                GlobalType {
                    val_type: vt,
                    mutable,
                    shared: false,
                },
                &init,
            );
        }
        if !globals.is_empty() {
            module.section(&globals);
        }

        // 7. ExportSection
        let exp_count = r.u16()?;
        let mut exports = ExportSection::new();
        for _ in 0..exp_count {
            let ename = r.str8()?;
            let ek = match r.u8()? {
                0 => ExportKind::Func,
                1 => ExportKind::Table,
                2 => ExportKind::Memory,
                3 => ExportKind::Global,
                _ => return None,
            };
            let idx = r.u32()?;
            exports.export(ename, ek, idx);
        }
        if !exports.is_empty() {
            module.section(&exports);
        }

        // 8. StartSection
        if r.u8()? != 0 {
            module.section(&StartSection {
                function_index: r.u32()?,
            });
        }

        // 9. ElementSection
        let elem_count = r.u8()?;
        let mut elems = ElementSection::new();
        for _ in 0..elem_count {
            let mode = r.u8()?;
            match mode {
                0 => {
                    let off = r.i32()?;
                    let cnt = r.u16()?;
                    elem_idxs.clear();
                    for _ in 0..cnt {
                        elem_idxs.push(r.u32()?);
                    }
                    elems.active(
                        None,
                        &ConstExpr::i32_const(off),
                        Elements::Functions(Cow::Borrowed(&elem_idxs)),
                    );
                }
                1 => {
                    let cnt = r.u16()?;
                    elem_idxs.clear();
                    for _ in 0..cnt {
                        elem_idxs.push(r.u32()?);
                    }
                    elems.passive(Elements::Functions(Cow::Borrowed(&elem_idxs)));
                }
                2 => {
                    let cnt = r.u16()?;
                    elem_idxs.clear();
                    for _ in 0..cnt {
                        elem_idxs.push(r.u32()?);
                    }
                    elems.declared(Elements::Functions(Cow::Borrowed(&elem_idxs)));
                }
                3 => {
                    let tbl = r.u32()?;
                    let off = r.i32()?;
                    let cnt = r.u16()?;
                    elem_idxs.clear();
                    for _ in 0..cnt {
                        elem_idxs.push(r.u32()?);
                    }
                    elems.active(
                        Some(tbl),
                        &ConstExpr::i32_const(off),
                        Elements::Functions(Cow::Borrowed(&elem_idxs)),
                    );
                }
                _ => return None,
            }
        }
        if !elems.is_empty() {
            module.section(&elems);
        }

        // 10. DataCount flag
        let emit_data_count = r.u8()?;

        // 11. CodeSection
        let mut code = CodeSection::new();
        for cfi in 0..func_count as usize {
            let nloc = r.u8()?;
            loc_types.clear();
            for _ in 0..nloc {
                loc_types.push(decode_vt(r.u8()?)?);
            }
            let mut func = Function::new_with_locals_types(loc_types.iter().copied());
            let mut sink = func.instructions();

            let op_count = r.u16()?;
            for _ in 0..op_count {
                match r.u8()? {
                    0x01 => {
                        let dst = r.u8()? as u32;
                        let lhs = r.u8()? as u32;
                        let rhs = r.u8()? as u32;
                        let alu = r.u8()?;
                        let imm = r.i32()?;
                        sink.local_get(lhs).local_get(rhs);
                        match alu {
                            0 => { sink.i32_add(); }
                            1 => { sink.i32_sub(); }
                            2 => { sink.i32_mul(); }
                            3 => { sink.i32_and(); }
                            4 => { sink.i32_or(); }
                            5 => { sink.i32_xor(); }
                            6 => { sink.i32_shl(); }
                            7 => { sink.i32_shr_u(); }
                            8 => { sink.i32_shr_s(); }
                            9 => { sink.i32_rotl(); }
                            10 => { sink.i32_rotr(); }
                            _ => return None,
                        }
                        sink.i32_const(imm).i32_xor().local_set(dst);
                    }
                    0x02 => {
                        let dst = r.u8()? as u32;
                        let src = r.u8()? as u32;
                        let k = r.u8()?;
                        sink.local_get(src);
                        match k {
                            0 => { sink.i32_clz(); }
                            1 => { sink.i32_ctz(); }
                            2 => { sink.i32_popcnt(); }
                            3 => { sink.i32_extend8_s(); }
                            4 => { sink.i32_extend16_s(); }
                            _ => return None,
                        }
                        sink.local_set(dst);
                    }
                    0x03 => {
                        let dst = r.u8()? as u32;
                        let lhs = r.u8()? as u32;
                        let rhs = r.u8()? as u32;
                        let alu = r.u8()?;
                        let imm = r.i64()?;
                        sink.local_get(lhs).local_get(rhs);
                        match alu {
                            0 => { sink.i64_add(); }
                            1 => { sink.i64_sub(); }
                            2 => { sink.i64_mul(); }
                            3 => { sink.i64_and(); }
                            4 => { sink.i64_or(); }
                            5 => { sink.i64_xor(); }
                            6 => { sink.i64_rotl(); }
                            7 => { sink.i64_rotr(); }
                            _ => return None,
                        }
                        sink.i64_const(imm).i64_add().local_set(dst);
                    }
                    0x04 => {
                        let i64_dst = r.u8()? as u32;
                        let i32_src = r.u8()? as u32;
                        let i32_dst = r.u8()? as u32;
                        sink.local_get(i32_src)
                            .i64_extend_i32_u()
                            .local_get(i64_dst)
                            .i64_xor()
                            .i64_extend32_s()
                            .local_tee(i64_dst)
                            .i32_wrap_i64()
                            .local_set(i32_dst);
                    }
                    0x05 => {
                        let dst = r.u8()? as u32;
                        let lhs = r.u8()? as u32;
                        let rhs = r.u8()? as u32;
                        let fop = r.u8()?;
                        let seed = r.u32()?;
                        sink.local_get(lhs).local_get(rhs);
                        match fop {
                            0 => { sink.f64_add(); }
                            1 => { sink.f64_sub(); }
                            2 => { sink.f64_mul(); }
                            3 => { sink.f64_div(); }
                            4 => { sink.f64_min(); }
                            5 => { sink.f64_max(); }
                            6 => { sink.f64_copysign(); }
                            _ => return None,
                        }
                        sink.f64_const(Ieee64::new(seed_to_f64_bits(seed)))
                            .f64_add()
                            .f64_abs()
                            .local_set(dst);
                    }
                    0x06 => {
                        let i32_dst = r.u8()? as u32;
                        let f64_src = r.u8()? as u32;
                        let i64_dst = r.u8()? as u32;
                        let is_signed = r.u8()? != 0;
                        sink.local_get(f64_src);
                        if is_signed {
                            sink.i32_trunc_sat_f64_s();
                        } else {
                            sink.i32_trunc_sat_f64_u();
                        }
                        sink.local_set(i32_dst).local_get(f64_src);
                        if is_signed {
                            sink.i64_trunc_sat_f64_s();
                        } else {
                            sink.i64_trunc_sat_f64_u();
                        }
                        sink.local_set(i64_dst);
                    }
                    0x07 => {
                        let addr = r.u8()? as u32;
                        let val = r.u8()? as u32;
                        let off = r.u16()? as u64;
                        let sub = r.u8()?;
                        sink.local_get(addr)
                            .i32_const(1023)
                            .i32_and()
                            .local_tee(addr);
                        match sub {
                            0 => { sink.i32_load(memarg(off, 2)); }
                            1 => { sink.i32_load8_u(memarg(off, 0)); }
                            2 => { sink.i32_load8_s(memarg(off, 0)); }
                            3 => { sink.i32_load16_u(memarg(off, 1)); }
                            4 => { sink.i32_load16_s(memarg(off, 1)); }
                            _ => return None,
                        }
                        sink.local_get(val)
                            .i32_add()
                            .local_set(val)
                            .local_get(addr)
                            .local_get(val);
                        match sub {
                            0 => { sink.i32_store(memarg(off, 2)); }
                            1 | 2 => { sink.i32_store8(memarg(off, 0)); }
                            3 | 4 => { sink.i32_store16(memarg(off, 1)); }
                            _ => return None,
                        }
                    }
                    0x08 => {
                        let addr = r.u8()? as u32;
                        let i64_loc = r.u8()? as u32;
                        let f64_loc = r.u8()? as u32;
                        let off = r.u16()? as u64;
                        sink.local_get(addr)
                            .i64_load(memarg(off, 3))
                            .local_get(i64_loc)
                            .i64_xor()
                            .local_set(i64_loc)
                            .local_get(addr)
                            .local_get(f64_loc)
                            .f64_store(memarg(off + 8, 3));
                    }
                    0x09 => {
                        let ctr = r.u8()? as u32;
                        let acc = r.u8()? as u32;
                        let lim = r.u8()? as i32;
                        let step = r.u8()? as i32;
                        let mul_k = r.u8()? as i32;
                        sink.i32_const(0)
                            .local_set(ctr)
                            .block(BlockType::Empty)
                            .loop_(BlockType::Empty)
                            .local_get(ctr)
                            .i32_const(lim)
                            .i32_ge_u()
                            .br_if(1)
                            .local_get(acc)
                            .i32_const(mul_k)
                            .i32_mul()
                            .local_get(ctr)
                            .i32_xor()
                            .local_set(acc)
                            .local_get(ctr)
                            .i32_const(step)
                            .i32_add()
                            .local_set(ctr)
                            .br(0)
                            .end()
                            .end();
                    }
                    0x0A => {
                        let cond = r.u8()? as u32;
                        let res = r.u8()? as u32;
                        let thr = r.i16_as_i32()?;
                        let tk = r.i16_as_i32()?;
                        let ek = r.i16_as_i32()?;
                        sink.local_get(cond)
                            .i32_const(thr)
                            .i32_lt_s()
                            .if_(BlockType::Result(ValType::I32))
                            .local_get(res)
                            .i32_const(tk)
                            .i32_add()
                            .else_()
                            .local_get(res)
                            .i32_const(ek)
                            .i32_sub()
                            .end()
                            .local_set(res);
                    }
                    0x0B => {
                        let sel = r.u8()? as u32;
                        let acc = r.u8()? as u32;
                        let k0 = r.i16_as_i32()?;
                        let k1 = r.i16_as_i32()?;
                        let k2 = r.i16_as_i32()?;
                        let k3 = r.i16_as_i32()?;
                        sink.block(BlockType::Result(ValType::I32))
                            .block(BlockType::Empty)
                            .block(BlockType::Empty)
                            .block(BlockType::Empty)
                            .local_get(sel)
                            .i32_const(3)
                            .i32_and()
                            .br_table([0u32, 1u32, 2u32], 2u32)
                            .end()
                            .local_get(acc)
                            .i32_const(k0)
                            .i32_add()
                            .br(2)
                            .end()
                            .local_get(acc)
                            .i32_const(k1)
                            .i32_sub()
                            .br(1)
                            .end()
                            .local_get(acc)
                            .i32_const(k2)
                            .i32_xor()
                            .i32_const(k3)
                            .i32_add()
                            .end()
                            .local_set(acc);
                    }
                    0x0C => {
                        let fn_idx = r.u16()? as u32;
                        let arg = r.u8()? as u32;
                        let dst = r.u8()? as u32;
                        sink.local_get(arg)
                            .call(fn_idx)
                            .local_get(dst)
                            .i32_add()
                            .local_set(dst);
                    }
                    0x0D => {
                        let ty_idx = r.u8()? as u32;
                        let tb_idx = r.u8()? as u32;
                        let arg = r.u8()? as u32;
                        let slot = r.u8()? as u32;
                        let dst = r.u8()? as u32;
                        // Note: InstructionSink::call_indirect takes (table_index, type_index)
                        // and encodes [0x11, type_index, table_index].
                        sink.local_get(arg)
                            .local_get(slot)
                            .i32_const(3)
                            .i32_and()
                            .call_indirect(tb_idx, ty_idx)
                            .local_get(dst)
                            .i32_xor()
                            .local_set(dst);
                    }
                    0x0E => {
                        let dst_off = r.u16()? as i32;
                        let src_off = r.u16()? as i32;
                        let len = r.u8()? as i32;
                        let fill_b = r.u8()? as i32;
                        sink.i32_const(dst_off)
                            .i32_const(src_off)
                            .i32_const(len)
                            .memory_copy(0, 0)
                            .i32_const(dst_off)
                            .i32_const(fill_b)
                            .i32_const(len)
                            .memory_fill(0);
                    }
                    0x0F => {
                        let vd = r.u8()? as u32;
                        let va = r.u8()? as u32;
                        let vb = r.u8()? as u32;
                        let i32_l = r.u8()? as u32;
                        let seed = r.u32()?;
                        let lane = r.u8()?;
                        sink.v128_const(seed_to_v128(seed))
                            .local_set(va)
                            .local_get(i32_l)
                            .i32x4_splat()
                            .local_set(vb)
                            .local_get(va)
                            .local_get(vb)
                            .i32x4_add()
                            .local_get(va)
                            .i32x4_mul()
                            .local_get(vb)
                            .v128_xor()
                            .local_get(va)
                            .i32x4_sub()
                            .local_get(vb)
                            .v128_and()
                            .local_get(va)
                            .v128_or()
                            .local_tee(vd)
                            .i32x4_extract_lane(lane)
                            .local_get(i32_l)
                            .i32_add()
                            .local_set(i32_l);
                    }
                    0x10 => {
                        let vd = r.u8()? as u32;
                        let va = r.u8()? as u32;
                        let vb = r.u8()? as u32;
                        let mem_off = r.u16()? as i32;
                        sink.i32_const(mem_off)
                            .v128_load(memarg(0, 4))
                            .local_set(va)
                            .local_get(va)
                            .local_get(vb)
                            .f32x4_add()
                            .local_get(va)
                            .f32x4_mul()
                            .local_get(vb)
                            .i8x16_swizzle()
                            .local_get(va)
                            .i8x16_shuffle(SHUFFLE_LANES)
                            .v128_not()
                            .local_tee(vd)
                            .local_get(vb)
                            .i8x16_shuffle(SHUFFLE_LANES)
                            .local_get(va)
                            .f32x4_add()
                            .local_set(vd)
                            .i32_const(mem_off)
                            .local_get(vd)
                            .v128_store(memarg(16, 4));
                    }
                    0x11 => {
                        let g_idx = r.u8()? as u32;
                        let la = r.u8()? as u32;
                        let lb = r.u8()? as u32;
                        let lc = r.u8()? as u32;
                        sink.local_get(la)
                            .local_get(lb)
                            .local_get(lc)
                            .typed_select(ValType::I32)
                            .global_get(g_idx)
                            .i32_add()
                            .global_set(g_idx);
                    }
                    0x12 => {
                        let ref_loc = r.u8()? as u32;
                        let fn_idx = r.u16()? as u32;
                        let dst = r.u8()? as u32;
                        sink.ref_func(fn_idx)
                            .local_tee(ref_loc)
                            .ref_is_null()
                            .table_size(0)
                            .i32_add()
                            .local_get(dst)
                            .i32_xor()
                            .local_set(dst);
                    }
                    0x13 => {
                        let seg_idx = r.u8()? as u32;
                        let dst_off = r.u16()? as i32;
                        let len = r.u8()? as i32;
                        sink.i32_const(dst_off)
                            .i32_const(0)
                            .i32_const(len)
                            .memory_init(0, seg_idx);
                    }
                    0x14 => {
                        sink.call(r.u32()?);
                    }
                    _ => return None,
                }
            }

            if fn_types[cfi] != 2 {
                sink.local_get(2);
            }
            sink.end();
            code.function(&func);
        }

        // 12. DataSection
        let data_count = r.u8()?;
        let mut data_sec = DataSection::new();
        for _ in 0..data_count {
            let mode = r.u8()?;
            if mode == 0 {
                let off = r.i32()?;
                let dlen = r.u16()? as usize;
                let seg = r.slice(dlen)?;
                data_sec.active(0, &ConstExpr::i32_const(off), seg.iter().copied());
            } else {
                let dlen = r.u16()? as usize;
                let seg = r.slice(dlen)?;
                data_sec.passive(seg.iter().copied());
            }
        }

        if emit_data_count != 0 {
            module.section(&DataCountSection {
                count: data_count as u32,
            });
        }
        module.section(&code);
        if !data_sec.is_empty() {
            module.section(&data_sec);
        }

        // 13. Custom "name" section
        if r.u8()? != 0 {
            let mut ns = NameSection::new();
            ns.module(mod_name);

            let fn_cnt = r.u16()? as u32;
            let fn_names = read_name_map(&mut r, fn_cnt)?;
            ns.functions(&fn_names);

            let mut loc_names = IndirectNameMap::new();
            let lfn_cnt = r.u8()?;
            for _ in 0..lfn_cnt {
                let fidx = r.u32()?;
                let lcnt = r.u8()? as u32;
                let inner = read_name_map(&mut r, lcnt)?;
                loc_names.append(fidx, &inner);
            }
            ns.locals(&loc_names);

            let gcnt = r.u8()? as u32;
            let glob_names = read_name_map(&mut r, gcnt)?;
            let mcnt = r.u8()? as u32;
            let mem_names = read_name_map(&mut r, mcnt)?;
            let tcnt = r.u8()? as u32;
            let tbl_names = read_name_map(&mut r, tcnt)?;
            let dcnt = r.u8()? as u32;
            let data_names = read_name_map(&mut r, dcnt)?;

            ns.tables(&tbl_names);
            ns.memories(&mem_names);
            ns.globals(&glob_names);
            ns.data(&data_names);
            module.section(&ns);
        }

        // 14. Custom "producers" section
        if r.u8()? != 0 {
            let tool = r.str8()?;
            let pver = r.str8()?;
            let mut pf = ProducersField::new();
            pf.value(tool, pver);
            let mut ps = ProducersSection::new();
            ps.field("processed-by", &pf);
            module.section(&ps);
        }

        let wasm = module.as_slice();
        h = mix(h, wasm.len() as u64);
        h = fold_bytes(h, wasm);
        total_wasm_bytes += wasm.len() as u64;
    }

    if r.pos != data.len() {
        return None;
    }
    h = mix(h, total_wasm_bytes);
    Some(mix(h, mod_count as u64))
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

use wasmparser::{FuncValidatorAllocations, Parser, Payload, ValidPayload, Validator, WasmFeatures};

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;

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

fn process_module(mut h: u64, wasm: &[u8]) -> Option<u64> {
    let mut parser = Parser::new(0);
    parser.set_features(WasmFeatures::WASM2);
    let mut validator = Validator::new_with_features(WasmFeatures::WASM2);

    let mut type_count: u64 = 0;
    let mut import_count: u64 = 0;
    let mut func_count: u64 = 0;
    let mut table_count: u64 = 0;
    let mut memory_count: u64 = 0;
    let mut global_count: u64 = 0;
    let mut export_count: u64 = 0;
    let mut export_names: Vec<&str> = Vec::new();
    let mut elem_count: u64 = 0;
    let mut data_count: u64 = 0;
    let mut custom_count: u64 = 0;
    let mut funcs_to_validate = Vec::new();
    let mut saw_end = false;

    for payload in parser.parse_all(wasm) {
        let payload = payload.ok()?;
        match validator.payload(&payload).ok()? {
            ValidPayload::Func(func_to_validate, body) => {
                funcs_to_validate.push((func_to_validate, body));
            }
            ValidPayload::End(_) => {
                saw_end = true;
            }
            _ => {}
        }
        match payload {
            Payload::TypeSection(reader) => {
                type_count += reader.count() as u64;
            }
            Payload::ImportSection(reader) => {
                import_count += reader.count() as u64;
            }
            Payload::FunctionSection(reader) => {
                func_count += reader.count() as u64;
            }
            Payload::TableSection(reader) => {
                table_count += reader.count() as u64;
            }
            Payload::MemorySection(reader) => {
                memory_count += reader.count() as u64;
            }
            Payload::GlobalSection(reader) => {
                global_count += reader.count() as u64;
            }
            Payload::ExportSection(reader) => {
                export_count += reader.count() as u64;
                export_names.reserve(reader.count() as usize);
                for exp in reader {
                    let exp = exp.ok()?;
                    export_names.push(exp.name);
                }
            }
            Payload::ElementSection(reader) => {
                elem_count += reader.count() as u64;
            }
            Payload::DataSection(reader) => {
                data_count += reader.count() as u64;
            }
            Payload::CustomSection(_) => {
                custom_count += 1;
            }
            _ => {}
        }
    }

    if !saw_end {
        return None;
    }

    let mut total_ops: u64 = 0;
    let mut allocs = FuncValidatorAllocations::default();
    for (func_to_validate, body) in funcs_to_validate {
        let mut fv = func_to_validate.into_validator(allocs);
        let mut reader = body.get_binary_reader();
        reader.set_features(WasmFeatures::WASM2);
        fv.read_locals(&mut reader).ok()?;
        while !reader.eof() {
            let pos = reader.original_position();
            let mut visitor = fv.visitor(pos);
            reader.visit_operator(&mut visitor).ok()?.ok()?;
            total_ops += 1;
        }
        let end_pos = reader.original_position();
        reader.finish_expression(&fv.visitor(end_pos)).ok()?;
        allocs = fv.into_allocations();
    }

    h = mix(h, type_count);
    h = mix(h, import_count);
    h = mix(h, func_count);
    h = mix(h, table_count);
    h = mix(h, memory_count);
    h = mix(h, global_count);
    h = mix(h, export_count);
    for name in export_names {
        let nb = name.as_bytes();
        h = mix(h, nb.len() as u64);
        h = fold_bytes(h, nb);
    }
    h = mix(h, elem_count);
    h = mix(h, data_count);
    h = mix(h, custom_count);
    h = mix(h, total_ops);
    Some(h)
}

pub fn one_call(data: &[u8]) -> u64 {
    let n = data.len();
    if n < 4 {
        return REJECTED;
    }
    let mut h = FNV_OFFSET;
    let mut mod_count: u64 = 0;
    let mut pos: usize = 0;
    while pos < n {
        if pos + 4 > n {
            return REJECTED;
        }
        let mod_len = u32::from_le_bytes([data[pos], data[pos + 1], data[pos + 2], data[pos + 3]]) as usize;
        pos += 4;
        if mod_len == 0 || pos + mod_len > n {
            return REJECTED;
        }
        let mod_bytes = &data[pos..pos + mod_len];
        pos += mod_len;

        match process_module(h, mod_bytes) {
            Some(next_h) => h = next_h,
            None => return REJECTED,
        }
        mod_count += 1;
    }
    if mod_count == 0 {
        return REJECTED;
    }
    mix(h, mod_count)
}

pub fn run_kernel(data: &[u8], seed: u32, iters: u32) -> u64 {
    let mut h: u64 = 0;
    let seed64 = seed as u64;
    for i in 0..(iters as u64) {
        let payload = one_call(data);
        if payload == REJECTED {
            return REJECTED;
        }
        h = h.wrapping_mul(FNV_PRIME) ^ (payload ^ seed64 ^ i);
    }
    h
}

use wasmi::{CompilationMode, Config, Engine, Instance, Module, Store};

const FNV_PRIME: u64 = 0x0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const REJECTED: u64 = 0xdead_beef_dead_beef;
const FUEL_BUDGET: u64 = 10_000_000;

#[inline]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(FNV_PRIME)
}

#[inline]
fn fold_bytes(mut h: u64, bs: &[u8]) -> u64 {
    for &b in bs {
        h = (h ^ (b as u64)).wrapping_mul(FNV_PRIME);
    }
    h
}

pub fn one_call(data: &[u8]) -> u64 {
    let n = data.len();
    if n < 8 || &data[0..4] != b"WSM1" {
        return REJECTED;
    }

    let n_modules = u32::from_le_bytes([data[4], data[5], data[6], data[7]]) as usize;
    if n_modules == 0 {
        return REJECTED;
    }

    let mut config = Config::default();
    config.consume_fuel(true);
    config.compilation_mode(CompilationMode::Eager);
    let engine = Engine::new(&config);

    let mut pos = 8usize;
    let mut h = mix(FNV_OFFSET, n_modules as u64);
    let mut total_calls: u64 = 0;
    let mut total_mem_bytes: u64 = 0;

    for _ in 0..n_modules {
        if pos + 4 > n {
            return REJECTED;
        }
        let wasm_len =
            u32::from_le_bytes([data[pos], data[pos + 1], data[pos + 2], data[pos + 3]]) as usize;
        pos += 4;
        if wasm_len < 8 || wasm_len > n - pos {
            return REJECTED;
        }
        let wasm_bytes = &data[pos..pos + wasm_len];
        pos += wasm_len;

        let module = match Module::new(&engine, wasm_bytes) {
            Ok(m) => m,
            Err(_) => return REJECTED,
        };
        let mut store = Store::new(&engine, ());
        if store.set_fuel(FUEL_BUDGET).is_err() {
            return REJECTED;
        }
        let inst = match Instance::new(&mut store, &module, &[]) {
            Ok(i) => i,
            Err(_) => return REJECTED,
        };

        h = mix(h, wasm_len as u64);

        if pos + 2 > n {
            return REJECTED;
        }
        let n_calls = u16::from_le_bytes([data[pos], data[pos + 1]]) as usize;
        pos += 2;
        if n_calls == 0 {
            return REJECTED;
        }
        h = mix(h, n_calls as u64);

        for _ in 0..n_calls {
            if pos + 3 > n {
                return REJECTED;
            }
            let sig_kind = data[pos];
            let name_len = u16::from_le_bytes([data[pos + 1], data[pos + 2]]) as usize;
            pos += 3;
            if name_len == 0 || name_len > n - pos {
                return REJECTED;
            }
            let name = match core::str::from_utf8(&data[pos..pos + name_len]) {
                Ok(s) => s,
                Err(_) => return REJECTED,
            };
            pos += name_len;

            match sig_kind {
                1 => {
                    if pos + 4 > n {
                        return REJECTED;
                    }
                    let arg = i32::from_le_bytes([
                        data[pos],
                        data[pos + 1],
                        data[pos + 2],
                        data[pos + 3],
                    ]);
                    pos += 4;
                    let func = match inst.get_typed_func::<i32, i32>(&store, name) {
                        Ok(f) => f,
                        Err(_) => return REJECTED,
                    };
                    let res = match func.call(&mut store, arg) {
                        Ok(v) => v,
                        Err(_) => return REJECTED,
                    };
                    h = mix(h, (res as u32) as u64);
                }
                2 => {
                    if pos + 4 > n {
                        return REJECTED;
                    }
                    let arg = i32::from_le_bytes([
                        data[pos],
                        data[pos + 1],
                        data[pos + 2],
                        data[pos + 3],
                    ]);
                    pos += 4;
                    let func = match inst.get_typed_func::<i32, i64>(&store, name) {
                        Ok(f) => f,
                        Err(_) => return REJECTED,
                    };
                    let res = match func.call(&mut store, arg) {
                        Ok(v) => v,
                        Err(_) => return REJECTED,
                    };
                    h = mix(h, res as u64);
                }
                3 => {
                    if pos + 8 > n {
                        return REJECTED;
                    }
                    let arg = i64::from_le_bytes([
                        data[pos],
                        data[pos + 1],
                        data[pos + 2],
                        data[pos + 3],
                        data[pos + 4],
                        data[pos + 5],
                        data[pos + 6],
                        data[pos + 7],
                    ]);
                    pos += 8;
                    let func = match inst.get_typed_func::<i64, i64>(&store, name) {
                        Ok(f) => f,
                        Err(_) => return REJECTED,
                    };
                    let res = match func.call(&mut store, arg) {
                        Ok(v) => v,
                        Err(_) => return REJECTED,
                    };
                    h = mix(h, res as u64);
                }
                _ => return REJECTED,
            }
            total_calls += 1;
        }

        if pos + 8 > n {
            return REJECTED;
        }
        let mem_off =
            u32::from_le_bytes([data[pos], data[pos + 1], data[pos + 2], data[pos + 3]]) as usize;
        let mem_len =
            u32::from_le_bytes([data[pos + 4], data[pos + 5], data[pos + 6], data[pos + 7]])
                as usize;
        pos += 8;

        if mem_len > 0 {
            let Some(mem) = inst.get_memory(&store, "memory") else {
                return REJECTED;
            };
            let mem_data = mem.data(&store);
            if mem_off > mem_data.len() || mem_len > mem_data.len() - mem_off {
                return REJECTED;
            }
            h = mix(h, mem_len as u64);
            h = fold_bytes(h, &mem_data[mem_off..mem_off + mem_len]);
            total_mem_bytes += mem_len as u64;
        }
    }

    if pos != n {
        return REJECTED;
    }

    mix(mix(h, total_calls), total_mem_bytes)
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

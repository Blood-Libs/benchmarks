pub mod kernel;

use std::alloc::{alloc, dealloc, Layout};

#[cfg(target_arch = "wasm32")]
fn wasm_getrandom_unsupported(_buf: &mut [u8]) -> Result<(), getrandom::Error> {
    Err(getrandom::Error::UNSUPPORTED)
}

#[cfg(target_arch = "wasm32")]
getrandom::register_custom_getrandom!(wasm_getrandom_unsupported);

#[no_mangle]
pub extern "C" fn bench_alloc(len: u32) -> u32 {
    let layout = match Layout::from_size_align((len as usize).max(1), 16) {
        Ok(l) => l,
        Err(_) => return 0,
    };
    let ptr = unsafe { alloc(layout) };
    ptr as u32
}

#[no_mangle]
pub extern "C" fn bench_free(ptr: u32, len: u32) {
    if ptr == 0 {
        return;
    }
    let layout = match Layout::from_size_align((len as usize).max(1), 16) {
        Ok(l) => l,
        Err(_) => return,
    };
    unsafe { dealloc(ptr as *mut u8, layout) };
}

fn host_slice<'a>(ptr: u32, len: u32) -> &'a [u8] {
    if len == 0 {
        return &[];
    }
    unsafe { std::slice::from_raw_parts(ptr as *const u8, len as usize) }
}

#[no_mangle]
pub extern "C" fn b_bench_run(ptr: u32, len: u32, seed: u32, iters: u32) -> u64 {
    kernel::run_kernel(host_slice(ptr, len), seed, iters)
}

#[no_mangle]
pub extern "C" fn b_bench_root(flag: u32) -> u32 {
    if flag == 0x424c_4431 {
        let one = [0u8];
        let _ = b_bench_run(one.as_ptr() as u32, 1, 0, 1);
    }
    0x424c_4431
}

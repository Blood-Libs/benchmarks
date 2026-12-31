use std::env;
use std::fs;
use std::hint::black_box;
use std::process;
use std::time::Instant;

use bench_rust::kernel;

fn main() {
    let args: Vec<String> = env::args().skip(1).collect();
    if args.len() < 4 {
        eprintln!("usage: native <fixture> <seed> <iters> <warmups>");
        process::exit(2);
    }
    let path = &args[0];
    let seed: u32 = args[1].parse().unwrap_or(0);
    let iters: u32 = args[2].parse().unwrap_or(1);
    let warmups: u64 = args[3].parse().unwrap_or(0);
    let data = match fs::read(path) {
        Ok(d) => d,
        Err(e) => {
            eprintln!("read error: {e}");
            process::exit(3);
        }
    };
    for _ in 0..warmups {
        let _ = black_box(kernel::run_kernel(black_box(&data), 0, iters));
    }
    let t0 = Instant::now();
    let cs = black_box(kernel::run_kernel(black_box(&data), seed, iters));
    let dt = t0.elapsed().as_nanos() as u64;
    println!("CHECKSUM={} NS={}", cs, dt);
}

#!/usr/bin/env bash
set -euo pipefail

if [ "$#" -lt 1 ]; then
  echo "usage: $0 <slug> [--run-vm-tests]"
  exit 2
fi

SLUG="$1"
ROOT="/work"
BLOOD="$ROOT/bin/blood"
if [ ! -x "$BLOOD" ] && [ -x /tmp/blood-docker ]; then
  ROOT="/work"
  BLOOD="/tmp/blood-docker"
fi

LIB_DIR="$ROOT/$SLUG"
BENCH_DIR="$ROOT/_bench/$SLUG"
KERNEL_DIR="$BENCH_DIR/blood"

if [ ! -d "$LIB_DIR" ] || [ ! -d "$KERNEL_DIR" ]; then
  echo "missing $LIB_DIR or $KERNEL_DIR"
  exit 2
fi

WS="/tmp/blood-bench-check-${SLUG}"
DB1="/tmp/blood-bench-check-${SLUG}-db-wasm"
DB2="/tmp/blood-bench-check-${SLUG}-db-native"
PKG="/tmp/blood-bench-check-${SLUG}-pkg"
rm -rf "$WS" "$DB1" "$DB2" "$PKG"
mkdir -p "$WS/lib" "$WS/kernel" "$WS/wasm" "$WS/native"

(cd "$LIB_DIR" && tar cf - --exclude='./_upstream' --exclude='./.git' .) | (cd "$WS/lib" && tar xf -)
(cd "$KERNEL_DIR" && tar cf - .) | (cd "$WS/kernel" && tar xf -)
if [ -f "$WS/lib/package.lock" ]; then
  cp "$WS/lib/package.lock" "$WS/package.lock"
fi
if grep -q '\.Blood' "$WS/kernel/package.blood" 2>/dev/null; then
  cat > "$WS/workspace.blood" << 'EOF'
Workspace { members: ["lib", "kernel"] }
EOF
  (cd "$WS" && BLOOD_DB="$DB1" BLOOD_PKG_CACHE="$PKG" "$BLOOD" pkg lock)
fi

cat > "$WS/wasm/package.blood" << 'EOF'
Package {
    name: "bench_wasm"
    src: "."
    entry: "bench_wasm.root"
    deps: [Dep { name: "bench_kernel", caps: [] }]
    caps: []
    ffi: Ffi { symbols: ["b_bench_*"] }
}
EOF

cat > "$WS/wasm/wasm.blood" << 'EOF'
namespace bench_wasm;

@export("b_bench_run")
pub fn b_bench_run(data: [u8], seed: u32, iters: u32) -> u64 {
    bench_kernel.run_kernel(data, seed, iters)
}

@export("b_bench_root")
pub fn root(flag: u32) -> u32 {
    if flag == 0x424c_4431 {
        let one: [u8; 1] = [0u8]
        let _ = b_bench_run(one, 0u32, 1u32)
    }
    0x424c_4431
}
EOF

cat > "$WS/native/package.blood" << 'EOF'
Package {
    name: "bench_native"
    src: "."
    entry: "bench_native.main"
    deps: [Dep { name: "bench_kernel", caps: [] }]
    caps: [.Fs, .Env, .Stdio]
}
EOF

cat > "$WS/native/main.blood" << 'EOF'
namespace bench_native;

pub fn main() -> u8 {
    provide { std.sys.SystemFs, std.sys.SystemEnv, std.sys.SystemStdio } {
        let args: Vec<str> = std.os.args()
        if args.len() < 4 {
            std.sys.Stdio.eprintln("usage: native <fixture> <seed> <iters> <warmups>")
            return 2u8
        }
        let path: str = args[0].clone()
        let seed: u32 = (std.num.parse_u64(args[1]) ?? 0u64).to_u32()
        let iters: u32 = (std.num.parse_u64(args[2]) ?? 1u64).to_u32()
        let warmups: u64 = std.num.parse_u64(args[3]) ?? 0u64
        let data: Vec<u8> = std.sys.Fs.read(path) ?? {
            std.sys.Stdio.eprintln("read error")
            return 3u8
        }
        for _ in 0..warmups {
            let _ = bench_kernel.run_kernel(data, 0u32, iters)
        }
        let t0: u64 = std.perf.now_ns()
        let cs: u64 = bench_kernel.run_kernel(data, seed, iters)
        let dt: u64 = std.perf.now_ns() - t0
        std.sys.Stdio.write_out("CHECKSUM=$cs NS=$dt\n") ?? ()
        0u8
    }
}
EOF

echo "=== [$SLUG] check WASM workspace ==="
cat > "$WS/workspace.blood" << 'EOF'
Workspace { members: ["lib", "kernel", "wasm"] }
EOF
(cd "$WS" && BLOOD_DB="$DB1" BLOOD_PKG_CACHE="$PKG" "$BLOOD" check)

echo "=== [$SLUG] check NATIVE workspace ==="
cat > "$WS/workspace.blood" << 'EOF'
Workspace { members: ["lib", "kernel", "native"] }
EOF
(cd "$WS" && BLOOD_DB="$DB2" BLOOD_PKG_CACHE="$PKG" "$BLOOD" check)

if [ "${2:-}" = "--run-vm-tests" ]; then
  echo "=== [$SLUG] test bench_kernel --engine vm ==="
  cat > "$WS/workspace.blood" << 'EOF'
Workspace { members: ["lib", "kernel"] }
EOF
  (cd "$WS" && BLOOD_DB="$DB1" BLOOD_PKG_CACHE="$PKG" "$BLOOD" test bench_kernel --engine vm)
fi

rm -rf "$WS" "$DB1" "$DB2" "$PKG"
echo "=== [$SLUG] ALL CHECKS PASSED ==="

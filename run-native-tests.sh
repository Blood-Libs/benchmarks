#!/usr/bin/env bash
set -uo pipefail

cp /work/_toolchain/blood/toolchains/v0.0.26/blood /tmp/blood-bin
chmod +x /tmp/blood-bin
cat > /tmp/blood-docker << 'WRAPPER'
#!/usr/bin/env bash
set -euo pipefail
export BLOOD_TOOLCHAIN=local
export BLOOD_STD_STORE=/work/_toolchain/blood/toolchains/v0.0.26/std-store
export BLOOD_PKG_OFFICIAL_REPO=/work/_official-blood
exec /tmp/blood-bin "$@"
WRAPPER
chmod +x /tmp/blood-docker
BLOOD=/tmp/blood-docker
mkdir -p /work/_bench/out

echo "=== ENVIRONMENT ==="
uname -a
lscpu | grep -E 'Model name|CPU\(s\)|Thread|Core' || nproc
free -h || true
"$BLOOD" --version
rustc --version
cargo --version
clang --version | head -n 2
wasm-ld --version
wasm-opt --version
node --version
gzip --version | head -n 1

echo ""
echo "=== BLOOD BUILD HELP ==="
"$BLOOD" build --help | head -n 80 || true

echo ""
echo "=== SMOKE TEST: NATIVE + WASM32 CDYLIB ==="
SMOKE=/tmp/blood-smoke
rm -rf "$SMOKE" /tmp/blood-smoke-db /tmp/blood-smoke-pkg
mkdir -p "$SMOKE"
cat > "$SMOKE/package.blood" << 'EOF'
Package {
    name: "smoke"
    src: "."
    caps: []
    ffi: Ffi {
        symbols: ["b_smoke_*"]
    }
}
EOF
cat > "$SMOKE/smoke.blood" << 'EOF'
@export("b_smoke_add")
pub fn b_smoke_add(a: i32, b: i32) -> i32 {
    a + b
}

pub fn root() -> i32 {
    b_smoke_add(20, 22)
}

pub fn main() -> i32 {
    let r = b_smoke_add(20, 22)
    if r == 42 { 0 } else { 1 }
}
EOF

echo "--- smoke native exe ---"
(cd "$SMOKE" && BLOOD_DB=/tmp/blood-smoke-db BLOOD_PKG_CACHE=/tmp/blood-smoke-pkg "$BLOOD" build smoke.main -o /tmp/smoke_native)
/tmp/smoke_native && echo "smoke_native exit=0 OK"

echo "--- smoke wasm32 cdylib (speed) ---"
(cd "$SMOKE" && BLOOD_DB=/tmp/blood-smoke-db BLOOD_PKG_CACHE=/tmp/blood-smoke-pkg "$BLOOD" build smoke.root --emit cdylib --target wasm32-unknown-unknown -o /tmp/smoke_speed.wasm)
ls -la /tmp/smoke_speed.wasm

echo "--- smoke wasm32 cdylib (size --opt z) ---"
(cd "$SMOKE" && BLOOD_DB=/tmp/blood-smoke-db BLOOD_PKG_CACHE=/tmp/blood-smoke-pkg "$BLOOD" build smoke.root --emit cdylib --target wasm32-unknown-unknown --opt z -o /tmp/smoke_size.wasm) || echo "opt z failed or different flag"
ls -la /tmp/smoke_size.wasm || true

node -e '
const fs = require("fs");
const b = fs.readFileSync("/tmp/smoke_speed.wasm");
const m = new WebAssembly.Module(b);
console.log("imports:", WebAssembly.Module.imports(m));
console.log("exports:", WebAssembly.Module.exports(m).map(e => e.name));
const inst = new WebAssembly.Instance(m, {});
console.log("b_smoke_add(20, 22) =", inst.exports.b_smoke_add(20, 22));
'

echo ""
echo "=== STAGE A: blood test --engine native ON ALL 14 REPOS ==="
REPOS=(
  "01-minijinja"
  "02-jsonschema"
  "03-cel"
  "04-xlsx"
  "05-mail-parser"
  "06-web-feeds"
  "07-sqlparser"
  "08-taffy"
  "09-rrule"
  "10-acp"
  "11-tantivy"
  "12-oxc-parser"
  "13-geo-rstar"
  "14-xml-encoding"
)

RESULTS_FILE=/work/_bench/out/native-tests.tsv
printf "repo\texit_code\telapsed_s\tsummary\n" > "$RESULTS_FILE"

for repo in "${REPOS[@]}"; do
  echo ""
  echo ">>> [$repo] blood test --engine native <<<"
  db="/tmp/blood-native-${repo}-db"
  pkg="/tmp/blood-native-${repo}-pkg"
  rm -rf "$db" "$pkg"
  # Copy repo to /tmp for fast local Linux filesystem compilation without touching /work checkout
  src="/work/${repo}"
  tmp_repo="/tmp/repo-${repo}"
  rm -rf "$tmp_repo"
  mkdir -p "$tmp_repo"
  # Copy everything except _upstream and .git
  (cd "$src" && tar cf - --exclude='./_upstream' --exclude='./.git' .) | (cd "$tmp_repo" && tar xf -)

  t0=$(date +%s%3N)
  out_log="/work/_bench/out/native-test-${repo}.log"
  (cd "$tmp_repo" && BLOOD_DB="$db" BLOOD_PKG_CACHE="$pkg" "$BLOOD" test --engine native) > "$out_log" 2>&1
  ec=$?
  t1=$(date +%s%3N)
  elapsed_ms=$((t1 - t0))
  elapsed_s=$(python3 -c "print(f'{${elapsed_ms}/1000:.2f}')")
  summary=$(grep -E '^(ok |fail|error:|err:)' "$out_log" | tail -n 1 | tr '\t\r\n' '   ')
  echo "[$repo] exit=$ec time=${elapsed_s}s | $summary"
  if [ "$ec" -ne 0 ]; then
    echo "--- tail of $out_log ---"
    tail -n 40 "$out_log"
  fi
  printf "%s\t%d\t%s\t%s\n" "$repo" "$ec" "$elapsed_s" "$summary" >> "$RESULTS_FILE"
  rm -rf "$db" "$pkg" "$tmp_repo"
done

echo ""
echo "=== SUMMARY TABLE ==="
cat "$RESULTS_FILE"

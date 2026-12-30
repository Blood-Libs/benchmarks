#!/usr/bin/env bash
set -uo pipefail

# Usage: bash /work/_bench/run-native-tests-subset.sh <out_tsv_name> <comma_separated_slugs>
OUT_NAME="${1:?usage: run-native-tests-subset.sh <out_tsv_name> <slugs_csv>}"
SLUGS_CSV="${2:?usage: run-native-tests-subset.sh <out_tsv_name> <slugs_csv>}"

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
RESULTS_FILE="/work/_bench/out/${OUT_NAME}"
printf "repo\texit_code\telapsed_s\tsummary\n" > "$RESULTS_FILE"

IFS=',' read -ra REPOS <<< "$SLUGS_CSV"
FAILS=0

for repo in "${REPOS[@]}"; do
  [ -z "$repo" ] && continue
  echo ">>> [$repo] blood test --engine native <<<"
  db="/tmp/blood-native-${repo}-db"
  pkg="/tmp/blood-native-${repo}-pkg"
  rm -rf "$db" "$pkg"
  src="/work/${repo}"
  tmp_repo="/tmp/repo-${repo}"
  rm -rf "$tmp_repo"
  mkdir -p "$tmp_repo"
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
    FAILS=$((FAILS + 1))
    echo "--- tail of $out_log ---"
    tail -n 40 "$out_log"
  fi
  printf "%s\t%d\t%s\t%s\n" "$repo" "$ec" "$elapsed_s" "$summary" >> "$RESULTS_FILE"
  rm -rf "$db" "$pkg" "$tmp_repo"
done

echo ""
echo "=== SUMMARY ($OUT_NAME) fails=$FAILS ==="
cat "$RESULTS_FILE"
exit $FAILS

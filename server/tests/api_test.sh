#!/usr/bin/env bash
# K5 tests for the PHP server stub (PLAN_SERVER.md K5).
#   bash server/tests/api_test.sh
# Exits 0 on success, 1 on a failed check, 77 if php is not installed.
set -u

HERE="$(cd "$(dirname "$0")" && pwd)"          # server/tests
SERVER_DIR="$(dirname "$HERE")"                # server
REPO="$(dirname "$SERVER_DIR")"                # repo root
PORT=8099
BASE="http://127.0.0.1:$PORT"
TOKEN="testtoken-$$"
FAILURES=0

if ! command -v php >/dev/null 2>&1; then
    echo "php not installed: tests not run" >&2
    exit 77
fi
if [ ! -x "$REPO/target/release/lcms" ]; then
    echo "build target/release/lcms first (cargo build --release -p lcms-cli)" >&2
    exit 1
fi

BUNDLE="$(mktemp -d)"
cleanup() {
    [ -n "${PHP_PID:-}" ] && kill "$PHP_PID" 2>/dev/null
    rm -rf "$BUNDLE"
}
trap cleanup EXIT

cp "$SERVER_DIR/api.php" "$SERVER_DIR/config.php" "$SERVER_DIR/server.json" "$BUNDLE/"
printf '\n$TOKEN = %s;\n' "'$TOKEN'" >> "$BUNDLE/config.php"
mkdir -p "$BUNDLE/data" "$BUNDLE/inbox" "$BUNDLE/jobs" "$BUNDLE/bin"
cp "$REPO/target/release/lcms" "$BUNDLE/bin/lcms"

php -S "127.0.0.1:$PORT" -t "$BUNDLE" >/dev/null 2>&1 &
PHP_PID=$!

# wait for the server
for _ in $(seq 1 50); do
    if curl -s -o /dev/null "$BASE/api.php?action=list"; then break; fi
    sleep 0.1
done

ok() { echo "ok - $1"; }
bad() { echo "NOT OK - $1"; FAILURES=$((FAILURES + 1)); }
check() { if [ "$1" = "$2" ]; then ok "$3"; else bad "$3 (want '$2', got '$1')"; fi; }

get() { curl -s -o "$2" -w '%{http_code}' "$BASE/api.php$1"; }

# 1. list on an empty folder
code=$(get "?action=list" "$BUNDLE/list.json")
check "$code" "200" "list empty: status"
grep -q '"files":\[\]' "$BUNDLE/list.json" && ok "list empty: no files" || bad "list empty: no files"

# put a .lcms into the bundle
FIX="$REPO/viewer/tests/fixtures/tiny.lcms"
cp "$FIX" "$BUNDLE/data/tiny.lcms"
SIZE=$(stat -c %s "$FIX")
if [ "$SIZE" -lt 200 ]; then bad "fixture too small for the range tests"; fi

# 2. read whole file equals the file
code=$(get "?action=read&file=tiny.lcms" "$BUNDLE/got.bin")
check "$code" "200" "read whole: status"
if cmp -s "$FIX" "$BUNDLE/got.bin"; then ok "read whole: bytes match"; else bad "read whole: bytes match"; fi

# 3. ranges
code=$(curl -s -o "$BUNDLE/r1.bin" -w '%{http_code}' -H 'Range: bytes=64-127' "$BASE/api.php?action=read&file=tiny.lcms")
check "$code" "206" "range 64-127: status"
dd if="$FIX" of="$BUNDLE/e1.bin" bs=1 skip=64 count=64 status=none
if cmp -s "$BUNDLE/r1.bin" "$BUNDLE/e1.bin"; then ok "range 64-127: bytes match"; else bad "range 64-127: bytes match"; fi

code=$(curl -s -o "$BUNDLE/r2.bin" -w '%{http_code}' -H 'Range: bytes=100-' "$BASE/api.php?action=read&file=tiny.lcms")
check "$code" "206" "range 100-: status"
dd if="$FIX" of="$BUNDLE/e2.bin" bs=1 skip=100 status=none
if cmp -s "$BUNDLE/r2.bin" "$BUNDLE/e2.bin"; then ok "range 100-: bytes match"; else bad "range 100-: bytes match"; fi

code=$(curl -s -o "$BUNDLE/r3.bin" -w '%{http_code}' -H 'Range: bytes=-32' "$BASE/api.php?action=read&file=tiny.lcms")
check "$code" "206" "range -32: status"
dd if="$FIX" of="$BUNDLE/e3.bin" bs=1 skip=$((SIZE - 32)) status=none
if cmp -s "$BUNDLE/r3.bin" "$BUNDLE/e3.bin"; then ok "range -32: bytes match"; else bad "range -32: bytes match"; fi

# 4. a bad name gives 400
code=$(get "?action=read&file=..%2Fetc%2Fpasswd" "$BUNDLE/bad.json")
check "$code" "400" "bad name: status"

# 5. upload without a token gives 403
code=$(curl -s -o /dev/null -w '%{http_code}' -X POST --data-binary "abc" "$BASE/api.php?action=upload&name=up.bin&offset=0")
check "$code" "403" "upload without token: status"

# 6. with a token, a two-piece upload reassembles the file
head -c 1000 /dev/urandom > "$BUNDLE/orig.bin"
dd if="$BUNDLE/orig.bin" of="$BUNDLE/p1.bin" bs=1 count=500 status=none
dd if="$BUNDLE/orig.bin" of="$BUNDLE/p2.bin" bs=1 skip=500 status=none
code=$(curl -s -o "$BUNDLE/u1.json" -w '%{http_code}' -X POST -H "X-Lcms-Token: $TOKEN" \
    --data-binary @"$BUNDLE/p1.bin" \
    "$BASE/api.php?action=upload&name=up.bin&offset=0")
check "$code" "200" "upload part 1: status"
code=$(curl -s -o "$BUNDLE/u2.json" -w '%{http_code}' -X POST -H "X-Lcms-Token: $TOKEN" \
    --data-binary @"$BUNDLE/p2.bin" \
    "$BASE/api.php?action=upload&name=up.bin&offset=500")
check "$code" "200" "upload part 2: status"
curl -s -o /dev/null -X POST -H "X-Lcms-Token: $TOKEN" "$BASE/api.php?action=upload_done&name=up.bin"
if cmp -s "$BUNDLE/orig.bin" "$BUNDLE/inbox/up.bin"; then ok "upload: reassembled"; else bad "upload: reassembled"; fi

# 7. convert of a small synthetic mzML reaches done, output verifies
cp "$REPO/testdata/synth/tiny.mzML" "$BUNDLE/inbox/tiny.mzML"
code=$(curl -s -o "$BUNDLE/cv.json" -w '%{http_code}' -X POST -H "X-Lcms-Token: $TOKEN" \
    "$BASE/api.php?action=convert&name=tiny.mzML")
check "$code" "200" "convert: status"
JOB=$(sed -n 's/.*"id":"\([0-9a-f]*\)".*/\1/p' "$BUNDLE/cv.json")
if [ ${#JOB} -ne 16 ]; then bad "convert: job id"; else ok "convert: job id"; fi

STATE="running"
for _ in $(seq 1 60); do
    curl -s -o "$BUNDLE/st.json" "$BASE/api.php?action=status&job=$JOB"
    STATE=$(sed -n 's/.*"state":"\([a-z]*\)".*/\1/p' "$BUNDLE/st.json")
    [ "$STATE" = "done" ] && break
    [ "$STATE" = "failed" ] && break
    sleep 1
done
check "$STATE" "done" "convert: state after polling"
if [ "$STATE" = "failed" ]; then cat "$BUNDLE/st.json" >&2; fi

if [ -f "$BUNDLE/data/tiny.lcms" ]; then
    if "$REPO/target/release/lcms" verify "$BUNDLE/data/tiny.lcms" > "$BUNDLE/vfy.txt" 2>&1; then
        ok "convert: output passes lcms verify"
    else
        bad "convert: output passes lcms verify"
        cat "$BUNDLE/vfy.txt" >&2
    fi
else
    bad "convert: output file missing"
fi

# 7b. convert with the lossless API parameter produces exact intensities
cp "$REPO/testdata/synth/tiny.mzML" "$BUNDLE/inbox/tiny-lossless.mzML"
code=$(curl -s -o "$BUNDLE/cvl.json" -w '%{http_code}' -X POST -H "X-Lcms-Token: $TOKEN" \
    "$BASE/api.php?action=convert&name=tiny-lossless.mzML&lossless=1")
check "$code" "200" "convert lossless: status"
JOB=$(sed -n 's/.*"id":"\([0-9a-f]*\)".*/\1/p' "$BUNDLE/cvl.json")
if [ ${#JOB} -ne 16 ]; then bad "convert lossless: job id"; else ok "convert lossless: job id"; fi

STATE="running"
for _ in $(seq 1 60); do
    curl -s -o "$BUNDLE/stl.json" "$BASE/api.php?action=status&job=$JOB"
    STATE=$(sed -n 's/.*"state":"\([a-z]*\)".*/\1/p' "$BUNDLE/stl.json")
    [ "$STATE" = "done" ] && break
    [ "$STATE" = "failed" ] && break
    sleep 1
done
check "$STATE" "done" "convert lossless: state after polling"
if [ "$STATE" = "failed" ]; then cat "$BUNDLE/stl.json" >&2; fi

if [ -f "$BUNDLE/data/tiny-lossless.lcms" ]; then
    "$REPO/target/release/lcms" info "$BUNDLE/data/tiny-lossless.lcms" > "$BUNDLE/linfo.txt" 2>&1
    if grep -q 'intensities exact (none)' "$BUNDLE/linfo.txt"; then
        ok "convert lossless: storage line reports exact intensities"
    else
        bad "convert lossless: storage line reports exact intensities"
        cat "$BUNDLE/linfo.txt" >&2
    fi
else
    bad "convert lossless: output file missing"
fi

if [ "$FAILURES" -eq 0 ]; then
    echo "all checks passed"
    exit 0
else
    echo "$FAILURES check(s) failed"
    exit 1
fi

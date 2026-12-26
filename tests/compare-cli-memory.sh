#!/bin/sh
# Check the Docker arguments without compiling the engine or starting a container.
set -eu
cd "$(dirname "$0")/.."
tmp=$(mktemp -d "${TMPDIR:-/tmp}/ratchet-compare.XXXXXXXX")
trap 'rm -rf "$tmp"' EXIT
cp ratchet "$tmp/"
mkdir -p "$tmp/src" "$tmp/gate" "$tmp/scripts" "$tmp/build/runtime"
for file in scripts/*; do [ ! -f "$file" ] || touch "$tmp/$file"; done
cd "$tmp"
export PATH="$PWD:$PATH"
touch build/runtime/ratchet original.rt candidate.rt
cat > docker <<'STUB'
#!/bin/sh
set -eu
if [ "$*" = 'version --format {{.Server.Arch}}' ]; then
    if [ -n "${VERSION_EXIT:-}" ]; then exit "$VERSION_EXIT"; fi
    echo "$SERVER_ARCH"
    exit 0
fi
test "$1" = run
for flag in '--platform linux/amd64' '--network none' '--read-only' '--pids-limit 32' '--cap-drop=ALL' '--security-opt=no-new-privileges' "--memory=$LIMIT" '/engine compare-repair'; do
    case " $* " in
        *" $flag "*) ;;
        *) echo "Missing $flag for $SERVER_ARCH" >&2; exit 1 ;;
    esac
done
echo body
exit "${RUN_EXIT:-0}"
STUB
chmod +x docker build/runtime/ratchet
test "$(command -v docker)" = "$PWD/docker"
compare() { ./ratchet compare-repair original.rt candidate.rt; }
SERVER_ARCH=arm64 LIMIT=256m compare >out
test "$(cat out)" = body
SERVER_ARCH=aarch64 LIMIT=256m compare >out
test "$(cat out)" = body
SERVER_ARCH=amd64 LIMIT=128m compare >out
test "$(cat out)" = body
status=0
SERVER_ARCH=arm64 LIMIT=256m RUN_EXIT=23 compare >out || status=$?
test "$status" = 23
status=0
SERVER_ARCH=amd64 LIMIT=128m VERSION_EXIT=17 compare >out || status=$?
test "$status" = 17
test ! -s out
test ! -e .env
echo 'PASS  repair comparison uses 256m on ARM and 128m on x86 with read-only, offline execution'

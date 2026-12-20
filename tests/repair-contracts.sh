#!/bin/sh
# Measure contract export visibility on the same six sources. This is
# metadata only. The runner must still prove every executable separately.
set -eu
cd "$(dirname "$0")/.."
test -x .toolchain/rattle && test -f build/proofkit/ready || {
    echo 'Build the pinned toolchain with scripts/compile first.' >&2
    exit 1
}
docker run --rm -i --platform linux/amd64 --user "$(id -u):$(id -g)" --network none \
    --read-only --pids-limit 64 --cap-drop=ALL --security-opt=no-new-privileges \
    --tmpfs /work:rw,size=128m,mode=1777 -w /work \
    -v "$PWD/.toolchain/rattle:/rattle:ro" -v "$PWD/build/proofkit:/proof:ro" \
    -v "$PWD/examples/repair:/examples:ro" ubuntu:24.04 sh -s <<'CHECK'
set -eu
logic="$(cat /proof/roots) --logic-hashes /proof/logic.hashes --checked-logic /proof/bazel/checked_linux_logic"
contracts=""
for name in core os access heap global alloc std; do
    contracts="$contracts --contracts /proof/library/$name/$name.contracts"
done
for access in private public; do
    for version in original fixed weakened; do
        printf '#![targets("x86_64-linux")]\n#![dialect(Rust)]\n' > sample.rt
        if [ "$access" = private ]; then
            cat "/examples/$version.rt" >> sample.rt
        else
            sed 's/^fn empty(/pub fn empty(/' "/examples/$version.rt" >> sample.rt
        fi
        /rattle contracts --crate-name demo --library-crates core,os,access,heap,global,alloc,std \
            --interface /proof/core.rti --codegen-interface /proof/core.rtc \
            --interface /proof/std.rti --codegen-interface /proof/std.rtc $contracts $logic \
            --output "$access-$version.contracts" --untracked sample.rt
    done
done
sha256sum *.contracts
for suffix in contracts contracts.records; do
    cmp "private-original.$suffix" "private-fixed.$suffix"
    cmp "private-original.$suffix" "private-weakened.$suffix"
    cmp "public-original.$suffix" "public-fixed.$suffix"
    status=0
    cmp -s "public-original.$suffix" "public-weakened.$suffix" || status=$?
    test "$status" = 1
done
echo "PASS  the public contract export changes only for the weakened clause and the private export stays identical"
CHECK

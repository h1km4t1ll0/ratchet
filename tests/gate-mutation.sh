#!/bin/sh
# A rejection only tests the original contract if the mutant leaves every
# specification intact. Gate bodies use opening and closing braces in column 1.
set -eu
# Resolve a single definition. Never mutate generated or unrelated files.
case "$1" in ''|*[!a-z_0-9]*) exit 1 ;; esac
source=$(grep -l "^pub fn $1(" gate/src/*.rt)
test -f "$source"
if [ "$2" = --source ]; then printf '%s\n' "$source"; exit 0; fi
sed "$2" "$source" | awk -v rule="$1" '
    NR == FNR { original[FNR] = $0; lines = FNR; next }
    {
        before = original[FNR]
        if (before ~ /^pub fn /) target = index(before, "pub fn " rule "(") == 1
        if (before == "}") body = 0
        if (before != $0) {
            if (!target || !body) invalid = 1
            edits++
        }
        if (before == "{") body = 1
        print
    }
    END {
        if (invalid || edits != 1 || lines != FNR) {
            print "Expected exactly one changed body line in " rule > "/dev/stderr"
            exit 1
        }
    }
' "$source" -

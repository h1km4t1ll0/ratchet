#!/bin/sh
# Fetch only the missing NSS runtime files from Ubuntu's signed archive.
set -eu
cd /tmp
apt-get -qq -o Acquire::Languages=none -o Acquire::Retries=2 update
apt-get -qq download libsqlite3-0 libnss3
for pkg in ./*.deb; do dpkg-deb -x "$pkg" /tmp/install; done
for lib in libsqlite3.so.0 libnssckbi.so; do
    cp -L "/tmp/install/usr/lib/x86_64-linux-gnu/$lib" "/out/$lib.new"
    mv "/out/$lib.new" "/out/$lib"
done

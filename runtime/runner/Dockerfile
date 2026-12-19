FROM scratch
COPY .rattle/rattle/library/ /jail/libsrc/
COPY --chmod=0555 .toolchain/rattle /jail/rattle
COPY runtime/runner/hex.rt /hex.rt
COPY --chmod=0555 build/runner/runner /runner
ENTRYPOINT ["/runner"]

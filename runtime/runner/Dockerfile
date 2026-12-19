FROM scratch
COPY .rattle/rattle/library/ /jail/libsrc/
COPY --chmod=0555 .toolchain/rattle /jail/rattle
COPY runtime/runner/hex.rt /hex.rt
COPY --chmod=0555 build/runner/runner /runner
LABEL org.opencontainers.image.licenses="Apache-2.0"
COPY LICENSE NOTICE /licenses/ratchet/
COPY .rattle/LICENSE .rattle/NOTICE /licenses/rattle/
COPY .toolchain/notices/ /licenses/rattle/
COPY runtime/runner/GO-LICENSE /licenses/go/LICENSE
ENTRYPOINT ["/runner"]

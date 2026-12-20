# Compile with ./ratchet build before building the image.
FROM scratch
LABEL org.opencontainers.image.licenses="Apache-2.0"
COPY LICENSE NOTICE /licenses/ratchet/
COPY .rattle/LICENSE .rattle/NOTICE /licenses/rattle/
COPY .toolchain/notices/rattle/ /licenses/rattle/rattle/
WORKDIR /app
COPY --chmod=0555 build/runtime/ratchet /app/ratchet
# Preserve traversal for source review even when the checkout used umask 077.
COPY --chmod=a=rX src/ /app/source/
USER 10001:10001
ENTRYPOINT ["/app/ratchet"]
CMD ["serve"]

# Compile with ./ratchet build before building the image.
FROM scratch
WORKDIR /app
COPY --chmod=0555 build/runtime/ratchet /app/ratchet
COPY src/ /app/source/
USER 10001:10001
ENTRYPOINT ["/app/ratchet"]
CMD ["serve"]

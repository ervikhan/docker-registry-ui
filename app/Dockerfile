# syntax=docker/dockerfile:1.7
# =============================================================================
# DDR (Dinus Docker Registry) UI — multi-stage, hardened.
#   stage "build"  : Node penuh -> jalankan pemeriksaan sintaks + unit test, siapkan artefak minimal
#   stage "runtime": distroless (tanpa shell, tanpa package manager, tanpa npm) -> non-root UID/GID 10001
# Aplikasi TIDAK memiliki dependensi npm (hanya modul bawaan Node) -> tidak ada
# node_modules, supply-chain minimal. Tidak ada secret di image: semua lewat
# environment / Docker secrets saat runtime.
# Untuk produksi, pin base image dengan digest (@sha256:...) dan perbarui berkala.
# =============================================================================
ARG NODE_VERSION=22
ARG BUILD_IMAGE=node:${NODE_VERSION}-alpine
ARG RUNTIME_IMAGE=gcr.io/distroless/nodejs${NODE_VERSION}-debian12

# ---------------------------------------------------------------- build stage
FROM ${BUILD_IMAGE} AS build
WORKDIR /build
ENV NODE_ENV=development NPM_CONFIG_UPDATE_NOTIFIER=false

COPY package.json ./
COPY src ./src
COPY public ./public
COPY test ./test

# Gagalkan build bila sintaks/test rusak (test memakai server palsu lokal; tanpa jaringan eksternal)
RUN set -eu; \
    find src public -name '*.js' -print0 | xargs -0 -n1 node --check; \
    node --test test/*.test.js

# Artefak runtime: hanya yang dibutuhkan. /data dimiliki UID 10001 (disalin ke named volume saat pertama dipakai).
RUN set -eu; \
    mkdir -p /out/app /out/data; \
    cp -r package.json src public /out/app/; \
    chown -R 10001:10001 /out/data; \
    chmod 0700 /out/data; \
    find /out/app -type d -exec chmod 0555 {} +; \
    find /out/app -type f -exec chmod 0444 {} +

# -------------------------------------------------------------- runtime stage
FROM ${RUNTIME_IMAGE} AS runtime

ARG VERSION=1.0.0
LABEL org.opencontainers.image.title="DDR - Dinus Docker Registry UI" \
      org.opencontainers.image.description="Web UI + BFF untuk Docker Distribution registry:3.x" \
      org.opencontainers.image.version="${VERSION}" \
      org.opencontainers.image.licenses="MIT"

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=8080 \
    DATA_DIR=/data \
    NODE_OPTIONS="--disable-proto=delete --max-old-space-size=192" \
    UI_USERS_FILE=/run/secrets/ui_users

WORKDIR /app
COPY --from=build --chown=10001:10001 /out/app /app
COPY --from=build --chown=10001:10001 /out/data /data

# UID/GID eksplisit & non-root. Kompatibel dengan read_only: true (hanya /data dan /tmp yang perlu ditulis).
USER 10001:10001
EXPOSE 8080
VOLUME ["/data"]

# Distroless tidak punya curl/wget -> healthcheck memakai Node itu sendiri
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD ["/nodejs/bin/node", "/app/src/healthcheck.js"]

# ENTRYPOINT distroless sudah /nodejs/bin/node
CMD ["/app/src/server.js"]

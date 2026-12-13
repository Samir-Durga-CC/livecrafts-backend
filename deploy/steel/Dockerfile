# Steel Browser behind our key gate, as ONE container for Railway (or any container host).
#   build context: the repo root (Railway: RAILWAY_DOCKERFILE_PATH=deploy/steel/Dockerfile)
#   needs:  STEEL_GATE_KEY (24+ chars). Railway sets PORT; only the gate listens on it.
# Steel itself listens on 127.0.0.1:3000 inside the container and is never exposed: it checks no key.
#
# Pinned by digest: the only published tag is "latest", and the build of 2026-12-11 ships an empty entrypoint.sh,
# which is why start.sh launches Steel itself.
FROM ghcr.io/steel-dev/steel-browser-api@sha256:8611271220544ef5c0822dc6da1362e260349cc822a37cb63628333d6aca740e

COPY scripts/steel-gate.mjs /gate/steel-gate.mjs
COPY --chmod=755 deploy/steel/start.sh /gate/start.sh

ENV STEEL_GATE_HOST=0.0.0.0 \
    STEEL_UPSTREAM=http://127.0.0.1:3000

ENTRYPOINT ["/usr/bin/tini", "--", "/gate/start.sh"]

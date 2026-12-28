# The D&D DM Toolkit as a Linux container, for amd64 and arm64. Run it with compose.yaml.

# The same base for both stages. The digest is that of the multi-platform image.
ARG NODE_IMAGE=node:24.24.0-bookworm-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202

# Runs on the computer that builds, whatever it builds for.
FROM --platform=$BUILDPLATFORM ${NODE_IMAGE} AS build
ARG TARGETARCH
WORKDIR /src
# Optional: behind a proxy with its own certificate authority, pass its file with
# --secret id=ca,src=<file>. It is not kept in the image.
ENV NODE_EXTRA_CA_CERTS=/run/secrets/ca
COPY package.json package-lock.json ./
RUN --mount=type=cache,target=/root/.npm --mount=type=secret,id=ca \
    npm ci --no-audit --no-fund
COPY tsconfig.json LICENSE ./
COPY scripts/build.ts scripts/package.ts scripts/
COPY src src
COPY assets assets
# package.ts installs what the app needs at run time, for the platform the image is for.
RUN --mount=type=cache,target=/root/.npm --mount=type=secret,id=ca \
    case "$TARGETARCH" in \
      amd64) target=linux-x64 ;; \
      arm64) target=linux-arm64 ;; \
      *) echo "There is no image for $TARGETARCH, only for amd64 and arm64." >&2; exit 1 ;; \
    esac \
    && node scripts/package.ts --app-only --target "$target" --out /out \
    && mkdir /out/data

# Only COPY from here on, no RUN, so that building for arm64 needs no emulation.
FROM ${NODE_IMAGE}
ENV NODE_ENV=production DMTK_DATA=/data DMTK_DOCKER=1 DMTK_COMMAND="docker compose run --rm app"
WORKDIR /app
COPY --from=build /out/app /app
# A new named volume takes this owner. No VOLUME line: it would hide a forgotten volume.
COPY --from=build --chown=node:node /out/data /data
USER node
# The app writes its port to running.json, so this also works with --port.
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --start-interval=2s \
  CMD ["node", "-e", "const { port } = require(process.env.DMTK_DATA + '/running.json'); fetch('http://127.0.0.1:' + port + '/api/session').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1));"]
ENTRYPOINT ["node", "--disable-warning=ExperimentalWarning", "/app/src/server/main.ts"]

ARG VERSION=dev
LABEL org.opencontainers.image.title="D&D DM Toolkit" \
      org.opencontainers.image.description="Maps, fog of war and sound for in-person D&D, run from your own server" \
      org.opencontainers.image.source="https://github.com/zevaryx/dm-toolkit" \
      org.opencontainers.image.version="${VERSION}"

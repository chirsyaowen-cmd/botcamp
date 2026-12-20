# Default: the core API, offline Web UI and worker. Use --target full when
# the local execution host and its model adapters must also run in this image.

FROM node:24-alpine AS builder-base
WORKDIR /app

RUN corepack enable

# Copy lockfile and workspace manifests first for deterministic layer caching
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml tsconfig.base.json tsconfig.json ./
COPY apps/runner/package.json ./apps/runner/package.json
COPY apps/web/package.json ./apps/web/package.json
COPY services/api/package.json ./services/api/package.json
COPY services/worker/package.json ./services/worker/package.json
COPY packages/agent-adapter/package.json ./packages/agent-adapter/package.json
COPY packages/content/package.json ./packages/content/package.json
COPY packages/contracts/package.json ./packages/contracts/package.json
COPY packages/oar-host/package.json ./packages/oar-host/package.json
COPY packages/policy/package.json ./packages/policy/package.json
COPY packages/provider-clients/package.json ./packages/provider-clients/package.json
COPY packages/runtime-extensions/package.json ./packages/runtime-extensions/package.json
COPY packages/sync/package.json ./packages/sync/package.json
COPY packages/task-core/package.json ./packages/task-core/package.json
COPY packages-optional/characters/package.json ./packages-optional/characters/package.json
COPY packages-optional/presentation/package.json ./packages-optional/presentation/package.json
COPY packages-optional/rewards/package.json ./packages-optional/rewards/package.json

# Install root build tools and only the dependencies of the three core entry points.
# A managed build proxy may supply an extra CA via a temporary BuildKit mount.
RUN --mount=type=secret,id=proxy_ca \
    if [ -s /run/secrets/proxy_ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/proxy_ca; fi && \
    NODE_USE_ENV_PROXY=1 pnpm --filter @botcamp/monorepo --filter @botcamp/api... \
        --filter @botcamp/worker... --filter @botcamp/web... install --frozen-lockfile

COPY apps ./apps
COPY services ./services
COPY packages ./packages
COPY packages-optional ./packages-optional
COPY docs/a2a-openapi-v1.json ./docs/

COPY LICENSE NOTICE ./
COPY scripts/release-policy.ts scripts/stage-desktop-runtime.ts ./scripts/
ARG BOTCAMP_RELEASE_VERSION

# Match the entry points of the portable core package.
FROM builder-base AS core-builder
RUN version="$(node scripts/release-policy.ts build-version)" && \
    BOTCAMP_RELEASE_VERSION="$version" pnpm --filter @botcamp/api... --filter @botcamp/worker... --filter @botcamp/web... build
RUN mkdir /core && node --input-type=module -e \
    'import { stageRuntimeApplication } from "./scripts/stage-desktop-runtime.ts"; stageRuntimeApplication(process.cwd(), "/core", "portable");'

# Keep the previous full workspace layout for the opt-in Runner image.
FROM builder-base AS builder
RUN --mount=type=secret,id=proxy_ca \
    if [ -s /run/secrets/proxy_ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/proxy_ca; fi && \
    NODE_USE_ENV_PROXY=1 pnpm install --frozen-lockfile
RUN version="$(node scripts/release-policy.ts build-version)" && BOTCAMP_RELEASE_VERSION="$version" pnpm build

FROM node:24-alpine AS runtime-base
WORKDIR /app

ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=4020
ENV BOTCAMP_DISABLE_DEMO_SEED=true
ENV BOTCAMP_PLATFORM_DB_PATH=/app/.botcamp-data/platform.sqlite

COPY --chmod=0555 deploy/aws/start-managed.mjs ./deploy/aws/
# Only the public regional RDS trust bundle belongs in a managed image. Pin
# its digest as a build input so rotating the secret mount invalidates cache.
ARG BOTCAMP_MANAGED=0
ARG RDS_CA_SHA256
RUN --mount=type=secret,id=rds_ca \
    if [ "$BOTCAMP_MANAGED" = 1 ]; then \
      test -s /run/secrets/rds_ca && \
      test -n "$RDS_CA_SHA256" && \
      test "$(sha256sum /run/secrets/rds_ca | cut -d' ' -f1)" = "$RDS_CA_SHA256" && \
      ! grep -q 'PRIVATE KEY' /run/secrets/rds_ca && \
      node -e "if (!new (require('node:crypto').X509Certificate)(require('node:fs').readFileSync('/run/secrets/rds_ca')).ca) process.exit(1)" && \
      cp /run/secrets/rds_ca deploy/aws/rds-ca.pem && chmod 0444 deploy/aws/rds-ca.pem; \
    else test "$BOTCAMP_MANAGED" = 0; fi
RUN mkdir -p /app/.botcamp-data && chown -R node:node /app/.botcamp-data
USER node
RUN test -r deploy/aws/start-managed.mjs && \
    { test "$BOTCAMP_MANAGED" = 0 || test -r deploy/aws/rds-ca.pem; } && \
    node --check deploy/aws/start-managed.mjs
EXPOSE 4020
CMD ["node", "services/api/dist/cli.js"]

FROM runtime-base AS full
USER root
COPY --from=builder /app/package.json /app/pnpm-workspace.yaml /app/LICENSE /app/NOTICE ./
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/packages ./packages
COPY --from=builder /app/services ./services
COPY --from=builder /app/apps/web/package.json ./apps/web/package.json
COPY --from=builder /app/apps/web/dist ./apps/web/dist
COPY --from=builder /app/apps/web/public ./apps/web/public
COPY --from=builder /app/apps/runner/package.json ./apps/runner/package.json
COPY --from=builder /app/apps/runner/dist ./apps/runner/dist
COPY --from=builder /app/apps/runner/node_modules ./apps/runner/node_modules

RUN chmod -R a+rX apps services packages node_modules package.json pnpm-workspace.yaml LICENSE NOTICE
USER node
RUN node services/api/dist/cli.js --help >/dev/null && \
    node services/worker/dist/cli.js --help >/dev/null && node apps/runner/dist/cli.js --help >/dev/null

# Use the same production dependency graph as the core portable archive.
FROM runtime-base AS core
USER root
COPY --from=core-builder /core/ ./
# A checkout with 0700 directories and 0600 manifests must also run as node.
RUN chmod -R a+rX apps services packages node_modules package.json LICENSE NOTICE
USER node
RUN test ! -e apps/runner && test ! -e packages/oar-host && \
    node services/api/dist/cli.js --help >/dev/null && node services/worker/dist/cli.js --help >/dev/null

# Preserve --target runtime and make Compose defaults select core.
FROM core AS runtime

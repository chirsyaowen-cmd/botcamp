#!/usr/bin/env bash
# Package only reviewed, tracked sources and Linux/amd64 images. No upload.
set -euo pipefail
umask 077
export COPYFILE_DISABLE=1
cd "$(dirname "$0")/../.."
: "${COMPOSE_LINUX_AMD64:?Path to the official Docker Compose v2 Linux x86_64 plugin (2.24.4+)}"
: "${COMPOSE_SHA256:?Pin its vendor-published SHA-256}"
: "${CADDY_IMAGE:?Set a reviewed caddy:2-alpine@sha256 digest reference}"
[[ "$COMPOSE_SHA256" =~ ^[0-9a-f]{64}$ && "$CADDY_IMAGE" =~ ^caddy:2-alpine@sha256:[0-9a-f]{64}$ ]]
[[ "$(shasum -a 256 "$COMPOSE_LINUX_AMD64" | cut -d' ' -f1)" == "$COMPOSE_SHA256" ]]
revision="$(git rev-parse --verify HEAD)"
[[ -z "$(git status --porcelain)" ]] || { echo "Build from a clean, reviewed commit." >&2; exit 1; }
mkdir -p out
work=$(mktemp -d "$PWD/out/release.XXXXXXXX")
mkdir "$work/site"
git archive "$revision" deploy/Caddyfile deploy/docker-compose.region.yml deploy/backup-region.sh \
  deploy/aws/{compose.yml,public.yml,Caddyfile,Caddyfile.public,install.sh,operate.sh,backup.sh,backup.py,reconcile.py,checkpoint.py} | tar -xf - -C "$work/site"
cp "$COMPOSE_LINUX_AMD64" "$work/site/docker-compose"
image="botcamp:$revision"
proxy="botcamp-caddy:$revision"
build_options=()
if [[ -n "${BOTCAMP_BUILD_CA_FILE:-}" ]]; then
  build_options+=(--secret "id=proxy_ca,src=$BOTCAMP_BUILD_CA_FILE")
fi
git archive "$revision" Dockerfile LICENSE NOTICE deploy/aws/start-managed.mjs scripts/release-policy.ts scripts/stage-desktop-runtime.ts \
  package.json pnpm-workspace.yaml pnpm-lock.yaml \
  tsconfig.base.json tsconfig.json apps packages packages-optional services docs/a2a-openapi-v1.json |
  docker build "${build_options[@]}" --platform linux/amd64 --build-arg BOTCAMP_RELEASE_VERSION --tag "$image" -
docker pull --platform linux/amd64 "$CADDY_IMAGE"
docker tag "$CADDY_IMAGE" "$proxy"
for tag in "$image" "$proxy"; do
  [[ "$(docker image inspect --format '{{.Os}}/{{.Architecture}}' "$tag")" == linux/amd64 ]]
done
docker save -o "$work/site/images.tar" "$image" "$proxy"
printf 'BOTCAMP_IMAGE=%s\nBOTCAMP_CADDY_IMAGE=%s\n' "$image" "$proxy" > "$work/site/images.env"
tar -C "$work/site" -cf "$work/release.tar" deploy images.env docker-compose images.tar
shasum -a 256 "$work/release.tar"

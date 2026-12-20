#!/bin/sh
set -eu

suite_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
exec docker run --rm --label claude.session=e2e \
  --user "$(id -u):$(id -g)" -e HOME=/tmp \
  --network host -e SOCKET_URL="${SOCKET_URL:-http://localhost:3005}" \
  -v "$suite_dir:/suite:ro" node:lts-slim sh -ec '
    cd "$(mktemp -d)"
    cp /suite/package*.json /suite/*.mjs .
    npm ci --no-audit --no-fund
    npm test -- "$@"
  ' sh "$@"

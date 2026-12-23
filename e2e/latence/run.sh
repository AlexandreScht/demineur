#!/bin/sh
# Tests de latence et de pannes réseau sur un build de production (NEXT_PUBLIC_LOCAL_FIRST=1), tout en conteneurs :
# base, serveur, client, proxy de latence et navigateur, sur un réseau Docker dédié, détruits à la fin.
# Usage : sh e2e/latence/run.sh [fichiers.test.mjs...]
# LATENCE_CACHE=<dossier> garde le magasin pnpm d'une fois sur l'autre.
set -eu

repo=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd)
prefix=${LATENCE_PREFIX:-deminor-latence}
label=claude.session=${LATENCE_LABEL:-e2e-latence}
work=$(mktemp -d)
cache=${LATENCE_CACHE:-$work/cache}
mkdir -p "$cache" "$work/src"
user="$(id -u):$(id -g)"
port=${LATENCE_PORT:-}

cleanup() {
  status=$?
  if [ "$status" -ne 0 ]; then
    for name in server client; do docker logs --tail 40 "$prefix-$name" 2>&1 || true; done
  fi
  docker rm -f "$prefix-db" "$prefix-proxy" "$prefix-server" "$prefix-client" "$prefix-browser" >/dev/null 2>&1 || true
  docker network rm "$prefix" >/dev/null 2>&1 || true
  rm -rf "$work"
  exit "$status"
}
trap cleanup EXIT INT TERM

tar -C "$repo" --exclude=node_modules --exclude=.next --exclude='*.tsbuildinfo' -cf - client server e2e/latence \
  | tar -C "$work/src" -xf -

docker network create --label "$label" "$prefix" >/dev/null

migrations=""
for file in "$repo"/server/drizzle/0*.sql; do
  migrations="$migrations -v $file:/docker-entrypoint-initdb.d/$(basename "$file"):ro"
done
# shellcheck disable=SC2086
docker run -d --name "$prefix-db" --label "$label" --network "$prefix" --user "$user" \
  --tmpfs "/var/lib/postgresql/data:uid=$(id -u),gid=$(id -g),mode=0700" \
  -e POSTGRES_USER=deminor -e POSTGRES_PASSWORD=deminor -e POSTGRES_DB=deminor $migrations \
  postgres:16-alpine >/dev/null

node_run() { # nom, dossier, commande
  name=$1; dir=$2; command=$3; shift 3
  docker run -d --name "$prefix-$name" --label "$label" --network "$prefix" --user "$user" \
    -e HOME=/tmp -e CI=true -v "$work/src:/src" -v "$cache:/cache" -w "/src/$dir" "$@" \
    node:22-slim sh -ec "$command" >/dev/null
}
install='npx -y pnpm@10.29.3 install --frozen-lockfile --store-dir /cache/pnpm-store >/tmp/install.log 2>&1 || { cat /tmp/install.log; exit 1; }'

node_run proxy e2e/latence 'exec node proxy.mjs' -e "TARGET=$prefix-server:3005" -e "DB_TARGET=$prefix-db:5432" \
  -e "PAGE_TARGET=$prefix-client:3000"
until docker exec "$prefix-db" pg_isready -q -h 127.0.0.1 -U deminor; do sleep 1; done
# La seconde instance (3006) sert au test « serveur redémarré » : le proxy bascule dessus.
node_run server server "$install; PORT=3006 node index.js & exec node index.js" -e PORT=3005 \
  -e "DATABASE_URL=postgres://deminor:deminor@$prefix-proxy:3312/deminor" -e DATABASE_SSL=false \
  ${port:+-p 127.0.0.1:$port:3005}
# Le port 3001 sert une seconde version du client (test « nouveau déploiement » : le proxy bascule dessus).
second="cp -r /src/client /tmp/b && cd /tmp/b && rm -rf .next && sed -i '1a if (typeof window !== \"undefined\") document.documentElement.dataset.build = \"b\";' src/app/page.tsx && npx next build"
node_run client client "$install; npx next build; ($second) >/tmp/b.log 2>&1 || { cat /tmp/b.log; exit 1; }; (cd /tmp/b && exec npx next start -p 3001 -H 0.0.0.0) & exec npx next start -p 3000 -H 0.0.0.0" \
  -e NEXT_PUBLIC_LOCAL_FIRST=1 -e "NEXT_PUBLIC_SOCKET_URL=http://$prefix-proxy:3310" -e NEXT_TELEMETRY_DISABLED=1

echo "Construction du client…"
ready='Promise.all([3000, 3001].map(p => fetch("http://127.0.0.1:" + p + "/"))).then(all => process.exit(all.every(r => r.ok) ? 0 : 1), () => process.exit(1))'
tries=0
until docker exec "$prefix-client" node -e "$ready" 2>/dev/null; do
  tries=$((tries + 1))
  [ "$tries" -lt 300 ] && [ "$(docker inspect -f '{{.State.Running}}' "$prefix-client")" = true ] || exit 1
  sleep 2
done

docker run --rm --name "$prefix-browser" --label "$label" --network "$prefix" --user "$user" -e HOME=/tmp \
  -e "PAGE_URL=http://$prefix-client:3000/" -e "SERVER_URL=http://$prefix-server:3005" \
  -e "PROXY_URL=http://$prefix-proxy:3311" -v "$work/src/e2e/latence:/suite:ro" --shm-size=1g \
  mcr.microsoft.com/playwright:v1.56.0-noble sh -ec '
    cd "$(mktemp -d)"
    cp /suite/package*.json /suite/*.mjs .
    npm ci --no-audit --no-fund >/dev/null
    if [ "$#" -gt 0 ]; then exec node --test --test-concurrency=1 --test-timeout=120000 "$@"; else exec npm test; fi
  ' sh "$@"

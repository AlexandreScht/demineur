# Non-régression Socket.IO

Depuis la racine du dépôt, sur un hôte Docker Linux. Le projet Compose isolé utilise les ports 3000 (client) et 3005 (Socket.IO) et un volume Postgres dédié.

```sh
export COMPOSE_PROJECT_NAME=deminor-e2e
export COMPOSE_FILE=docker-compose.yml:e2e/compose.labels.yml
docker compose up --build -d
./e2e/run.sh
./e2e/run.sh --latency=300
```

Le runner installe les dépendances verrouillées dans un conteneur temporaire `node:lts-slim`. Il se connecte à `http://localhost:3005`, configurable via `SOCKET_URL`. La suite utilise la vue complète ou les deltas négociés par Socket.IO. Le délai configuré est partagé entre émission et réception. Le tableau mesure le temps entre l’action et la mise à jour traitée par le client headless.

Le départ Full s’effectue par clic sur la case indiquée. En Flash, chaque joueur confirme via `versus:start_ready`. Le refus `START_LOCKED` est interne au moteur. Le test vérifie que le clic hors départ ne modifie aucun des deux joueurs et contrôle le motif si le serveur émet une erreur. La progression est vérifiée dans `match_start`, au go, puis dans `opponent_progress`. La reprise de ligne demandée est vérifiée en Démineur Infini, en solo et en Versus Full et Flash. Le test compare les indices de l’ancienne ligne qui étaient visibles avant la transition.

Nettoyage du projet de test et de son volume Postgres, avec les mêmes variables exportées.

```sh
docker ps -aq --filter label=claude.session=e2e | xargs -r docker rm -f
docker compose down -v
```

# Latence et pannes réseau (`e2e/latence/`)

```sh
sh e2e/latence/run.sh                              # toute la suite
sh e2e/latence/run.sh 10-hexcells.test.mjs         # un fichier
sh e2e/latence/run.sh 60-versus.test.mjs 61-versus-reprise.test.mjs   # Versus joué chez le client
```

Autonome : build de production (`NEXT_PUBLIC_LOCAL_FIRST=1`), base, serveur, proxy de latence (`proxy.mjs`) et Chromium, chacun dans un conteneur, détruits à la fin. Les lignes `MESURE` donnent les temps mesurés. `LATENCE_CACHE=<dossier>` réutilise les paquets téléchargés. La construction écrit plusieurs Go dans `$TMPDIR` : le placer sur disque si `/tmp` est un tmpfs limité.

## Hors ligne total

En production avec `NEXT_PUBLIC_LOCAL_FIRST=1`, `client/public/sw.js` garde la page et ses ressources. Coupe-circuit : construire avec `NEXT_PUBLIC_OFFLINE=0` (service worker désinscrit et caches vidés à la visite suivante).

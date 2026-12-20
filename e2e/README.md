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

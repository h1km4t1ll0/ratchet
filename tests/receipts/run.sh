#!/bin/sh
# A private, memory-only database lets us abort a transaction at a real
# event insert. Never install test triggers in an existing database.
set -eu
cd "$(dirname "$0")/../.."
repo=$PWD
test -x build/runtime/ratchet
test -d build/proofkit
umask 077
ns="test_$(openssl rand -hex 8)"
dir=$(mktemp -d "$repo/build/receipts.XXXXXXXX")
cd "$dir"
mkdir -p scripts deploy/postgres workspace tenants build
cp "$repo/compose.yaml" .
cp "$repo/scripts/db" scripts/
cp "$repo/deploy/postgres/init.sql" "$repo/deploy/postgres/personal.psql" "$repo/deploy/postgres/scout.psql" "$repo/deploy/postgres/inbox.psql" "$repo/deploy/postgres/mail.psql" "$repo/deploy/postgres/agenda.psql" "$repo/deploy/postgres/interests.psql" "$repo/deploy/postgres/agenda_worker.psql" "$repo/deploy/postgres/reports.psql" deploy/postgres/
chmod 644 deploy/postgres/init.sql deploy/postgres/personal.psql deploy/postgres/scout.psql deploy/postgres/inbox.psql deploy/postgres/mail.psql deploy/postgres/agenda.psql deploy/postgres/interests.psql deploy/postgres/agenda_worker.psql deploy/postgres/reports.psql
ln -s "$repo/build/runtime" build/runtime
ln -s "$repo/build/proofkit" build/proofkit
ln -s "$repo/src" src
printf 'RATCHET_PG_PASSWORD=%s\nRATCHET_GATEWAY_PASSWORD=%s\n' "$(openssl rand -hex 32)" "$(openssl rand -hex 32)" >.env
cat > memory.yaml <<'YAML'
services:
  db:
    volumes:
      - type: tmpfs
        target: /var/lib/postgresql/data
        tmpfs:
          size: 335544320
YAML
unset RATCHET_PG_PASSWORD RATCHET_GATEWAY_PASSWORD RATCHET_DB_URL RATCHET_DB_TOKEN RATCHET_PROJECT
unset RATCHET_KEY RATCHET_MODEL RATCHET_URL RATCHET_MLX_URL RATCHET_PLUGIN_URL RATCHET_SECURE_COOKIE
export RATCHET_KEY=$(openssl rand -hex 32)
export COMPOSE_PROJECT_NAME="$ns" COMPOSE_FILE=compose.yaml:memory.yaml COMPOSE_ENV_FILES="$dir/.env"
export RATCHET_WORK="$dir/workspace" RATCHET_TENANTS="$dir/tenants" RATCHET_TEST_ENGINE="$ns"
export RATCHET_UID=$(id -u) RATCHET_GID=$(id -g)
test -z "$(docker compose ps -aq)"
cleanup() {
  docker container rm -f "$ns" "$ns-runner" >/dev/null 2>&1 || true
  docker compose down >/dev/null
  rm -f "$dir/.env"
}
trap cleanup EXIT
sh scripts/db
database=$(docker compose ps -q db)
test "$(docker inspect -f '{{index .Config.Labels "com.docker.compose.project"}}' "$database")" = "$ns"
test "$(docker inspect -f '{{range .Mounts}}{{if eq .Destination "/var/lib/postgresql/data"}}{{.Type}}{{end}}{{end}}' "$database")" = tmpfs
for file in transitions task-revisions task-finish guards local-reports skill-reports faults; do
  docker exec -i "$database" psql -q -v ON_ERROR_STOP=1 -U postgres ratchet < "$repo/tests/receipts/$file.sql"
done
docker exec -i "$database" psql -q -v ON_ERROR_STOP=1 -U postgres ratchet < "$repo/tests/personal.sql"
echo 'PASS  personal feedback isolation, consent, replay checks and erasure'
docker exec -i "$database" psql -q -v ON_ERROR_STOP=1 -U postgres ratchet < "$repo/tests/radar.sql"
docker exec -i "$database" psql -q -v ON_ERROR_STOP=1 -U postgres ratchet < "$repo/tests/scout.sql"
docker exec -i "$database" psql -q -v ON_ERROR_STOP=1 -U postgres ratchet < "$repo/tests/history.sql"
docker exec -i "$database" psql -q -v ON_ERROR_STOP=1 -U postgres ratchet < "$repo/tests/inbox.sql"
docker exec -i "$database" psql -q -v ON_ERROR_STOP=1 -U postgres ratchet < "$repo/tests/mail.sql"
docker exec -i "$database" psql -q -v ON_ERROR_STOP=1 -U postgres ratchet < "$repo/tests/agenda.sql"
docker exec -i "$database" psql -q -v ON_ERROR_STOP=1 -U postgres ratchet < "$repo/tests/agenda_sync.sql"
docker exec -i "$database" psql -q -v ON_ERROR_STOP=1 -U postgres ratchet < "$repo/tests/interests.sql"
docker exec -i "$database" psql -q -v ON_ERROR_STOP=1 -U postgres ratchet < "$repo/tests/corrections.sql"
docker exec -i "$database" psql -q -v ON_ERROR_STOP=1 -U postgres ratchet < "$repo/tests/preferences.sql"
docker exec -i "$database" psql -q -v ON_ERROR_STOP=1 -U postgres ratchet < "$repo/tests/ranking.sql"
echo 'PASS  Radar privacy, provenance, history import and delivery'
echo 'PASS  task revisions, atomic claims, competing receipts, stale clocks, namespace isolation and chat deletion'
docker compose run --name "$ns-runner" -d --no-deps runner >/dev/null
sh "$repo/tests/launch-engine.sh" "$ns" -p 127.0.0.1::7000 >/dev/null
export TEST_API="http://$(docker port "$ns" 7000/tcp)/api"
export TEST_DATABASE="$database"
node "$repo/tests/receipts/restart.mjs" || { docker logs "$ns"; exit 1; }

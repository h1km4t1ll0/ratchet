# Deploy the Rattle agent on Kubernetes

Use a private namespace, a Linux amd64 node with AVX2, a default StorageClass and a network plugin that enforces NetworkPolicy. Provision PostgreSQL separately. Run commands from the repository root after verifying your kubectl context.

## Upgrading an existing database

The Compose upgrade script and the Kubernetes migration container run the
schema and its includes in one transaction. If a lock takes more than five
seconds to acquire, PostgreSQL cancels the statement and the upgrade rolls
back. Let the active job finish before retrying the upgrade. Check the
migration logs if the next attempt also fails. This timeout limits each
lock wait, not the total migration time.

## Build the images

```sh
./ratchet build
# Package the checked Rattle libraries for the Kubernetes runner.
scripts/runner amd64 --bundle
docker build --platform linux/amd64 -t ratchet:local .
python3 -I tests/image.py ratchet:local
kubectl kustomize . > build/deployment.yml
```

Use a Dockerfile frontend that supports symbolic `COPY --chmod` modes. The engine runs as UID 10001 and reads its modules when reviewing a source change. The image build makes the module tree readable even with a private checkout. Only Rattle source files belong under `/app/source`.

The [image check](../tests/image.py) uses a stopped container without network access or host mounts. It compares the engine and every tracked module with the checkout and rejects missing, extra, inaccessible or changed files. For a build in another directory, pass `--engine path/to/ratchet` to compare against that verified binary. This checks packaging integrity. Run the normal theorem and verdict build before packaging.

Run `scripts/web` before regenerating the manifest from a fresh checkout if you built the images elsewhere. It produces the ES modules required by Kustomize. Roll out the Rattle engine and runner together so they agree on the verdict protocol.

Load both `ratchet:local` and `ratchet-runner:bundled` into your cluster nodes or adjust the image references. The bundled runner includes about 3 GiB of checked Rattle inputs in its read-only filesystem. The smaller Compose image expects a host mount at `/jail/proof`. Rebuild and redeploy the bundled image when the toolchain or proof kit changes.

The manifest allows 6 GiB of memory for the runner, including a 256 MiB memory-backed volume for disposable compiler files. The runner listens on pod loopback. It requires executable tmpfs and SYS_CHROOT, which conflict with the Restricted Pod Security Standard. Review [the manifest](ratchet.yaml) before deploying.

## Database and secrets

Create a dedicated PostgreSQL 16 database with pgcrypto in public. The migration role must be able to create the schema and functions. Have a database administrator provision these roles once. Skip existing roles.

```sql
CREATE ROLE ratchet_api NOLOGIN;
CREATE ROLE ratchet_gateway NOINHERIT LOGIN;
GRANT ratchet_api TO ratchet_gateway;
```

Use `\password ratchet_gateway` in psql. Keep the gateway role separate from the migration owner and grant it no direct table access. Both URIs must address the same database. Configure TLS with a trusted CA and hostname verification.

Set `RATCHET_SECRETS` to a directory outside the checkout. Prepare three files without trailing newlines. Use the migration owner's PostgreSQL URI for `migration-uri`, the gateway URI for `application-uri` and 32 random bytes encoded in hex for `encryption-key`. Retain the original key on recovery.

```sh
kubectl create namespace ratchet
kubectl -n ratchet create secret generic ratchet-postgres \
  --from-file=migration-uri="$RATCHET_SECRETS/migration-uri" \
  --from-file=application-uri="$RATCHET_SECRETS/application-uri" \
  --from-file=encryption-key="$RATCHET_SECRETS/encryption-key"
kubectl -n ratchet apply --server-side --field-manager=ratchet-deploy -k .
kubectl -n ratchet rollout status deployment/ratchet
kubectl -n ratchet port-forward service/ratchet 7341:8080
```

Use the same server-side apply command on upgrades. Client-side apply copies each manifest into a last-applied annotation. Several UI ConfigMaps exceed the 256 KiB annotation limit. If another manager owns a changed field, review the conflict with the owner before applying the change.

The two locale ConfigMaps share one read-only volume at `/usr/share/nginx/html/locales`. Kustomize updates the pod's references when either catalog changes. After rollout, reload open tabs to pick up the new browser modules and translations.

Keep port forwarding private. Open the [admin console](http://127.0.0.1:7341) and register the first account. The policy blocks inbound pod traffic. There is no public Ingress. For a cluster-local model set `RATCHET_URL` on the engine container and select the local provider.

## Operations

An init container runs [the migration](postgres/init.sql) at startup. Keep [personal.psql](postgres/personal.psql), [scout.psql](postgres/scout.psql), [inbox.psql](postgres/inbox.psql), [mail.psql](postgres/mail.psql), [agenda.psql](postgres/agenda.psql), [interests.psql](postgres/interests.psql), [agenda_worker.psql](postgres/agenda_worker.psql) and [reports.psql](postgres/reports.psql) beside it and use `psql -f` so all relative includes resolve. The schema ConfigMap supplies all nine files. PostgREST listens on loopback. Back up PostgreSQL, the workspace PVC and the encryption key. Keep a single replica with Recreate deployment strategy. Locks and approvals are process-local. Check database connectivity with a POST to `/api` using header `X-Ratchet: 1` and body `{"op":"me"}` in addition to the service probes.

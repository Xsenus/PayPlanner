# PayPlanner deploy runbook

## Prepare the full build while CRM is online

Every release installs the qualified API and web files, including tool-only
changes. The backup phase expands the checked archive in a new private
`/opt/payplanner-deploy-staging/<revision>-<backupUtc>` directory. The service
account must have no write access to the directory or its parents. Reserve
space for the full backup before stopping and recalculate after stopping. Failure
to qualify, extract or verify the tree leaves the running service untouched.
After the stopped backup and offsite receipt, the installer checks the archive
again and compares the exact staged tree with the qualified manifest immediately
before switching. A guarded restart checks the old revision, both assemblies,
the data, configuration, service and local HTTP readiness. After success only
the verified temporary tree for this attempt is removed. Keep failed stages
for investigation. Never reuse them.

The two-process handover is a rehearsal on disposable SQLite and PostgreSQL
databases. Run the API tests filtered to `DeploymentHandoverTests|TrafficSwitchTests`
with the normal isolated test profile. Only the test harness routes traffic.
Production retains the stopped backup and single service. The startup marker
alone cannot prevent migrations, seeding or backfills. Before live handover,
prove migration compatibility, one writer for jobs and key rotation, SignalR
reconnection, compatibility with already open tabs and a recoverable database
and files snapshot. Routing rollback must preserve all acknowledged writes.

## CI artifact storage on XSENUS

See [qualification and deployment](quality-gates.md#ci-gate-before-deploy) for the hosted checks. The [main workflow](../.github/workflows/deploy.yml) transfers the exact GitHub artifact IDs from the hosted producer into the trusted Windows runner's private store. Verify both transport stages. The workflow sets `PAYPLANNER_CI_ARTIFACT_ROOT` to `D:\PayPlannerCIArtifacts\main-store`, matching `productionStoreRoot` in the [artifact store helper](../scripts/xsenus-artifact-store.mjs). Keep this directory outside the checkout and `RUNNER_TEMP`. Local package writers and the local consumer must use the same trusted XSENUS host.

Before enabling the variable, verify the actual host, volume, account, permissions and a real producer/consumer round trip. The reviewed runner account is `XSENUS\ilel`, SID `S-1-5-21-944213604-1016845418-2036792573-1001`. The new parent and store directories use protected ACLs granting inheritable FullControl only to that SID, SYSTEM and local Administrators. Do not reuse an unrelated directory, inherit broad drive permissions, change shared drive ACLs, or weaken the helper's host and filesystem checks. Initialization is a separate administrative preparation, not an automatic side effect of a release job.

`node scripts/xsenus-artifact-store.mjs check` verifies the configured existing store. Every operation requires a fixed local NTFS/ReFS volume, ordinary paths, appropriate owners/ACLs and at least 20 GiB free beyond the operation's estimated space. Publication writes a new immutable object under `v1/objects/<first-two-digest-characters>/<receipt-digest>/`, with `receipt.json` and `payload/`. Failed staging is retained for diagnosis. The helper never substitutes a missing object with another run, an artifact name, a directory scan or a rebuild.

The producer's `artifact-id` output is `xsenus-local-v1:<SHA-256 of canonical receipt>`. Job outputs carry this exact ID through `needs`; consumers receive both the expected ID and `ARTIFACT_NEEDS_JSON`. Receipts bind repository, ref, head SHA, workflow SHA, run, producer job/attempt, complete file inventory and the applicable SDK, test-manifest and runtime IDs. Copying, hashing and readback must succeed before publication or output. Consumers verify the receipt and every file before using them.

For investigation, use the exact ID from the relevant job output or closed job log to locate its object on XSENUS. Preserve that receipt and its payload together. Retrieval by the workflow uses `get --kind <kind> --producer-job <job> --destination <path>`, and the same strict GitHub context/expected metadata. There is no unauthenticated download endpoint or switch that bypasses the checks. Missing or corrupt evidence requires a failed/affected job rerun; do not manufacture success outputs.

A retry may consume an earlier successful producer only through its exact retained `needs` outputs in the same run, with matching source, workflow and metadata. Preserve diagnostics and qualified evidence on the original transport. A new run cannot reuse those objects as its own evidence.

Package receipts retain the existing three-day retention class; diagnostics and qualified results retain fourteen days. These fields record the intended retention; this version deliberately does not delete published objects automatically or expire a still-needed object during a job rerun. Monitor free space on XSENUS. Removal requires a reviewed list of expired PayPlanner objects, closed run/attempt status and preserved evidence needed for investigation; never recursively clear the store, active objects or failed staging to make a check pass. If the reserve cannot be met, the operation fails before publication. This local store is not a production database backup or an offsite recovery copy.

Changing the transport does not qualify the release by itself. The complete frontend, backend, restored-browser, formatting, security, Linux filesystem and deployment readiness barriers remain mandatory. The separate Windows symlink privilege prerequisite must also be satisfied without skipping its tests. Merge/deployment approval and successful CI are still required before installing a new revision.

## Production TLS and HSTS

Production TLS is owned by the public web layer, not by the ASP.NET application. The expected production topology is:

- nginx terminates HTTPS for `crm.elitpravo.com` and `api.elitpravo.com`;
- nginx redirects public HTTP requests to HTTPS;
- nginx sends the `Strict-Transport-Security` header for public HTTPS responses after certificate validation;
- the backend process listens only on the private loopback HTTP endpoint `127.0.0.1:5080`;
- the backend port is not exposed directly to the Internet.

Because TLS is terminated before requests reach Kestrel, `Program.cs` intentionally does not call `UseHttpsRedirection()` or `UseHsts()`. Add those middleware calls only if the deployment topology changes and Kestrel becomes responsible for public HTTPS.

Before or after deployment, verify the public layer:

```bash
curl -I http://crm.elitpravo.com/
curl -I https://crm.elitpravo.com/
curl -I https://api.elitpravo.com/api/health
```

Expected result:

- HTTP responses redirect to HTTPS;
- HTTPS responses include `Strict-Transport-Security`;
- API health is checked through the public HTTPS URL and through the internal `http://127.0.0.1:5080/api/health` URL used by the deploy workflow.

## Realtime WebSocket Proxy

SignalR realtime channels are part of the public API surface:

- `/hubs/notifications` sends instant user notifications, badge refresh signals, and toast events;
- `/hubs/notes` synchronizes sticky note boards between users.

The public `api.elitpravo.com` nginx server must proxy these hub paths to the backend with WebSocket upgrade support. Keep HTTP fallback available, but do not rely on fallback as the main production transport.

Required nginx map in the `http` context:

```nginx
map $http_upgrade $connection_upgrade {
    default upgrade;
    '' close;
}
```

Required proxy settings for API locations that include `/hubs/notifications` and `/hubs/notes`:

```nginx
access_log off;
error_log /var/log/nginx/payplanner-hubs-error.log crit;
proxy_http_version 1.1;
proxy_set_header Upgrade $http_upgrade;
proxy_set_header Connection $connection_upgrade;
proxy_set_header Host $host;
proxy_set_header X-Real-IP $remote_addr;
proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
proxy_set_header X-Forwarded-Proto $scheme;
proxy_read_timeout 3600s;
proxy_send_timeout 3600s;
```

Example dedicated locations:

```nginx
location /hubs/notifications {
    access_log off;
    error_log /var/log/nginx/payplanner-hubs-error.log crit;
    proxy_pass http://127.0.0.1:5080;
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection $connection_upgrade;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_read_timeout 3600s;
    proxy_send_timeout 3600s;
}

location /hubs/notes {
    access_log off;
    error_log /var/log/nginx/payplanner-hubs-error.log crit;
    proxy_pass http://127.0.0.1:5080;
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection $connection_upgrade;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_read_timeout 3600s;
    proxy_send_timeout 3600s;
}
```

Do not write regular access logs for the SignalR hub locations. Browser WebSocket connections can carry short-lived authentication data in the query string, and nginx access or upstream error logs would otherwise preserve the full URL during reconnects or backend restarts. Keep a separate hub error log at `crit` level so critical nginx failures are still visible without recording routine connection resets.

If old nginx logs were written before this rule was applied, sanitize them in place and keep the rest of each log line for diagnostics:

```bash
sudo find /var/log/nginx -maxdepth 1 -type f \( -name 'access.log*' -o -name 'error.log*' -o -name 'payplanner-hubs-error.log*' \) \
  -exec sh -c '
    for file do
      case "$file" in
        *.gz)
          tmp="$(mktemp)"
          gzip -dc "$file" | sed -E "s/access_token=([^&\" ]+)/signalr_token_redacted/g" > "$tmp"
          gzip -c "$tmp" > "$file.tmp" && cat "$file.tmp" > "$file"
          rm -f "$tmp" "$file.tmp"
          ;;
        *)
          sed -E -i "s/access_token=([^&\" ]+)/signalr_token_redacted/g" "$file"
          ;;
      esac
    done
  ' sh {} +
```

After sanitizing, confirm that no raw hub access-token parameter remains:

```bash
sudo grep -R "access_token=" /var/log/nginx/access.log /var/log/nginx/error.log /var/log/nginx/payplanner-hubs-error.log 2>/dev/null || true
sudo zgrep "access_token=" /var/log/nginx/access.log.*.gz /var/log/nginx/error.log.*.gz 2>/dev/null || true
```

After editing nginx on VPS:

```bash
sudo nginx -t
sudo systemctl reload nginx
```

Production acceptance checks:

1. Open CRM in a real browser with an active user session.
2. In DevTools Network, confirm that `/hubs/notifications` connects with WebSocket transport and receives `101 Switching Protocols`.
3. Open the Notes section and confirm that `/hubs/notes` also connects with WebSocket transport.
4. Create a test notification or note change from another session and confirm that it appears without manual refresh.

Automated readiness check after deploy:

```bash
PAYPLANNER_PRODUCTION_SMOKE_TOKEN="<short-lived jwt>" node scripts/run-notification-production-readiness.mjs \
  --api-url=https://api.elitpravo.com \
  --frontend-url=https://crm.elitpravo.com \
  --require-websocket=true
```

The smoke command checks public API health, `payplanner-push-worker.js`, and WebSocket `101 Switching Protocols` for `/hubs/notifications` and `/hubs/notes`. Use a short-lived JWT for a real CRM user and revoke or let it expire after the check.

The deploy artifact also contains `deploy-revision.txt` in the public frontend root. It stores the Git commit SHA that was packaged by GitHub Actions. After deploy, use it to verify that the public CRM is serving the expected revision, not only a healthy older release:

```bash
node scripts/run-production-deploy-readiness.mjs \
  --api-url=https://api.elitpravo.com \
  --frontend-url=https://crm.elitpravo.com \
  --expected-sha="$(git rev-parse HEAD)" \
  --allow-websocket-auth-challenge=true \
  --require-websocket=true
```

The GitHub Actions deploy workflow runs this production deploy readiness script after the VPS deploy, but does not depend on a short-lived repository JWT. In CI, the script checks the public frontend, the public revision marker, API health, the service worker, and the protected WebSocket hubs through the expected unauthenticated `401/403` auth challenge. For a full manual `101 Switching Protocols` check, run `run-notification-production-readiness.mjs` with a fresh short-lived JWT.

## Required backend configuration

Runtime secrets must come from environment variables, systemd environment files, user secrets, or a secret store. Do not commit real secret values to `appsettings*.json`.

Required production values:

- `ConnectionStrings__Default`;
- `Jwt__Secret` with at least 32 characters;
- `Cors__AllowedOrigins__0` and additional numbered origins when browser clients call the API cross-origin.

Web Push production values:

- `WebPush__Enabled` controls the browser push channel;
- `WebPush__PublicKey` is the public VAPID key returned to browsers;
- `WebPush__PrivateKey` is the private VAPID key used only by the backend;
- `WebPush__Subject` is the VAPID contact value, for example `mailto:admin@example.com`.

The deploy workflow reads the GitHub repository variable `PAYPLANNER_WEBPUSH_ENABLED` and secrets `PAYPLANNER_WEBPUSH_PUBLIC_KEY`, `PAYPLANNER_WEBPUSH_PRIVATE_KEY`, `PAYPLANNER_WEBPUSH_SUBJECT`. Web Push is disabled by default in CI/CD until `PAYPLANNER_WEBPUSH_ENABLED=true` is set explicitly. On VPS the workflow writes only the runtime `WebPush__*` values to `/opt/payplanner/shared/payplanner.env` with restricted permissions and connects that file through the systemd drop-in `/etc/systemd/system/payplanner.service.d/20-payplanner-runtime-env.conf`. If Web Push is explicitly enabled and any key or subject is missing, deployment must stop before the backend restart.

Optional integration values such as DaData and SMTP credentials are required only when the corresponding integrations are enabled.

## Secrets

Store production secrets outside the repository and outside build artifacts. The expected sources are GitHub Actions secrets for deploy-time values and a server-side environment file or secret store for runtime values.

Minimum runtime secrets and sensitive settings:

- `ConnectionStrings__Default`;
- `Jwt__Secret`;
- `WebPush__PrivateKey` when browser push notifications are enabled;
- optional `DaData__ApiKey` and `DaData__Secret`;
- optional SMTP password values;
- optional S3/Yandex Disk credentials when backup uploads are enabled.

Rotate `Jwt__Secret` and integration credentials through the secret store, then restart the backend service. Do not put real values into `backend/appsettings.json`, `backend/appsettings.Development.json`, or `backend/appsettings.Production.json`.

## CORS Origins

Development can use broad CORS for local ports. Production must use explicit origins:

```bash
Cors__AllowedOrigins__0=https://crm.elitpravo.com
Cors__AllowedOrigins__1=https://api.elitpravo.com
```

If browser clients and API are served from the same origin, CORS is not required for those same-origin requests. If `Cors:AllowedOrigins` is empty in Production, the backend does not enable wildcard cross-origin access.

## Startup Migrations And Release Sync

The backend startup sequence runs data maintenance before accepting traffic:

- database migrations;
- seed data;
- app release sync from `backend/AppReleases/releases.json`;
- configured backfills and startup maintenance steps.

Startup logs include start/success/failure messages and duration for these steps. If startup fails during migrations, seed, release sync, or maintenance, stop the rollout, inspect the failing step in logs, and decide whether to fix forward or restore from backup.

## Database controls before a switch

If `backup / active-database-proof` fails, confirm the installed revision and service state before retrying. Keep the failed evidence. The verifier reports only the blocking counters. Each must be zero.

- `legacyActive` counts all undeleted tasks with no billing decision, including cancelled tasks. Ask the responsible person to review the task in the journal and choose the correct billing classification. Keep the case, contract, invoices and history intact. Never assign a default just to release.
- `pendingContractor` requires a review of contractor payment eligibility. Never create a payment as a deployment step.
- `invalidIndexes` and `invalidConstraints` require a database administrator to review the database objects.

Recheck the controls, current revision, approved release and recovery evidence before retrying the failed job. Never edit the proof or log task data.

## Backup And Rollback

The optional `stoppedArchive` object in the private runner settings selects
block reuse during transfer. Set `directory` to the exact previous
`payplanner-deploy-XXXXXX` directory name under the offsite root and `sha256`
to the verified full `stopped.tar` digest for `expectedPreviousRevision`.
Update both pins with the operator pointer for each deployment. Omit the object
for the original full gzip transfer. A stale or invalid pin blocks preparation.

While the service is running, the bridge checks the ACLs, receipt and full
archive hash, then sends a temporary index containing only hashes, offsets and
lengths to the private VPS control directory. During the protected stop, the
VPS streams a fresh native TAR as compressed literals and references. The
receiver verifies each reference and the complete stream digest, writes a
self-contained TAR and runs the usual independent source, metadata, content
and dump checks. The index is disposable. A transfer failure goes through
the existing abort procedure before installation. Investigate it before
starting a new attempt. Never use a partial TAR or the wire stream for recovery.

The default proof requires the known September hardlink. For the approved transfer of the entire manual backup from 2026-09-22, explicitly select `historyProfile: "offsite-manual-20260922-v1"` in the private operator file. Collect both inventories with `deploy-history-source-proof.py --stdout --offsite-manual-20260922-v1`. Supply the exact accepted 1.14.991 inventory bytes as `transfer_anchor` to the Python planner and incremental verifier. Retain the verified original base and both deltas. Review the new digest, scheduled rotation and coverage before binding the receipt to the release. No automatic selection is allowed.

When all 32 scheduled sets in the December 5–12 delta have expired, keep that delta and verify its exact 192 original file paths as historical coverage. The current inventory must still have complete file and directory coverage. Never invent references to an expired file in the current inventory.

Re-read all three archives and the independent stopped rollback archive before stopping. A missing archive, changed file or metadata, unexpected link, incomplete rotation or partial return of the manual directory blocks installation. Keep all four live inventory comparisons enabled. Stop for review on any mismatch.

Before stopping the service, retain the previous recovery point and verify the current history outside the VPS. Use `scripts/deploy-history-archive.py plan` with the accepted manifest as the base. Only files with identical bytes and metadata may be reused. Transfer every directory and every changed or new file in a native TAR. Review removals and changes against the exact manifest digest. Compare snapshots before and after the transfer and close the transfer client before reading back the archives.

If the accepted point already consists of a base and one delta, `verify` can reuse both and add one new delta. Supply the original base, the latest delta and the complete set of `--previous-*` arguments shown by `verify --help`. The verifier fully reads all three archives. Coverage indices 0, 1 and 2 refer to the original base, previous delta and new delta respectively. Keep the previous receipt and its hashes pinned. Bind the new receipt to the exact release SHA. To go beyond two deltas, prepare a fresh reviewed base or generate a single delta against the original base. Preserve older recovery points.

The deploy workflow creates a pre-release backup directory under `/opt/payplanner/deploy-backups`, keeps shared database backups under `/opt/payplanner/shared/backups`, and stores uploaded task/case files under `/opt/payplanner/shared/files`.

The uploaded-file directory must stay outside `/opt/payplanner/app/backend`, because backend artifacts are synchronized with `rsync --delete`. During the first deployment with persistent file storage enabled, the workflow copies surviving `App_Data` files from the current backend and previous deploy backups into the shared directory without overwriting files already restored.

Before production deploy:

1. Confirm that a recent database backup exists.
2. Confirm that the backend artifact and frontend artifact are available.
3. Confirm that rollback target paths exist for `/opt/payplanner/app/backend` and `/var/www/crm.elitpravo.com`.

Rollback checklist:

1. Stop the backend service.
2. Restore the previous backend and frontend artifacts from the deploy backup.
3. Keep `/opt/payplanner/shared/files` in place; do not replace it with `backend.previous/App_Data`.
4. Restore the database backup if migrations or startup maintenance changed data in a way that cannot be fixed forward.
5. Start the backend service.
6. Check `http://127.0.0.1:5080/api/health` locally and the public HTTPS health URL. Both checks must return JSON with `{"status":"ok"}`, not the CRM HTML shell.
7. Confirm that admins can open the CRM and that the What New module still loads release notes.

Do not manually delete production tables, columns, or backup files during rollback unless the recovery plan explicitly requires it.

## Health Checks

The deploy workflow checks the internal backend endpoint:

```bash
curl -fsS http://127.0.0.1:5080/api/health
curl -fsS http://127.0.0.1:5080/api/health | grep -Eq '"status"[[:space:]]*:[[:space:]]*"ok"'
```

Operators should also check public endpoints after nginx is serving the new frontend and proxying the API:

```bash
curl -I https://crm.elitpravo.com/
curl -fsS https://api.elitpravo.com/api/health
curl -fsS https://api.elitpravo.com/api/health | grep -Eq '"status"[[:space:]]*:[[:space:]]*"ok"'
```

Expected result:

- backend health returns HTTP 200;
- public CRM returns HTTPS;
- public API health returns HTTP 200 and JSON with `status: ok`;
- HSTS is present on public HTTPS responses after certificates are valid.
- `/opt/payplanner/app/REVISION` and `/opt/payplanner/app/.deploy-revision` contain the deployed Git revision.

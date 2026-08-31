# 9Router on Render

This repository builds a Render-ready 9Router container from a pinned upstream
release. It is intended for a personal, internet-accessible 9Router deployment
with the hosted Codex OAuth and dashboard model-test fixes applied.

This is an unofficial deployment wrapper, not the official 9Router repository.
The official project and source are maintained at
[`decolua/9router`](https://github.com/decolua/9router).

Current image source:

- Upstream: [`decolua/9router`](https://github.com/decolua/9router)
- Pinned release: `v0.5.59`
- Pinned commit: `90b52e06ffd666b7929554211474d01588f6b1f8`
- Application port: `20128`
- Data directory: `/app/data`

The image is built from source by [`Dockerfile`](Dockerfile). It does not use
the upstream `latest` image, and it does not update 9Router automatically.

## Before you deploy

Choose the storage mode first. This determines whether your configuration
survives a restart.

| Render setup | Persistence | Appropriate use |
| --- | --- | --- |
| Free web service | None | Temporary testing only |
| Paid web service with a disk mounted at `/app/data` | Persistent SQLite data | Normal long-lived deployment |

Render Free services use an ephemeral filesystem. They spin down after a period
of inactivity, and filesystem changes—including the 9Router database—are lost
when the service spins down, restarts, or redeploys. A migration bundle can
rehydrate provider accounts, but it does not preserve every dashboard setting,
API gateway key, password change, combo, or usage record.

For a durable deployment, use a paid service and attach a persistent disk at
exactly `/app/data` before relying on the service.

## Deploy from the Render dashboard

### 1. Create the web service

1. Fork this repository to a GitHub account that your Render account can access.
2. In Render, select **New → Web Service**.
3. Connect the fork and choose the branch you want Render to deploy.
4. Use these settings:

| Setting | Value |
| --- | --- |
| Language / Runtime | `Docker` |
| Root Directory | Leave blank |
| Dockerfile Path | `./Dockerfile` |
| Build Command | Leave blank |
| Start Command / Docker Command | Leave blank; use the Dockerfile `CMD` |
| Health Check Path | `/api/health` |

The Dockerfile already sets the required runtime defaults:

```text
PORT=20128
HOSTNAME=0.0.0.0
DATA_DIR=/app/data
NODE_ENV=production
```

Do not replace the Docker start command with `npm start`. The repository's
entrypoint performs any configured offline provider migration before starting
the standalone 9Router server.

### 2. Add security environment variables

Add the following variables under **Environment** before the first deploy:

| Variable | Recommended value | Purpose |
| --- | --- | --- |
| `INITIAL_PASSWORD` | A unique strong password | First dashboard password when no password exists in the database |
| `JWT_SECRET` | Random secret, at least 32 bytes | Signs dashboard sessions |
| `API_KEY_SECRET` | Independent random secret | Protects generated 9Router API keys |
| `MACHINE_ID_SALT` | Independent random secret | Stabilizes machine identity hashing |
| `AUTH_COOKIE_SECURE` | `true` | Restricts the dashboard cookie to HTTPS |

Generate independent secrets locally, for example:

```bash
openssl rand -hex 32
```

Run that command separately for each secret. Do not commit the values to this
repository or paste them into logs, issues, or chat.

`INITIAL_PASSWORD` protects a fresh dashboard even before a password hash exists
in SQLite. This wrapper also counts that environment-backed credential as a
configured password, avoiding the upstream UI's false "no password set" warning.
If a persistent database already contains a password hash, changing
`INITIAL_PASSWORD` does not replace it; change it from the dashboard instead.

In the pinned v0.5.59 source, model API protection is a database setting rather
than an environment-variable override. It defaults to enabled on a fresh
database. After signing in, confirm **Endpoint → API Keys → Require API key** is
enabled; do not rely on setting a `REQUIRE_API_KEY` environment variable.

### 3. Attach persistent storage (recommended)

For a paid service, open **Advanced → Disk** during creation, or the service's
**Disks** page afterward, and use:

```text
Mount path: /app/data
```

Only files below the disk mount path persist. Mounting a disk elsewhere while
leaving `DATA_DIR=/app/data` does not preserve the 9Router database.

A Render disk is attached to one service instance. Deployments of a disk-backed
service do not have the same zero-downtime behavior as stateless services, so a
brief interruption during deployment is normal.

### 4. Deploy and verify startup

Create the service and watch the first build in **Events**. The initial build
clones the pinned 9Router source, applies the repository patches, installs npm
dependencies, and builds the production application, so it can take several
minutes.

After Render marks the service Live, replace the example hostname below:

```bash
export ROUTER_URL="https://your-service.onrender.com"

curl -fsS "$ROUTER_URL/api/health"
curl -fsS "$ROUTER_URL/render-build-id.txt"
```

The health response should contain `"ok":true`. The build marker should match
the value in [`render-build-id.txt`](render-build-id.txt).

With **Require API key** enabled, an unauthenticated model request should be
rejected:

```bash
curl -i "$ROUTER_URL/api/v1/models"
```

Expected result: HTTP `401`. This is intentional and confirms that the public
model API is not anonymous.

## First login and API test

1. Open the service's `https://*.onrender.com` URL.
2. Sign in with `INITIAL_PASSWORD`.
3. Connect at least one provider.
4. Create a 9Router API key in the dashboard.
5. Test the OpenAI-compatible model endpoint:

```bash
curl -fsS "$ROUTER_URL/v1/models" \
  -H "Authorization: Bearer YOUR_9ROUTER_API_KEY"
```

For an OpenAI-compatible client, use:

```text
Base URL: https://your-service.onrender.com/v1
API key:  a key created by this 9Router dashboard
Model:    provider/model-name shown in the dashboard
```

Do not use a provider's OpenAI, Anthropic, or other upstream key as the 9Router
gateway key. The gateway key is created inside 9Router.

## Connect Codex OAuth on a hosted dashboard

Codex uses this fixed redirect URI:

```text
http://localhost:1455/auth/callback
```

That localhost address refers to the computer running your browser, not the
Render server. The hosted flow therefore uses manual callback entry:

1. In 9Router, select **Connect Codex**.
2. Open the authorization URL shown by 9Router.
3. Complete authorization at `auth.openai.com`.
4. The browser redirects to `http://localhost:1455/auth/callback?...`.
5. The browser may display a connection error because no local callback server
   is running. This is expected.
6. Copy the **complete URL from the browser address bar**, including both
   `code` and `state` parameters.
7. Return to the 9Router modal, paste the URL, and select **Connect**.

The callback URL contains a short-lived authorization code. Treat it as a
secret, do not share it, and paste it only into the same 9Router session that
started the login.

No OAuth relay command, local helper, SSH tunnel, or Render port `1455` is
required for this hosted manual flow. Automatic popup callback remains useful
only when the 9Router dashboard itself is running on localhost.

## Import providers or transfer selected data

There are two different transfer mechanisms:

- **Settings → Data & Transfer** keeps the existing full backup/restore flow
  separate from selective provider and combo transfer. Selective transfer starts
  with no credential accounts selected, supports filtering, previews conflicts,
  and never deletes unrelated destination records.
- [`PROVIDER_MIGRATION.md`](PROVIDER_MIGRATION.md) documents the encrypted,
  startup-time provider migration intended for moving credentials from a local
  SQLite database to Render.

Selective transfer files can contain plaintext provider credentials. The UI
requires an explicit acknowledgment before exporting or importing them;
combo-only transfers contain metadata only and do not require a password.
Encrypted startup bundles still require a separate passphrase. Treat either
credential-bearing artifact as a secret.

On Render Free, keep the encrypted migration bundle and its migration variables
configured so a fresh instance can rehydrate providers. On a paid disk-backed
service, remove the migration inputs after a successful import and verification;
the imported records then persist under `/app/data`.

## Update this deployment

This repository deliberately pins both a release tag and its exact Git commit.
To upgrade safely:

1. Back up `/app/data/db/data.sqlite` when using a persistent disk.
2. Change the release tag and expected commit in `Dockerfile`.
3. Rebase or regenerate each patch against that exact upstream release.
4. Update `render-build-id.txt` to a new unique value.
5. Build and test the image before deploying it.
6. Push the deployment branch and let Render deploy that commit.
7. Verify `/api/health`, `/render-build-id.txt`, dashboard login, provider tests,
   and authenticated model access.

Do not remove the commit assertion merely to make an upgrade build. It prevents
a moved tag or unintended upstream revision from being deployed silently.

## Roll back

Use **Render → Service → Events** to select a previous successful deploy.

Rolling back application code does not roll back a persistent SQLite database.
Before a schema-changing upgrade, retain a database backup that is compatible
with the previous application version. Never replace `data.sqlite` while
9Router is running.

On Render Free there is no durable database rollback. Redeploying an older
commit creates another fresh ephemeral instance unless startup migration is
configured.

## Troubleshooting

### Render reports that no port is open

Confirm that no custom start command overrides the Dockerfile. The container
must bind `0.0.0.0:20128`.

### Login still uses the old password

`INITIAL_PASSWORD` does not overwrite a password already stored on a persistent
disk. Change the password from the dashboard.

### Providers or keys disappear

The service is using ephemeral storage or the disk is mounted at the wrong
path. A durable service needs its disk at `/app/data`. Render Free cannot attach
a persistent disk.

### Codex authorization ends on a localhost error page

That is the expected hosted manual flow. Copy the complete localhost callback
URL from the address bar and paste it into the original 9Router modal.

### A client receives `401 Missing API key`

Create a gateway API key in 9Router and send it as:

```text
Authorization: Bearer YOUR_9ROUTER_API_KEY
```

Dashboard model tests use a separate internal token and do not require you to
create a gateway key.

### A free service is slow on the first request

Render Free services spin down after inactivity and need time to start again.
The local database is also recreated after a spin-down.

### A patch no longer applies during build

The patch and pinned upstream source no longer match. Rebase the patch against
the intended upstream release; do not bypass `git apply` validation.

## Operational notes

- This service is publicly reachable even if only one person uses it.
- Keep dashboard login enabled and require API keys for model endpoints.
- Never commit provider tokens, migration bundles, passphrases, or Render
  environment values.
- Keep one active instance when using SQLite and a Render persistent disk.
- Review upstream 9Router security advisories before upgrading or exposing new
  administrative features.

References:

- [Render web services](https://render.com/docs/web-services)
- [Render free service limitations](https://render.com/docs/free)
- [Render persistent disks](https://render.com/docs/disks)
- [Render health checks](https://render.com/docs/health-checks)
- [Upstream 9Router Docker guide](https://github.com/decolua/9router/blob/master/DOCKER.md)

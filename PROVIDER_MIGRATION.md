# Local-to-Render provider migration

## Selective transfer UI

This deployment also applies the selective-transfer patch and its UI-safety
follow-up to the pinned upstream source. In **Settings → Data & Transfer** it
adds:

- **Full backup:** the existing whole-database download and restore flow. Its
  replace-all behavior remains separate from selective transfer.
- **Selective transfer:** export chosen provider accounts and combos, then
  preview and add/update them on another 9Router without deleting unrelated
  destination data.

Selective exports automatically include custom provider nodes, model aliases,
custom models, and per-combo strategies referenced by the selected records.
Provider credential replacement preserves destination enabled state, priority,
proxy bindings, and runtime health fields. Combo conflicts can be kept,
replaced, merged, or imported under a new name.

The selective JSON contains plaintext credentials when provider accounts are
selected. Provider accounts are not selected by default; the UI requires an
explicit credential acknowledgment and current password. For a credential-free
routing pack, export only combos, which does not require a password. The import
preview and result never return credential values.

This repository includes a provider-only migration path for moving 9Router credentials from a local SQLite database to Render without replacing remote settings, API gateway keys, combos, aliases, usage history, or the dashboard password. It supports both free ephemeral services and paid services with a persistent disk.

## Safety properties

- AES-256-GCM encryption with scrypt-derived keys; plaintext credentials are never written to the bundle.
- Passphrases are read from a `0600` file, not command-line arguments.
- Local proxy-pool and per-connection proxy bindings are removed by default.
- Import requires an explicit offline confirmation and runs before the 9Router server starts.
- A fresh ephemeral instance creates the exact pinned v0.5.59 provider tables, imports while offline, then lets 9Router perform its normal additive schema sync at startup.
- The target database receives a SQLite backup before any write.
- Import is transactional, verifies credentials after writing, and rolls back on failure.
- A digest marker makes a successfully imported bundle idempotent within each service instance.
- Existing remote-only providers are preserved by the default `merge` strategy.
- The encrypted source bundle is retained so a free-tier instance can rehydrate providers after Render replaces its ephemeral filesystem.

## 1. Create a local encrypted bundle

```bash
umask 077
openssl rand -base64 48 > /tmp/9router-provider-migration.passphrase
chmod 600 /tmp/9router-provider-migration.passphrase

node tools/provider-migration.mjs export \
  --db "$HOME/.9router/db/data.sqlite" \
  --out /tmp/9router-providers.enc.json \
  --passphrase-file /tmp/9router-provider-migration.passphrase
```

Inspect only non-secret counts:

```bash
node tools/provider-migration.mjs inspect \
  --bundle /tmp/9router-providers.enc.json \
  --passphrase-file /tmp/9router-provider-migration.passphrase
```

The same SQLite file must not be used by two active 9Router processes. The exporter is read-only and works safely while local 9Router is running; the remote importer runs before its server starts.

## 2. Test against a disposable database copy

Never point a manual import at the live database while 9Router is running.

```bash
cp /path/to/disposable/data.sqlite /tmp/9router-target.sqlite
node tools/provider-migration.mjs import \
  --db /tmp/9router-target.sqlite \
  --bundle /tmp/9router-providers.enc.json \
  --passphrase-file /tmp/9router-provider-migration.passphrase \
  --dry-run
```

## 3A. Render Free: store the encrypted bundle as a secret file

Render Free has an ephemeral filesystem. In the service's **Environment → Secret Files** section, add:

```text
Filename: providers.enc.json
Contents: the complete encrypted bundle JSON
```

Then add these environment variables:

```text
PROVIDER_MIGRATION_BUNDLE=/etc/secrets/providers.enc.json
PROVIDER_MIGRATION_PASSPHRASE=<the passphrase>
PROVIDER_MIGRATION_CONFLICT=merge
```

The encrypted bundle and its passphrase are stored as separate Render secrets. Do not paste either into logs, source control, deployment metadata, or chat. Keep these settings on the free service: every fresh instance starts with an empty filesystem and must rehydrate the provider rows before starting 9Router.

## 3B. Paid Render: transfer to the persistent disk

The paid disk-backed service supports SSH/SCP. Copy both files into an inbox on the persistent disk:

```bash
ssh YOUR_RENDER_SERVICE 'mkdir -p /app/data/migrations/inbox && chmod 700 /app/data/migrations/inbox'
scp -s /tmp/9router-providers.enc.json YOUR_RENDER_SERVICE:/app/data/migrations/inbox/providers.enc.json
scp -s /tmp/9router-provider-migration.passphrase YOUR_RENDER_SERVICE:/app/data/migrations/inbox/passphrase
ssh YOUR_RENDER_SERVICE 'chmod 600 /app/data/migrations/inbox/providers.enc.json /app/data/migrations/inbox/passphrase'
```

Do not upload either file to GitHub, a build context, logs, or chat. On a paid service, you may instead use the same secret-file arrangement as Render Free.

## 4. Paid disk: configure startup import

Set these Render environment variables:

```text
PROVIDER_MIGRATION_BUNDLE=/app/data/migrations/inbox/providers.enc.json
PROVIDER_MIGRATION_PASSPHRASE_FILE=/app/data/migrations/inbox/passphrase
PROVIDER_MIGRATION_CONFLICT=merge
```

Deploy this build. Before starting the web server, the entrypoint will:

1. decrypt and validate the bundle;
2. compare source and target schema versions;
3. create `/app/data/db/backups/pre-provider-import-*.sqlite`;
4. merge custom provider nodes and provider connections in one transaction;
5. verify imported credential fields;
6. record a digest marker under `/app/data/migrations/state`;
7. retain the encrypted source bundle for restart/replacement recovery;
8. start 9Router normally.

On a paid persistent-disk service, after successful live verification, remove the migration environment variables and source secret files; retain the pre-import SQLite backup until verification finishes. On Render Free, keep the migration configuration because filesystem replacement discards the database and its digest marker.

## 5. Verify and cut over

- Confirm all expected providers appear in the dashboard.
- Test one model per provider family.
- Confirm external `/api/v1/models` remains `401` without a gateway key.
- Restart or redeploy the service and confirm provider connections are rehydrated.
- Stop or remove the migrated OAuth connections from local 9Router after remote verification. Rotating refresh-token providers should not be actively refreshed by both instances.

## Rollback

On a paid persistent-disk service, stop the service, retain the failed database for diagnosis, and restore the newest `pre-provider-import-*.sqlite` to `/app/data/db/data.sqlite`. Start the previous known-good deployment. Never restore while 9Router is running.

On Render Free, clear the migration environment variables and secret file, then redeploy the previous known-good commit. The free instance has no durable database to restore.

## Conflict modes

- `merge` (default): preserves the remote row identity and existing remote-only fields while incoming credentials win.
- `skip`: leaves matching remote accounts unchanged.
- `replace`: replaces matching account data while retaining the remote row ID and creation timestamp.

No mode deletes unrelated remote connections.

#!/usr/bin/env bash
set -euo pipefail

data_dir="${DATA_DIR:-/app/data}"
bundle="${PROVIDER_MIGRATION_BUNDLE:-}"
passphrase_file="${PROVIDER_MIGRATION_PASSPHRASE_FILE:-}"
temporary_passphrase=""
bootstrap_pid=""

cleanup() {
  if [[ -n "$bootstrap_pid" ]] && kill -0 "$bootstrap_pid" 2>/dev/null; then
    kill -TERM "$bootstrap_pid" 2>/dev/null || true
    wait "$bootstrap_pid" 2>/dev/null || true
  fi
  if [[ -n "$temporary_passphrase" && -f "$temporary_passphrase" ]]; then
    rm -f -- "$temporary_passphrase"
  fi
}
trap cleanup EXIT

if [[ -n "$bundle" ]]; then
  if [[ ! -f "$bundle" ]]; then
    echo "provider-migration: configured bundle does not exist: $bundle" >&2
    exit 1
  fi

  if [[ -z "$passphrase_file" ]]; then
    if [[ -z "${PROVIDER_MIGRATION_PASSPHRASE:-}" ]]; then
      echo "provider-migration: set PROVIDER_MIGRATION_PASSPHRASE_FILE or PROVIDER_MIGRATION_PASSPHRASE" >&2
      exit 1
    fi
    temporary_passphrase="$(mktemp /tmp/9router-provider-passphrase.XXXXXX)"
    chmod 600 "$temporary_passphrase"
    printf '%s' "$PROVIDER_MIGRATION_PASSPHRASE" > "$temporary_passphrase"
    passphrase_file="$temporary_passphrase"
  fi
  unset PROVIDER_MIGRATION_PASSPHRASE PROVIDER_MIGRATION_PASSPHRASE_FILE

  mkdir -p "$data_dir/db/backups" "$data_dir/migrations/state"
  chmod 700 "$data_dir/db/backups" "$data_dir/migrations/state"

  if ! node /app/tools/provider-migration.mjs ready --db "$data_dir/db/data.sqlite" >/dev/null 2>&1; then
    echo "provider-migration: bootstrapping a fresh 9Router database"
    bootstrap_port="${PROVIDER_MIGRATION_BOOTSTRAP_PORT:-20129}"
    HOSTNAME=127.0.0.1 PORT="$bootstrap_port" \
      node .next/standalone/server.js >/tmp/9router-provider-bootstrap.log 2>&1 &
    bootstrap_pid="$!"
    database_ready=""
    for _ in $(seq 1 120); do
      if ! kill -0 "$bootstrap_pid" 2>/dev/null; then
        wait "$bootstrap_pid" || true
        echo "provider-migration: database bootstrap server exited unexpectedly" >&2
        tail -n 50 /tmp/9router-provider-bootstrap.log >&2 || true
        exit 1
      fi
      node -e "fetch('http://127.0.0.1:${bootstrap_port}/api/init').then(r => { if (!r.ok) process.exit(1) }).catch(() => process.exit(1))" \
        >/dev/null 2>&1 || true
      if node /app/tools/provider-migration.mjs ready --db "$data_dir/db/data.sqlite" >/dev/null 2>&1; then
        database_ready=1
        break
      fi
      sleep 0.5
    done
    kill -TERM "$bootstrap_pid" 2>/dev/null || true
    wait "$bootstrap_pid" 2>/dev/null || true
    bootstrap_pid=""
    if [[ -z "$database_ready" ]]; then
      echo "provider-migration: timed out bootstrapping the database" >&2
      tail -n 50 /tmp/9router-provider-bootstrap.log >&2 || true
      exit 1
    fi
  fi

  node /app/tools/provider-migration.mjs import \
    --db "$data_dir/db/data.sqlite" \
    --bundle "$bundle" \
    --passphrase-file "$passphrase_file" \
    --conflict "${PROVIDER_MIGRATION_CONFLICT:-merge}" \
    --backup-dir "$data_dir/db/backups" \
    --state-dir "$data_dir/migrations/state" \
    --offline-confirmed

fi

unset PROVIDER_MIGRATION_PASSPHRASE PROVIDER_MIGRATION_PASSPHRASE_FILE
exec node .next/standalone/server.js

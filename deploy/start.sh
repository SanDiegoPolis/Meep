#!/usr/bin/env bash
set -euo pipefail
umask 077

root=${1:-/srv/meep}
node="$root/runtime/bin/node"
config="$root/shared/.env"

if [[ ! -x "$node" || ! -r "$config" || ! -f "$root/current/server/main.js" ]]; then
  printf 'Meep is not ready in %s. Check the runtime, config, and current release.\n' "$root" >&2
  exit 1
fi

cd -- "$root/current"
if [[ $(id -un) == meep ]]; then
  exec "$node" --env-file="$config" server/main.js
fi
exec /usr/bin/sudo -n -u meep -- "$node" --env-file="$config" server/main.js

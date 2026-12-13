#!/usr/bin/env bash
# Launch only the loopback student service for the existing Linux/WSLg demo.
set +x
set -euo pipefail
umask 077
cd "$(dirname "$0")/../../.."
candidate=apps/backend/data/unihack-2026/.env.candidate

if [[ -z ${DISPLAY:-} || ! -x /usr/bin/zenity ]]; then
  echo "Open a local Linux or WSLg desktop with Zenity to approve student checkout." >&2
  exit 1
fi
if ! grep -q '^PORTKEY_MIDNIGHT_LOCAL_WALLET_SEED=.' "$candidate"; then
  echo "The demonstration fee wallet is unavailable." >&2
  exit 1
fi

# Pass only the fee wallet and local network ports through a pipe. Keep the
# issuer, relay, Cardano and mail settings out of the student process.
exec env -i HOME="$HOME" PATH="$PATH" DISPLAY="$DISPLAY" ${XAUTHORITY:+XAUTHORITY="$XAUTHORITY"} \
  node --env-file=<(grep -E '^PORTKEY_MIDNIGHT_(LOCAL_WALLET_SEED|NODE_PORT|INDEXER_PORT)=' "$candidate") \
  apps/backend/scripts/student-companion.ts

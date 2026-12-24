#!/usr/bin/env bash
set -euo pipefail

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$DIR"

if [ -x "$DIR/node_modules/.bin/electron" ]; then
  exec "$DIR/node_modules/.bin/electron" --no-sandbox "$DIR" "$@"
elif [ -x "$DIR/dist/linux-unpacked/scholinar" ]; then
  exec "$DIR/dist/linux-unpacked/scholinar" --no-sandbox "$@"
else
  exec npx electron --no-sandbox "$DIR" "$@"
fi

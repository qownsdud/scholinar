#!/bin/bash
set -e

rm -f /usr/bin/scholinar

if command -v update-desktop-database >/dev/null 2>&1; then
  update-desktop-database -q /usr/share/applications || true
fi

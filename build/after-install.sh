#!/bin/bash
set -e

if [ -f "/opt/Scholinar/chrome-sandbox" ]; then
  chown root:root "/opt/Scholinar/chrome-sandbox" || true
  chmod 4755 "/opt/Scholinar/chrome-sandbox" || true
fi

cat > /usr/bin/scholinar << 'EOF'
#!/bin/bash
exec "/opt/Scholinar/scholinar" --no-sandbox "$@"
EOF
chmod 755 /usr/bin/scholinar

if command -v update-desktop-database >/dev/null 2>&1; then
  update-desktop-database -q /usr/share/applications || true
fi
if command -v gtk-update-icon-cache >/dev/null 2>&1; then
  gtk-update-icon-cache -q -t -f /usr/share/icons/hicolor || true
fi

#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
BIN_DIR="$ROOT_DIR/bin"
DIST_DIR="$ROOT_DIR/dist"
APP_DIR="$DIST_DIR/DSH Vault.app"

mkdir -p "$BIN_DIR" "$DIST_DIR"

if [[ "$(uname -s)" != "Darwin" ]]; then
  echo "macOS app build skipped on $(uname -s)"
  exit 0
fi

# 1. Ensure rguard is compiled
"$ROOT_DIR/scripts/build-rguard.sh"

# 2. Compile native macOS Menu Bar + Sleep/Lock Watchdog
echo "Compiling native macOS Menu Bar & Sleep-Lock Watchdog..."
swiftc -O -framework AppKit \
  "$ROOT_DIR/packages/macos-menubar/src/main.swift" \
  -o "$BIN_DIR/dsh-vault-menubar"
chmod +x "$BIN_DIR/dsh-vault-menubar"
echo "Built: $BIN_DIR/dsh-vault-menubar"

# 3. Assemble double-clickable DSH Vault.app bundle
rm -rf "$APP_DIR"
mkdir -p "$APP_DIR/Contents/MacOS" "$APP_DIR/Contents/Resources"

cat > "$APP_DIR/Contents/Info.plist" << 'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key>
  <string>DSH Vault</string>
  <key>CFBundleDisplayName</key>
  <string>DSH Vault</string>
  <key>CFBundleIdentifier</key>
  <string>dev.dsh-vault.launcher</string>
  <key>CFBundleVersion</key>
  <string>0.2.0</string>
  <key>CFBundleShortVersionString</key>
  <string>0.2.0</string>
  <key>CFBundleExecutable</key>
  <string>dsh-vault-app</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>LSMinimumSystemVersion</key>
  <string>13.0</string>
  <key>LSUIElement</key>
  <true/>
</dict>
</plist>
PLIST

cat > "$APP_DIR/Contents/MacOS/dsh-vault-app" << EOF
#!/usr/bin/env bash
set -euo pipefail

export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
REPO_ROOT="$ROOT_DIR"
CONFIG_DIR="\$HOME/.config/dsh-vault"
LAST_VAULT_FILE="\$CONFIG_DIR/last-vault"
mkdir -p "\$CONFIG_DIR"

VAULT_PATH=""
if [[ -f "\$LAST_VAULT_FILE" ]]; then
  CANDIDATE="\$(cat "\$LAST_VAULT_FILE")"
  if [[ -d "\$CANDIDATE" ]]; then
    VAULT_PATH="\$CANDIDATE"
  fi
fi

if [[ -z "\$VAULT_PATH" ]]; then
  VAULT_PATH="\$(osascript -e 'POSIX path of (choose file with prompt "Select your encrypted .sparsebundle vault (or run dsh-vault init first):" of type {"sparsebundle"})' 2>/dev/null || true)"
  if [[ -z "\$VAULT_PATH" ]]; then
    exit 0
  fi
  echo "\$VAULT_PATH" > "\$LAST_VAULT_FILE"
fi

PASSPHRASE="\$(osascript -e 'text returned of (display dialog "Enter passphrase to unlock DSH Vault:" default answer "" with hidden answer with title "DSH Vault" buttons {"Cancel", "Unlock"} default button "Unlock")' 2>/dev/null || true)"
if [[ -z "\$PASSPHRASE" ]]; then
  exit 0
fi

export DSH_VAULT_PASSPHRASE="\$PASSPHRASE"
exec node "\$REPO_ROOT/packages/vault/bin/dsh-vault.mjs" open "\$VAULT_PATH"
EOF

chmod +x "$APP_DIR/Contents/MacOS/dsh-vault-app"
echo "Built macOS App Bundle: $APP_DIR"

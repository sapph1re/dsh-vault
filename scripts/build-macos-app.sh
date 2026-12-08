#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
BIN_DIR="$ROOT_DIR/bin"
DIST_DIR="$ROOT_DIR/dist"
APP_DIR="$DIST_DIR/DSH Vault.app"
ICON_SRC="$ROOT_DIR/assets/icon-source.png"

mkdir -p "$BIN_DIR" "$DIST_DIR"

if [[ "$(uname -s)" != "Darwin" ]]; then
  echo "macOS app build skipped on $(uname -s)"
  exit 0
fi

# 1. Build native macOS rguard
"$ROOT_DIR/scripts/build-rguard.sh"

# 2. Build lightweight Menu Bar companion (for CLI `dsh-vault open`)
echo "Compiling native macOS Menu Bar & Sleep-Lock Watchdog..."
swiftc -O -framework AppKit \
  "$ROOT_DIR/packages/macos-menubar/src/main.swift" \
  -o "$BIN_DIR/dsh-vault-menubar"
chmod +x "$BIN_DIR/dsh-vault-menubar"
echo "Built: $BIN_DIR/dsh-vault-menubar"

# 3. Build modern SwiftUI + AppKit native macOS GUI application (DSH Vault.app)
echo "Compiling modern SwiftUI macOS GUI app (DSH Vault.app)..."
rm -rf "$APP_DIR"
mkdir -p "$APP_DIR/Contents/MacOS" "$APP_DIR/Contents/Resources"

swiftc -O -framework AppKit -framework SwiftUI \
  "$ROOT_DIR/packages/macos-app/src/main.swift" \
  -o "$APP_DIR/Contents/MacOS/DSH Vault"
chmod +x "$APP_DIR/Contents/MacOS/DSH Vault"

# 4. Generate retina AppIcon.icns from assets/icon-source.png (if present)
ICON_PLIST_KEY=""
if [[ -f "$ICON_SRC" ]]; then
  echo "Generating retina macOS AppIcon.icns from $ICON_SRC..."
  ICONSET_DIR="$(mktemp -d)/AppIcon.iconset"
  mkdir -p "$ICONSET_DIR"
  for sz in 16 32 128 256 512; do
    sips -z "$sz" "$sz" "$ICON_SRC" --out "$ICONSET_DIR/icon_${sz}x${sz}.png" >/dev/null
    sz2=$((sz * 2))
    sips -z "$sz2" "$sz2" "$ICON_SRC" --out "$ICONSET_DIR/icon_${sz}x${sz}@2x.png" >/dev/null
  done
  iconutil -c icns "$ICONSET_DIR" -o "$APP_DIR/Contents/Resources/AppIcon.icns"
  rm -rf "$(dirname "$ICONSET_DIR")"
  ICON_PLIST_KEY="  <key>CFBundleIconFile</key>
  <string>AppIcon</string>"
fi

cat > "$APP_DIR/Contents/Info.plist" << PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key>
  <string>DSH Vault</string>
  <key>CFBundleDisplayName</key>
  <string>DSH Vault</string>
  <key>CFBundleIdentifier</key>
  <string>dev.dsh-vault.app</string>
  <key>CFBundleVersion</key>
  <string>0.4.0</string>
  <key>CFBundleShortVersionString</key>
  <string>0.4.0</string>
  <key>CFBundleExecutable</key>
  <string>DSH Vault</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>LSMinimumSystemVersion</key>
  <string>13.0</string>
  <key>NSHighResolutionCapable</key>
  <true/>
$ICON_PLIST_KEY
  <key>DSHVaultRepoRoot</key>
  <string>$ROOT_DIR</string>
</dict>
</plist>
PLIST

echo "Built native macOS GUI app: $APP_DIR"

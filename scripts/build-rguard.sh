#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
OUT_DIR="$ROOT_DIR/bin"
mkdir -p "$OUT_DIR"

if [[ "$(uname -s)" != "Darwin" ]]; then
  echo "rguard Swift binaries are macOS-only (skipping on $(uname -s))"
  exit 0
fi

echo "Compiling native macOS rguard suite (Swift + Darwin libproc)..."
swiftc -O \
  "$ROOT_DIR/packages/rguard/src/main.swift" \
  -o "$OUT_DIR/rguard"

swiftc -O \
  "$ROOT_DIR/packages/rguard/src/watchdog.swift" \
  -o "$OUT_DIR/rguard-watchdog"

swiftc -O \
  "$ROOT_DIR/packages/rguard/src/ram-allow.swift" \
  -o "$OUT_DIR/ram-allow"

chmod +x "$OUT_DIR/rguard" "$OUT_DIR/rguard-watchdog" "$OUT_DIR/ram-allow"
mkdir -p "$OUT_DIR/shims"
ln -sf "../rguard" "$OUT_DIR/shims/bash"
echo "Built: $OUT_DIR/rguard, $OUT_DIR/rguard-watchdog, $OUT_DIR/ram-allow (+ bash shim: $OUT_DIR/shims/bash)"

#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
OUT_DIR="$ROOT_DIR/bin"
mkdir -p "$OUT_DIR"

if [[ "$(uname -s)" != "Darwin" ]]; then
  echo "rguard Swift binary is macOS-only (skipping on $(uname -s))"
  exit 0
fi

echo "Compiling native macOS rguard (Swift + Darwin libproc)..."
swiftc -O \
  "$ROOT_DIR/packages/rguard/src/main.swift" \
  -o "$OUT_DIR/rguard"

chmod +x "$OUT_DIR/rguard"
mkdir -p "$OUT_DIR/shims"
ln -sf "../rguard" "$OUT_DIR/shims/bash"
echo "Built: $OUT_DIR/rguard (+ bash shim: $OUT_DIR/shims/bash)"

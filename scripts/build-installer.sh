#!/usr/bin/env bash
# Builds release/Topping-Control-Setup-<version>.exe
# Needs: Node.js, and NSIS (makensis) - on Linux: apt install nsis; on Windows: install NSIS and add it to PATH.
set -euo pipefail
cd "$(dirname "$0")/.."
VERSION=$(node -p "require('./package.json').version")

# 1. Package the Electron app for Windows x64 (unpacked folder, no signing - no Wine needed).
npx electron-builder --win dir --x64
rm -f release/win-unpacked/resources/app-update.yml

# 2. Wrap it in a per-user NSIS installer.
makensis -V2 \
  -DVERSION="$VERSION" \
  -DSRCDIR="$PWD/release/win-unpacked" \
  -DOUTFILE="$PWD/release/Topping-Control-Setup-$VERSION.exe" \
  installer/installer.nsi

echo "Built release/Topping-Control-Setup-$VERSION.exe"

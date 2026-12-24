#!/bin/bash
# Build FigmaBridge.app (release) with the daemon embedded, and sign it.
# Usage: ./build-app.sh [--install]     (--install copies to ~/Applications)
set -euo pipefail
cd "$(dirname "$0")"
APP="build/FigmaBridge.app"
BUNDLE_ID="local.figmabridge.app"

swift build -c release
rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources/daemon" "$APP/Contents/Resources/shim"
cp .build/release/FigmaBridge "$APP/Contents/MacOS/FigmaBridge"

# Embed the daemon (source + production deps). Tests and logs are not needed at runtime.
rsync -a --exclude 'test' --exclude '.DS_Store' ../daemon/src ../daemon/package.json ../daemon/package-lock.json "$APP/Contents/Resources/daemon/"
rsync -a ../daemon/node_modules "$APP/Contents/Resources/daemon/"
cp ../shim/shim.mjs "$APP/Contents/Resources/shim/shim.mjs"
cp icon/AppIcon.icns "$APP/Contents/Resources/AppIcon.icns"

cat > "$APP/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleIdentifier</key><string>$BUNDLE_ID</string>
  <key>CFBundleName</key><string>Figma Bridge</string>
  <key>CFBundleDisplayName</key><string>Figma Bridge</string>
  <key>CFBundleExecutable</key><string>FigmaBridge</string>
  <key>CFBundleIconFile</key><string>AppIcon</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>0.4.1</string>
  <key>CFBundleVersion</key><string>1</string>
  <key>LSMinimumSystemVersion</key><string>14.0</string>
  <key>LSUIElement</key><true/>
  <key>NSHighResolutionCapable</key><true/>
</dict></plist>
PLIST

# Stable signing identity keeps macOS privacy grants (Accessibility, Local Network) attached across rebuilds.
# Falls back to ad-hoc if no Apple Development identity exists.
ID=$(security find-identity -v -p codesigning | awk -F'"' '/Apple Development/ {print $2; exit}')
if [ -n "${ID:-}" ]; then
  codesign --force --sign "$ID" --options runtime --identifier "$BUNDLE_ID" "$APP"
  echo "Signed with: Apple Development identity"
else
  codesign --force --sign - --identifier "$BUNDLE_ID" "$APP"
  echo "Signed ad-hoc (no Apple Development identity found); privacy grants may reset after rebuilds"
fi
codesign --verify --strict "$APP" && echo "Signature OK"

if [ "${1:-}" = "--install" ]; then
  mkdir -p "$HOME/Applications"
  rm -rf "$HOME/Applications/FigmaBridge.app"
  cp -R "$APP" "$HOME/Applications/FigmaBridge.app"
  echo "Installed to ~/Applications/FigmaBridge.app"
fi
echo "Built $APP"

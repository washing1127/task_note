#!/usr/bin/env bash
set -eu
cd "$(dirname "$0")/.."
app='dist/Task Note.app'
contents="$app/Contents"
mkdir -p "$contents/MacOS" "$contents/Resources"
clang -fobjc-arc -framework Cocoa -framework WebKit -framework UniformTypeIdentifiers -lsqlite3 src/macos/main.m -o "$contents/MacOS/TaskNote"
node scripts/web.mjs "$contents/Resources"
cp src/macos/TaskNote.icns src/storage/schema.sql "$contents/Resources/"
rm -f "$contents/Resources/glass.css"
cat > "$contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>TaskNote</string>
<key>CFBundleIdentifier</key><string>local.tasknote.desktop</string>
<key>CFBundleIconFile</key><string>TaskNote.icns</string>
<key>CFBundleName</key><string>Task Note</string>
<key>CFBundleVersion</key><string>13</string>
<key>CFBundleShortVersionString</key><string>1.3.0</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>NSHighResolutionCapable</key><true/>
</dict></plist>
PLIST
codesign --force --sign - "$app"
# Refresh the bundle timestamp after in-place builds so macOS reloads its icon.
touch "$app"

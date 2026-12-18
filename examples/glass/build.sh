set -eu
cd "$(dirname "$0")"
app="../../dist/Task Note Glass.app"
bundle="$app/Contents"
out="$bundle/Resources"
mkdir -p "$bundle/MacOS" "$out"
clang -fobjc-arc -framework Cocoa -framework WebKit preview.m -o "$bundle/MacOS/GlassPreview"
node ../../scripts/web.mjs "$out"
cp ../../src/macos/TaskNote.icns glass.css sample.js "$out/"
# Remove the legacy bundled renderer (which included the wallpaper).
rm -f "$out/fx.js" "$out/LICENSE-liquid-glass"
sed -e 's|</head>|<link rel="stylesheet" href="glass.css"></head>|' -e 's|<body>|<body class="preview">|' \
    -e 's|<script src="board.js">|<script src="sample.js"></script><script src="board.js">|' \
    ../../src/ui/index.html > "$out/index.html"
cat > "$bundle/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>GlassPreview</string>
<key>CFBundleIdentifier</key><string>local.tasknote.glasspreview</string>
<key>CFBundleName</key><string>Task Note Glass</string>
<key>CFBundleIconFile</key><string>TaskNote.icns</string>
<key>CFBundleVersion</key><string>1</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>NSHighResolutionCapable</key><true/>
</dict></plist>
PLIST
codesign --force --sign - "$app"

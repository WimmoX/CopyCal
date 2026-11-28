#!/bin/zsh
# Builds the zip to upload to the Chrome Web Store: only the files the extension needs, no docs or store sources.
set -e
cd "${0:A:h}/.."
v=$(python3 -c "import json; print(json.load(open('manifest.json'))['version'])")
mkdir -p dist
out="dist/copycal-$v.zip"
rm -f "$out"
zip -q -X "$out" manifest.json background.js content.js popup.html popup.js icons/icon16.png icons/icon32.png icons/icon48.png icons/icon128.png
unzip -l "$out"
echo "→ $out"

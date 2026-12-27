#!/usr/bin/env bash
set -euo pipefail
[[ "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ && "$GITHUB_REF" == "refs/tags/v$VERSION" ]] || exit 1
node -e '
const pair = require("./revisions.json");
const {VERSION, GITHUB_SHA, ELECTRON_SHA} = process.env;
if (pair.version !== VERSION || pair.server !== GITHUB_SHA || pair.electron !== ELECTRON_SHA) process.exit(1);
'
files=("IGS-Inventory-$VERSION-win-x64.exe"
       "IGS-Inventory-$VERSION-mac-x64.dmg" server-source.zip electron-source.zip revisions.json)
for file in "${files[@]}" images-{amd64,arm64}.tar.gz; do
  [[ -s "$file" && ! -L "$file" ]] || { echo "Missing or empty $file"; exit 1; }
done
for archive in server-source.zip electron-source.zip; do unzip -tq "$archive"; done
sha256sum "${files[@]}" > SHA256SUMS.txt
sha256sum -c SHA256SUMS.txt

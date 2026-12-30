#!/bin/sh
# Makes dist/sudopay-fossbilling-<version>.zip for the FOSSBilling extension directory: manifest.json at its root.
set -e
cd "$(dirname "$0")"
version=$(sed -n "s/.*const VERSION = '\(.*\)';/\1/p" Sudopay/Sudopay.php)
grep -q "\"version\": \"$version\"" Sudopay/manifest.json || { echo "manifest.json has another version" >&2; exit 1; }
zip="sudopay-fossbilling-$version.zip"
rm -rf dist
mkdir -p dist/tmp
cp Sudopay/* README.md ../LICENSE dist/tmp/
(cd dist/tmp && zip -qrX "../$zip" . -x '*.DS_Store')
rm -rf dist/tmp
echo "dist/$zip"

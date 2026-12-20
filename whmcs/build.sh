#!/bin/sh
# Makes dist/sudopay-whmcs-<version>.zip: unpacked into the WHMCS folder, it puts the files in place.
set -e
cd "$(dirname "$0")"
version=$(sed -n "s/.*const VERSION = '\(.*\)';/\1/p" modules/gateways/sudopay.php)
zip="dist/sudopay-whmcs-$version.zip"
rm -rf dist
mkdir -p dist/tmp
cp -R modules README.md dist/tmp/
cp ../LICENSE dist/tmp/
(cd dist/tmp && zip -qrX "../sudopay-whmcs-$version.zip" modules README.md LICENSE -x '*.DS_Store')
rm -rf dist/tmp
echo "$zip"

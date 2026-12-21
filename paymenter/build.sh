#!/bin/sh
# Makes dist/sudopay-paymenter-<version>.zip: one SudoPay/ folder, for Extensions → Upload Extension
# in the Paymenter admin, or to unpack into extensions/Gateways/.
set -e
cd "$(dirname "$0")"
version=$(sed -n "s/.*const VERSION = '\(.*\)';/\1/p" extensions/Gateways/SudoPay/SudoPay.php)
zip="dist/sudopay-paymenter-$version.zip"
rm -rf dist
mkdir -p dist/tmp
cp -R extensions/Gateways/SudoPay dist/tmp/
cp README.md ../LICENSE dist/tmp/SudoPay/
(cd dist/tmp && zip -qrX "../sudopay-paymenter-$version.zip" SudoPay -x '*.DS_Store')
rm -rf dist/tmp
echo "$zip"

#!/bin/sh
# Runs test/woocommerce.php in a throwaway shop: MariaDB, WordPress and WooCommerce in Docker. Everything is removed after.
set -e
cd "$(dirname "$0")/.."
net=sudopay-woocommerce-test
trap 'docker stop -t 0 $net-db >/dev/null 2>&1 || true; docker network rm $net >/dev/null 2>&1 || true' EXIT
docker network create $net >/dev/null
docker run -d --rm --name $net-db --network $net -e MARIADB_ROOT_PASSWORD=r -e MARIADB_DATABASE=wp mariadb:11 >/dev/null
docker run --rm -i --user root --network $net -e DB=$net-db -v "$PWD/woocommerce:/src:ro" -v "$PWD/test:/t:ro" --entrypoint sh wordpress:cli <<'EOF'
set -e
wp() { php -d memory_limit=512M /usr/local/bin/wp --allow-root "$@"; }
mkdir -p /var/www/html && cd /var/www/html
until nc -z "$DB" 3306; do sleep 1; done
sleep 2
wp core download --quiet
wp config create --dbname=wp --dbuser=root --dbpass=r --dbhost="$DB" --skip-check --quiet
wp core install --url=http://shop.test --title=S --admin_user=a --admin_password=a --admin_email=a@shop.test --skip-email --quiet
wp plugin install woocommerce --activate --quiet
plugin=sudopay-crypto-payments-for-woocommerce
cp -R /src wp-content/plugins/$plugin
# WooCommerce finishes its own installation in the first command and the plugin stays off: the second one turns it on.
wp plugin activate $plugin --quiet
wp plugin activate $plugin --quiet
wp eval-file /t/woocommerce.php
EOF

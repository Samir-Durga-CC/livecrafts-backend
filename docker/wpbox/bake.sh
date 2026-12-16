#!/bin/bash
# Runs once at image build: installs WordPress at /site (the path it will have at run time), then keeps it as the template.
set -e
export HOME=/tmp
mkdir -p /site && cp -a /usr/src/wordpress/. /site/ && cd /site
php -r '$z = new ZipArchive; if ($z->open("/tmp/sqlite.zip") !== true) exit(1); $z->extractTo("/site/wp-content/plugins/");'
sed -e "s#{SQLITE_IMPLEMENTATION_FOLDER_PATH}#/site/wp-content/plugins/sqlite-database-integration#g" \
    -e "s#{SQLITE_PLUGIN}#sqlite-database-integration/load.php#g" \
    wp-content/plugins/sqlite-database-integration/db.copy > wp-content/db.php
cp -r /tmp/livecrafts wp-content/plugins/livecrafts
mkdir -p wp-content/mu-plugins wp-content/uploads && cp /opt/lc/lc-sandbox.php wp-content/mu-plugins/
WP="wp --allow-root --path=/site"
$WP config create --dbname=wp --dbuser=x --dbpass=x --skip-check --quiet
php -r '$c = file_get_contents("wp-config.php"); $add = file_get_contents("/opt/lc/wp-config-extra.php");
        $c = preg_replace("#/\* That.s all, stop editing#", $add . "\n$0", $c, 1, $n); if (!$n) exit(1); file_put_contents("wp-config.php", $c);'
$WP core install --url=http://localhost --title="My WordPress Site" --admin_user=lc \
    --admin_password="$(head -c 24 /dev/urandom | base64 | tr -dc 'A-Za-z0-9')" --admin_email=lc@example.test --skip-email
$WP plugin delete akismet hello >/dev/null 2>&1 || true
$WP plugin activate livecrafts
# The baked plugins (plugins.txt): unpacked from /tmp/extra-plugins/<slug>.zip and activated, so a box starts with them.
SLUGS="$(grep -v '^#' /opt/lc/plugins.txt | awk 'NF {print $1}')"
for slug in $SLUGS; do
  php -r '$z = new ZipArchive; if ($z->open($argv[1]) !== true) exit(1); $z->extractTo("/site/wp-content/plugins/");' "/tmp/extra-plugins/$slug.zip"
done
[ -n "$SLUGS" ] && $WP plugin activate $SLUGS
$WP transient delete elementor_activation_redirect >/dev/null 2>&1 || true   # no onboarding redirect on the first wp-admin visit
$WP rewrite structure '/%postname%/'
$WP rewrite flush
# Fail the build if the plugin does not run on SQLite here.
for slug in $SLUGS; do $WP plugin is-active "$slug" || { echo "baked plugin $slug is not active" >&2; exit 1; }; done
$WP eval 'if (!function_exists("livecrafts_install")) { fwrite(STDERR, "livecrafts not loaded\n"); exit(1); } echo "baked: WP ", get_bloginfo("version"), " + livecrafts ", (defined("LIVECRAFTS_VERSION") ? LIVECRAFTS_VERSION : "?"), "\n";'
echo "baked plugins: $(echo $SLUGS)"
chmod -R a+rX /site   # the box runs as the caller (non-root): it must be able to copy the template, SQLite folder included
mv /site /opt/site-template

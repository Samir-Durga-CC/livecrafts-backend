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
# Elementor's MCP (free Elementor 4.4+): its page-building tools on WordPress's MCP server. Off until this option is set.
$WP option update elementor_mcp_enabled 1
# A page template for Elementor pages that keeps the theme's header and footer but drops the page title and the narrow
# content column (Elementor's own "full width" template drops the block theme's header and footer instead).
$WP eval '$t = get_stylesheet();
  $c = "<!-- wp:template-part {\"slug\":\"header\",\"theme\":\"$t\"} /-->\n"
     . "<!-- wp:group {\"tagName\":\"main\",\"align\":\"full\",\"style\":{\"spacing\":{\"margin\":{\"top\":\"0\"},\"padding\":{\"top\":\"0\",\"bottom\":\"0\"}}},\"layout\":{\"type\":\"default\"}} -->\n"
     . "<main class=\"wp-block-group alignfull\" style=\"margin-top:0;padding-top:0;padding-bottom:0\"><!-- wp:post-content {\"align\":\"full\",\"layout\":{\"type\":\"default\"}} /--></main>\n"
     . "<!-- /wp:group -->\n<!-- wp:template-part {\"slug\":\"footer\",\"theme\":\"$t\"} /-->";
  $id = wp_insert_post(array("post_type" => "wp_template", "post_name" => "page-full-width", "post_title" => "Full width (no title)",
    "post_excerpt" => "Theme header and footer, the page content edge to edge, no page title. For Elementor pages.",
    "post_status" => "publish", "post_content" => $c), true);
  if (is_wp_error($id)) { fwrite(STDERR, $id->get_error_message() . "\n"); exit(1); }
  wp_set_object_terms($id, $t, "wp_theme");
  if (!isset(wp_get_theme()->get_page_templates(null, "page")["page-full-width"])) { fwrite(STDERR, "page-full-width is not a page template\n"); exit(1); }'
# Save Elementor's MCP tool list in the image (lc-elementor-mcp answers tools/list from it before a box's WordPress runs):
# serve the site for a moment, read the list with a throwaway login, then remove the login.
php -S 127.0.0.1:8098 -t /site /opt/lc/router.php >/tmp/bake-php.log 2>&1 &
PHP_PID=$!
php -r 'for ($i = 0; $i < 100; $i++) { if (@file_get_contents("http://127.0.0.1:8098/wp-login.php") !== false) exit(0); usleep(100000); } exit(1);'
APP="$($WP eval 'list($p, $item) = WP_Application_Passwords::create_new_application_password(get_user_by("login", "lc")->ID, array("name" => "bake")); echo $item["uuid"], " ", $p;')"
LC_MCP_USER=lc LC_MCP_PASS="${APP#* }" LC_MCP_URL=http://127.0.0.1:8098/wp-json/mcp/mcp-adapter-default-server \
  php /usr/local/bin/lc-elementor-mcp --dump-tools > /opt/lc/elementor-tools.json || { kill $PHP_PID; cat /tmp/bake-php.log >&2; exit 1; }
kill $PHP_PID
$WP user application-password delete lc "${APP%% *}"
php -r '$t = json_decode(file_get_contents("/opt/lc/elementor-tools.json"), true)["tools"] ?? []; $n = array_column($t, "name");
  if (!in_array("elementor-build-composition", $n, true)) { fwrite(STDERR, "Elementor MCP tools missing from the saved list\n"); exit(1); }
  echo "elementor mcp tools: ", count($n), "\n";'
chmod 644 /opt/lc/elementor-tools.json
# Fail the build if the plugin does not run on SQLite here.
for slug in $SLUGS; do $WP plugin is-active "$slug" || { echo "baked plugin $slug is not active" >&2; exit 1; }; done
$WP eval 'if (!function_exists("livecrafts_install")) { fwrite(STDERR, "livecrafts not loaded\n"); exit(1); } echo "baked: WP ", get_bloginfo("version"), " + livecrafts ", (defined("LIVECRAFTS_VERSION") ? LIVECRAFTS_VERSION : "?"), "\n";'
echo "baked plugins: $(echo $SLUGS)"
chmod -R a+rX /site   # the box runs as the caller (non-root): it must be able to copy the template, SQLite folder included
mv /site /opt/site-template

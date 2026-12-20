#!/bin/bash
set -Eeuo pipefail
umask 077
domain=$1
run=$2
home=$3
source_url=$4
checksum=$5
version=$6
project=${7:-}
root="$HOME/domains/$domain/public_html"
work="$HOME/.livecrafts/$run"
url="https://$domain"
if [[ -n "$project" ]]; then
  [[ "$project" =~ ^[a-z0-9][a-z0-9-]{1,62}$ ]]
  root="$root/$project"
  url="$url/$project"
elif [[ "$domain" = project-in-progress.com ]]; then
  exit 1
fi
cd "$root"
test "$(pwd -P)" = "$root"
test -f wp-config.php && test ! -L wp-config.php || exit 1
test -f wp-load.php && test ! -L wp-load.php || exit 1
exec 9>"$HOME/.livecrafts/$domain.lock"
flock -n 9
safe_wp() { wp --skip-themes --skip-plugins "$@"; }
test "$(safe_wp core version)" = "$version"
test ! -e .maintenance
echo "$checksum  $work/package.zip" | sha256sum -c -
safe_wp eval-file "$work/import.php" check "$url" "$home" | grep LC_READY
test -f "$root/wp-config.php"
test ! -e "$work/backup.sql"
safe_wp db export "$work/backup.sql" --add-drop-table
test -s "$work/backup.sql"
tar -czf "$work/content.tar.gz" wp-content
cp wp-config.php "$work/config.bak"
if test -f .htaccess; then cp .htaccess "$work/htaccess.bak"; fi
rollback() {
  trap - ERR HUP TERM
  set +e
  mv wp-content "$work/failed-content" &&
  tar -xzf "$work/content.tar.gz" &&
  safe_wp db import "$work/backup.sql" &&
  cp "$work/config.bak" wp-config.php &&
  { if test -f "$work/htaccess.bak"; then cp "$work/htaccess.bak" .htaccess; else rm -f .htaccess; fi; } &&
  safe_wp cache flush && rm -f .maintenance && echo LC_RESTORED
  exit 1
}
echo LC_BACKED_UP
trap rollback ERR HUP TERM
safe_wp maintenance-mode activate
umask 022
safe_wp eval-file "$work/import.php" import "$url" "$home" "$work/import.php" | grep LC_IMPORTED
prefix=$(safe_wp db prefix)
[[ "$prefix" =~ ^[a-zA-Z0-9_]+$ ]]
tables=("${prefix}"{posts,postmeta,options,termmeta,terms,term_taxonomy,comments,commentmeta,links})
safe_wp search-replace "$source_url" "$url" "${tables[@]}" --precise --recurse-objects --report-changed-only
safe_wp search-replace "${source_url//\//\\/}" "${url//\//\\/}" "${tables[@]}" --precise --report-changed-only
safe_wp search-replace /site/wp-content "$root/wp-content" "${tables[@]}" --precise --report-changed-only
safe_wp cache flush
wp rewrite flush
wp eval 'if (!wp_get_theme()->exists() || !is_readable(get_stylesheet_directory()."/style.css")) WP_CLI::error("Theme unavailable");'
wp maintenance-mode deactivate
test "$(curl -fsS --max-time 35 "$url/?lc_check=$run" -o "$work/check.html" -w '%{http_code}')" = 200
grep -Eq "page-id-$home([^0-9]|$)|data-elementor-id=.$home[^0-9]|post-$home([^0-9]|$)" "$work/check.html"
trap - ERR HUP TERM
rm -f "$work/package.zip" "$work/check.html"
echo LC_VERIFIED

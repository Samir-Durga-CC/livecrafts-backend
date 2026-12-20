#!/bin/bash
# Simulated WP-CLI and HTTP. All paths belong to the test fixture.
set -eu
installer="$(pwd)/migration/install.sh"
export HOME=$(mktemp -d)
trap 'rm -rf -- "$HOME"' EXIT
export PATH="$HOME/bin:$PATH"
mkdir "$HOME/bin"
cat >"$HOME/bin/wp" <<'WP'
#!/bin/bash
case "$*" in
 *"core version") echo 7.0;;
 *"db prefix") echo custom_;;
 *"eval-file "*" check "*) echo LC_READY;;
 *"db export "*) echo backup > "$5";;
 *"db import "*) cp "$5" db-result;;
 *"maintenance-mode activate") touch .maintenance;;
 *"maintenance-mode deactivate") rm .maintenance;;
 *"eval-file "*" import "*) echo new > wp-content/content; echo LC_IMPORTED;;
esac
WP
cat >"$HOME/bin/curl" <<'CURL'
#!/bin/bash
while [ "$1" != "-o" ]; do shift; done
echo "page-id-$RENDERED" > "$2"
printf 200
CURL
printf '#!/bin/bash\nexit 0\n' > "$HOME/bin/flock"
chmod +x "$HOME/bin/"*
for test in success failure; do
  dir="$HOME/domains/$test.example/public_html"
  work="$HOME/.livecrafts/$test"
  mkdir -p "$dir/wp-content" "$work"
  echo old > "$dir/wp-content/content"
  echo config > "$dir/wp-config.php"
  echo package > "$work/package.zip"
  hash=$(sha256sum "$work/package.zip" | cut -d' ' -f1)
  export RENDERED=19
  if [ "$test" = failure ]; then export RENDERED=190; fi
  if bash "$installer" "$test.example" "$test" 19 https://source.example/site_123 "$hash" 7.0; then
    test "$test" = success
    grep -q new "$dir/wp-content/content"
  else
    test "$test" = failure
    grep -q old "$dir/wp-content/content"
    grep -q backup "$dir/db-result"
  fi
  test ! -e "$dir/.maintenance"
done
echo "Simulated install and rollback passed."

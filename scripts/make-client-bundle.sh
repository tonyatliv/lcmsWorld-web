#!/usr/bin/env bash
# Static-only deployment: the files the browser fetches from the web server.
# No api.php, no bin/, no data/inbox/jobs: conversion (including .raw through
# the plugins/ folder) happens in the browser.
set -euo pipefail

REPO="$(cd "$(dirname "$0")/.." && pwd)"
OUT="$REPO/client-bundle"

echo "building the viewer"
(cd "$REPO/viewer" && npm run build >/dev/null)

rm -rf "$OUT"
mkdir -p "$OUT"
cp -a "$REPO/viewer/dist/." "$OUT/"

# dev-only test data and e2e fixtures stay out of the web deployment
rm -rf "$OUT/local" "$OUT/fixtures"

# installed input plugins (input plugin plan 2.2)
if [ -d "$REPO/viewer/plugins-local" ]; then
    echo "copying plugins from viewer/plugins-local/"
    cp -a "$REPO/viewer/plugins-local" "$OUT/plugins"
fi

# Apache config for shared hosting (public_html). Without it the Blazor raw
# plugin downloads its UNCOMPRESSED wasm (~17 MB): the loader only uses the
# pre-compressed .br/.gz copies when the server labels them with
# Content-Encoding. nginx equivalent: brotli_static/gzip_static on, or the
# same rewrite + header mapping.
cat > "$OUT/.htaccess" <<'HTTPEOF'
AddType application/wasm .wasm

<IfModule mod_deflate.c>
  AddOutputFilterByType DEFLATE application/javascript application/json text/html image/svg+xml application/wasm
</IfModule>

<IfModule mod_rewrite.c>
  RewriteEngine On
  RewriteCond %{HTTP:Accept-Encoding} br
  RewriteCond %{REQUEST_FILENAME}\.br -f
  RewriteRule ^(.*)$ $1.br [L]
  RewriteCond %{HTTP:Accept-Encoding} gzip
  RewriteCond %{REQUEST_FILENAME}\.gz -f
  RewriteRule ^(.*)$ $1.gz [L]
</IfModule>

<IfModule mod_headers.c>
  <FilesMatch "\.wasm\.br$">
    Header set Content-Encoding "br"
    Header set Vary "Accept-Encoding"
  </FilesMatch>
  <FilesMatch "\.wasm\.gz$">
    Header set Content-Encoding "gzip"
    Header set Vary "Accept-Encoding"
  </FilesMatch>
  # assets are content-hashed and Blazor checks integrity: browsers may cache hard.
  # "private": shared caches (a host's front-end nginx) must not store them - one
  # stored a 304 for the tile worker and replayed it, empty, to every new visitor,
  # so phones and fresh browsers could not start it (2026-11-22)
  <FilesMatch "\.(wasm|js|css)(\.(br|gz))?$">
    Header set Cache-Control "private, max-age=31536000, immutable"
  </FilesMatch>
</IfModule>
HTTPEOF

echo "client-bundle:"
find "$OUT" -maxdepth 2 | sort | sed "s|$OUT|.|"
du -sh "$OUT"

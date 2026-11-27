# Deploying the lcms server

The bundle (K7, built by `scripts/make-server-bundle.sh`) is one folder: the built
viewer (`index.html`, `assets/`, `demo/`), `api.php`, `config.php`, `.htaccess`,
`server.json`, `convert.html`, `convert.js`, plus `data/`, `inbox/`, `jobs/`,
`bin/lcms`, `bin/raw2scans/` and, when installed, `plugins/`.

## Steps

1. Copy the whole folder to the web server (any folder under the web root).
2. Make `data/`, `inbox/` and `jobs/` writable by the web server user.
3. `chmod +x bin/lcms bin/raw2scans/raw2scans`.
4. Set `$TOKEN` in `config.php` (a long random string; it guards
   upload/convert/delete). Empty `$TOKEN` disables those three actions.
5. PHP settings: `exec` must be allowed (not in `disable_functions`). Nothing
   else special: uploads arrive in 8 MB chunks through `api.php`, so
   `upload_max_filesize` / `post_max_size` / `max_execution_time` for uploads
   do not apply.

## How to test after deploying

1. `curl 'https://…/api.php?action=list'` -> JSON with `"files"` and `"jobs"`.
2. Open the demo link `…/?url=demo/small.lcms` in the browser.
3. `curl -sI -H 'Range: bytes=0-63' 'https://…/data/<name>.lcms'` must answer
   **206** with a `Content-Range` header. If it answers 200 (some servers ignore
   Range for static files), set `"useApiRead": true` in `server.json` so the
   viewer reads through `api.php` (which implements ranges itself).
4. Upload and convert a small mzML through `convert.html` with the token.

## Apache

The included `.htaccess` does everything: no gzip for `.lcms`, the MIME type,
and 403 for `inbox/`, `jobs/`, `bin/` and `config.php`. Requires `mod_rewrite`.

## nginx

Equivalent lines inside the `server { ... }` block:

```nginx
location ~* \.lcms$ {
    gzip off;
    default_type application/octet-stream;
}
location ~ ^/(inbox|jobs|bin)/ {
    deny all;
    return 403;
}
location = /config.php {
    deny all;
    return 403;
}
location ~ \.php$ {
    include fastcgi_params;
    fastcgi_pass unix:/run/php/php8.3-fpm.sock;
    fastcgi_param SCRIPT_FILENAME $document_root$fastcgi_script_name;
}
```

`php-cli` (for tests) or `php-fpm` (for serving) must be installed; `bash` must
exist for `convert`. `bin/raw2scans` contains Thermo's library and is covered
by Thermo's licence — see `tools/raw2scans/README.md`. If the bundle has a
`plugins/` folder (the RAW input plugin, copied from `viewer/plugins-local/`
by the bundle script), drop it in unchanged: it is served statically, the
viewer fetches `plugins/manifest.json` at start-up and shows the plugin's
licence notice before first use. Without it the viewer has no .raw input.

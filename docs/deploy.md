# Deploying

_Audience: administrators._

There are two ways to put the viewer on a web server.

| | Static viewer only | Viewer with the PHP server |
|---|---|---|
| Built by | `scripts/make-client-bundle.sh` (or `npm run build` in `viewer/`) | `scripts/make-server-bundle.sh` (into `server-bundle/`) |
| Contains | the built viewer; conversion happens in the browser | the built viewer plus `api.php`, `convert.html`, `server.json`, `bin/lcms` and the `data/`, `inbox/`, `jobs/` folders |
| Gives | opening `.lcms` files by URL, in-browser builds | also upload and conversion on the server, File > Open from server, `?file=` links |
| Guide | [user/hosting.md](user/hosting.md) | [`server/README-DEPLOY.md`](../server/README-DEPLOY.md) |

`server/README-DEPLOY.md` stays beside the server code because the bundle script copies it
into the bundle. The viewer side of the server set-up (`server.json`) is described in
[reference/server-json.md](reference/server-json.md).

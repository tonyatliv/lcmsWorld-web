# `server.json` reference

_Audience: developers and administrators._

`server.json` sits beside the viewer's `index.html` when the viewer is deployed with the
server bundle. The viewer fetches it once (`loadServerConfig` in `viewer/src/main.ts`). If it
is missing, or is not valid JSON of the shape below, the viewer behaves exactly as without a
server: no server menu items, no `?file=` links (`parseServerConfig` in
`viewer/src/server/link.ts`).

| Key | Type | Default | Meaning |
|---|---|---|---|
| `api` | string | required | URL of `api.php`, relative to the page. Used for the server file list (File > Open from server) and, with `useApiRead`, for reading files. |
| `data` | string | required | URL of the folder that holds the `.lcms` files, relative to the page. `?file=<name>` reads `<data>/<name>` directly (a trailing `/` is added if missing). |
| `useApiRead` | boolean | `false` | `true`: read files through `api.php?action=read&file=<name>` instead of from `data/`. Use it when the web server ignores HTTP Range requests for static files (see `server/README-DEPLOY.md`). Any value other than `true` counts as `false`. |

File names in `?file=` must pass the name rule of `PLAN_SERVER.md` 1.6 (`nameOk` in
`viewer/src/server/link.ts`); other names are refused.

The bundle ships this file as `{"api":"api.php","data":"data/","useApiRead":false}`
(`server/server.json`).

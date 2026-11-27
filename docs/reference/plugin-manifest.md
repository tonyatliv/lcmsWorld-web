# Plugin manifest reference

_Audience: plugin authors and developers._

The manifest is `plugins/manifest.json` beside the viewer page. How it is used is described
in [plugins.md](../plugins.md); this page is the key-by-key schema, taken from
`viewer/src/plugins/manifest.ts`.

A missing manifest, or one that is not valid JSON, means "no plugins" with no warning. A
manifest whose top level is wrong is ignored with a console warning. An entry with any
problem (an unknown key, a missing or wrong value) is skipped with a console warning; the
other entries still load.

## Top level

| Key | Type | Meaning |
|---|---|---|
| `v` | number | Must be `1`. |
| `plugins` | array | The plugin entries below. |

## Plugin entry

| Key | Type | Required | Meaning |
|---|---|---|---|
| `id` | string | yes | Stable identifier; keys the on/off switch and the "notice accepted" record. |
| `name` | string | yes | Shown in the Plugins menu, the About dialog and messages. |
| `about` | string | yes | Shown by Plugins > About and in Help > About. |
| `extensions` | array of strings | yes, non-empty | File extensions the plugin reads, each starting with `.`; compared in lower case. |
| `module` | string | yes | URL of the ES module, relative to the manifest; must be same-origin as the page. |
| `notice` | object | no | A notice the user must accept before the plugin's first use (below). |
| `unlock` | string | no | 3-32 lower-case letters. The plugin stays hidden, as if not installed, until this word is typed over the view; then it appears for the rest of the tab session. |

No other keys are allowed.

## Notice

| Key | Type | Meaning |
|---|---|---|
| `title` | string | Dialog title. |
| `text` | string | Dialog text. |
| `url` | string | Link shown in the dialog, relative to the manifest; must be same-origin. |

All three are required, and no other keys are allowed.

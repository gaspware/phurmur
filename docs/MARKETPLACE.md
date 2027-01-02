# What a marketplace answers

Phurmur installs extensions and themes from one marketplace, whose address is set under **Admin → Marketplace**. Anyone can run one. It needs https and these addresses below its own:

| Address | Answer |
| --- | --- |
| `GET /api/v1/extensions?type=<type>&limit=100&q=<words>` | `{ "extensions": [<package>, …], "total": 12 }` |
| `GET /api/v1/extensions/<id>` | One package, with `releases` |
| The `download_url` of a release | The zip |

`type` is `phurmur-extension` or `phurmur-theme`. Anything of another type is ignored, so one marketplace can serve several programs.

## A package

| Field | Meaning |
| --- | --- |
| `id`, `type` | The same `id` as in `phurmur.json` or `theme.json` |
| `name`, `description`, `author`, `license` | Shown to the admin as text |
| `homepage` | An https address, or empty |
| `verified` | `true` shows the label "Verified" |
| `latest_version` | The newest version, such as `1.2.3`. Without one the package isn't listed. |

## A release

| Field | Meaning |
| --- | --- |
| `version` | The same as in the zip. Versions with a suffix, such as `2.0.0-beta.1`, aren't offered. |
| `download_url` | On the same server as the marketplace, without redirects, and at most 20 MB |
| `sha256` | The checksum of the zip, in hexadecimal |
| `min_api` | The `api` in `phurmur.json`, or `phurmurTheme` in `theme.json`. Releases that need a newer Phurmur are skipped. |
| `yanked`, `yank_reason` | `true` means nobody should use it any more. Admins who have it are told why. |

## What Phurmur checks

Nothing is installed unless the checksum fits, the zip holds the listed `id` and `version`, and it passes the same checks as an uploaded file. A new extension starts turned off, and the admin sees what it asks for. An update that asks for more waits for a new yes.

Once a day, and when an admin presses **Check for updates**, Phurmur asks for each package that came from the marketplace. It sends the package's `id`, and nothing about the forum or its members.

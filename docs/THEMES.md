# Making themes

Theme format **1**. It may still change until Phurmur 1.0.0. From then on a theme for format 1 works in every Phurmur 1.x. New blocks, fields, looks and tokens raise the format, so put the lowest one that has what you use in `phurmurTheme`. Only Phurmur 2 may take something away.

A theme sets the look and the layout of a forum. It holds no program code: no scripts, no HTML files and no HTML blocks. Style sheets can only load files from the forum itself, so a theme can't send anything to other sites. It can still hide or cover things on a page, so look at one before you use it. The admin pages never use the theme.

## The easy way

1. Set colours, fonts and spacing under Admin → Look.
2. Place blocks under Admin → Layout.
3. Choose **Save your design as a theme** under Admin → Themes.

You get a zip that any forum can install. Own pages, HTML blocks and chosen sections stay behind. You can also unpack the zip and go on by hand.

## The files

```
theme.json
files/       style sheets, fonts and pictures they use
images/      images used in blocks, named by Phurmur
```

Allowed in `files/`: `.css`, `.woff2`, `.png`, `.jpg`, `.gif`, `.webp`, `.svg`, `.md` and `.txt`. `LICENSE`, `README` and `CHANGELOG` may be at the top.

`theme.json`:

```json
{
  "phurmurTheme": 1,
  "id": "dusk",
  "name": "Dusk",
  "version": "1.0.0",
  "description": "Calm and dark.",
  "look": { "mode": "dark", "accent": "#7c5cff", "corners": "large", "dark": { "background": "#12121a" } },
  "fonts": [{ "name": "Inter", "files": [{ "file": "files/inter.woff2", "weight": "100 900" }] }],
  "stylesheets": ["files/dusk.css"],
  "variants": { "banner": [{ "name": "style", "label": "Style", "options": [{ "value": "glow", "label": "Glow" }] }] },
  "layouts": { "home": { "above": [{ "type": "banner", "variants": { "style": "glow" } }], "main": [{ "type": "sections" }] } }
}
```

| Field | Meaning |
| --- | --- |
| `id` | Lowercase letters, numbers and `-`. Never change it: an update with the same id keeps what the admin changed. |
| `look` | Everything under Admin → Look. What you leave out follows the plain look. |
| `fonts` | `.woff2` files. Choose one in `look.text` or `look.heading` as `theme-` and its name in lowercase with `-` for spaces, such as `theme-inter`. |
| `stylesheets` | Loaded on every page except the admin pages, before the admin's own CSS. |
| `variants` | More looks for a block. They show up in the editor and give the block the class `v-<name>-<value>`. |
| `layouts` | Blocks per page and area. What you leave out is empty. |

`look` can have `mode` (`auto`, `light`, `dark`), `accent`, `header` (`accent`, `panel`), `text` and `heading` (fonts), `size`, `corners`, `spacing`, `width`, `sections` (`list`, `cards`, `compact`, `grouped`) and `topics` (`list`, `cards`, `compact`) for how lists are shown, and the colours `background`, `panel`, `text`, `quiet`, `line` and `link` inside `light` and `dark`.

| Page in `layouts` | Areas |
| --- | --- |
| `site`, which is on all pages | `top`, `header`, `announcement`, `footer`, `bottom` |
| `home` | `above`, `left`, `main`, `side`, `below` |
| `section`, `topic` | `above`, `left`, `side`, `below` |
| `profile` | `side` |

## Blocks

A block has a `type`, and optionally `data`, `variants`, `show` (`all`, `guests` or `members`) and `slots`, which hold other blocks. The ideas are those of Sneeze: fields, slots, variants and style tokens.

| Group | Types |
| --- | --- |
| Community | `sections`, `latest-topics`, `unanswered`, `popular-topics`, `tags`, `new-members`, `statistics`, `online`, `invitation` |
| Content | `banner`, `heading`, `text`, `image`, `button`, `buttons`, `card`, `cards`, `link-list`, `announcement` |
| Layout | `columns` |
| Forum | `brand`, `menu`, `site-bar`, `site-footer` |
| Admin only | `html`, which a theme can't hold |

Blocks from an extension are named `<extension id>-<block>`, such as `answers-open`. On a forum without the extension they are left out.

`sections` can list the sections in its own way with the variant `list`: `forum` (as the `look` says), `list`, `cards`, `compact` or `grouped`. The blocks with topics have `list` too: `lines`, `list`, `cards` or `compact`.

`site-bar` and `site-footer` are for a forum that is one of several sites. They go in `top` and `bottom`, which are as wide as the window, above and below the forum's own header and footer. `links` holds one `Label | address` per line, and a link to the forum itself is marked as the current one. `site-footer` has the slot `lists` for `link-list` blocks. Put them in a theme to use the same ones on more forums.

The simplest way to see a block's fields is to place it in the editor, save the design as a theme and read `theme.json`.

## Style tokens

Use these in style sheets instead of fixed values, so the admin's choices still work.

| Token | Meaning |
| --- | --- |
| `--ph-accent`, `--ph-on-accent` | Main colour, and text on it |
| `--ph-header`, `--ph-on-header` | The bar at the top, and text on it |
| `--ph-background`, `--ph-panel` | The page, and boxes on it |
| `--ph-text`, `--ph-quiet`, `--ph-link`, `--ph-line` | Text, less important text, links, lines |
| `--ph-font`, `--ph-font-heading`, `--ph-size` | Fonts and the size of text |
| `--ph-radius` | Rounding of corners |
| `--ph-space` | A number to multiply distances with: `calc(1rem * var(--ph-space))` |
| `--ph-width` | Widest a page gets |

Colours already follow light and dark mode. For your own, use `light-dark(#fff, #000)`.

Every block sits in `<div class="block b-<type> v-<name>-<value>">`, and the body has the class `page-home`, `page-section`, `page-topic`, `page-profile`, `page-own` or `page-other`. Other class names can change between versions.

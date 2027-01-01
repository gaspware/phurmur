# Phurmur

Self-hosted community platform: TypeScript, Hono, PostgreSQL. The build order and status are in docs/PLAN.md; update it when a step is done.

- `npm test` needs PostgreSQL. Set `TEST_DATABASE_URL` if it isn't `postgres://phurmur:phurmur@localhost:5432/postgres`. Also run `npm run typecheck`.
- `src/core/forum.ts` ties everything together. `src/web/` has the shared page parts, and `members`, `forum`, `moderation`, `admin` and `extensions` each have a `routes.tsx`. `src/blocks/` has the blocks and layouts, and `src/themes/` the themes.
- `src/extensions/api.ts` is a promise to extension authors. Every addition needs a line in docs/EXTENSIONS.md (a test checks). Until 1.0.0 it may change; afterwards only by raising `API_VERSION`. `test/promise.json` lists what may never go away (`PROMISE=write` adds what is new).
- Block types, their fields and the `--ph-` style tokens are part of the theme format. A new one needs a line in docs/THEMES.md (a test checks).
- `src/marketplace/` installs from a marketplace. What it expects is in docs/MARKETPLACE.md. Everything it receives is checked in `listing.ts`.
- `src/backup/` makes and restores backups. It copies every table in `public` and `ext_…` by itself, so a new table needs nothing. A new folder in `DATA_DIR` has to be added to `PARTS`.
- What the forum keeps about a member belongs in `src/members/data.ts`, both in the download and when an account is deleted.
- Prefer building optional features as extensions in `extensions/`. If the API can't do it, extend the API.
- Never edit a migration that has been released. Add the next number.
- Check `can('section.view', id)` wherever topics or sections are shown, and answer "not found" when it fails.
- Topics and posts have a `state`: `shown`, `waiting` or `hidden`. Load them through `src/forum/access.ts` or the queries with a `Reader`, and count only what is shown. Everything a moderator does goes in the log (`src/moderation/queries.ts`).
- Forms for writing come from `createWriting` in `src/forum/writing.tsx`. Turn posts into HTML with `renderBodies`, and tell members about things through `src/members/notices.ts`, which checks who may see the section.
- Text people read goes through `t()` or `tn()`, with the English text as the key. Each needs a translation in every file in `languages/` (a test checks; `npm run languages nb` shows what is missing). Call them while making a page, never when a module loads, and use `inLanguage` for text that someone else gets or that is stored. See docs/LANGUAGES.md.
- `src/rest/` is the API for other programs, documented in docs/API.md. It uses the same checks as the pages.
- Reading and writing must work without JavaScript. `public/write.js` only adds to buttons that work without it. Dragging in the admin pages comes from `public/drag.js`, and everything that can be dragged needs buttons too. The layout editor and previews in `public/*.js` do need it, and their text goes in `src/admin/texts.ts`. The Content-Security-Policy forbids inline styles and scripts.
- `src/editor/` is the visual editor. It runs in the browser and is bundled into `public/editor.js` by `npm run build:editor`, which isn't in git. Anything Markdown can do in a post must survive `toDoc` and `toMarkdown` (test/editor.test.ts). Its text goes in `src/forum/texts.ts`.
- Lists of sections and topics come from `sectionList` and `topicList` in `src/forum/parts.tsx`, which know all the styles. Use them instead of a list of your own.
- Text from members, other sites and emails can be made to take forever. No regular expression on it may start over at each character and read on to the end; add such cases to "texts made to keep the forum busy" in test/finding.test.ts.
- Nothing specific to Gaspware in the code. Use the settings.
- Forms are POST and answer with a 303. The CSRF check compares with `BASE_URL`.
- New dependencies need a good reason and a licence that fits MPL 2.0.

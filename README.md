# Phurmur

A self-hosted community platform: forum, members, groups and permissions, with extensions, themes and a layout editor. It needs a server with Docker and brings its own PostgreSQL database. Pages work without JavaScript.

**Early development.** A backup tool, a setup guide and a security review are still missing, so don't open it to the public yet. [docs/PLAN.md](docs/PLAN.md) shows what is done and what comes next.

## Install

```sh
cp .env.example .env      # set BASE_URL, and POSTGRES_PASSWORD to letters and numbers
docker compose up -d
docker compose logs phurmur
```

The log shows an address and a setup code. Open the address, enter the code and create the admin account. Everything else is under Admin on the forum.

| Setting | Meaning |
| --- | --- |
| `BASE_URL` | The address people use, such as `https://forum.example.com`. Forms are refused when it is wrong. |
| `TRUST_PROXY` | `true` when a reverse proxy is in front, and only then. |
| `SAFE_MODE` | `true` starts without extensions, and always allows signing in with a password. |
| `DATABASE_URL`, `PORT`, `DATA_DIR` | Set by `compose.yaml` and the image. |

The database is updated when Phurmur starts. Before you upgrade, back up both the database and the `data` volume. The volume holds images, uploads, themes, extensions and the key for stored passwords, so one is incomplete without the other.

Run one copy at a time. Some limits and settings are kept in memory.

## Extensions

Three come with Phurmur. Turn them on under **Admin → Extensions**:

- **Marked answers**: the person who asked, or a moderator, marks one reply as the answer.
- **Reactions**: members answer a post with an emoji. You choose which ones.
- **Polls**: the person who starts a topic adds a question to vote on.

Find more, and themes, under **Admin → Marketplace**, or install a zip file. An extension from the marketplace is only installed when its checksum is the one the marketplace approved. Once a day Phurmur looks for new and withdrawn versions of what came from there and tells the admins. It never updates by itself. Change the address, or leave it empty to turn this off, at the bottom of that page.

To write one, read [docs/EXTENSIONS.md](docs/EXTENSIONS.md).

## Design

- **Admin → Look**: colours, fonts, corners, spacing, light and dark mode, and your own CSS, with a live preview.
- **Admin → Layout**: place blocks around the forum's own content, such as latest topics, a welcome banner or an invitation to join.
- **Admin → Pages**: your own pages made of blocks, such as rules.
- **Admin → Themes**: install a theme, or save your design as one. [docs/THEMES.md](docs/THEMES.md) has the format.

Only the layout editor and the previews need JavaScript. Where it is on, it also saves drafts by itself and takes pasted images.

## Members

- Write with Markdown, quotes, @mentions, images, a preview and drafts. Edit or delete your own posts.
- Follow topics and get notifications in the forum and, once email is set up, by email. Each message has a link that stops them.
- **Unread** lists topics with something new. **Search** finds words, phrases and members.
- Feeds are at `/feed.xml` and `/s/<section>/feed.xml`, with what visitors can see.

Who may add images is set under **Admin → Groups**.

## Moderation

- The first post of each new member waits for a moderator. Change this, and the other spam limits, under **Admin → Moderation**.
- **Moderation** at the top of the page shows moderators what is waiting, what was reported, and the log.
- Topics: pin, lock, move, merge and hide. Posts: hide, and show again. Only admins can delete for good.
- Members: warn, or suspend for a time or until someone ends it. They can still read, and they see the reason.

Members of the Moderators group moderate every section. To let someone moderate one section, give their group "Moderate topics and replies" under that section's permissions.

## Develop

Needs Node.js 22.12 or newer, and PostgreSQL 15 or newer with a `phurmur` user that may create databases (each test file makes its own and removes it).

```sh
npm install
cp .env.example .env
npm run dev
npm test
npm run typecheck
```

## Licence

[MPL 2.0](LICENSE)

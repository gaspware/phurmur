# Phurmur

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/logo-on-dark.svg">
  <img src="docs/logo-on-light.svg" alt="Phurmur" height="72">
</picture>

A self-hosted community platform: forum, members, groups and permissions, with extensions, themes and a layout editor. It needs a server with Docker and brings its own PostgreSQL database. Pages work without JavaScript.

**Before 1.0.0** the extension API and the theme format can still change. [docs/PLAN.md](docs/PLAN.md) shows what is done and what comes next.

## Install

```sh
cp .env.example .env      # set BASE_URL, and POSTGRES_PASSWORD to letters and numbers
docker compose up -d
docker compose logs phurmur
```

The log shows an address and a setup code. Open the address, enter the code and create the admin account. A short guide then asks about the look, the front page, the first sections, email and who can join. Everything can be changed later under Admin.

The forum runs on `127.0.0.1:3000`. Put a reverse proxy with HTTPS in front, and set `TRUST_PROXY=true`.

| Setting | Meaning |
| --- | --- |
| `BASE_URL` | The address people use, such as `https://forum.example.com`. Forms are refused when it is wrong. |
| `TRUST_PROXY` | `true` when a reverse proxy is in front, and only then. |
| `SAFE_MODE` | `true` starts without extensions, and always allows signing in with a password. |
| `SKIP_BACKUP` | `true` upgrades without making a backup first. |
| `BACKUP_DIR` | Where backups go. Without it, the folder `backups` in `DATA_DIR`. |
| `DATABASE_URL`, `PORT`, `DATA_DIR` | Set by `compose.yaml` and the image. |

Run one copy at a time. Some limits and settings are kept in memory.

With Coolify, follow [docs/COOLIFY.md](docs/COOLIFY.md) instead. It uses `compose.coolify.yaml`, where the proxy and the database password are taken care of.

## Upgrade

**Admin → Updates and backups** shows when a new version is out and what is new. Install it on the server, or press Redeploy in Coolify:

```sh
git pull
docker compose up -d --build
```

Phurmur updates its database when it starts, and makes a backup of the database before that. If the backup fails, nothing is changed and the log says why. To go back, install the old version again and restore that backup.

## Back up and restore

Phurmur makes a backup every day and keeps the newest three. Make one yourself, download it, or restore it under **Admin → Updates and backups**.

- A backup holds the whole forum: database, images, themes, extensions, and the key for stored passwords. One made before an upgrade holds only the database.
- **Copy backups to another computer.** They are in the same volume as the forum, so they are lost together with the server.
- **Keep them private.** They hold everyone's email address, and what opens the stored passwords.
- Restoring replaces everything, and first makes a backup of how the forum is now. Everyone signs in again afterwards.
- To move to a new server, install Phurmur there and choose **restore a backup** on the setup page. The new one must be the same version or newer. Set the new `BASE_URL` in `.env`.
- A proxy may refuse large files. Copy the file to the `backups` folder instead, and type its name on the setup page:

```sh
docker compose cp backup.tar.gz phurmur:/data/backups/
```

## Extensions

Three come with Phurmur. Turn them on under **Admin → Extensions**:

- **Marked answers**: the person who asked, or a moderator, marks one reply as the answer.
- **Reactions**: members answer a post with an emoji. You choose which ones.
- **Polls**: the person who starts a topic adds a question to vote on.

Gaspware makes five more, each in its own repository: [badges](https://github.com/gaspware/phurmur-badges), [voting](https://github.com/gaspware/phurmur-voting) on answers and suggestions, [articles](https://github.com/gaspware/phurmur-articles), [assigning topics](https://github.com/gaspware/phurmur-assign) to moderators, and [phlocks](https://github.com/gaspware/phurmur-phlocks), small groups with a space of their own.

Find more, and themes, under **Admin → Marketplace**, or install a zip file. An extension from the marketplace is only installed when its checksum is the one the marketplace approved. Once a day Phurmur looks for new and withdrawn versions of what came from there and tells the admins. It never updates by itself. Change the address, or leave it empty to turn this off, at the bottom of that page.

To write one, read [docs/EXTENSIONS.md](docs/EXTENSIONS.md).

## Design

- **Admin → Look**: colours, fonts, corners, spacing, light and dark mode, and your own CSS, with a live preview.
- **Admin → Layout**: place blocks around the forum's own content, such as latest topics, a welcome banner or an invitation to join.
- **One of several sites?** Under Layout → All pages, place a bar above the header and a footer below the forum's own, with the logo and links your sites share. A theme can hold them.
- **Admin → Pages**: your own pages made of blocks, such as rules.
- **Admin → Themes**: install a theme, or save your design as one. [docs/THEMES.md](docs/THEMES.md) has the format.

Only the layout editor and the previews need JavaScript. Where it is on, it also saves drafts by itself and takes pasted images.

## Members

- Write with Markdown, quotes, @mentions, images, other files, hidden text, notes, columns, rows of images, a preview and drafts. A link with a line to itself shows what is behind it, and videos from YouTube and Vimeo play in the topic. Edit or delete your own posts.
- Follow topics, sections, tags and members, and get notifications in the forum and, once email is set up, by email. **Account → What you follow** lists them. Each message has a link that stops them.
- New replies, messages and notifications appear without loading the page again.
- Under **Account** members can turn on notifications for a phone or computer, also while the forum is closed. This needs HTTPS. On an iPhone the forum has to be on the home screen first.
- Members can ask for a daily or weekly email with what they haven't read.
- With a mailbox under **Admin → Email**, members can answer notifications by email. Use a mailbox of its own, because the forum deletes everything in it after reading. It needs POP3, and has to accept addresses with a plus, such as `reply+code@example.com`. A catch-all mailbox works too.
- **Admin → Forum** has the icon for tabs, notifications and home screens, and the language of the forum: English or Norwegian. Members can choose another one under **Account**. [docs/LANGUAGES.md](docs/LANGUAGES.md) says how to add one.
- Groups can take in members by themselves, after some days and posts. Set it on the group under **Admin → Groups**, where a button makes two such groups to start with. That way people you know can do more, and newcomers less.
- **Admin → Statistics** shows how the forum grows. It only counts, and never keeps who looked at what.
- Other programs can read and write through an API. [docs/API.md](docs/API.md) says how.
- Give a topic up to five tags, and find others by theirs under `/tags`. Save posts to find them again under **Saved posts**.
- Ignore a member on their profile to see less of what they write. They aren't told.
- Write privately to one or more members under **Messages**. Only the people in a conversation can read it. A member can choose that only moderators may start one with them.
- **Unread** lists topics with something new. **Search** finds words, phrases and members.
- Feeds are at `/feed.xml` and `/s/<section>/feed.xml`, with what visitors can see.

Who may add images, files and new tags is set under **Admin → Groups**. Which files, how large, and whether links show a preview is under **Admin → Posts**. Rename, merge and remove tags under **Admin → Tags**.

**Admin → Search and AI** decides how people find the forum:

- Say in a sentence or two what it is about, and choose a picture for shared links.
- Keep the whole forum out of search engines, or let AI services answer with what it says without learning from it, or do neither. It is a request in `/robots.txt`, which the well-known services say they follow.
- Tell Bing and others about new topics at once through IndexNow, and prove to Google and Bing that the forum is yours.

Search engines find a sitemap at `/sitemap.xml`. AI services find an overview at `/llms.txt`, and every public topic as plain text with `.md` after its address. All of it holds only what visitors can see.

Under **Account → Two-step sign-in** members add an app with codes or a passkey, get recovery codes, and sign out other devices. **Admin → Signing in** can require it of moderators and admins. Passkeys need HTTPS and belong to the domain in `BASE_URL`.

Someone who lost their phone and the codes asks an admin, who can turn it off under **Admin → Members**. An admin who is locked out does it on the server:

```sh
docker compose exec phurmur node dist/two-step-off.js <username>
```

Under **Account** members change their email address and, once every 30 days, their username. The old name keeps leading to them and nobody else can take it. Admins can change both for a member under **Admin → Members**, and turn off changing usernames under **Admin → Moderation**.

Under **Account → Your data** members download everything the forum has about them, or delete their account. Their posts stay without a name unless they choose to delete those too. Admins can do the same for a member under **Admin → Members**. Backups keep deleted data until they are replaced or removed.

## Moderation

- The first post of each new member waits for a moderator. Change this, and the other spam limits, under **Admin → Moderation**.
- **Moderation** at the top of the page shows moderators what is waiting, what was reported, and the log.
- Topics: pin, lock, move, merge and hide. Posts: hide, show again, move to another topic, or split off into a new one. Only admins can delete for good.
- **Pick several topics** above a list, or **Pick posts** under "Moderate this topic", does something with many at once. So do the boxes in the list of what is waiting.
- **Spammer** in the menu of a post suspends its author for good, hides everything they wrote, with the topics they started, and deletes their private messages. Admins can delete the account and all of it instead. Then the email address can't sign up again.
- Against spam accounts: ask a question of your own when someone signs up, block email domains, and refuse people on the list of [stopforumspam.org](https://www.stopforumspam.org). That list gets the network address and a hash of the email address of everyone who signs up, so it is off until you turn it on. All of it is under **Admin → Moderation**.
- Private messages: moderators see one only when someone in the conversation reports it.
- Members: warn, or suspend for a time or until someone ends it. They can still read, and they see the reason.

Members of the Moderators group moderate every section. To let someone moderate one section, give their group "Moderate topics and replies" under that section's permissions.

## How it looks

**Admin → Look** has colours, fonts and how sections and topics are listed: as a classic list, cards, compact, or with the main sections as headings. **Admin → Sections** gives a section its emoji and colour. **Admin → Layout** moves the blocks.

Posts are written in a visual editor and stored as Markdown. People who like writing Markdown can switch to it in the **+** menu.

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

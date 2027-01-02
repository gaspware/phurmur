# Plan

Phurmur is a self-hosted community platform in the class of XenForo, Flarum and Invision Community. It has an extension system, a theme system and a starter theme built from blocks, and it is easy to install on a server with Docker or Coolify. Nothing about Gaspware belongs in the code: its community is one site running on it.

## Build order

1. **0.1 Foundation** (done): install, setup page, sections with subsections, topics, replies, profiles.
2. **0.2 Members** (done): email sign-up and password reset, an outside account service through OpenID Connect, groups, permissions for the whole forum and per section.
3. **0.3 Extensions** (done): the API, installing, updating and removing without a restart, approval of what an extension may do, safe mode, and "marked answers" as the example.
4. **0.4 Blocks and themes** (done): look with live preview, layout editor, 21 blocks and those from extensions, own pages, images for the admin, theme packages, and the starter theme.
5. **0.5 Moderation** (done): approval of first posts, reports, hide, move, merge, lock, pin, warnings, suspensions, log, spam limits.
6. **0.6 Everyday use** (done): editing, quotes, mentions, images and avatars, drafts, search, unread markers, notifications, RSS.
7. **0.7 Included extensions** (done): reactions, polls, and finding, installing and updating extensions and themes from a marketplace, with checksums.
8. **0.8 Running it** (done): setup guide, news about new versions, a backup before each upgrade, backup and restore, download or delete my data, security review.
9. **0.9 Usability and design** (done): the forum feels modern, easy and intuitive, on a phone as well as a computer. The admin chooses how sections and subsections are listed: classic list, cards, compact, or grouped under headings. Topic lists get the same kind of choice. Posts are written in a visual editor that shows the text as it will be published, with buttons for headings, bold, lists, links, quotes, code, tables and images. Posts stay stored as Markdown, and the plain text box stays for those who prefer it or have no JavaScript.
10. **0.10 Beta**: the first real community opens on it. Before that: a Compose file and guide for Coolify, and a header and footer shared with the community's other sites (done).
11. **0.11 Finding and keeping** (done): tags on topics, saving posts for later, ignoring a member, hidden spoiler text, files other than images, link previews and embedded video, and a sitemap and previews for search engines and shared links.
12. **0.12 Private and safe** (done): private messages between two or more members, and two-step sign-in with an app or a passkey.
13. **0.13 Live** (done): new posts and notifications without reloading, push notifications, email summaries, and replying by email.
14. **0.14 Growing** (done): trust levels that give members more rights by themselves, statistics for admins, an API for other programs, and more languages.
15. **0.15 Official extensions** (done), each in its own repository: badges (`phurmur-badges`), voting on answers and suggestions (`phurmur-voting`), articles (`phurmur-articles`), and assigning topics to moderators (`phurmur-assign`). What they needed that the extension API lacked was added to it, so they also test it before it is fixed.
16. **0.16 Ready to be fixed** (done): a second security review of everything since 0.8, and a test that holds on to what extensions and themes are built on.
17. **0.17 Drag and drop in the admin pages** (done): sections, also into and out of each other, blocks in the layout, and the links in the header and footer. With a mouse or a finger, and with the buttons as before.
18. **0.18 The most wanted** (done): following sections, tags and members, more protection against spam accounts, changing the email address and username, moving posts to another topic or a new one, and doing something with many topics or posts at once. Extensions can make sections of their own with members in them, which `phurmur-phlocks` needs.
19. **0.19 Another front page** (done): the admin chooses what people see first, which can be the forum, a page of their own, or one that an extension designs. `phurmur-articles` offers a magazine, a blog and cards.
20. **0.20 Pages by extensions that the admin can arrange** (done): front pages and other pages from extensions are made of blocks, and have a layout with sidebars on both sides. An extension can show topics in its own way, with the replies as comments. `phurmur-articles` uses both.
21. **0.21 Writing with blocks** (done): notes, columns, wide images, images side by side and text below images. An extension can give its writers tools to add, move and drag them in the visual editor, as `phurmur-articles` does. They are stored as Markdown, and work in every post.
    0.21.1 (done): **Admin → Search and AI**, where the admin says what the forum is about and who may use it, fuller data for search engines, and topics as plain text.
22. **1.0.0**: the extension API and theme format are fixed.

As extensions in their own repositories, and not needed for 1.0.0: live chat, wiki posts, AI summaries and translation, calendar, media gallery. Clubs are being made as `phurmur-phlocks`.

Later: paid extensions, import from other forum software.

## Choices

- **Extensions are trusted code.** They run inside Phurmur. The list the admin approves keeps honest extensions in line, but it is not a sandbox, and Node.js offers none that stops malicious code.
- **Extensions never patch the core.** They use one API with a version number.
- **Each install of an extension gets its own folder**, so Node.js loads the new code without a restart.
- **Each extension has its own database schema**, so uninstalling removes everything it stored.
- **Permissions only add up.** Someone can do a thing when any of their groups allows it. For each group the closest rule wins: section, section above, whole forum, default.
- **An outside account is never joined to an existing member by email alone.** The member signs in first and connects it.
- **Passwords use scrypt from Node.js itself**, so there is no native package to build.
- **Posts are stored as Markdown** and turned into HTML when read, so a fix to the renderer also covers old posts.
- **The bar of the editor is one row, also on a phone.** It holds what people use most. The rest is in a menu with words next to the icons. On a phone everything is large enough for a thumb.
- **The visual editor writes Markdown.** It is ProseMirror, which is built for this and works on phones. The text box under it stays the real form field, so writing works without it. A test checks that opening and saving a post keeps what the page shows.
- **How lists look belongs to the look**, so a theme can choose it, the admin can change it, and the preview shows it.
- **A section has an emoji and one of eight colours**, not a picture, so it is quick to set up and fits every theme.
- **Posts only show uploaded images.** One from another site would reveal every reader's address to that site, so it becomes a link.
- **Uploaded pictures lose their hidden notes**, such as where they were taken. The server never decodes a picture, so it needs no image library. Browsers make large ones smaller before sending.
- **Uploads have random addresses** and no check on who opens them. Hiding a post doesn't hide its image from someone who has the address; deleting it for good does.
- **What a post said before an edit is kept** for moderators. An edit that would need approval is refused, because hiding the post again would hide the replies too.
- **Deleting your own post hides it**, so moderators can still see what was said.
- **Search uses PostgreSQL**, without word forms of one language, so it works for all. The start of a word is enough.
- **One message per topic** until the member has been there again, and none about what they read within two minutes.
- **Other files are only ever downloaded.** They are stored without their name and sent as an attachment, so a file can't act as a page of the forum. The admin chooses the kinds and the largest size.
- **The server reads what is behind a link**, once, and keeps the picture, so the other site learns nothing about readers. It only reads from the open internet: every address is checked after the name is looked up, and again after each redirect, so a link can't reach the server's own network. Only links with a line to themselves get a card.
- **Videos load when someone presses Play.** Before that the page contacts nobody. Only YouTube and Vimeo play inside a topic.
- **Hidden text stays hidden where it can't be covered**: in emails, feeds, search results, lists and link previews. Someone who reads the source of the page can always see it.
- **Tags count only what the reader can see**, so the name of a tag used in a hidden section doesn't show.
- **Ignoring is private and partial.** Topics leave the lists and posts are folded, but both can be opened, or a conversation would make no sense. Moderators can't be ignored, and see everything in the sections they moderate.
- **Sitemap, feeds and data for search engines hold what visitors see**, whoever asks.
- **AI services are asked, not stopped.** `robots.txt` names those that say they follow it, apart for answering and for learning, because a forum may want to be quoted without being learned from. Everything is allowed until the admin chooses otherwise. Google says it ignores `llms.txt`; it is there for programs that do read it, and costs nothing.
- **A topic is given as a question with an answer only when someone marked one**, because search engines want that for real questions and discussions as discussions.
- **Profiles of members who wrote nothing, and tags with one topic, stay out of search engines**, so spam accounts gain nothing and the pages that are found have something on them.
- **Private messages are private, also from admins.** No page shows them to anyone outside the conversation. A member can report one message, and moderators then see only that one. They aren't encrypted, so whoever runs the server can read the database. Files and images in them have an address nobody can guess, but someone who gets that address can open it.
- **Emails about a private message don't say what is in it**, only who wrote.
- **Nobody is added to a conversation later**, because that would show them what was said before. A new conversation does it instead.
- **A passkey signs in by itself** when it was unlocked with a fingerprint, face or PIN, because that is two steps already. After a password, touching the key is enough.
- **Having an app or a passkey turns two-step sign-in on.** There is no separate switch to forget. It also applies after a reset by email and after signing in through an outside service.
- **Passkeys are checked with Node.js itself.** Phurmur doesn't ask who made the key, so the large part of the standard about certificates isn't needed.
- **Passkeys belong to the forum's domain.** They stop working when it moves to another one, and passwords don't.
- **A page hears that something is new, and then reads it from itself.** The connection only carries numbers. The page fetches a fresh copy and takes the new posts from it, so there is one way to draw a post and one place that decides who may see it.
- **Hidden tabs aren't connected.** Browsers allow few connections to one site. A tab catches up when it is shown again.
- **Notifications in browsers belong to a session.** Signing out, also from another device, ends them. They go through the service of the browser's maker, which can't read them.
- **Private messages stay private there too**: the notification only says who wrote.
- **Summaries are only for those who ask.** They hold what the member hasn't read, and there is none when that is nothing.
- **Replying by email reads a mailbox over POP3.** Nearly every mail service has it, and it needs no large library. Each notification has its own address to answer to, which works for 60 days, for one member and one topic, and only when the email comes from that member's address. Private messages can't be answered by email, because their text isn't in the email either.
- **Trust levels are ordinary groups.** A group can take in members by itself, after some days and posts and without a recent warning. What it may do is set in the same table as for every other group, so there is nothing new to learn and an admin can have as many levels as they like. Someone who no longer fits leaves again. Members an admin put in the group stay.
- **Statistics only keep totals.** Topics, posts and new members are counted from what is there. Pages shown and members seen are added up for each day, and never say who or what.
- **The API does what the member could do.** It uses the same checks as the pages, leaves out private messages and the admin pages, and only reads unless the key says otherwise. Making keys is for moderators until an admin allows more.
- **English is the key of every text**, so a language is one file and a missing text shows in English. Emails and notifications are in the language of who gets them. What is stored for everyone, such as why a post waits, is in the language of the forum.
- **What extensions can do comes from what real ones needed.** The places in lists, beside names and under sections, the links in the menus and the questions about who may do what were added for the official extensions, and nothing was added that none of them uses.
- **Dragging is an addition.** Everything that can be dragged also has buttons, which work with the keyboard. It uses pointer events, because the browser's own drag and drop doesn't work with fingers. Moving a section into or out of another changes who can see it when its permissions are Default, so the page says so and offers to undo it.
- **Votes only go up.** An answer that is wrong needs a reply that says why, and a vote against someone rarely helps.
- **Updates are never installed by themselves.** The admin is told and presses the button, because an extension is trusted code.
- **Updates only come from where the package came from.** Another marketplace, or a file, can hold something else under the same id.
- **The checksum comes from the marketplace too**, so it protects against a damaged or swapped file, not against a marketplace that was taken over. Signed listings can be added later.
- **A poll belongs to the first post**, so it moves along when topics are merged.
- **Everyone has one reaction per post**, which keeps the numbers a count of people.
- **A theme holds no program code.** It is settings, layouts, style sheets and pictures. HTML blocks are for the admin and never part of a theme.
- **Changes are kept apart from the theme**, so updating or switching a theme loses nothing.
- **Layouts go around the forum's content**, never through it. The sign-in links and the content have a fixed place.
- **The admin pages don't use the theme**, so a broken design can always be undone.
- **Hidden is not deleted.** Moderators hide. Only admins delete for good, and the log keeps what happened. The private messages of a spammer are the exception: they can't be hidden, so they are deleted.
- **Following a section, tag or member tells about new topics only.** Every reply in a busy section would be too much. Someone who follows several of them hears about a topic once.
- **The front page falls back to the forum's own** when an extension is off, fails or has nothing to show, so `/` always works.
- **Who is in an extension's section is a group**, so every check, list and notification that knows groups knows it too. General rules don't count there, or a group that may see every section would see private ones.
- **An old username stays with its member**, so links and mentions keep working and nobody can pretend to be them.
- **A new email address counts when the link sent to it is opened**, and the old address is told.
- **No puzzles at sign-up.** A question that the community's own people can answer keeps programs out without sending anyone's data to another company. The list of known spammers does send something, so it is off until the admin wants it. When the list doesn't answer, people can still join.
- **Picking several things is a page of its own**, with a box for each. It works without JavaScript, and nobody else's page gets heavier.
- **Hidden and waiting posts keep their number**, so links to other posts never change because of them.
- **Extensions see only what is shown**, and hear about a waiting post when it is approved.
- **Images are named after their contents**, so a theme can carry them to another forum without clashes.
- **Backups need no extra program.** Phurmur copies the tables itself, so the version of `pg_dump` never matters. Restoring builds the tables with the migrations the backup names and then fills them.
- **A restore happens at the next start**, before anything else uses the database. If it fails, the forum is as it was.
- **Phurmur tells about a new version but can't install it.** It runs in a container, which would need control over the whole server to replace itself.
- **A deleted account is gone at once.** Posts stay without a name unless the member chooses otherwise. A topic that others answered stays, but without the member's text.
- **Attempts are counted per network for IPv6**, because one connection has countless addresses there.
- **Usernames use one alphabet**, so nobody can imitate another member with look-alike letters.
- **One running copy.** Rate limits, settings and permissions are kept in memory.
- **Database updates only go forward.** Going back to an older version means restoring a backup.

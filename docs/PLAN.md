# First version

Phurmur stands alone. Nothing about Gaspware belongs in the code: its forum is one install, and its look comes from the settings.

Stack: TypeScript, Hono and PostgreSQL. Pages are built on the server and work without JavaScript. PostgreSQL also holds search and background jobs, so there is nothing else to run.

## Build order

Each step ends in something that can be tried.

1. **Foundation** (done)
   - Docker Compose install, automatic database updates, setup page protected by a code from the log
   - Password sign-in for the admin
   - Sections, topics, replies in Markdown
   - Forum name, accent colour, header and footer links
2. **Accounts**
   - Email sending, sign-up with confirmation, password reset
   - Optional OpenID Connect, so an outside account service can handle sign-in
   - Profile page, download my data, delete my account
3. **Moderation**: needed before anyone outside can post
   - Moderator role; hide, move, lock and pin; reports; suspending a member; a log of moderator actions
   - New members' first posts wait for approval, link limits for new accounts
4. **Better reading and writing**
   - Editing your own posts, quoting, preview
   - Images, with type and size checks and location data removed; forum logo
   - Search, unread markers, RSS
5. **Notifications**
   - Follow a topic or section, email with one-click unsubscribe
6. **Connections**
   - Public API to create topics and fetch new, edited and removed replies
7. **Ready to open**
   - Daily backups with a tested restore, upgrade and rollback notes
   - Security review of sign-in, posting and uploads

A public forum needs steps 1 to 3 and 7. Steps 4 to 6 can follow while it runs.

## Later

Private messages, live updates, reactions, badges, polls, plugins, and themes beyond the settings.

## Choices made so far

- Passwords use scrypt from Node.js itself, so there is no native package to build.
- Posts are stored as Markdown and turned into HTML when read. A fix to the renderer then covers old posts too.
- Images in posts are off until uploads exist. Images from other sites would reveal every reader's address to that site.
- Rate limits are kept in memory. That is enough for one running copy, and must move to the database before Phurmur can run as several.
- Database updates only go forward. Going back to an older version means restoring a backup.

# Writing extensions

Extension API version **1**. It may still change until Phurmur 1.0.0. From then on:

- What this page describes keeps working in every Phurmur 1.x. An extension made for version 1 doesn't have to change.
- Something new raises the version. Put the lowest version that has what you use in `api`, and an older Phurmur says that it has to be upgraded first.
- Only Phurmur 2 may take something away or change what it means.
- What this page doesn't describe isn't promised: other class names, Phurmur's own tables, and anything you find by reading the code.

An extension is a folder, packed as a zip, with a manifest and a JavaScript file. It runs inside Phurmur with full access, so people must trust it. The admin sees what it asks for before turning it on, and an update that asks for more has to be approved again.

The best examples come with Phurmur: [`extensions/answers`](../extensions/answers) is the shortest, [`extensions/reactions`](../extensions/reactions) sends notifications, and [`extensions/polls`](../extensions/polls) has forms and several tables.

## The smallest one

`phurmur.json`:

```json
{ "id": "hello", "name": "Hello", "version": "1.0.0", "api": 1 }
```

`index.js`:

```js
export default (phurmur) => {
  phurmur.slot('topic.header', {
    render: (topic, { member }) => phurmur.html`<p>Hello ${member?.username ?? 'visitor'}!</p>`,
  })
}
```

Zip the folder and install it under Admin → Extensions. The function runs when the extension is turned on, when its settings change and when Phurmur starts. It may be async and has 10 seconds.

To offer it to others, list it in a marketplace. [MARKETPLACE.md](MARKETPLACE.md) says what Phurmur expects from one.

Put packages you use into your own files with a bundler. Nothing is installed on the server.

## phurmur.json

| Field | Meaning |
| --- | --- |
| `id` | Lowercase letters, numbers and `-`. Never change it. |
| `name`, `version`, `description` | Shown to the admin. The version looks like `1.2.3`. |
| `api` | The API version it was written for. |
| `entry` | The file to load, `index.js` by default. |
| `capabilities` | What it needs, see below. |
| `hosts` | The services it contacts, such as `["api.example.com"]`. |
| `settings` | Fields for the admin: `key`, `label`, `type` (`text`, `textarea`, `number`, `checkbox`, `select`, `secret`, `sections`), and optionally `options`, `default` and `help`. Secrets are stored encrypted. `sections` lets the admin tick sections, and its value is a list of their ids. |
| `styles`, `scripts` | Files in the `assets` folder that every page loads. Pages must keep working without the scripts. New posts can appear while a page is open. Each then sends the event `phurmur:added`, which reaches `document`. |

| Capability | Allows |
| --- | --- |
| `content.write` | `phurmur.topics.create`, `phurmur.posts.reply` |
| `pages` | `phurmur.route`, `phurmur.link`, `phurmur.frontPage`, `phurmur.layout`, `phurmur.topicPage` |
| `spaces` | `phurmur.spaces` |
| `database` | `phurmur.sql`, and `.sql` files in the `migrations` folder |
| `jobs` | `phurmur.jobs` |
| `http` | `phurmur.fetch` |
| `mail` | `phurmur.members.mail` |
| `notifications` | `phurmur.notify` |

## Adding to pages

- `phurmur.html` builds HTML and escapes every value in it. Plain text is escaped as well. `phurmur.raw(html)` puts in HTML that is finished already, such as a post's text that you changed. Never give it something a member wrote.
- `phurmur.slot(place, { prepare, render })` adds something to a page. `render(item, context, prepared)` runs for each item. `prepare(items, context)` is optional and runs once, so a page with 20 posts needs one query. The context has `member`, `admin` (whether it is an admin), `can` and `topic`.
- `phurmur.postHtml((html, post) => html)` changes a post's finished HTML. The result is not cleaned, so escape what you add.

An admin or moderator, and someone who just wrote, also see what is hidden or waits for approval. `state` of a topic or post is then `hidden` or `waiting` instead of `shown`. Places for topics and posts get those too, and the events don't.

| Place | Item |
| --- | --- |
| `topic.header` | The topic, under its title |
| `topic.row` | Each topic in a list, after its title. For something short. |
| `section.header` | The section, under its name and description |
| `post.author` | Each post, after the name of its author. For something short. |
| `post.footer` | Each post, under its text. A `form` or `p` stands beside what other extensions show, and anything else gets its own line. |
| `post.actions` | Each post, next to its date. For small buttons. |
| `profile` | The member |

## Blocks

`phurmur.block({ slug, name, description, category, schema, render })` adds a block to Admin → Layout. In layouts and themes it is called `<extension id>-<slug>`, so never change the slug.

```js
phurmur.block({
  slug: 'weather',
  name: 'Weather',
  schema: {
    fields: [{ name: 'place', label: 'Place', type: 'text', default: 'Oslo' }],
    variants: [{ name: 'size', label: 'Size', options: ['small', 'large'] }],
    slots: ['below'],
  },
  render: ({ place }, { slots }) => phurmur.html`<section class="panel"><h2>${place}</h2>${slots.below}</section>`,
})
```

- `fields`: `name`, `label`, `type` (`text`, `textarea`, `number`, `checkbox`, `select`, `url`, `image`, `section`), and optionally `options`, `default`, `help`, `min` and `max`. Options are text or `{ value, label }`. `render` always gets every field, with the right type. An `image` is a file name for `/images/<name>`, and a `section` is an id; both can be empty.
- `variants`: looks to choose from. Each gives the block the class `v-<name>-<value>`, and the first option is the default.
- `slots`: places for other blocks. Put `slots.<name>` into your HTML as it is.
- The context has `member`, `admin`, `can`, `topic` and `section` (null on other pages), `page` (`home`, `section`, `topic`, `profile`, `own`, `other`) and `slots`.
- Return nothing to leave the block out. Check `can('section.view', id)` before you show anything from a section.
- Style it with the tokens in [THEMES.md](THEMES.md), so it follows the theme. The class `panel` gives the usual box.

`phurmur.markdown(text)` turns Markdown into HTML, with the same limits as a post. `phurmur.summary(text, length)` gives its first words as `text` and its first uploaded picture as `image`, which is null without one.

`phurmur.person(member or post)` shows a picture and a name that leads to the profile, as everywhere on the forum.

## Looks

Use the classes of the forum, so that your pages fit every theme. These stay: `panel` (a box), `list` and `lines` (on a `ul`), `row` (things beside each other), `stack` (a form), `check` (a label around a checkbox), `button` with or without `quiet`, `link` (a button that looks like a link), `tag`, `meta` (less important text), `notice`, `problem`, `scroll` (around a wide table), `unseen` (only for screen readers) and `colour-red`, `-orange`, `-yellow`, `-green`, `-teal`, `-blue`, `-purple` and `-pink`, which set `--c`. Begin the names of your own classes with the id of your extension, and use the [style tokens](THEMES.md) for colours and distances.

## Reacting

- `phurmur.on(event, run)` runs after something happened, without making the visitor wait.
- `phurmur.checkPost(({ memberId, sectionId, title, body, postId }) => message)` runs before a topic or reply is saved, also when someone edits one. Then `postId` is set, and a `hold` refuses the change, because the post is already there for everyone. Return a message to refuse it, or `{ hold: reason }` to let a moderator decide. Only moderators see that reason. `title` is null for a reply. What moderators write can be refused but never waits.

| Event | Data |
| --- | --- |
| `topic.created` | `topic`, `post` |
| `reply.created` | `topic`, `post` |
| `post.edited` | `topic`, `post` |
| `member.joined` | `member` |

A topic or reply that waits for a moderator isn't there yet for extensions. Its event comes when it is approved.

## Pages and forms

`phurmur.route('GET' or 'POST', path, handle)` answers at `/x/<id>/<path>`, and `phurmur.url(path)` gives that address. `:name` in the path matches one part. The handler gets `params`, `query`, `form`, `member`, `admin` and `can`, and returns one of:

- `{ title, body, status }` for a page in the forum's look. With `menu: 'admin'` it is one of the admin pages, and only admins get it. With `menu: 'moderation'` it belongs to the moderators' pages; check the permission yourself.
- `{ redirect }`, the usual answer to a form
- `{ json, status }`
- `null` for "page not found"

A page can also have `meta: { description, image, path }`, for search engines and shared links: a sentence or two about it, the address of a picture on this forum, and the one address of the page when a query such as `?page=2` is part of it. With `meta`, the page says which address is the real one, so leave it out for pages that are only for the person looking.

Forms sent from other sites are refused for you. **Check permissions in the handler**, not only where you show the button, and check `can('section.view', topic.sectionId)` before you show or change anything in a topic.

`phurmur.link({ place, label, path, permission })` puts one of your pages in the menu for admins (`place: 'admin'`) or moderators (`place: 'moderation'`), or in the menu every member has under their picture (`place: 'menu'`). With a permission, only those who have it in some section see the link.

`phurmur.frontPage({ id, name, description, render })` offers the admin another front page for the forum, under **Admin → Front page**. Offer several when people may want different ones, such as a magazine and a blog. The design is yours: it gets the whole width between the header and the footer. `render({ query, member, admin, can })` returns one of:

- `{ title, body }`, where the title is optional and shown above the body
- `{ redirect }`, such as to `/` when `query.page` is past the last page
- `null` when there is nothing to show. People then see the forum's own front page, as they do when yours fails or the extension is off.

It is at `/`, and `/?page=2` and the like reach it as `query`. Visitors see it too, so check `can('section.view', id)`. The forum itself is at `/forum` then. Never change the `id`. With `layout`, the blocks of one of your layouts go around the body, and the body can be empty.

`phurmur.layout({ id, name, blocks, example })` adds a page to **Admin → Layout**, where the admin can move, change, add and remove its blocks and put some beside it. Build a page this way rather than as one piece when people may want to change it.

- `blocks` is how the page starts, and what **Go back to the default** brings back: lists of blocks for `above`, `left`, `main`, `side` and `below`, each `{ type, data, variants, show, slots }`. `type` is the slug of one of your own blocks, or the name of any other, such as `text`. What you leave out gets its default.
- `example` gives an address where the page can be seen, for the preview. A front page needs none.
- Use it by its id, as `layout` in `phurmur.frontPage`, in `phurmur.topicPage`, or in what a route returns (`{ title, body, layout }`). The body comes above the blocks in `main`.
- Your blocks get `query` for pages (`?page=2`), and `blocks`, which has your own blocks on the same page with their data, so that one can leave out what another shows.

Never change the `id`, because what the admin made is kept under it.

`phurmur.topicPage({ section, render, layout, words, blocks })` shows topics in your own way: the first post as you design it, and the replies as comments below. `section(id)` says for which sections. `render({ topic, section, post, body, tags, tools, member, admin, can })` returns the whole first post with its title in an `<h1>`. `body` is the finished text, which needs an element with the class `body` around it to look right, `tags` the tags of the topic, and `tools` what other extensions show below a post and the buttons to edit, save and so on, so always include it. Return nothing, or fail, and the topic looks as usual. `words: { write, publish }` is what the buttons say instead of *New topic* and *Post topic*. With `blocks: true` the visual editor gets tools to build the first post with blocks. They become `div`s with the classes `md-note`, `md-gallery`, `md-wide` and `md-columns`, which you can style: an `md-wide` is meant to be wider than the text. Phurmur adds the way back to the section, the tools for moderators and the comments itself.

`phurmur.answer(async (topic) => postId)` says which reply answers a topic, when your extension knows. Search engines then get the topic as a question with its answer. Return nothing when there is none.

`phurmur.permission({ id, label, scope, defaults })` adds a permission that admins can give to groups. Use `scope: 'section'` when it can differ per section, and ask with `can('your-id', sectionId)`. Phurmur's own are `section.view`, `topic.create`, `reply.create`, `moderate` and, for the whole forum, `image.upload`, `file.upload`, `tag.create`, `message.send` and `members.warn`. Someone who is suspended has only `section.view`, and their forms are refused before they reach you.

## Reading and writing the forum

Reads don't check permissions, so ask `can` before showing the result. They leave out what is hidden or waiting for a moderator. If you read `public.topics` or `public.posts` with `phurmur.sql`, add `state = 'shown'` yourself, for the topic as well as the post.

A topic has `pinned` and `locked`. A moderator can move a topic to another section or merge it into another one. A post keeps its `id` then, but gets a new `topicId` and `number`.

- `phurmur.topics`: `get(id)`, `list(ids)`, `newest({ sectionId, sectionIds, memberId, pinned, limit, offset })` (with `pinned`, only those that are pinned or only the others), `url(topic, postNumber)`, `create({ sectionId, memberId, title, body })`
- `phurmur.posts`: `get(id)`, `first(topicIds)` with the first post of each topic by the topic's id, `reply({ topicId, memberId, body })`, and for what members write or moderators do in your own forms:
  - `check({ sectionId, memberId, text })` applies the spam limits to text that isn't a post. It gives `problem`, a message for the member, or `hold`, the reason a post like it would wait for a moderator. Refuse the text then, unless the member may `moderate` the section.
  - `moderated({ post, memberId, what })` adds a line to the moderators' log. Use it when a moderator changes something that belongs to someone else.
- `phurmur.sections`: `list()`
- `phurmur.members`: `get(id)`, `find(username)`, `who(permission, sectionId)` with those who have a permission, `can(id, permission, sectionId)` to ask about one member, and `mail(id, { subject, text })`, which doesn't show you the address
- `phurmur.memberData({ export, remove })` is for extensions that keep something about members. `export(member)` returns what goes into the file a member can download under Account, as plain data. `remove(member)` runs after an account is deleted. Tables that refer to `public.users` with `ON DELETE CASCADE` are already cleared by then, so most extensions only need `export`.
- `phurmur.notify(memberId, { text, path })` adds a line to the member's notifications. `path` is a page on this forum, such as `phurmur.topics.url(topic)`. Only send it to members who may see that page. Give a function that returns the same, and it runs in the language of that member. This works for `phurmur.members.mail` as well.

A member and a post have `avatar`, the address of the picture or null. A post has `editedAt`, null until it is edited.
A section has `icon`, an emoji or two letters, and `colour`, both empty when the admin chose none.

## Sections of its own

With `spaces`, an extension makes sections that belong to it, such as one for each group of friends. Each has people in it, and some who lead it. Someone in it may read and write there, and who leads it moderates it too. Everybody else gets in only when its `view` is `everyone`, and then only to read. Admins, and those who moderate the whole forum, get in everywhere.

Everything else in the forum knows this already: `can('section.view', id)`, search, notifications, feeds and the moderators' pages. The sections stay out of the lists of sections, and what is new in them shows only to the people in them. So show where they are on a page of your own.

- `phurmur.spaces.home({ label, path })`: that page, for the links at the top of each section
- `create({ name, description, icon, colour, view })` gives the section. `update(id, changes)` takes the same fields. `remove(id)` deletes it with everything in it.
- `list(ids)`: all of them or only these, with `view`, `people`, `topics` and `lastPostAt`. It doesn't check who may see them.
- `people(id)`: the members in one, with `role` (`leader` or `member`) and `since`
- `rolesOf(memberId)`: a `Map` from the id of a section to the role
- `setRole(id, memberId, role)`: puts a member in, changes the role, or takes them out with `null`
- `url(section)`

Who may do this is for you to check first. Uninstalling keeps the sections and who is in them, and installing again finds them. Until then an admin finds them under **Admin → Sections**.

## Other languages

```js
phurmur.t('Go to the answer')
phurmur.t('Back to “{title}”', { title: topic.title })
phurmur.tn('{n} person voted.', '{n} people voted.', voters)
```

- `phurmur.t(text, values)` gives a text in the language of whoever looks at the page, and `phurmur.tn(one, many, n, values)` chooses by a number. Write the English in the code, and put the rest in `languages/<code>.json` beside `phurmur.json`. [LANGUAGES.md](LANGUAGES.md) has the format. A text that is missing shows in English.
- The name, description and settings in `phurmur.json`, and the labels of permissions and blocks, are translated by themselves when their English text is in that file.
- Call `t` while you build a page, not when the extension starts, because every reader can have another language.
- `phurmur.date(date, true)` writes a date, with the time when the second value is `true`. Times are in UTC. `phurmur.language` is the code of the language, such as `en`.

## Its own data

With `database`, the files in `migrations` run in order, once each, in a schema that belongs to the extension. Never change one you have released; add the next. Refer to Phurmur's tables as `public.topics` and use `ON DELETE CASCADE`, so deleting works. Uninstalling removes the schema.

`phurmur.sql` is [Postgres.js](https://github.com/porsager/postgres), already pointed at that schema:

```js
const rows = await phurmur.sql`SELECT * FROM notes WHERE topic_id = ${topic.id}`
```

Phurmur's own tables can change between versions. Use the API where it has what you need.

## The rest

- `phurmur.setting(key)`: the value of a setting
- `phurmur.jobs`: `define(name, run)`, `add(name, data, runAt)` and `every(minutes, name, run)`. A job that fails is tried up to five times. It may run twice after a crash.
- `phurmur.fetch(url, init)`: like the ordinary `fetch`, but only https, only your `hosts`, and without following redirects
- `phurmur.log(message)`: shown to the admin on the extension's page
- `phurmur.onStop(run)`: runs before the extension is turned off or loaded again. Stop timers here.
- `phurmur.id` and `phurmur.version`

An error in one of your functions is logged and that part is skipped. If the main function fails, the whole extension stays off and the admin sees why.

## What a post can be built with

Anyone can write these in any post, as Markdown. The tools for them in the visual editor show where an extension asks for it with `blocks` in `phurmur.topicPage`.

```
::::note A title
A note that stands out.
::::

::::columns
Left
::::next
Right
::::

::::wide
![What it shows](/uploads/….png "Text below the image")
::::

::::gallery
![One](/uploads/….png)

![Two](/uploads/….png)
::::
```

Each starts and ends with the same number of colons, four or more. One inside another has fewer than the one around it. `:::spoiler` always has three.

# API for other programs

Programs can read the forum and write in it at `/api/v1`. Answers are JSON. Times are in UTC, and ids are texts.

Everything follows the rules of the forum: a program sees and does what its owner could do on the pages, with the same limits. Without a key it sees what visitors see. Private messages and the admin pages aren't in the API.

## Keys

Those with the permission **Make keys for other programs** (moderators and admins, until an admin changes it under **Admin → Groups**) make keys under **Account → Other programs**. A key only reads, unless you let it write. It is shown once.

```
curl https://forum.example.com/api/v1/topics -H "Authorization: Bearer phurmur_…"
```

Keep a key as safe as a password, and never put it in a web page. It stops working when it is removed, and when its owner loses the permission.

## Reading

| Address | What it gives |
|---|---|
| `GET /api/v1` | The name of the forum, the version, and whose key it is |
| `GET /api/v1/sections` | All sections, with the number of topics and posts |
| `GET /api/v1/sections/<id>/topics` | The topics of a section, pinned ones first |
| `GET /api/v1/topics` | Topics in all sections. `order=active` (latest reply first) or `order=new` |
| `GET /api/v1/topics/<id>` | One topic |
| `GET /api/v1/topics/<id>/posts` | Its posts, oldest first |
| `GET /api/v1/posts/<id>` | One post |
| `GET /api/v1/members/<username>` | What is public about a member |
| `GET /api/v1/search?q=<words>` | Posts with these words. `order=new` puts the newest first |

Lists have 20 on a page; add `page=2` for the next. The answer says how many `pages` there are, or whether there is `more`.

A post has its text as `markdown` and as `html`. The HTML is cleaned the same way as on the forum. Addresses of images in it start with `/`.

## Writing

Send JSON, with a key that may write.

| Address | Fields |
|---|---|
| `POST /api/v1/sections/<id>/topics` | `title`, `markdown`, and if you like `tags`, a list |
| `POST /api/v1/topics/<id>/posts` | `markdown` |
| `PATCH /api/v1/posts/<id>` | `markdown`, and for the first post of a topic `title` and `tags`. Only what you send changes |

```
curl https://forum.example.com/api/v1/topics/12/posts -X POST \
  -H "Authorization: Bearer phurmur_…" -H "Content-Type: application/json" \
  -d '{"markdown": "Version 2 is out."}'
```

`201` means that it was posted. `202` means that a moderator looks at it first; its `state` is then `waiting`.

## When it doesn't work

```json
{ "error": { "code": "not_found", "message": "…" } }
```

The code stays the same, and the message is for people.

| Status | Code | |
|---|---|---|
| 400 | `bad_request` | Something in the request is missing or wrong |
| 401 | `bad_key`, `read_only` | The key doesn't work, or writing needs one |
| 403 | `read_only`, `not_allowed` | The key only reads, or its owner may not do this |
| 404 | `not_found` | It isn't there, or the owner of the key can't see it |
| 413 | `too_large` | More than 256 KB |
| 422 | `refused` | The forum doesn't accept the text. The message says why |
| 429 | `too_many` | More than 120 requests in a minute, or 30 searches |

Until Phurmur 1.0.0 the API may still change. After that, a change that breaks programs gets a new address, such as `/api/v2`.

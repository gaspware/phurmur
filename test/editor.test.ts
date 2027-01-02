import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { renderMarkdown } from '../src/core/markdown.ts'
import { schema, toDoc, toMarkdown } from '../src/editor/markdown.ts'
import { writeTexts } from '../src/forum/texts.ts'

const upload = `/uploads/${'a'.repeat(32)}.png`
const page = (text: string) => renderMarkdown(text, { members: new Set(['bo', 'some_name_']) })

test('the visual editor keeps what a post says', () => {
  const posts = [
    'Plain text\nwith a new line\n\nand a paragraph.',
    '# Large\n\n## Small\n\nText **bold**, *slanted*, ~~gone~~, `code` and ***both***.',
    '- one\n- two\n  - inside\n- three\n\n1. first\n2. second',
    '3. starts at three\n4. four',
    '> [bo wrote:](/posts/12)\n>\n> Hello\n> there\n\nYes, @bo and @some_name_ and @nobody.',
    '```js\nconst a = `b`\n\n| not | a table |\n```',
    `Look:\n\n![A **boat**](${upload})\n\n![far](https://example.com/x.png)`,
    '| Name | Price |\n| --- | --: |\n| Rope \\| thin | **5** |\n| `a` |  |',
    'See https://example.com/a_b_c?x=1 and https://example.com/_x_, www.example.com or [this](https://example.com/a_(b) "T").',
    '<https://example.com/a*b*> and mail me@example.com',
    'A line\n\n---\n\nanother',
    'Setext heading\n===\n\ntext',
    '- loose\n\n- list\n\n  with more',
    'snake_case, 2 \\* 3 \\* 4, \\# no heading, 1\\. no list, \\- neither, &lt;b&gt; <b>x</b> \\&amp; AT&T',
    '[reference][1]\n\n[1]: https://example.com',
    'hard  \nbreak\\\nhere',
    'He ||dies **now**|| and a || b || c. ||@bo|| ||https://example.com/||',
    ':::spoiler The end\nHe *dies*\n\n- one\n- two\n:::\nafter',
    '> :::spoiler\n> Hidden\n> :::\n\n- item\n\n  :::spoiler x\n  more\n  :::',
    '| a | b |\n| --- | --- |\n| \\|\\|secret\\|\\| | c |',
    '::::note Remember\nBring *rope*\n\n- one\n- two\n::::\nafter',
    `::::gallery\n![a](${upload})\n\n![b](${upload} "At \\"sea\\"")\n::::\n\n::::wide\n![c](${upload})\n::::`,
    '::::columns\nLeft\n\n- x\n::::next\n## Right\n\ntext\n::::next\n::::\n\nend',
    ':::::columns\n::::note\nin\n::::\n:::::next\n:::spoiler x\nhid\n:::\n:::::',
    ':::spoiler\n::::note\nhidden\n::::\n:::\n\nshown',
    '> ::::note\n> quoted\n> ::::\n\n- item\n\n  ::::note x\n  more\n  ::::',
    '::::note\nwithout an end\n\n::::columns x\n\n:::::',
    `![d](${upload} "Below the picture")\n\ntext ![e](${upload} "not shown") text`,
    `[report.pdf (1 MB)](/uploads/${'b'.repeat(32)}.file)`,
  ]
  for (const post of posts) {
    const once = toMarkdown(toDoc(post))
    assert.equal(page(once), page(post), post)
    assert.equal(toMarkdown(toDoc(once)), once, 'stays the same the second time')
  }
})

test('text that looks like Markdown stays text', () => {
  const p = (text: string) => schema.node('paragraph', null, text ? [schema.text(text)] : [])
  for (const text of [
    '# no', '#', '- no', '+ no', '-', '1. no', '2) no', '> no', '* no', '**no**', '_no_', '`no`', '~~no~~', '[no](/x)', '![no](/x)', '---', '===', '```', '|a|b|', '&amp;', '&#35;', '<https://x.no>',
    'a_b_c', '\\', 'C:\\new', '    spaces', 'x *', '@bo_ and _@bo_', 'a\\*b', '[x]: y', '[x]', ':--', '$5 < 6 > 4', '||no||', '|||no|||', 'a||no||b', ':::spoiler', ':::', '::::note', '::::', '::::next',
  ]) {
    const back = toDoc(toMarkdown(schema.node('doc', null, [p(text)])))
    assert.equal(back.childCount, 1, text)
    assert.equal(back.firstChild!.type.name, 'paragraph', text)
    assert.equal(back.textContent, text.trim(), text)
    back.firstChild!.forEach((part) => assert.ok(part.isText && part.marks.every((m) => m.type.name === 'link'), text))
  }
  // The same at the start of a later line.
  const br = schema.node('hard_break')
  for (const text of ['- no', '===', '---', '1. no', '> no', '--- | ---']) {
    const back = toDoc(toMarkdown(schema.node('doc', null, [schema.node('paragraph', null, [schema.text('a | b'), br, schema.text(text)])])))
    assert.equal(back.childCount, 1, text)
    assert.equal(back.firstChild!.type.name, 'paragraph', text)
    assert.equal(back.firstChild!.lastChild!.text, text)
  }
})

test('everything the editor says can be translated', async () => {
  const texts = writeTexts()
  for (const file of ['src/editor/editor.ts', 'public/write.js']) {
    const source = await readFile(new URL(`../${file}`, import.meta.url), 'utf8')
    for (const [, text] of source.matchAll(/\bt\('([^']+)'/g)) assert.ok(text! in texts, `${file}: ${text}`)
  }
})

import MarkdownIt from 'markdown-it'

// html: false escapes any HTML in a post, and markdown-it refuses javascript:
// and similar links. The page's Content-Security-Policy is the second barrier.
const md = new MarkdownIt({ html: false, linkify: true, breaks: true })

// Images come with uploads. Until then an outside image would show every
// reader's address to whoever hosts it.
md.disable('image')

md.renderer.rules.link_open = (tokens, i, options, _env, self) => {
  tokens[i]!.attrSet('rel', 'nofollow ugc noopener')
  return self.renderToken(tokens, i, options)
}

// The page has its own h1 and h2, so headings in a post start at h3.
for (const rule of ['heading_open', 'heading_close'] as const) {
  md.renderer.rules[rule] = (tokens, i, options, _env, self) => {
    const token = tokens[i]!
    token.tag = `h${Math.min(6, Number(token.tag.slice(1)) + 2)}`
    return self.renderToken(tokens, i, options)
  }
}

export const renderMarkdown = (source: string): string => md.render(source)

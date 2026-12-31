import { raw } from 'hono/html'
import { pageCount, topicPath, type Post, type Section, type SectionSummary, type Topic, type TopicSummary } from '../forum.ts'
import { renderMarkdown } from '../markdown.ts'
import { Layout, Pager, Problem, Time, type View } from './layout.tsx'

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`
const Author = ({ name }: { name: string | null }) => <span class="author">{name ?? 'Deleted member'}</span>

export const HomePage = ({ view, sections }: { view: View; sections: SectionSummary[] }) => (
  <Layout view={view}>
    <h1>{view.settings.name}</h1>
    {sections.length === 0 && <p>There are no sections yet.</p>}
    <ul class="list">
      {sections.map((s) => (
        <li>
          <div>
            <h2><a href={`/s/${s.slug}`}>{s.name}</a></h2>
            {s.description && <p>{s.description}</p>}
          </div>
          <p class="meta">
            {count(s.topics, 'topic', 'topics')}
            {s.last_post_at && <><br />Latest <Time at={s.last_post_at} /></>}
          </p>
        </li>
      ))}
    </ul>
  </Layout>
)

export const SectionPage = (props: {
  view: View; section: Section & { topics: number }; topics: TopicSummary[]; page: number
}) => {
  const { view, section, topics, page } = props
  return (
    <Layout view={view} title={section.name}>
      <p class="crumbs"><a href="/">All sections</a></p>
      <div class="heading">
        <h1>{section.name}</h1>
        <a class="button" href={`/s/${section.slug}/new`}>New topic</a>
      </div>
      {section.description && <p>{section.description}</p>}
      {topics.length === 0 && <p>No topics yet. Start the first one.</p>}
      <ul class="list">
        {topics.map((t) => (
          <li>
            <div>
              <h2><a href={topicPath(t)}>{t.title}</a></h2>
              <p class="meta">Started by <Author name={t.author} /></p>
            </div>
            <p class="meta">
              {count(t.reply_count, 'reply', 'replies')}<br />Latest <Time at={t.last_post_at} />
            </p>
          </li>
        ))}
      </ul>
      <Pager path={`/s/${section.slug}`} page={page} pages={pageCount(section.topics)} />
    </Layout>
  )
}

const BodyField = ({ label, value }: { label: string; value?: string }) => (
  <>
    <label for="body">{label}</label>
    <textarea id="body" name="body" rows={8} required maxlength={20000} aria-describedby="body-help">{value}</textarea>
    <p id="body-help" class="meta">You can use Markdown: **bold**, `code`, &gt; quote, and lists.</p>
  </>
)

export const NewTopicPage = (props: {
  view: View; section: Section; title?: string; body?: string; problem?: string
}) => (
  <Layout view={props.view} title="New topic">
    <p class="crumbs"><a href="/">All sections</a> / <a href={`/s/${props.section.slug}`}>{props.section.name}</a></p>
    <h1>New topic</h1>
    <Problem text={props.problem} />
    <form method="post" class="stack">
      <label for="title">Title</label>
      <input id="title" name="title" required maxlength={150} value={props.title} />
      <BodyField label="Message" value={props.body} />
      <button>Post topic</button>
    </form>
  </Layout>
)

export const TopicPage = (props: {
  view: View; topic: Topic; posts: Post[]; page: number; body?: string; problem?: string
}) => {
  const { view, topic, posts, page } = props
  const path = topicPath(topic)
  const pages = pageCount(topic.reply_count + 1)
  return (
    <Layout view={view} title={topic.title}>
      <p class="crumbs"><a href="/">All sections</a> / <a href={`/s/${topic.section_slug}`}>{topic.section_name}</a></p>
      <h1>{topic.title}</h1>
      {posts.map((p) => (
        <article class="post" id={`post-${p.id}`}>
          <header>
            <Author name={p.author} />
            <a class="meta" href={`${path}?page=${page}#post-${p.id}`}><Time at={p.created_at} /></a>
          </header>
          <div class="body">{raw(renderMarkdown(p.body))}</div>
        </article>
      ))}
      <Pager path={path} page={page} pages={pages} />
      {view.user ? (
        <form method="post" action={`/t/${topic.id}/reply`} class="stack" id="reply">
          <Problem text={props.problem} />
          <BodyField label="Your reply" value={props.body} />
          <button>Post reply</button>
        </form>
      ) : (
        <p><a href={`/sign-in?next=${encodeURIComponent(path)}`}>Sign in</a> to reply.</p>
      )}
    </Layout>
  )
}

export const MessagePage = ({ view, title, text }: { view: View; title: string; text: string }) => (
  <Layout view={view} title={title}>
    <h1>{title}</h1>
    <p>{text}</p>
    <p><a href="/">Go to the front page</a></p>
  </Layout>
)

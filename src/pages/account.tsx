import type { SectionSummary } from '../forum.ts'
import { formatLinks } from '../settings.ts'
import { Layout, Problem, type View } from './layout.tsx'

export const SetupPage = (props: { view: View; values?: Record<string, string>; problem?: string }) => {
  const v = props.values ?? {}
  return (
    <Layout view={props.view} title="Set up your forum">
      <h1>Set up your forum</h1>
      <p>This creates the first admin account. The setup code is in Phurmur’s log.</p>
      <Problem text={props.problem} />
      <form method="post" class="stack">
        <label for="code">Setup code</label>
        <input id="code" name="code" required autocomplete="off" value={v.code} />
        <label for="forumName">Forum name</label>
        <input id="forumName" name="forumName" required maxlength={60} value={v.forumName} />
        <label for="username">Your username</label>
        <input id="username" name="username" required maxlength={30} autocomplete="username" value={v.username} />
        <label for="email">Your email</label>
        <input id="email" name="email" type="email" required maxlength={254} autocomplete="email" value={v.email} />
        <label for="password">Password (at least 12 characters)</label>
        <input id="password" name="password" type="password" required minlength={12} maxlength={200} autocomplete="new-password" />
        <button>Create forum</button>
      </form>
    </Layout>
  )
}

export const SignInPage = (props: { view: View; next: string; name?: string; problem?: string }) => (
  <Layout view={props.view} title="Sign in">
    <h1>Sign in</h1>
    <Problem text={props.problem} />
    <form method="post" action="/sign-in" class="stack">
      <input type="hidden" name="next" value={props.next} />
      <label for="name">Username or email</label>
      <input id="name" name="name" required maxlength={254} autocomplete="username" value={props.name} />
      <label for="password">Password</label>
      <input id="password" name="password" type="password" required maxlength={200} autocomplete="current-password" />
      <button>Sign in</button>
    </form>
  </Layout>
)

export const AdminPage = (props: { view: View; sections: SectionSummary[]; problem?: string; values?: Record<string, string> }) => {
  const { settings } = props.view
  const v = props.values ?? {}
  return (
    <Layout view={props.view} title="Admin">
      <h1>Admin</h1>
      <Problem text={props.problem} />
      <h2>Look</h2>
      <form method="post" action="/admin/settings" class="stack">
        <label for="name">Forum name</label>
        <input id="name" name="name" required maxlength={60} value={v.name ?? settings.name} />
        <label for="accent">Accent colour</label>
        <input id="accent" name="accent" type="color" value={v.accent ?? settings.accent} />
        <label for="headerLinks">Header links, one per line</label>
        <textarea id="headerLinks" name="headerLinks" rows={4} placeholder="Website | https://example.com">
          {v.headerLinks ?? formatLinks(settings.headerLinks)}
        </textarea>
        <label for="footerLinks">Footer links, one per line</label>
        <textarea id="footerLinks" name="footerLinks" rows={4} placeholder="Privacy | https://example.com/privacy">
          {v.footerLinks ?? formatLinks(settings.footerLinks)}
        </textarea>
        <button>Save</button>
      </form>
      <h2>Sections</h2>
      <ul>{props.sections.map((s) => <li><a href={`/s/${s.slug}`}>{s.name}</a></li>)}</ul>
      <form method="post" action="/admin/sections" class="stack">
        <label for="sectionName">New section</label>
        <input id="sectionName" name="sectionName" required maxlength={60} value={v.sectionName} />
        <label for="description">Description (optional)</label>
        <input id="description" name="description" maxlength={200} value={v.description} />
        <button>Add section</button>
      </form>
    </Layout>
  )
}

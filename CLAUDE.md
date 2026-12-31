# Phurmur

Self-hosted forum: TypeScript, Hono, PostgreSQL. Scope and build order are in docs/PLAN.md; mark steps there when they are done.

- `npm test` needs PostgreSQL. Set `TEST_DATABASE_URL` if it isn't `postgres://phurmur:phurmur@localhost:5432/postgres`. Also run `npm run typecheck`.
- `src/app.tsx` has the routes, `src/forum.ts` the queries, `src/pages/` the HTML.
- Never edit a migration that has been released. Add the next number in `migrations/`.
- Pages must work without JavaScript, and the Content-Security-Policy forbids inline styles and scripts.
- Nothing specific to Gaspware in the code. Use the settings.
- Changes that need a form are POST and answer with a 303. The CSRF check compares with `BASE_URL`.
- New dependencies need a good reason and a licence that fits MPL 2.0.

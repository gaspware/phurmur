# Phurmur

Small self-hosted forum software. One Node.js app and one PostgreSQL database, with pages that work without JavaScript.

**Early development.** There is no sign-up, moderation or backup yet, so don't open it to the public. [docs/PLAN.md](docs/PLAN.md) lists what the first version will contain and what is done.

## Try it with Docker

```sh
cp .env.example .env      # set POSTGRES_PASSWORD to letters and numbers
docker compose up -d
docker compose logs phurmur
```

The log shows an address and a setup code. Open the address, enter the code and create the admin account.

| Setting | Meaning |
| --- | --- |
| `BASE_URL` | The address people use, such as `https://forum.example.com`. Forms are refused when it is wrong. |
| `DATABASE_URL` | PostgreSQL connection address. `compose.yaml` fills it in. |
| `PORT` | Port to listen on, 3000 by default. |
| `TRUST_PROXY` | `true` when a reverse proxy is in front, and only then. |

The database is updated when Phurmur starts. Back it up before you upgrade.

## Develop

Needs Node.js 22.12 or newer, and PostgreSQL with a `phurmur` user that may create databases (each test run makes its own and removes it).

```sh
npm install
cp .env.example .env
npm run dev
npm test
npm run typecheck
```

## Licence

[MPL 2.0](LICENSE)

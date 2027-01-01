# Installing with Coolify

It takes about ten minutes. You need a server with Coolify, a domain such as `forum.example.com` that points at it, and an SMTP account for sending email.

## 1. Add the forum

1. In your project, choose **New** and the Git repository with Phurmur. For a private one, connect it through your GitHub App or a deploy key first.
2. Under **General → Build pipeline**, choose **Compose** as the build strategy. Set **Base Directory** to `/` and **Docker Compose Location** to `/compose.coolify.yaml`, and save.
3. Under **Domains**, add `https://forum.example.com:3000` for the service `phurmur`. The `:3000` only tells Coolify where the forum listens. People use the address without it. The service `db` gets no domain.
4. Under **Environment Variables**, set `BASE_URL` to `https://forum.example.com`, without `:3000` and without a slash at the end. Leave the rest. Coolify has made the database password itself. Don't change it later, because the database keeps the first one.
5. Press **Deploy**. The first time takes a few minutes.

## 2. Create the admin

1. Open **Runtime Logs** for `phurmur` and find the setup code. A restart makes a new one, so use the newest.
2. Open `https://forum.example.com/setup`, enter the code and create your account. Do it right away.
3. The guide asks about the look, the front page, the sections, email and who can join.

For email, most servers need port 587, because many hosts block 25 and 465.

## 3. Sign in through your own account service

Skip this if people sign up with an email address. It works with any service that speaks OpenID Connect, such as Rauthy, Keycloak or Authentik.

1. In the account service, add a client:

   | Setting | Value |
   | --- | --- |
   | Client ID | `phurmur` |
   | Confidential | Yes |
   | Redirect URI | `https://forum.example.com/auth/callback` |
   | Flow | `authorization_code`, with PKCE `S256` |
   | Scopes | `openid`, `email`, `profile` |

   In Rauthy this is **Clients → Add New**. The flow and scopes are right from the start, and the secret is on the tab **Login**.
2. In the forum, open **Admin → Signing in** and enter the address of the service, the client ID and the secret. Phurmur finds the exact address itself and says so if nothing answers.
3. Open **Account** and connect your own admin account to the service.
4. Sign out and in again through the service. When that works, you can turn on **This is the only way to sign in**.

If the service is down and it is the only way in, set `SAFE_MODE` to `true` and redeploy. Passwords then work again.

## 4. Before you open it

- Under **Admin → Updates and backups**, make a backup and download it. Backups are on the same server as the forum, so keep a copy somewhere else.
- Read the forum in a private window to see what visitors see.
- Write the rules and a privacy page under **Admin → Pages**.

## Upgrade

Press **Redeploy**. Phurmur makes a backup of the database before it changes anything. With automatic deployment on, every change on the branch goes live by itself, so turn it off or follow a branch you control.

## When something is wrong

| What you see | What to check |
| --- | --- |
| No available server | The domain in Coolify ends with `:3000`, and the deployment is healthy. |
| Forms are refused | `BASE_URL` is exactly the address in the browser. |
| The forum says the database refuses the password | `SERVICE_PASSWORD_64_DATABASE` was changed after the first start. Put the old one back. |
| An extension breaks the forum | Set `SAFE_MODE` to `true` and redeploy, turn the extension off, and set it back. |

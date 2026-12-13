# Expense Tracker

A small, self-hosted app for splitting shared expenses between a couple, roommates, or a group of friends on a trip.

We used to use the subscription ofSplitwise but then we decided to build our own solution and self-host it. If does not fully replace Splitwise but it containes the main funcions that actually matter day to day: log who paid, decide how it splits, and see at a glance who owes whom. No expense limits, no account on someone else's server — you deploy it to your own Cloudflare account and the data lives in your own database.

It is designed **mobile-first**: the main use is pulling out your phone right after paying for something.

> **Status:** early and actively developed.

## Features

- **Groups** with their own currency and members (e.g. "Home", "Trip to Cartagena").
- **Expenses** with a payer, a category, a date and a percentage split per member. Amounts are stored as integers in the currency's minor unit, so there are no floating-point rounding errors and splits always add up to the exact total.
- **Balances** per member, so everyone can see who owes and who is owed.
- **Categories** shared across groups (groceries, rent, dining out, …).
- **Multiple currencies**, including ones with no minor unit such as COP, KRW, VND or IDR.

## Stack

| Layer     | Technology                                                                                          |
| --------- | --------------------------------------------------------------------------------------------------- |
| Framework | [SvelteKit](https://svelte.dev/docs/kit) + [Svelte 5](https://svelte.dev) + TypeScript              |
| UI        | [Tailwind CSS 4](https://tailwindcss.com), [shadcn-svelte](https://shadcn-svelte.com), Lucide icons |
| Hosting   | [Cloudflare Workers](https://developers.cloudflare.com/workers/) via `@sveltejs/adapter-cloudflare` |
| Database  | [Cloudflare D1](https://developers.cloudflare.com/d1/) (SQLite)                                     |
| ORM       | [Drizzle ORM](https://orm.drizzle.team) + drizzle-kit for migrations                                |
| Tooling   | pnpm, Vite, Vitest, ESLint, Prettier, Wrangler                                                      |

## Requirements

- **Node.js 24** or newer
- **pnpm 11** (`corepack enable` will pick up the version pinned in `package.json`)
- A free **[Cloudflare account](https://dash.cloudflare.com/sign-up)** — needed from the start, because the dev server uses your real D1 database (see below).

The free tiers of Workers and D1 are more than enough for personal use.

## Getting started

Each person who uses this app gets **their own Worker and their own D1 database** — nothing is shared with anyone else.

> **`pnpm dev` reads and writes your real database.** The D1 binding in [`wrangler.jsonc`](wrangler.jsonc) is marked `"remote": true`, so local development and the deployed app share one ledger instead of drifting apart. Anything you create, edit or delete while developing is real. If you would rather develop against a throwaway local copy, remove `"remote": true` and use the `db:*:local` scripts instead.

```sh
git clone <this-repo-url>
cd expense-tracker
pnpm install
```

1. **Log in to Cloudflare from the CLI**

   ```sh
   pnpm wrangler login
   ```

2. **Create your D1 database**

   ```sh
   pnpm wrangler d1 create expense-tracker
   ```

   Wrangler prints a `database_id`. Copy it.

3. **Point the app at your database.** In [`wrangler.jsonc`](wrangler.jsonc), replace the existing `database_id` with yours:

   ```jsonc
   "d1_databases": [
     {
       "binding": "DB",
       "database_name": "expense-tracker",
       "database_id": "<your-database-id>",
       "migrations_dir": "drizzle",
       "remote": true
     }
   ]
   ```

   The `database_id` is not a secret — it is only an identifier. Access to the database still requires your Cloudflare credentials. If you choose a database name other than `expense-tracker`, update the `db:*` scripts in `package.json` too.

4. **Create the tables and load the default currencies and categories**

   ```sh
   pnpm db:migrate:remote
   pnpm db:seed:remote
   ```

5. **Start the dev server**

   ```sh
   pnpm dev
   ```

   Open the URL Vite prints (usually http://localhost:5173). To test on your phone, run `pnpm dev --host` and open the network URL from a device on the same Wi-Fi.

## Deploying

```sh
pnpm build
pnpm wrangler deploy
```

Your app is now live at `https://expense-tracker.<your-subdomain>.workers.dev`.

To deploy on every push instead, connect the repository under **Workers & Pages → expense-tracker → Settings → Builds** (build command `pnpm run build`, deploy command `npx wrangler deploy`). Builds do not run database migrations: apply them yourself with `pnpm db:migrate:remote`.

### ⚠️ Protect your deployment

The app has no login of its own: it relies on **[Cloudflare Access](https://developers.cloudflare.com/cloudflare-one/policies/access/)** (free for up to 50 users), and **a deployed Worker refuses every request until Access is configured** — you will see a `503` until you finish these steps.

1. In the Cloudflare dashboard, set up **Zero Trust** (pick a team name and the Free plan).
2. Go to **Workers & Pages → expense-tracker → Access → Protect this Worker behind Access** and choose **All traffic**. This covers every URL of the Worker — `workers.dev`, previews, and any custom domain, including ones you add later.
3. Choose a policy that only allows the email addresses of the people who should use the app.
4. Open the Access application in **Zero Trust → Access → Applications**, rename it `AccessPoint_FinanceApp` so it matches the secret below, and copy its **Application Audience (AUD) Tag**.
5. Give the Worker its Access settings. They are not secret, but they are yours, so they live in Cloudflare instead of the repo:

   ```sh
   pnpm wrangler secret put ACCESS_TEAM_DOMAIN   # https://<your-team>.cloudflareaccess.com
   pnpm wrangler secret put ACCESSPOINT_FINANCEAPP_AUD  # the AUD tag from step 4
   ```

6. Check it in a private window: you should see a Cloudflare login screen, then the app.

On every request the Worker verifies the token Access attaches (`Cf-Access-Jwt-Assertion`) against your team's signing keys. If Access is ever switched off or misconfigured, requests arrive without a valid token and get a `403` instead of your data. Each path only accepts tokens for its own Access application: `ACCESSPOINT_FINANCEAPP_AUD` for the app, `ACCESSPOINT_FINANCEAPP_MCP_AUD` for `/mcp` (see [Connect Claude](#connect-claude-optional)). Both accept a comma-separated list, to rotate an application without downtime.

`pnpm dev` skips the check, because Access is never in front of localhost. It still needs to get through Access to reach your remote database, since Wrangler goes through a preview of the Worker: install [`cloudflared`](https://developers.cloudflare.com/cloudflare-one/connections/connect-apps/install-and-setup/installation/) and Wrangler will open the Access login in your browser the first time you start the dev server. `pnpm preview` runs the production build, check included, so it answers `503` or `403` locally.

## Connect Claude (optional)

The Worker exposes a read-only [MCP](https://modelcontextprotocol.io) server at `/mcp`, so Claude (desktop, web or phone) can answer questions like "who owes whom in Home?". It has three tools: `list_groups`, `get_group_balances` and `list_expenses`. Nothing can change the ledger through it.

Claude cannot log in through a browser, so `/mcp` is reached through a **[Cloudflare MCP server portal](https://developers.cloudflare.com/cloudflare-one/access-controls/ai-controls/mcp-portals/)**: Claude signs in to the portal with OAuth, and the portal calls your Worker with an Access service token. The portal needs a domain on your Cloudflare account; the Worker itself can stay on `workers.dev`.

1. **Zero Trust → Access → Service credentials → Service Tokens**: create a token and keep its Client ID and Client Secret.
2. **Zero Trust → Access → Applications**: add a **self-hosted** application named `AccessPoint_FinanceApp_mcp` for `<your-worker-hostname>/mcp` with a single **Service Auth** policy that includes that token. Being more specific, it takes precedence over the Worker-wide login for that path.
3. Give the Worker this application's AUD tag. `/mcp` accepts only tokens for this audience, and the rest of the app never does, so the service token cannot reach anything but the read-only tools — and until this secret is set, `/mcp` answers `503`:

   ```sh
   pnpm wrangler secret put ACCESSPOINT_FINANCEAPP_MCP_AUD  # the AUD tag of AccessPoint_FinanceApp_mcp
   ```

4. **Zero Trust → Access controls → MCP Portals → MCP servers → Add MCP server**: URL `https://<your-worker-hostname>/mcp`, authenticated with custom headers `CF-Access-Client-Id` and `CF-Access-Client-Secret` set to the token from step 1.
5. **Add server portal** on a subdomain of your domain (for example `mcp.example.com`), add the server with **Require user auth** off, and allow only your email.
6. In Claude, add a **custom connector** with the URL `https://mcp.example.com/mcp`. If the portal's Access application restricts redirect URIs, allow `https://claude.ai/api/mcp/auth_callback`.

The service token never touches the repo or the Worker: only the portal holds it.

## Scripts

| Command                  | What it does                                               |
| ------------------------ | ---------------------------------------------------------- |
| `pnpm dev`               | Start the dev server against your Cloudflare D1 database   |
| `pnpm build`             | Generate Worker types and build for Cloudflare             |
| `pnpm preview`           | Run the production build locally with Wrangler             |
| `pnpm check`             | Type-check the project                                     |
| `pnpm test`              | Run unit tests (money, split and balance logic)            |
| `pnpm lint` / `format`   | Check / fix formatting and lint rules                      |
| `pnpm gen`               | Regenerate Worker binding types (`wrangler types`)         |
| `pnpm db:generate`       | Generate a new SQL migration after editing the schema      |
| `pnpm db:migrate:remote` | Apply migrations to your Cloudflare D1 database            |
| `pnpm db:seed:remote`    | Load default currencies and categories in Cloudflare       |
| `pnpm db:migrate:local`  | Same, for a local database (only without `"remote": true`) |
| `pnpm db:seed:local`     | Same, for a local database (only without `"remote": true`) |

Seeds are safe to re-run: they use `INSERT OR IGNORE`.

## Changing the database schema

1. Edit [`src/lib/server/db/schema.ts`](src/lib/server/db/schema.ts).
2. Run `pnpm db:generate` to create a new migration in [`drizzle/`](drizzle/).
3. Apply it with `pnpm db:migrate:remote`. Development and the deployed app share that database, so apply it before pushing code that depends on the new schema.

## Project structure

```
src/
├── lib/
│   ├── components/      # App components (+ shadcn-svelte primitives in ui/)
│   ├── domain/          # Pure logic: money, splits, balances, wording
│   └── server/
│       ├── access.ts    # Cloudflare Access token verification
│       ├── db/          # Drizzle schema and client
│       ├── mcp/         # MCP server and its read-only tools
│       └── queries/     # Database queries, one file per entity
├── routes/              # Home (groups, people, categories), group detail, and /mcp
└── hooks.server.ts      # Verifies Access, then attaches the database to each request
drizzle/                 # SQL migrations
seed/                    # Default currencies and categories
```

The money and balance logic in `src/lib/domain/` has no dependency on the database or the UI and is covered by unit tests.

## Roadmap

- Built-in authentication (shared password or per-user login)
- Spending reports by category

## License

[MIT](LICENSE)

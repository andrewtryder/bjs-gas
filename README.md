# BJ's gas prices

BJ's posts gas prices, but they're scattered across individual club pages. This site pulls those public prices into one place so you can see what regular costs right now, compare clubs, and tell whether prices have been falling or climbing.

Checks run about every two hours. You can scan the full station list, open a map, or start from a state. Regular is the number on the front page; premium and diesel show up when a club posts them, and each station keeps a history of price changes. It's a personal project by [Andrew Ryder](https://www.andrewtryder.com), separate from BJ's Wholesale Club. If the sign at the pump disagrees with the site, trust the pump.

![Homepage showing a $3.129 national median for regular and a 30-day price trend](docs/screenshot.png)

The live site is <https://ejiib93jmwi0jbi4ui8598xn.ewr.prisma.build>.

## For developers

The site is a Next.js app in `web/`. It reads JSON from an API and never talks to the database itself. Collection, storage, and the two-hour schedule are covered in [docs/architecture.md](docs/architecture.md).

Locally you'll want Node.js 26 (`nvm use` reads `.nvmrc`) and pnpm 11:

```bash
pnpm install
API_URL=https://a3i9pecpa5hxogp2hpozah6d.ewr.prisma.build pnpm --filter web dev
```

That serves the UI against the public API, which is enough to click around. Collecting prices on your own machine needs a Postgres `DATABASE_URL` and `COLLECTOR_SECRET`. `.env.example` also lists `PRISMA_SERVICE_TOKEN`, `PRISMA_WORKSPACE_ID`, `CARTO_API_KEY` (map tiles), and `HONEYBADGER_API_KEY` (error reporting). Keep those out of git.

The [Collect gas prices](.github/workflows/collect.yml) workflow runs on `main` every two hours at 17 minutes past even UTC hours. It uses a short-lived GitHub Actions identity token scoped to the collection endpoint. It can also be run manually. The API checks authorization and writes prices to Postgres.

To deploy the API and web together:

```bash
pnpm run deploy:compute
```

That command expects a clean git tree, so the revision it reports matches the commit. The manual Deploy Production workflow requires a reviewer and deploys a specific commit that is already on `main`.

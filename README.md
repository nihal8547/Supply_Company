# Webbea Supply

ERP + CRM for supply companies. Many companies share one installation; PostgreSQL keeps their data apart.

| Part | Where | Built with |
| --- | --- | --- |
| API: all rules, prices, permissions | `apps/api` | NestJS, Prisma, PostgreSQL, Redis |
| Web: shows data and takes input | `apps/web` | Next.js, Tailwind CSS |

## Run it

Needs Node 22+, pnpm 10, PostgreSQL 15+ and, optionally, Redis.

```sh
createdb supply            # owned by the role in DATABASE_ADMIN_URL, which must be able to create roles
cp .env.example .env       # fill in the passwords and the first platform admin
pnpm install
pnpm --filter api generate
pnpm db:setup              # migrations, reference data, first platform admin; safe to repeat
pnpm dev                   # web on :3000, API on :4000
```

Sign in as the platform admin, create a company, and give its owner the temporary password.

## Check it

```sh
pnpm typecheck
pnpm test                  # creates and drops its own database, supply_test
```

## How it fits together

- **Modules.** `apps/api/src/modules.registry.ts` is the only list of pages, permissions and cross-page buttons. Disabling a module removes it from the sidebar, from other pages and from the API.
- **Company separation.** Code can reach the database only through `Db.tenant()` or `Db.platform()`. Row-level security applies to every table with a `company_id`, and foreign keys include `company_id`.
- **Access.** Every route carries one of `@Public`, `@SignedIn`, `@Member`, `@PlatformAdmin` or `@Allow(module, action)`. A route without one is refused.
- **Accounting.** The database itself refuses unbalanced journals, changes to posted ones and entries in a locked period.
- **Schema.** Edit the database with a new SQL file in `apps/api/prisma/migrations`, then run `prisma db pull` and `prisma generate`.

## In production

Put an edge proxy (Caddy, nginx, a load balancer) in front that serves HTTPS and replaces `X-Forwarded-For`, and set `TRUST_PROXY=1`. Without one, keep `TRUST_PROXY=0`; otherwise callers can fake their address and avoid the sign-in limits. Set `NODE_ENV=production` so cookies are sent over HTTPS only.

## Phases

1. **Foundation: done.** Schema, companies, platform admin, users and roles, modules, approval rules, currency.
2. CRM and sales
3. Inventory and purchases
4. Accounts
5. Van sales and fleet
6. WhatsApp and n8n
7. AI agents
8. Go live

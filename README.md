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
- **Sales documents.** `apps/api/src/sales/documents.ts` runs quotations, sales orders and invoices. `pricing.ts` works out every price and total; the browser only shows them. Posted invoices are never edited, only voided.
- **Interface.** The page structure follows Zoho Books, with our own colours: view menu and table, record beside its list, action strip, “What’s next”, paper preview, labels left of inputs, save bar at the bottom. Build new pages from `components/records.tsx` and `components/ui.tsx` so they match.
- **Schema.** Edit the database with a new SQL file in `apps/api/prisma/migrations`, then run `prisma db pull` and `prisma generate`.

## In production

Put an edge proxy (Caddy, nginx, a load balancer) in front that serves HTTPS and replaces `X-Forwarded-For`, and set `TRUST_PROXY=1`. Without one, keep `TRUST_PROXY=0`; otherwise callers can fake their address and avoid the sign-in limits. After every update run `pnpm db:setup` before starting the API; it applies new migrations and registers new modules. Set `NODE_ENV=production` so cookies are sent over HTTPS only.

## Phases

1. **Foundation: done.** Schema, companies, platform admin, users and roles, modules, approval rules, currency.
2. **CRM and sales: done.** Customers, items, barcodes, Excel/CSV import, price lists, enquiries, quotations, sales orders, invoices, approvals, English and Arabic PDFs, tasks, follow-ups, trash.
3. **Inventory and purchases: done.** Suppliers, purchase orders, goods receipts, bills, stock with moving average cost, batches and expiry, transfers, stock counts, delivery notes with signature that make the invoice, paper sizes, Excel templates and exports, filters and sorting on every list, phone layout.
4. **Accounts: done.** Payments in and out, credit notes and supplier credits, cheques with later dates, banking with statement import and matching, expenses with receipt photos, journals, chart of accounts, daily collections and cash handover, day and month closing, profit and loss, balance sheet, trial balance, cash flow, ledgers, receivables and payables by age, sales and stock reports, taxes, sales targets and performance per salesperson.
5. Van sales and fleet
6. WhatsApp and n8n
7. AI agents
8. Go live

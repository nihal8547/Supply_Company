# Webbea Supply

ERP + CRM for supply companies. Many companies share one installation; PostgreSQL keeps their data apart.

| Part | Where | Built with |
| --- | --- | --- |
| API: all rules, prices, permissions | `apps/api` | NestJS, Prisma, PostgreSQL, Redis |
| Web: shows data and takes input | `apps/web` | Next.js, Tailwind CSS |
| Driver app: the web app on a phone, with the location while the phone is locked | `apps/driver` | Expo, React Native |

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

Sign in as the platform admin (the Superadmin), create a company, and give its owner the temporary password.

### Demo data

```sh
pnpm demo                  # with the app stopped; takes less than a minute
```

It makes the company **Demo Supplies Trading** with half a year of business on every page, a user for each role, and five more companies for the Superadmin pages, then prints the sign-ins. Other companies are not touched. It refuses to run with `NODE_ENV=production`, because its passwords are public. `pnpm demo --again` suspends the old demo companies and makes new ones; nothing is deleted. Use a separate database if you do not want them beside your own companies.

### Superadmin

Everyone signs in on the same page. A platform admin lands on **Platform** and can: add a company with its first owner, choose its plan (users, WhatsApp numbers, AI budget and modules are enforced) and the day it is paid until, suspend and activate it, give its owner a new password or email, add more platform admins, and set the name, logo and colour of the product. Every step is written down in Activity, and in the company's own audit log.

Nothing stops by itself when a plan ends: the dashboard lists it, the owner is told from 14 days before, and the platform admin suspends the company if it does not pay. A platform admin cannot see a company's business, unless its owner allows it for some hours in Settings, Support access; then it can be opened to look, not to change.

Forgotten passwords: with email connected (see Messages), the sign-in page offers a link by email that works once, for an hour. Without it, the company admin resets passwords, the platform admin resets an owner's, and `deploy/reset-admin.sh` (or `node dist/reset-admin.js` in `apps/api`) resets a platform admin's.

### Driver app

It has its own lock file and is not part of `pnpm install`.

```sh
cd apps/driver && npm install
EXPO_PUBLIC_SERVER=http://192.168.1.10:3000 npx expo run:android   # leave EXPO_PUBLIC_SERVER out and the driver types the address once
npx eas-cli build -p android --profile apk                         # an APK to install directly; needs an Expo account
```

Background location does not work in Expo Go. The app asks for the location only "while using the app"; a running trip shows a notification.

## Check it

```sh
pnpm typecheck
pnpm test                  # creates and drops its own database, supply_test
```

`test/model.test.ts` works out three months of business on its own, in six currencies, and compares every report with it. `test/security.test.ts` calls every address of the API as a stranger, as a user without rights and as another company; a new address without a rule fails it.

## How it fits together

- **Modules.** `apps/api/src/modules.registry.ts` is the only list of pages, permissions and cross-page buttons. Disabling a module removes it from the sidebar, from other pages and from the API.
- **Company separation.** Code can reach the database only through `Db.tenant()` or `Db.platform()`. Row-level security applies to every table with a `company_id`, and foreign keys include `company_id`.
- **Access.** Every route carries one of `@Public`, `@SignedIn`, `@Member`, `@PlatformAdmin` or `@Allow(module, action)`. A route without one is refused.
- **Accounting.** The database itself refuses unbalanced journals, changes to posted ones and entries in a locked period.
- **Sales documents.** `apps/api/src/sales/documents.ts` runs quotations, sales orders and invoices. `pricing.ts` works out every price and total; the browser only shows them. Posted invoices are never edited, only voided.
- **Interface.** The page structure follows Zoho Books, with our own colours: view menu and table, record beside its list, action strip, “What’s next”, paper preview, labels left of inputs, save bar at the bottom. Build new pages from `components/records.tsx` and `components/ui.tsx` so they match.
- **Orders in the field.** A salesperson takes an order at the customer on **Take Orders** (`apps/api/src/sales/take-orders.ts`), also without a connection. At the normal price and within the credit limit it goes straight to the store; anything else asks a manager (switch: Approval Rules). Too little stock is only shown, it never stops an order. The storekeeper prepares it on **Store Orders** (`store-orders.ts`), without prices, and gets a delivery note for exactly what was found; the rest stays on the order. The step of an order is worked out from its documents (`stages.ts`), never stored.
- **Van sales.** `apps/api/src/fleet/van-sales.ts`. Every van has its own warehouse and cash account. Sales made without a connection wait on the phone (`apps/web/src/lib/offline.ts`), carry their own id so they are never booked twice, and are checked again by the server when they arrive.
- **Live location.** The phone sends points with a key that belongs to one running trip and can do nothing else. Points are kept as long as the company's settings say.
- **Messages.** `apps/api/src/messaging`. Everything that goes out is a row in `message_queue`, with a key that stops it from going out twice. Rules decide what is written by itself; approval, consent, hours and daily limits are checked again right before sending.
- **Schema.** Edit the database with a new SQL file in `apps/api/prisma/migrations`, then run `prisma db pull` and `prisma generate`.

## In production

One Linux server with Docker is enough to start: 2 processors, 4 GB of memory and 40 GB of disk. Open only the ports 80 and 443 (and SSH for yourself).

```bash
git clone https://github.com/nihal8547/Supply_Company.git && cd Supply_Company
deploy/setup.sh erp.example.com you@example.com   # writes deploy/.env with new random passwords
# point the domain to the server, fill in the AI and message lines of deploy/.env if you have them
deploy/update.sh                                  # builds, prepares the database, starts everything with HTTPS
```

| To | Run |
| --- | --- |
| Bring in a new version (a backup is made first) | `git pull && deploy/update.sh` |
| Make a backup now | `docker compose -f deploy/compose.yaml exec backup bash /backup.sh now` |
| Prove that a backup is good | `deploy/restore.sh --test <file>` |
| Put a backup back | `deploy/restore.sh <file>` |
| See what is happening | `docker compose -f deploy/compose.yaml ps` and `... logs -f api` |

- **Backups** are made every night into `deploy/backups` and kept 30 days, the first of each month for a year. Uploaded files are inside the database, so one file holds everything. They are on the same disk as the data: copy the folder to another place every day (rclone, rsync, or the snapshots of your hosting company), together with one copy of `deploy/.env`. Test a restore every month.
- **DDoS:** the app limits each address and each user, and drops slow and oversized requests. A flood that fills the line of the server itself can only be stopped before it: put Cloudflare or the protection of your hosting company in front, set `TRUSTED_PROXIES` in `deploy/.env` to its addresses, and let the firewall accept 80 and 443 only from those.
- **Maps:** OpenStreetMap's own servers are not meant for commercial traffic. Set `NEXT_PUBLIC_MAP_TILES` to the address a map company gives you, then run `deploy/update.sh`.
- **Without Docker:** put a proxy with HTTPS in front that replaces `X-Forwarded-For`, and only then set `TRUST_PROXY=1`; otherwise callers can fake their address. Set `NODE_ENV=production`, run `pnpm db:setup` before every start of a new version, and copy `apps/web/public` and `.next/static` beside `server.js` of the standalone web build.

### Moving from another program

Import & Export has the steps: items with stock, customers, suppliers, price lists, then unpaid invoices and bills, and at the end a journal for bank, cash and the rest. Old invoices are numbered `OLD-…`, stand against Opening Balance Equity, and never count as sales.

### WhatsApp and email

Messages leave through n8n, which holds the keys of Evolution API and of the mail server. The app knows neither.

```sh
EVOLUTION_API_KEY=... SMTP_PASSWORD=... node infra/n8n/make.mjs \
  --n8n https://n8n.example.com --app https://erp.example.com --evolution http://evolution:8080 \
  --smtp-host mail.example.com --smtp-user user --mail-from sales@example.com
```

It writes `infra/n8n/out` (never committed): import `credentials.json` and the two workflows into n8n, activate them, and add the lines of `app.env` to `.env`. Then open Settings, Company in the app, connect the official number and scan its QR code. Evolution API must run with `LOG_LEVEL` without `DEBUG` in production, because its debug log holds messages.

There are two kinds of numbers, and both count for the plan:

- **The company's number** (Settings, Company, WhatsApp). Invoices, reminders and everything else the system sends leave from it.
- **A salesperson's own number** (My account, My WhatsApp), for everyone who may send from the Inbox. Only its person can scan it. What they send by hand, and their quotations and follow-ups, leave from it; a quotation that was asked for on the company's number is answered there. Its chats belong to that person, and managers see them too. On a phone that is also private, only people from the customer and supplier lists are taken in, and a private chat can be taken out again. A blocked own number never stops the company's number.

A customer who writes to both has a chat with each. Somebody new who writes becomes an enquiry for the person the number belongs to; when the AI reads the chat, the AI notes it instead. The code is in `messaging/numbers.ts`, `messaging/my-whatsapp.controller.ts`, and `sender` in `messaging/messages.ts`; `phase17.test.ts` covers it.

### AI

Sign in as platform admin and open **AI**: choose Claude or Gemini and enter its key (from https://platform.claude.com or https://aistudio.google.com), and Ask, the agents and the documents of every company work with it. Companies have no key of their own and never see this one. A new key is tested before it is saved, stored encrypted (`SETTINGS_KEY`), and only its last four characters are ever shown again. The page also has the models, a test button, a switch for the whole platform and an optional speech server. `ANTHROPIC_API_KEY` in `.env` still works while no key is entered there. The default models are `claude-opus-5-6`, which keeps requests for 30 days at Anthropic, and `gemini-helium`. Use a Gemini key only from a project with billing: Google may use what is sent with a free key to improve its products. The AI works through the same API as people do, with the rights of the person who asks, and it cannot approve, send, delete, void or record payments. The agents start switched off: each company turns them on under AI > Agents. A plan's `monthly_ai_budget` limits the cost of a company in US dollars.

The key is protected against use nobody wants. Every call is counted in `ai_use` before it is made, and the AI page sets how much all companies together may spend in a day and a month, and how many calls a company, questions a person and readings a customer chat get in a day. Work that repeats itself or gets too dear is brought to an end, and after a refused key or a service that is down nobody calls it for some minutes. `src/ai/guard.ts` is the only way to the key.

Voice in the Ask button uses the speech recognition of the browser (Chrome, Edge and Safari send the sound to their maker for that). With a speech server on the AI page (or `SPEECH_URL`), a Whisper-compatible server does it instead, and voice messages from WhatsApp are written down too.

**Documents (RAG).** Under AI > Knowledge each company adds its own PDF, Word, text and CSV files, photos and notes, each for all staff, chosen roles, or staff and customers. Files are opened in a separate thread with limits on time and memory; the AI writes down scans and photos. The text is cut into pieces and searched with PostgreSQL full-text search, with likely misspellings for words that are nowhere. There is no second AI service for it: the model asks in several wordings and languages, and answers from the pieces it gets back, with the name of the document.

**Companies stay apart.** The AI has no access of its own to the database. Every tool call goes through the same API with the rights of one person in one company, and row-level security refuses rows of any other company, whatever the model or the person asks for. In a customer's chat the tools are fixed to that customer and to documents marked for customers. `phase15.test.ts` lets the AI try to read and change another company's and another customer's data.

### Arabic

Pages are written in plain English. `apps/web/src/lib/ar.json` holds the Arabic of each text, with `{}` for names and numbers, and the JSX runtime in `apps/web/src/lib/jsx` puts it in for people who read Arabic. After adding a text to a page or a message to the API, add a line to `ar.json`; without one the English is shown. Text that people wrote is marked with `dir="auto"` or `translate="no"` and stays as it is.

One API server at least needs `WORKER=on`: it sends the queue and does the daily work (reminders, recurring documents, expiry).

## Phases

1. **Foundation: done.** Schema, companies, platform admin, users and roles, modules, approval rules, currency.
2. **CRM and sales: done.** Customers, items, barcodes, Excel/CSV import, price lists, enquiries, quotations, sales orders, invoices, approvals, English and Arabic PDFs, tasks, follow-ups, trash.
3. **Inventory and purchases: done.** Suppliers, purchase orders, goods receipts, bills, stock with moving average cost, batches and expiry, transfers, stock counts, delivery notes with signature that make the invoice, paper sizes, Excel templates and exports, filters and sorting on every list, phone layout.
4. **Accounts: done.** Payments in and out, credit notes and supplier credits, cheques with later dates, banking with statement import and matching, expenses with receipt photos, journals, chart of accounts, daily collections and cash handover, day and month closing, profit and loss, balance sheet, trial balance, cash flow, ledgers, receivables and payables by age, sales and stock reports, taxes, sales targets and performance per salesperson.
5. **Van sales and fleet: done.** Vehicles, drivers, papers with expiry, fuel and repairs, van loading confirmed by both sides, selling from the van with signature and without a connection, credit within the limit, returns, collections, settlement with differences, routes, trips, driver page and driver app, live map, van reports.
6. **WhatsApp and n8n: done.** Numbers with QR code, inbox, message log, rules for sending with approval, follow-ups and reminders, payment proofs marked for checking, daily report to the owner, recurring invoices and journals, notifications. Tried with a real n8n; not yet with a real WhatsApp number.
7. **AI agents: done.** The Ask button on every page (text, voice, photos and PDFs) that finds figures and prepares drafts within the rights of who asks, agents that read customer chats and prepare enquiries, quotations, orders and answers for approval, morning checks of stock and books, a log of everything they did with its cost, and a monthly budget by plan. Tested against a stand-in for the AI service; not yet with a real key.
8. **Go live: done.** Docker setup with HTTPS, nightly backups with a tested restore, one command for updates, opening balances from another program (suppliers, price lists, unpaid invoices and bills).
9. **Customer Portal: done.** A page for each customer, opened with a secret link: accept, decline or ask to change a quotation, order from the item list or order again, invoices, statement. Made under CRM > Customer Portal or on the customer; an order comes in as a draft.

Added after the module check: item variants (size, colour, thickness; each one is an item with its own SKU, price and stock), statements of customers and suppliers as PDF, sending a customer's statement, the customer's own order (LPO) kept with the sales order, a notice when the day is not closed by 11 PM, and a reminder some days before an invoice is due.

Added after that: suppliers in other currencies with exchange gains and losses, changing the company currency, email replies in the inbox, enquiries from a form on the company's website, item photos, part numbers, warranty and alternatives, a board of enquiries, saved views, a customer timeline, customers who take only a part of a delivery, advances in the opening balances, a suggested van load, and Arabic on every page.

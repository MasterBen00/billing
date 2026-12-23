# Ledgerline

A subscription billing service in test mode. Visitors get a private workspace with sample customers, move its clock forward and watch renewals, plan changes, failed cards and a double-entry ledger. No real money moves.

## What it does

- Plans with monthly or yearly prices, fixed or per seat, in USD and BDT, with trials.
- Plan and seat changes charged to the exact share of the period left, previewed before confirming.
- Test cards that work, are declined or have insufficient funds.
- Invoices that show the sum behind each line and cannot be edited.
- A ledger where every transaction adds up to zero.
- A REST API with keys and `Idempotency-Key`, used by the app itself.

## How it works

| Part | Where |
| --- | --- |
| Billing rules, with no Cloudflare code | `worker/billing.ts` |
| Tables, triggers and unique indexes | `worker/db.ts` |
| Request validation and routing | `worker/routes.ts` |
| One Durable Object per workspace, with its own SQLite database | `worker/workspace.ts` |
| Sessions, API keys and rate limits | `worker/index.ts` |
| Vue app | `src/` |

Money is always whole cents or poisha. Shares of a period use exact integer arithmetic and round half up once per line. Billing dates are counted from the first one, so a subscription started on the 31st returns to the 31st after February.

Each renewal is one database transaction. Running it twice changes nothing, and a unique index refuses a second invoice for the same period. If one fails partway, nothing is kept and it can run again.

### Rules worth knowing

- A failed renewal makes the subscription overdue. If it is still unpaid when the period ends, renewals stop.
- Revenue is recorded when an invoice is issued. It is not spread over the period.
- There is no tax, refund or automatic card retry yet.

## Staying free

Cloudflare's free plan allows 100,000 written rows a day. Sample data writes about 140 rows and a simulated year about 700. Workspaces reserve rows from a shared daily allowance of 85,000. When it runs out, demos become read-only until midnight UTC. Demos are deleted after 24 hours. The limits are in `shared/limits.ts`.

## Run it

```sh
npm install
npm run dev
npm test
npm run build
```

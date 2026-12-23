# Ledgerline: subscription billing platform

Working name. Hosted on the second, empty Cloudflare account at a `workers.dev` address, with `billing.baniamin.com` redirecting to it. Status: **Stages 1, 2 and 3 are live at [billing.baniamin.com](https://billing.baniamin.com).**

## Goal

A test-mode billing service that other apps connect to through an API. It handles plans, subscriptions, invoices, failed payments and webhooks, and shows how each amount was worked out.

A visitor should understand it in two minutes: open the demo, move the clock forward a month, watch a card fail, and see the retry, the ledger entries and the webhooks.

**Not included:** real cards or money, tax calculation, real emails (shown as previews), currency conversion.

## Screens

| Screen | What you do there |
|---|---|
| Landing and live demo | Start a sample workspace with no sign-up. It is deleted after 24 hours. |
| Overview | See monthly recurring revenue, active subscriptions, failed payments and upcoming renewals |
| Plans | Create flat, per-seat and usage-based prices, with trials and coupons |
| Customers | See one customer's subscription, invoices, balance and timeline |
| Change plan | Preview the exact proration before confirming |
| Invoice | See every line, with "How was this calculated?" |
| **Test clock** | Move time forward and watch each event happen in order |
| Ledger | Browse balanced debit and credit entries |
| Developers | Manage API keys and webhook endpoints, view deliveries, resend one |
| Team | Owner, developer and read-only roles |
| Customer portal | The page a customer would use to change plan, update a test card or cancel |

## How it works

```
Vue app / Java starter / curl
            |
     Worker (Hono API)
       |            |
  Accounts       one Durable Object per workspace
  object:        SQLite: customers, invoices, ledger, events, webhooks
  sessions,      one alarm: wakes for the next webhook or clock step
  members                   |
                    signed webhooks to the customer's app
```

- **One Durable Object per workspace** holds all of its billing data. The invoice, ledger entries and webhook event are saved together or not at all.
- **No scheduled job needed.** A Durable Object has one alarm, always set to the earliest webhook, clock step or deletion.
- **One `Accounts` object** holds only accounts, sessions and team membership.
- **API keys** contain the workspace id and a secret. Only a hash of the secret is stored.

## Data model (per workspace)

| Table | Holds |
|---|---|
| `products`, `prices` | Prices never change after creation; a new price replaces an old one |
| `coupons` | Percentage or fixed discount, and how long it lasts |
| `customers` | Details, test card behaviour, optional test clock |
| `subscriptions`, `subscription_items` | Status, current period, quantity, pending change |
| `usage_events` | Metered usage, with a unique id so a repeat is counted once |
| `invoices`, `invoice_lines` | Fixed once finalised; corrections are credit notes |
| `payments` | Every attempt and its result |
| `ledger_entries` | Debits and credits that add up to zero for each transaction; never edited |
| `events`, `webhook_endpoints`, `deliveries` | What happened, who to tell, and each attempt |
| `idempotency_keys` | Saved response for each repeated request |
| `jobs`, `clocks`, `audit_log` | Work due later, simulated time, who changed what |

### Rules that must always hold

1. Money is a whole number of the smallest unit (cents, paisa). No decimals in calculations.
2. Every ledger transaction balances to zero.
3. A subscription is billed at most once per period, even if a job runs twice.
4. The same idempotency key returns the same response. The same key with different data is rejected.
5. A finalised invoice is never edited.

### Subscription states

`trialing` → `active` → `past_due` → `canceled` or `unpaid`. Cancelling can take effect immediately or at the period end.

## API

All under `/v1`, using `Authorization: Bearer sk_test_...`. Every `POST` accepts `Idempotency-Key`.

```
POST   /v1/products                         POST /v1/prices
POST   /v1/customers                        GET  /v1/customers/:id
POST   /v1/subscriptions                    GET  /v1/subscriptions/:id
POST   /v1/subscriptions/:id/preview        what a change would cost
POST   /v1/subscriptions/:id/change
POST   /v1/subscriptions/:id/cancel
POST   /v1/usage                            batches of up to 100
GET    /v1/invoices/:id                     POST /v1/invoices/:id/pay
POST   /v1/credit-notes
POST   /v1/portal-sessions                  short-lived customer link
POST   /v1/webhook-endpoints                POST /v1/deliveries/:id/resend
POST   /v1/clocks                           POST /v1/clocks/:id/advance
GET    /v1/events                           GET  /v1/ledger
```

Webhooks are signed with HMAC-SHA256 over the timestamp and body. A failed delivery is retried after 1 minute, 5 minutes, 30 minutes, 2 hours and 12 hours, then marked as failed.

## Staying free

Free allowances that matter: 100,000 requests and 100,000 rows written a day in Durable Objects, 5 GB of storage in total and 1 GB per object. The second account has no other projects, so Ledgerline gets all of it and cannot affect the existing apps. Sources: [pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/), [limits](https://developers.cloudflare.com/durable-objects/platform/limits/).

- **Rows written run out first.** Measured in Stage 2: 170 rows for the sample data, about 750 for a simulated year of it, and about 4 for each webhook.
- **Limits per demo:** 10 customers, 12 months per clock movement and 6,000 rows in total. Demos reserve rows from a shared 85,000 a day and become read-only when it runs out. That is roughly 170 demos a day with some activity, or about 14 that each use their whole limit.
- **Clock moves run in small batches**, so a long jump continues through the alarm instead of hitting a processing limit.
- When the allowance is used up, the site says so and stays readable where possible.

## Hosting on the second account

- Connect the GitHub repository in the second account's dashboard, so each push builds and deploys there. This computer stays signed in to the main account.
- `baniamin.com` stays in the main account. A redirect rule there sends `billing.baniamin.com` to the app, because a domain cannot point directly at a Worker in another account.
- Cloudflare's self-serve terms were read in December 2026. They do not limit a person to one free account, but section 2.2.1(c) forbids using the service in a way intended to get around usage limits. Ledgerline keeps itself inside one account's free limits.

## Security

- Workspace access is checked on the server for every request, with a test that one workspace can never read another.
- Webhook addresses must be public HTTPS. Private and local addresses are refused, redirects are not followed, and each attempt has a time limit.
- No field accepts a real card number. Test cards are picked from a list.
- Sign-in reuses the approach in Stillpage. Sign-up, demo creation and the API are rate limited.

## Build stages

Each stage is deployable.

**Stage 1: Core (built).** Demo workspaces, API keys, plans, customers, subscriptions, trials, proration, invoices, ledger, test clock, sample demo.
Done when: a 12-month run gives the expected invoices, the ledger balances, and running every job twice changes nothing.

**Stage 2: Reliability (built).** Accounts and sign-up, failed-payment retries, webhooks and resend, usage-based prices, coupons, credit notes, roles, audit log.
Done when: a receiver that is down for an hour still gets every event, and repeated usage is counted once.

**Stage 3: Showcase.** Customer portal, API documentation, Spring Boot starter with a sample app, guided demo, portfolio entry.
Done when: a new Spring Boot app can create a subscription and verify a webhook by following the README.

### What changed while building Stage 1

- No accounts, so no D1 yet. The demo needs neither.
- One test clock for the whole workspace instead of one per customer. It is simpler to follow and to keep correct.
- One price and quantity per subscription, and no `jobs` table: the next renewal date on the subscription is the schedule.
- A failed renewal waits for the visitor to fix the card. Automatic retries come in Stage 2.

### What changed while building Stage 2

- Accounts live in a Durable Object instead of D1. It needs no database to be created first, checks and changes stay in one place, and the free limits are ample for 2,000 accounts.
- Saved workspaces are also in test mode, with their own daily limit, and are deleted after 90 days without use.
- Invitations are links that the owner sends, because no email is collected.
- Audit entries for billing changes are saved together with the change. Team changes are written just after, because they happen in another object.

### What changed while building Stage 3

- The API documentation is a page in the app, written as data. A test checks that it covers every address and makes its example answers with the real code.
- The Java client's tests read a copy of those same examples.
- A customer portal link keeps its secret after the `#`, works for an hour and reaches one customer only. A customer can cancel at the period end but not at once.
- The starter is in [its own public repository](https://github.com/MasterBen00/ledgerline-spring-boot-starter) and is downloaded through JitPack.

## Testing

- Exact-value tests for proration: month ends, leap years, time zones, upgrades and downgrades on the same day.
- Randomised tests that run thousands of action sequences and check the five rules after each step.
- Crash tests that stop between steps and resume.
- Tests run on GitHub for every push, as in the other projects.

## Stack

Vue 3, Vite, TypeScript, Tailwind, Hono, Durable Objects with SQLite and Vitest: the same tools as Endpoints. The starter is Java 17 and Spring Boot, in its own repository.

## Decisions for you

| Question | My suggestion |
|---|---|
| Name and address | Ledgerline on `workers.dev`, with `billing.baniamin.com` redirecting to it |
| Can visitors create accounts? | Demo only in Stage 1; open sign-up in Stage 2 once usage is measured |
| Currencies | USD and BDT, one per customer |
| Code visibility | Public, since the code is part of what you're showing |

# Ledgerline

A subscription billing service in test mode. Visitors get a private workspace with sample customers, move its clock forward and watch renewals, plan changes, failed cards, retries and a double-entry ledger. With an account they can keep workspaces and share them with a team. No real money moves.

## What it does

- Plans with monthly or yearly prices, fixed, per seat or by usage, in USD and BDT, with trials and coupons.
- Usage reports with an id, so a repeated report counts once.
- Plan and seat changes charged to the exact share of the period left, previewed before confirming.
- Test cards that work, are declined or have insufficient funds. A failed payment is retried after 1, 3 and 7 days.
- Invoices that show the sum behind each line and cannot be edited. Credit notes correct them.
- Signed webhooks that are retried for up to 15 hours and can be sent again.
- Accounts, teams with owner, developer and read-only roles, and an audit log.
- A ledger where every transaction adds up to zero.
- A REST API with keys and `Idempotency-Key`, used by the app itself, with documentation at `/docs`.
- A page where a customer manages their own plan, opened with a link that works for an hour.
- A guided tour of the demo.
- A [Spring Boot library and sample app](https://github.com/MasterBen00/ledgerline-spring-boot-starter), in a repository of its own.

## How it works

| Part | Where |
| --- | --- |
| Billing rules, with no Cloudflare code | `worker/billing.ts` |
| Tables, triggers and unique indexes | `worker/db.ts` |
| Request validation and routing | `worker/routes.ts` |
| One Durable Object per workspace, with its own SQLite database | `worker/workspace.ts` |
| Webhook delivery, signing and address checks | `worker/webhooks.ts` |
| Accounts, sessions, teams and invitations | `worker/accounts.ts` |
| Password hashing, away from the Worker's 10 ms limit | `worker/password.ts` |
| Cookies, API keys, roles and rate limits | `worker/index.ts` |
| Vue app | `src/` |

Money is always whole cents or poisha. Shares of a period use exact integer arithmetic and round half up once per line. Billing dates are counted from the first one, so a subscription started on the 31st returns to the 31st after February.

Each renewal is one database transaction. Running it twice changes nothing, and a unique index refuses a second invoice for the same period. If one fails partway, nothing is kept and it can run again.

### Webhooks

An event and its deliveries are saved in the same transaction, so neither can exist without the other. The workspace's alarm sends them and tries again after 1 minute, 5 minutes, 30 minutes, 2 hours and 12 hours. These times are real, not the test clock. A delivery can arrive twice, so receivers should remember `Ledgerline-Event-Id`. The `Ledgerline-Signature` header is `t=<seconds>,v1=<HMAC-SHA256 of "seconds.body">`.

Only public HTTPS names are accepted, never IP addresses. Redirects are not followed and each attempt stops after 5 seconds.

### API documentation

`shared/docs.ts` describes every address. Its test runs each example against the real code and writes the answers to `src/lib/examples.json`, which the page reads. After changing the API, run `npx vitest run test/docs.test.ts -u` and check the difference. Then copy the file to `src/test/resources/api-examples.json` in the Java library, whose tests read it too.

### Rules worth knowing

- A failed renewal makes the subscription overdue. Renewals stop after the last retry, and continue once the invoice is settled.
- Usage is billed after the period it happened in, and is free during a trial.
- A coupon applies to whole invoices. When a plan changes mid-period, the unused time is worth what was really paid.
- Accounts have no email address, so a forgotten password cannot be reset.
- Revenue is recorded when an invoice is issued. It is not spread over the period.
- There is no tax.

## Staying free

Cloudflare's free plan allows 100,000 written rows a day. Sample data writes about 170 rows, a simulated year about 750 and each webhook about 4. Workspaces reserve rows from a shared daily allowance of 85,000. When it runs out, workspaces become read-only until midnight UTC. Demos are deleted after 24 hours. Saved workspaces may write 5,000 rows a day and are deleted after 90 days without use. The limits are in `shared/limits.ts`.

## Run it

```sh
npm install
npm run dev
npm test
npm run build
```

## Licence

The code is open source under the [MIT licence](LICENSE).

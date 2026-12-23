import { DatabaseSync } from 'node:sqlite'
import { Billing } from '../worker/billing'
import { SCHEMA, type Db } from '../worker/db'
import { Portal } from '../worker/portal'
import { Webhooks } from '../worker/webhooks'

export const START = Date.UTC(2027, 0, 1)

export function open(clock = START) {
  const sqlite = new DatabaseSync(':memory:')
  sqlite.exec('PRAGMA foreign_keys = ON')
  sqlite.exec(SCHEMA)
  sqlite.prepare("INSERT INTO workspace (id, session_hash, clock, expires_at) VALUES (1, 'x', ?, ?)").run(clock, clock)
  const db: Db = {
    all: <T>(query: string, ...args: (string | number | null)[]) => sqlite.prepare(query).all(...args) as T[],
    transaction(work) {
      sqlite.exec('BEGIN')
      try {
        const value = work()
        sqlite.exec('COMMIT')
        return value
      } catch (error) {
        sqlite.exec('ROLLBACK')
        throw error
      }
    },
    takeWritten: () => 0,
  }
  const webhooks = new Webhooks(db, () => clock)
  const billing = new Billing(db, (id, type) => webhooks.enqueue(id, type))
  const portal = new Portal(db, billing, () => clock)
  const moveTo = (to: number) => {
    billing.startClock(to)
    while (db.transaction(() => billing.stepClock()));
  }
  const dump = () => JSON.stringify(['workspace', 'customers', 'subscriptions', 'invoices', 'payments', 'ledger', 'events', 'coupons', 'credit_notes', 'usage_events', 'endpoints', 'deliveries'].map((t) => sqlite.prepare(`SELECT * FROM ${t}`).all()))
  return { sqlite, db, billing, webhooks, portal, moveTo, dump }
}

/** The rules from PLAN.md, checked straight against the tables. Returns the problems found. */
export function audit({ sqlite }: ReturnType<typeof open>): string[] {
  const problems: string[] = []
  const none = (label: string, query: string) => {
    const rows = sqlite.prepare(query).all()
    if (rows.length) problems.push(`${label}: ${JSON.stringify(rows[0])}`)
  }
  none('unbalanced transaction', 'SELECT tx, SUM(amount) FROM ledger GROUP BY tx HAVING SUM(amount) <> 0 OR COUNT(DISTINCT currency) <> 1')
  none('period billed twice', "SELECT subscription_id, period_start FROM invoices WHERE reason <> 'change' GROUP BY 1, 2, reason = 'usage' HAVING COUNT(*) > 1")
  none('credit differs from the ledger', "SELECT id, credit FROM customers WHERE credit <> -COALESCE((SELECT SUM(amount) FROM ledger WHERE customer_id = customers.id AND account = 'customer_credit'), 0)")
  none('receivable differs from open invoices', `SELECT id FROM customers WHERE COALESCE((SELECT SUM(amount) FROM ledger WHERE customer_id = customers.id AND account = 'receivable'), 0)
    <> COALESCE((SELECT SUM(amount_due - reduced) FROM invoices WHERE customer_id = customers.id AND status = 'open'), 0)`)
  none('cash differs from payments', `SELECT id FROM customers WHERE COALESCE((SELECT SUM(amount) FROM ledger WHERE customer_id = customers.id AND account = 'cash'), 0)
    <> COALESCE((SELECT SUM(payments.amount) FROM payments JOIN invoices ON invoices.id = invoice_id WHERE customer_id = customers.id AND payments.status = 'succeeded'), 0)
    - COALESCE((SELECT SUM(credit_notes.amount) FROM credit_notes JOIN invoices ON invoices.id = invoice_id WHERE customer_id = customers.id AND method = 'refund'), 0)`)
  none('revenue differs from invoices', `SELECT id FROM invoices WHERE COALESCE((SELECT SUM(amount) FROM ledger WHERE invoice_id = invoices.id AND account = 'revenue'), 0)
    <> COALESCE((SELECT SUM(amount) FROM credit_notes WHERE invoice_id = invoices.id), 0) - total`)
  none('credited more than the invoice', 'SELECT id FROM invoices WHERE COALESCE((SELECT SUM(amount) FROM credit_notes WHERE invoice_id = invoices.id), 0) > MAX(total, 0) OR reduced > amount_due')
  none('charged the wrong amount', "SELECT invoice_id FROM payments JOIN invoices ON invoices.id = invoice_id WHERE payments.status = 'succeeded' AND payments.amount <> amount_due - reduced")
  none('settled invoice waits for a retry', "SELECT id FROM invoices WHERE next_retry_at IS NOT NULL AND status <> 'open' OR retries > 3")
  none('retry missed', 'SELECT invoices.id FROM invoices, workspace WHERE next_retry_at <= clock AND target IS NULL')
  none('voided wrongly', "SELECT id FROM invoices WHERE (status = 'void') <> (reduced = amount_due AND reduced > 0)")
  none('coupon used too often', 'SELECT id FROM subscriptions WHERE coupon_left < 0')
  none('fixed discount larger than its line', "SELECT id FROM invoices WHERE reason <> 'change' AND total < 0")
  none('usage kept wrongly', "SELECT id FROM subscriptions WHERE usage < 0 OR usage > COALESCE((SELECT SUM(quantity) FROM usage_events WHERE subscription_id = subscriptions.id), 0)")
  none('invoice does not add up', `SELECT id FROM invoices WHERE total <> (SELECT SUM(value ->> 'amount') FROM json_each(lines)) OR amount_due <> MAX(total, 0) - credit_applied OR credit_applied < 0`)
  none('paid more than once', "SELECT invoice_id FROM payments WHERE status = 'succeeded' GROUP BY 1 HAVING COUNT(*) > 1")
  none('renewal missed', 'SELECT subscriptions.id FROM subscriptions, workspace WHERE next_at <= clock AND target IS NULL')
  none('bad schedule', "SELECT id, status FROM subscriptions WHERE (status IN ('trialing', 'active', 'past_due')) <> (next_at IS NOT NULL) OR next_at <> period_end")
  none('active with an open invoice', "SELECT subscriptions.id FROM subscriptions JOIN invoices ON subscription_id = subscriptions.id WHERE subscriptions.status = 'active' AND invoices.status = 'open'")
  none('fractional money', "SELECT id FROM ledger WHERE typeof(amount) <> 'integer'")
  return problems
}

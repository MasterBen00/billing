import { DatabaseSync } from 'node:sqlite'
import { Billing } from '../worker/billing'
import { SCHEMA, type Db } from '../worker/db'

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
  const billing = new Billing(db)
  const moveTo = (to: number) => {
    billing.startClock(to)
    while (db.transaction(() => billing.stepClock()));
  }
  const dump = () => JSON.stringify(['workspace', 'customers', 'subscriptions', 'invoices', 'payments', 'ledger', 'events'].map((t) => sqlite.prepare(`SELECT * FROM ${t}`).all()))
  return { sqlite, db, billing, moveTo, dump }
}

/** The rules from PLAN.md, checked straight against the tables. Returns the problems found. */
export function audit({ sqlite }: ReturnType<typeof open>): string[] {
  const problems: string[] = []
  const none = (label: string, query: string) => {
    const rows = sqlite.prepare(query).all()
    if (rows.length) problems.push(`${label}: ${JSON.stringify(rows[0])}`)
  }
  none('unbalanced transaction', 'SELECT tx, SUM(amount) FROM ledger GROUP BY tx HAVING SUM(amount) <> 0 OR COUNT(DISTINCT currency) <> 1')
  none('period billed twice', "SELECT subscription_id, period_start FROM invoices WHERE reason <> 'change' GROUP BY 1, 2 HAVING COUNT(*) > 1")
  none('credit differs from the ledger', "SELECT id, credit FROM customers WHERE credit <> -COALESCE((SELECT SUM(amount) FROM ledger WHERE customer_id = customers.id AND account = 'customer_credit'), 0)")
  none('receivable differs from open invoices', `SELECT id FROM customers WHERE COALESCE((SELECT SUM(amount) FROM ledger WHERE customer_id = customers.id AND account = 'receivable'), 0)
    <> COALESCE((SELECT SUM(amount_due) FROM invoices WHERE customer_id = customers.id AND status = 'open'), 0)`)
  none('cash differs from payments', `SELECT id FROM customers WHERE COALESCE((SELECT SUM(amount) FROM ledger WHERE customer_id = customers.id AND account = 'cash'), 0)
    <> COALESCE((SELECT SUM(payments.amount) FROM payments JOIN invoices ON invoices.id = invoice_id WHERE customer_id = customers.id AND payments.status = 'succeeded'), 0)`)
  none('invoice does not add up', `SELECT id FROM invoices WHERE total <> (SELECT SUM(value ->> 'amount') FROM json_each(lines)) OR amount_due <> MAX(total, 0) - credit_applied OR credit_applied < 0`)
  none('paid more than once', "SELECT invoice_id FROM payments WHERE status = 'succeeded' GROUP BY 1 HAVING COUNT(*) > 1")
  none('renewal missed', 'SELECT subscriptions.id FROM subscriptions, workspace WHERE next_at <= clock AND target IS NULL')
  none('bad schedule', "SELECT id, status FROM subscriptions WHERE (status IN ('trialing', 'active', 'past_due')) <> (next_at IS NOT NULL) OR next_at <> period_end")
  none('active with an open invoice', "SELECT subscriptions.id FROM subscriptions JOIN invoices ON subscription_id = subscriptions.id WHERE subscriptions.status = 'active' AND invoices.status = 'open'")
  none('fractional money', "SELECT id FROM ledger WHERE typeof(amount) <> 'integer'")
  return problems
}

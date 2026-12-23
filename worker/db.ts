/** The little SQL surface billing needs. A Durable Object provides it in production and node:sqlite in tests. */
export interface Db {
  all<T>(query: string, ...args: (string | number | null)[]): T[]
  /** Runs `work` completely or not at all. */
  transaction<T>(work: () => T): T
  /** Rows written since the last call. */
  takeWritten(): number
}

export const SCHEMA = `
CREATE TABLE workspace (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  session_hash TEXT NOT NULL,
  clock INTEGER NOT NULL,
  target INTEGER,
  rows_used INTEGER NOT NULL DEFAULT 0,
  expires_at INTEGER NOT NULL
) STRICT;
CREATE TABLE api_keys (id INTEGER PRIMARY KEY, name TEXT NOT NULL, hash TEXT NOT NULL, last_four TEXT NOT NULL, created_at INTEGER NOT NULL) STRICT;
CREATE TABLE products (id INTEGER PRIMARY KEY, name TEXT NOT NULL, description TEXT NOT NULL, created_at INTEGER NOT NULL) STRICT;
CREATE TABLE prices (
  id INTEGER PRIMARY KEY, product_id INTEGER NOT NULL REFERENCES products (id), currency TEXT NOT NULL, amount INTEGER NOT NULL,
  interval TEXT NOT NULL, kind TEXT NOT NULL, trial_days INTEGER NOT NULL, active INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL
) STRICT;
CREATE TABLE customers (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL, currency TEXT NOT NULL, card TEXT NOT NULL,
  credit INTEGER NOT NULL DEFAULT 0 CHECK (credit >= 0), created_at INTEGER NOT NULL
) STRICT;
-- next_at is when the subscription needs attention next, or NULL when nothing is scheduled.
CREATE TABLE subscriptions (
  id INTEGER PRIMARY KEY, customer_id INTEGER NOT NULL REFERENCES customers (id), price_id INTEGER NOT NULL REFERENCES prices (id),
  quantity INTEGER NOT NULL, status TEXT NOT NULL, anchor INTEGER NOT NULL, period_index INTEGER NOT NULL,
  period_start INTEGER NOT NULL, period_end INTEGER NOT NULL, next_at INTEGER,
  cancel_at_period_end INTEGER NOT NULL DEFAULT 0, canceled_at INTEGER, created_at INTEGER NOT NULL
) STRICT;
CREATE INDEX subscriptions_next ON subscriptions (next_at) WHERE next_at IS NOT NULL;
CREATE TABLE invoices (
  id INTEGER PRIMARY KEY, customer_id INTEGER NOT NULL REFERENCES customers (id), subscription_id INTEGER NOT NULL REFERENCES subscriptions (id),
  currency TEXT NOT NULL, reason TEXT NOT NULL, status TEXT NOT NULL, lines TEXT NOT NULL, total INTEGER NOT NULL,
  credit_applied INTEGER NOT NULL, amount_due INTEGER NOT NULL, period_start INTEGER NOT NULL, created_at INTEGER NOT NULL, paid_at INTEGER
) STRICT;
-- The database itself refuses to bill one period twice.
CREATE UNIQUE INDEX invoices_once_per_period ON invoices (subscription_id, period_start) WHERE reason <> 'change';
CREATE TRIGGER invoices_are_final BEFORE UPDATE OF customer_id, subscription_id, currency, reason, lines, total, credit_applied, amount_due, period_start, created_at ON invoices
BEGIN SELECT RAISE(ABORT, 'a finalised invoice cannot be edited'); END;
CREATE TABLE payments (
  id INTEGER PRIMARY KEY, invoice_id INTEGER NOT NULL REFERENCES invoices (id), amount INTEGER NOT NULL, status TEXT NOT NULL,
  card TEXT NOT NULL, failure TEXT, created_at INTEGER NOT NULL
) STRICT;
CREATE TABLE ledger (
  id INTEGER PRIMARY KEY, tx INTEGER NOT NULL, account TEXT NOT NULL, amount INTEGER NOT NULL CHECK (amount <> 0), currency TEXT NOT NULL,
  customer_id INTEGER NOT NULL, invoice_id INTEGER NOT NULL, memo TEXT NOT NULL, created_at INTEGER NOT NULL
) STRICT;
CREATE TRIGGER ledger_no_update BEFORE UPDATE ON ledger BEGIN SELECT RAISE(ABORT, 'ledger entries cannot be edited'); END;
CREATE TRIGGER ledger_no_delete BEFORE DELETE ON ledger BEGIN SELECT RAISE(ABORT, 'ledger entries cannot be deleted'); END;
CREATE TABLE events (id INTEGER PRIMARY KEY, type TEXT NOT NULL, object_id TEXT NOT NULL, customer_id INTEGER, summary TEXT NOT NULL, created_at INTEGER NOT NULL) STRICT;
CREATE TABLE idempotency (key TEXT PRIMARY KEY, request_hash TEXT NOT NULL, status INTEGER NOT NULL, body TEXT NOT NULL) STRICT, WITHOUT ROWID;
`

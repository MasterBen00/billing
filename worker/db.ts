/** The little SQL surface billing needs. A Durable Object provides it in production and node:sqlite in tests. */
export interface Db {
  all<T>(query: string, ...args: (string | number | null)[]): T[]
  /** Runs `work` completely or not at all. */
  transaction<T>(work: () => T): T
  /** Rows written since the last call. */
  takeWritten(): number
}

/** Also run on workspaces made before it existed. */
export const PORTAL_TABLE = `CREATE TABLE IF NOT EXISTS portal_sessions (
  hash TEXT PRIMARY KEY, customer_id TEXT NOT NULL, return_url TEXT, expires_at INTEGER NOT NULL
) STRICT, WITHOUT ROWID`

export const SCHEMA = `${PORTAL_TABLE};
CREATE TABLE workspace (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  -- 'demo' belongs to the browser holding the session; 'saved' to the members of an account workspace.
  kind TEXT NOT NULL DEFAULT 'demo' CHECK (kind IN ('demo', 'saved')),
  -- Its public id, kept only for saved workspaces.
  ref TEXT NOT NULL DEFAULT '',
  name TEXT NOT NULL DEFAULT 'Demo',
  schema_version INTEGER NOT NULL DEFAULT 2,
  session_hash TEXT NOT NULL,
  clock INTEGER NOT NULL,
  target INTEGER,
  rows_used INTEGER NOT NULL DEFAULT 0,
  rows_day INTEGER NOT NULL DEFAULT 0,
  sends INTEGER NOT NULL DEFAULT 0,
  sends_day INTEGER NOT NULL DEFAULT 0,
  expires_at INTEGER NOT NULL
) STRICT;
CREATE TABLE api_keys (id INTEGER PRIMARY KEY, name TEXT NOT NULL, hash TEXT NOT NULL, last_four TEXT NOT NULL, created_at INTEGER NOT NULL) STRICT;
CREATE TABLE products (id INTEGER PRIMARY KEY, name TEXT NOT NULL, description TEXT NOT NULL, created_at INTEGER NOT NULL) STRICT;
CREATE TABLE prices (
  id INTEGER PRIMARY KEY, product_id INTEGER NOT NULL REFERENCES products (id), currency TEXT NOT NULL, amount INTEGER NOT NULL,
  interval TEXT NOT NULL, kind TEXT NOT NULL, per_units INTEGER NOT NULL DEFAULT 1, included_units INTEGER NOT NULL DEFAULT 0, trial_days INTEGER NOT NULL, active INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL
) STRICT;
CREATE TABLE customers (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL, currency TEXT NOT NULL, card TEXT NOT NULL,
  credit INTEGER NOT NULL DEFAULT 0 CHECK (credit >= 0), created_at INTEGER NOT NULL
) STRICT;
CREATE TABLE coupons (
  id INTEGER PRIMARY KEY, code TEXT NOT NULL UNIQUE, percent_off INTEGER, amount_off INTEGER, currency TEXT, invoices INTEGER,
  active INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL, CHECK ((percent_off IS NULL) <> (amount_off IS NULL))
) STRICT;
-- next_at is when the subscription needs attention next, or NULL when nothing is scheduled.
CREATE TABLE subscriptions (
  id INTEGER PRIMARY KEY, customer_id INTEGER NOT NULL REFERENCES customers (id), price_id INTEGER NOT NULL REFERENCES prices (id),
  quantity INTEGER NOT NULL, status TEXT NOT NULL, anchor INTEGER NOT NULL, period_index INTEGER NOT NULL,
  period_start INTEGER NOT NULL, period_end INTEGER NOT NULL, next_at INTEGER,
  cancel_at_period_end INTEGER NOT NULL DEFAULT 0, canceled_at INTEGER, created_at INTEGER NOT NULL,
  -- coupon_left counts the invoices it still applies to (NULL: all). period_coupon_id is the one the current period was charged with.
  coupon_id INTEGER REFERENCES coupons (id), coupon_left INTEGER, period_coupon_id INTEGER REFERENCES coupons (id),
  usage INTEGER NOT NULL DEFAULT 0
) STRICT;
CREATE INDEX subscriptions_next ON subscriptions (next_at) WHERE next_at IS NOT NULL;
-- The key makes a repeated report count once.
CREATE TABLE usage_events (
  subscription_id INTEGER NOT NULL REFERENCES subscriptions (id), key TEXT NOT NULL, quantity INTEGER NOT NULL, created_at INTEGER NOT NULL,
  PRIMARY KEY (subscription_id, key)
) STRICT, WITHOUT ROWID;
CREATE TABLE invoices (
  id INTEGER PRIMARY KEY, customer_id INTEGER NOT NULL REFERENCES customers (id), subscription_id INTEGER NOT NULL REFERENCES subscriptions (id),
  currency TEXT NOT NULL, reason TEXT NOT NULL, status TEXT NOT NULL, lines TEXT NOT NULL, total INTEGER NOT NULL,
  credit_applied INTEGER NOT NULL, amount_due INTEGER NOT NULL, period_start INTEGER NOT NULL, created_at INTEGER NOT NULL, paid_at INTEGER,
  -- What happened to it since: money taken off by credit notes, and automatic payment retries.
  reduced INTEGER NOT NULL DEFAULT 0, retries INTEGER NOT NULL DEFAULT 0, next_retry_at INTEGER
) STRICT;
CREATE INDEX invoices_retry ON invoices (next_retry_at) WHERE next_retry_at IS NOT NULL;
-- The database itself refuses to bill one period twice, whether in advance or for its usage.
CREATE UNIQUE INDEX invoices_once_per_period ON invoices (subscription_id, period_start, (reason = 'usage')) WHERE reason <> 'change';
CREATE TRIGGER invoices_are_final BEFORE UPDATE OF customer_id, subscription_id, currency, reason, lines, total, credit_applied, amount_due, period_start, created_at ON invoices
BEGIN SELECT RAISE(ABORT, 'a finalised invoice cannot be edited'); END;
CREATE TABLE payments (
  id INTEGER PRIMARY KEY, invoice_id INTEGER NOT NULL REFERENCES invoices (id), amount INTEGER NOT NULL, status TEXT NOT NULL,
  card TEXT NOT NULL, failure TEXT, created_at INTEGER NOT NULL
) STRICT;
CREATE TABLE credit_notes (
  id INTEGER PRIMARY KEY, invoice_id INTEGER NOT NULL REFERENCES invoices (id), amount INTEGER NOT NULL CHECK (amount > 0),
  method TEXT NOT NULL, reason TEXT NOT NULL, created_at INTEGER NOT NULL
) STRICT;
CREATE TRIGGER credit_notes_are_final BEFORE UPDATE ON credit_notes BEGIN SELECT RAISE(ABORT, 'a credit note cannot be edited'); END;
CREATE TABLE ledger (
  id INTEGER PRIMARY KEY, tx INTEGER NOT NULL, account TEXT NOT NULL, amount INTEGER NOT NULL CHECK (amount <> 0), currency TEXT NOT NULL,
  customer_id INTEGER NOT NULL, invoice_id INTEGER NOT NULL, memo TEXT NOT NULL, created_at INTEGER NOT NULL
) STRICT;
CREATE TRIGGER ledger_no_update BEFORE UPDATE ON ledger BEGIN SELECT RAISE(ABORT, 'ledger entries cannot be edited'); END;
CREATE TRIGGER ledger_no_delete BEFORE DELETE ON ledger BEGIN SELECT RAISE(ABORT, 'ledger entries cannot be deleted'); END;
CREATE TABLE events (id INTEGER PRIMARY KEY, type TEXT NOT NULL, object_id TEXT NOT NULL, customer_id INTEGER, summary TEXT NOT NULL, created_at INTEGER NOT NULL) STRICT;
-- Times here are real, not simulated: the receiving app is real.
CREATE TABLE endpoints (
  id INTEGER PRIMARY KEY, url TEXT NOT NULL, types TEXT NOT NULL, secret TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1,
  -- Kept after removal so its past deliveries still make sense.
  removed INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL
) STRICT;
CREATE TABLE deliveries (
  id INTEGER PRIMARY KEY, endpoint_id INTEGER NOT NULL REFERENCES endpoints (id), event_id INTEGER NOT NULL REFERENCES events (id),
  status TEXT NOT NULL, tries INTEGER NOT NULL DEFAULT 0, attempts TEXT NOT NULL DEFAULT '[]', next_at INTEGER, created_at INTEGER NOT NULL
) STRICT;
CREATE INDEX deliveries_next ON deliveries (next_at) WHERE next_at IS NOT NULL;
CREATE TABLE audit_log (
  id INTEGER PRIMARY KEY, actor TEXT NOT NULL, action TEXT NOT NULL, object_id TEXT, at INTEGER NOT NULL, clock INTEGER NOT NULL
) STRICT;
CREATE TABLE idempotency (key TEXT PRIMARY KEY, request_hash TEXT NOT NULL, status INTEGER NOT NULL, body TEXT NOT NULL) STRICT, WITHOUT ROWID;
`

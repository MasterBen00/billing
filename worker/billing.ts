// The billing engine. Everything here is synchronous, so callers can wrap each action in one transaction.
import { DAY, LIMITS } from '../shared/limits'
import { formatMoney, prorate, type Currency } from '../shared/money'
import { periodAt, type Interval } from '../shared/time'
import type {
  ApiKey, BillingEvent, Card, ChangePreview, Clock, Customer, Invoice, InvoiceDetail, InvoiceLine, LedgerAccount, LedgerEntry,
  ListPage, Overview, Payment, Price, PriceKind, Product, Subscription, SubscriptionStatus,
} from '../shared/types'
import type { Db } from './db'

export class BillingError extends Error {
  constructor(public status: 400 | 402 | 404 | 409 | 429, public code: string, message: string) { super(message) }
}
const missing = (what: string) => new BillingError(404, 'not_found', `This ${what} does not exist.`)

interface PriceRow { id: number; product_id: number; product_name: string; currency: Currency; amount: number; interval: Interval; kind: PriceKind; trial_days: number; active: number; created_at: number }
interface CustomerRow { id: number; name: string; email: string; currency: Currency; card: Card; credit: number; created_at: number }
interface SubscriptionRow {
  id: number; customer_id: number; price_id: number; quantity: number; status: SubscriptionStatus; anchor: number; period_index: number
  period_start: number; period_end: number; next_at: number | null; cancel_at_period_end: number; canceled_at: number | null; created_at: number
}
interface InvoiceRow {
  id: number; customer_id: number; customer_name: string; subscription_id: number; currency: Currency; reason: Invoice['reason']; status: Invoice['status']
  lines: string; total: number; credit_applied: number; amount_due: number; period_start: number; created_at: number; paid_at: number | null
}
interface LedgerRow { id: number; tx: number; account: LedgerAccount; amount: number; currency: Currency; customer_id: number; invoice_id: number; memo: string; created_at: number }

const PREFIX = { product: 'prod', price: 'price', customer: 'cus', subscription: 'sub', invoice: 'inv' } as const
type Kind = keyof typeof PREFIX

const FAILURES: Record<Exclude<Card, 'ok'>, string> = {
  declined: 'The card was declined.',
  insufficient_funds: 'The card has insufficient funds.',
}

export class Billing {
  constructor(private db: Db) {}

  // ---- Clock --------------------------------------------------------------

  private get now(): number { return this.one<{ clock: number }>('SELECT clock FROM workspace')!.clock }

  clock(): Clock {
    const w = this.one<{ clock: number; target: number | null; rows_used: number; expires_at: number }>('SELECT clock, target, rows_used, expires_at FROM workspace')!
    const next = this.one<{ next_at: number }>('SELECT next_at FROM subscriptions WHERE next_at IS NOT NULL ORDER BY next_at LIMIT 1')
    return { now: w.clock, target: w.target, nextRenewal: next?.next_at ?? null, rowsUsed: w.rows_used, rowsLimit: LIMITS.workspaceRows, expiresAt: w.expires_at }
  }

  startClock(to: number): Clock {
    if (to <= this.now) throw new BillingError(400, 'invalid_time', 'The clock can only move forward.')
    if (to - this.now > LIMITS.maxAdvanceDays * DAY) throw new BillingError(400, 'invalid_time', `Move the clock at most ${LIMITS.maxAdvanceDays} days at a time.`)
    this.db.all('UPDATE workspace SET target = ?', to)
    return this.clock()
  }

  /** Handles the next due subscription, or finishes the move. Returns true while there is more to do. */
  stepClock(): boolean {
    const { now, target } = this.clock()
    if (target === null) return false
    const due = this.one<{ id: number; next_at: number }>('SELECT id, next_at FROM subscriptions WHERE next_at <= ? ORDER BY next_at, id LIMIT 1', target)
    if (!due) {
      this.db.all('UPDATE workspace SET clock = ?, target = NULL', target)
      return false
    }
    if (due.next_at > now) this.db.all('UPDATE workspace SET clock = ?', due.next_at)
    this.renew(due.id, due.next_at)
    return true
  }

  /** Stops a move early, leaving the clock at the last renewal handled. */
  stopClock(): void { this.db.all('UPDATE workspace SET target = NULL') }

  // ---- Catalogue ----------------------------------------------------------

  createProduct(input: { name: string; description: string }): Product {
    this.cap('products', LIMITS.products, 'products')
    const now = this.now
    const { id } = this.one<{ id: number }>('INSERT INTO products (name, description, created_at) VALUES (?, ?, ?) RETURNING id', input.name, input.description, now)!
    return { id: out('product', id), name: input.name, description: input.description, createdAt: now }
  }

  products(): Product[] {
    return this.db.all<{ id: number; name: string; description: string; created_at: number }>('SELECT * FROM products ORDER BY id')
      .map((p) => ({ id: out('product', p.id), name: p.name, description: p.description, createdAt: p.created_at }))
  }

  createPrice(input: { productId: string; currency: Currency; amount: number; interval: Interval; kind: PriceKind; trialDays: number }): Price {
    this.cap('prices', LIMITS.prices, 'prices')
    const product = into('product', input.productId)
    if (!this.one('SELECT 1 AS found FROM products WHERE id = ?', product)) throw missing('product')
    const { id } = this.one<{ id: number }>(
      'INSERT INTO prices (product_id, currency, amount, interval, kind, trial_days, created_at) VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING id',
      product, input.currency, input.amount, input.interval, input.kind, input.trialDays, this.now)!
    return priceView(this.priceRow(id))
  }

  /** Prices never change, so archiving only stops new use. Existing subscriptions keep theirs. */
  archivePrice(id: string): Price {
    const row = this.priceRow(into('price', id))
    if (row.active) this.db.all('UPDATE prices SET active = 0 WHERE id = ?', row.id)
    return priceView({ ...row, active: 0 })
  }

  prices(): Price[] {
    return this.db.all<PriceRow>('SELECT prices.*, products.name AS product_name FROM prices JOIN products ON products.id = product_id ORDER BY prices.id').map(priceView)
  }

  // ---- Customers ----------------------------------------------------------

  createCustomer(input: { name: string; email: string; currency: Currency; card: Card }): Customer {
    this.cap('customers', LIMITS.customers, 'customers')
    const { id } = this.one<{ id: number }>('INSERT INTO customers (name, email, currency, card, created_at) VALUES (?, ?, ?, ?, ?) RETURNING id',
      input.name, input.email, input.currency, input.card, this.now)!
    this.event('customer.created', out('customer', id), id, `${input.name} was added`)
    return customerView(this.customerRow(id))
  }

  setCard(id: string, card: Card): Customer {
    const row = this.customerRow(into('customer', id))
    if (row.card !== card) {
      this.db.all('UPDATE customers SET card = ? WHERE id = ?', card, row.id)
      this.event('customer.card_updated', id, row.id, card === 'ok' ? 'Switched to a card that works' : card === 'declined' ? 'Switched to a card that is declined' : 'Switched to a card with insufficient funds')
    }
    return customerView({ ...row, card })
  }

  customers(): Customer[] { return this.db.all<CustomerRow>('SELECT * FROM customers ORDER BY id').map(customerView) }
  customer(id: string): Customer { return customerView(this.customerRow(into('customer', id))) }

  // ---- Subscriptions ------------------------------------------------------

  createSubscription(input: { customerId: string; priceId: string; quantity: number; trialDays?: number }): Subscription {
    const customer = this.customerRow(into('customer', input.customerId))
    const price = this.usablePrice(input.priceId, customer.currency, input.quantity)
    const { n } = this.one<{ n: number }>("SELECT COUNT(*) AS n FROM subscriptions WHERE customer_id = ? AND status <> 'canceled'", customer.id)!
    if (n >= LIMITS.subscriptionsPerCustomer) throw new BillingError(409, 'limit_reached', `A customer can have ${LIMITS.subscriptionsPerCustomer} running subscriptions.`)
    const now = this.now
    const trial = input.trialDays ?? price.trial_days
    const end = trial ? now + trial * DAY : periodAt(now, price.interval, 1)
    const { id } = this.one<{ id: number }>(`
      INSERT INTO subscriptions (customer_id, price_id, quantity, status, anchor, period_index, period_start, period_end, next_at, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id
    `, customer.id, price.id, input.quantity, trial ? 'trialing' : 'active', trial ? end : now, trial ? -1 : 0, now, end, end, now)!
    this.event('subscription.created', out('subscription', id), customer.id,
      `Started ${describe(price, input.quantity)}${trial ? ` with a ${trial}-day trial` : ''}`)
    if (!trial) this.billPeriod(this.subscriptionRow(id), 'start')
    return this.subscription(out('subscription', id))
  }

  subscriptions(customerId?: string): Subscription[] {
    const rows = customerId === undefined
      ? this.db.all<SubscriptionRow>('SELECT * FROM subscriptions ORDER BY id DESC')
      : this.db.all<SubscriptionRow>('SELECT * FROM subscriptions WHERE customer_id = ? ORDER BY id DESC', into('customer', customerId))
    const prices = new Map(this.prices().map((p) => [p.id, p]))
    const names = new Map(this.customers().map((c) => [c.id, c.name]))
    return rows.map((s) => subscriptionView(s, prices.get(out('price', s.price_id))!, names.get(out('customer', s.customer_id))!))
  }

  subscription(id: string): Subscription {
    const row = this.subscriptionRow(into('subscription', id))
    return subscriptionView(row, priceView(this.priceRow(row.price_id)), this.customerRow(row.customer_id).name)
  }

  previewChange(id: string, input: { priceId: string; quantity: number }): ChangePreview {
    const { sub, customer, price } = this.checkChange(id, input)
    const change = this.planChange(sub, price, input.quantity)
    const total = sum(change.lines)
    const creditApplied = Math.min(customer.credit, Math.max(0, total))
    return {
      lines: change.lines, total, creditApplied, amountDue: Math.max(0, total) - creditApplied, creditAdded: Math.max(0, -total),
      periodStart: change.start, periodEnd: change.end, currency: customer.currency,
    }
  }

  changeSubscription(id: string, input: { priceId: string; quantity: number }): Subscription {
    const { sub, price } = this.checkChange(id, input)
    const change = this.planChange(sub, price, input.quantity)
    this.db.all('UPDATE subscriptions SET price_id = ?, quantity = ?, anchor = ?, period_index = ?, period_start = ?, period_end = ?, next_at = ? WHERE id = ?',
      price.id, input.quantity, change.anchor, change.index, change.start, change.end, change.end, sub.id)
    this.event('subscription.changed', id, sub.customer_id, `Changed to ${describe(price, input.quantity)}`)
    if (change.lines.length) this.issue({ ...sub, period_start: change.start }, 'change', change.lines)
    return this.subscription(id)
  }

  cancelSubscription(id: string, atPeriodEnd: boolean): Subscription {
    const sub = this.subscriptionRow(into('subscription', id))
    if (sub.status === 'canceled') throw new BillingError(409, 'already_canceled', 'This subscription is already cancelled.')
    if (atPeriodEnd && sub.status !== 'unpaid') {
      if (sub.cancel_at_period_end) return this.subscription(id)
      this.db.all('UPDATE subscriptions SET cancel_at_period_end = 1 WHERE id = ?', sub.id)
      this.event('subscription.cancel_scheduled', id, sub.customer_id, 'Will cancel at the end of this period')
    } else this.endSubscription(sub)
    return this.subscription(id)
  }

  resumeSubscription(id: string): Subscription {
    const sub = this.subscriptionRow(into('subscription', id))
    if (sub.status === 'canceled') throw new BillingError(409, 'already_canceled', 'A cancelled subscription cannot be resumed. Start a new one.')
    if (sub.cancel_at_period_end) {
      this.db.all('UPDATE subscriptions SET cancel_at_period_end = 0 WHERE id = ?', sub.id)
      this.event('subscription.resumed', id, sub.customer_id, 'Will keep renewing')
    }
    return this.subscription(id)
  }

  /** Safe to run twice: it does nothing unless this exact moment is still scheduled. */
  renew(id: number, due: number): void {
    const sub = this.subscriptionRow(id)
    if (sub.next_at !== due) return
    if (sub.cancel_at_period_end) return this.endSubscription(sub)
    if (sub.status === 'past_due') {
      this.db.all("UPDATE subscriptions SET status = 'unpaid', next_at = NULL WHERE id = ?", id)
      this.event('subscription.unpaid', out('subscription', id), sub.customer_id, 'Stopped renewing because an invoice was not paid')
      return
    }
    const { interval } = this.priceRow(sub.price_id)
    const index = sub.period_index + 1
    if (sub.status === 'trialing') this.event('subscription.trial_ended', out('subscription', id), sub.customer_id, 'The trial ended')
    this.openPeriod(sub, sub.anchor, index, interval)
    this.billPeriod(this.subscriptionRow(id), sub.status === 'trialing' ? 'start' : 'renewal')
  }

  // ---- Invoices -----------------------------------------------------------

  invoices(query: { before?: string; customerId?: string; status?: string }): ListPage<Invoice> {
    const where: string[] = []
    const args: (string | number)[] = []
    if (query.before !== undefined) { where.push('invoices.id < ?'); args.push(into('invoice', query.before)) }
    if (query.customerId !== undefined) { where.push('customer_id = ?'); args.push(into('customer', query.customerId)) }
    if (query.status !== undefined) { where.push('status = ?'); args.push(query.status) }
    return page(this.db.all<InvoiceRow>(`
      SELECT invoices.*, customers.name AS customer_name FROM invoices JOIN customers ON customers.id = customer_id
      ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY invoices.id DESC LIMIT ${LIMITS.pageSize + 1}
    `, ...args), invoiceView)
  }

  invoice(id: string): InvoiceDetail {
    const row = this.invoiceRow(into('invoice', id))
    return {
      ...invoiceView(row),
      payments: this.db.all<{ id: number; amount: number; status: Payment['status']; card: Card; failure: string | null; created_at: number }>(
        'SELECT * FROM payments WHERE invoice_id = ? ORDER BY id', row.id)
        .map((p) => ({ id: `pay_${p.id}`, amount: p.amount, status: p.status, card: p.card, failure: p.failure, createdAt: p.created_at })),
      ledger: this.db.all<LedgerRow>('SELECT * FROM ledger WHERE invoice_id = ? ORDER BY id', row.id).map(ledgerView),
    }
  }

  payInvoice(id: string): InvoiceDetail {
    const invoice = this.invoiceRow(into('invoice', id))
    if (invoice.status === 'paid') throw new BillingError(409, 'already_paid', 'This invoice is already paid.')
    const paid = this.collect(invoice.id)
    const sub = this.subscriptionRow(invoice.subscription_id)
    // Nothing new is billed while an invoice is open, so this was the only one.
    if (paid && (sub.status === 'past_due' || sub.status === 'unpaid')) {
      this.event('subscription.recovered', out('subscription', sub.id), sub.customer_id, 'Active again after payment')
      if (sub.status === 'past_due') this.db.all("UPDATE subscriptions SET status = 'active' WHERE id = ?", sub.id)
      else {
        // It stopped renewing, so a fresh period starts today instead of billing the gap.
        this.openPeriod(sub, this.now, 0, this.priceRow(sub.price_id).interval)
        this.billPeriod(this.subscriptionRow(sub.id), 'start')
      }
    }
    return this.invoice(id)
  }

  // ---- Reading ------------------------------------------------------------

  ledger(before?: string): ListPage<LedgerEntry> {
    const max = before === undefined ? Number.MAX_SAFE_INTEGER : number('le', before, 'ledger entry')
    return page(this.db.all<LedgerRow>(`SELECT * FROM ledger WHERE id < ? ORDER BY id DESC LIMIT ${LIMITS.pageSize + 1}`, max), ledgerView)
  }

  events(query: { after?: string; before?: string; customerId?: string }): ListPage<BillingEvent> {
    const args = [
      query.after === undefined ? 0 : number('evt', query.after, 'event'),
      query.before === undefined ? Number.MAX_SAFE_INTEGER : number('evt', query.before, 'event'),
    ]
    if (query.customerId !== undefined) args.push(into('customer', query.customerId))
    return page(this.db.all<{ id: number; type: string; object_id: string; customer_id: number | null; summary: string; created_at: number }>(
      `SELECT * FROM events WHERE id > ? AND id < ?${query.customerId !== undefined ? ' AND customer_id = ?' : ''} ORDER BY id DESC LIMIT ${LIMITS.pageSize + 1}`, ...args),
    (e) => ({ id: `evt_${e.id}`, type: e.type, objectId: e.object_id, customerId: e.customer_id === null ? null : out('customer', e.customer_id), summary: e.summary, createdAt: e.created_at }))
  }

  overview(): Overview {
    const statuses: Overview['statuses'] = { trialing: 0, active: 0, past_due: 0, unpaid: 0, canceled: 0 }
    const mrr = new Map<Currency, number>()
    const upcoming: Overview['upcoming'] = []
    for (const s of this.subscriptions()) {
      statuses[s.status]++
      const amount = s.price.amount * s.quantity
      if (s.status === 'active' || s.status === 'past_due') {
        mrr.set(s.price.currency, (mrr.get(s.price.currency) ?? 0) + (s.price.interval === 'year' ? prorate(amount, 1, 12) : amount))
      }
      if (s.status === 'active' || s.status === 'trialing') {
        upcoming.push({ subscriptionId: s.id, customerId: s.customerId, customerName: s.customerName, at: s.periodEnd, amount, currency: s.price.currency, trialEnds: s.status === 'trialing', cancels: s.cancelAtPeriodEnd })
      }
    }
    return {
      // Currencies are never added together.
      mrr: [...mrr].map(([currency, amount]) => ({ currency, amount })),
      statuses,
      openInvoices: this.db.all("SELECT currency, SUM(amount_due) AS amount, COUNT(*) AS count FROM invoices WHERE status = 'open' GROUP BY currency ORDER BY currency"),
      upcoming: upcoming.sort((a, b) => a.at - b.at).slice(0, 6),
      balances: this.db.all('SELECT currency, account, SUM(amount) AS amount FROM ledger GROUP BY currency, account ORDER BY currency, account'),
    }
  }

  // ---- API keys -----------------------------------------------------------

  apiKeys(): ApiKey[] {
    return this.db.all<{ id: number; name: string; last_four: string; created_at: number }>('SELECT id, name, last_four, created_at FROM api_keys ORDER BY id')
      .map((k) => ({ id: `key_${k.id}`, name: k.name, lastFour: k.last_four, createdAt: k.created_at }))
  }

  addApiKey(name: string, hash: string, lastFour: string, at: number): ApiKey {
    this.cap('api_keys', LIMITS.apiKeys, 'API keys')
    const { id } = this.one<{ id: number }>('INSERT INTO api_keys (name, hash, last_four, created_at) VALUES (?, ?, ?, ?) RETURNING id', name, hash, lastFour, at)!
    return { id: `key_${id}`, name, lastFour, createdAt: at }
  }

  removeApiKey(id: string): void {
    if (!this.db.all('DELETE FROM api_keys WHERE id = ? RETURNING id', number('key', id, 'API key')).length) throw missing('API key')
  }

  // ---- Internals ----------------------------------------------------------

  private one<T>(query: string, ...args: (string | number | null)[]): T | undefined { return this.db.all<T>(query, ...args)[0] }

  private cap(table: 'products' | 'prices' | 'customers' | 'api_keys', limit: number, label: string): void {
    if (this.one<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table}`)!.n >= limit) throw new BillingError(409, 'limit_reached', `A demo can have ${limit} ${label}.`)
  }

  private priceRow(id: number): PriceRow {
    const row = this.one<PriceRow>('SELECT prices.*, products.name AS product_name FROM prices JOIN products ON products.id = product_id WHERE prices.id = ?', id)
    if (!row) throw missing('price')
    return row
  }
  private customerRow(id: number): CustomerRow {
    const row = this.one<CustomerRow>('SELECT * FROM customers WHERE id = ?', id)
    if (!row) throw missing('customer')
    return row
  }
  private subscriptionRow(id: number): SubscriptionRow {
    const row = this.one<SubscriptionRow>('SELECT * FROM subscriptions WHERE id = ?', id)
    if (!row) throw missing('subscription')
    return row
  }
  private invoiceRow(id: number): InvoiceRow {
    const row = this.one<InvoiceRow>('SELECT invoices.*, customers.name AS customer_name FROM invoices JOIN customers ON customers.id = customer_id WHERE invoices.id = ?', id)
    if (!row) throw missing('invoice')
    return row
  }

  private usablePrice(id: string, currency: Currency, quantity: number): PriceRow {
    const price = this.priceRow(into('price', id))
    if (!price.active) throw new BillingError(409, 'price_archived', 'This price is archived.')
    if (price.currency !== currency) throw new BillingError(409, 'currency_mismatch', `This customer pays in ${currency}, but the price is in ${price.currency}.`)
    if (price.kind === 'flat' && quantity !== 1) throw new BillingError(400, 'invalid_quantity', 'A flat price always has a quantity of 1.')
    return price
  }

  private checkChange(id: string, input: { priceId: string; quantity: number }) {
    const sub = this.subscriptionRow(into('subscription', id))
    if (sub.status !== 'active' && sub.status !== 'trialing') {
      throw new BillingError(409, 'not_changeable', sub.status === 'canceled' ? 'This subscription is cancelled.' : 'Pay the open invoice before changing the plan.')
    }
    const customer = this.customerRow(sub.customer_id)
    if (into('price', input.priceId) === sub.price_id && input.quantity === sub.quantity) throw new BillingError(409, 'no_change', 'The subscription already has this plan and quantity.')
    // Changing only the quantity stays possible after the price is archived.
    const price = into('price', input.priceId) === sub.price_id ? this.priceRow(sub.price_id) : this.usablePrice(input.priceId, customer.currency, input.quantity)
    if (price.kind === 'flat' && input.quantity !== 1) throw new BillingError(400, 'invalid_quantity', 'A flat price always has a quantity of 1.')
    return { sub, customer, price }
  }

  private planChange(sub: SubscriptionRow, price: PriceRow, quantity: number) {
    const now = this.now
    const keep = { anchor: sub.anchor, index: sub.period_index, start: sub.period_start, end: sub.period_end }
    if (sub.status === 'trialing') return { ...keep, lines: [] as InvoiceLine[] }

    const old = this.priceRow(sub.price_id)
    const part = sub.period_end - now
    const whole = sub.period_end - sub.period_start
    const line = (p: PriceRow, q: number, sign: 1 | -1, text: string): InvoiceLine => ({
      description: `${text} ${describe(p, q)}`,
      amount: sign * prorate(p.amount * q, part, whole) || 0,
      periodStart: now, periodEnd: sub.period_end,
      calculation: { kind: 'prorated', unitAmount: p.amount, quantity: q, part, whole },
    })
    const unused = line(old, sub.quantity, -1, 'Unused time on')
    if (price.interval === old.interval) return { ...keep, lines: [unused, line(price, quantity, 1, 'Remaining time on')] }

    // A different interval cannot share the period, so a new one starts now.
    const end = periodAt(now, price.interval, 1)
    return { anchor: now, index: 0, start: now, end, lines: [unused, fullLine(price, quantity, now, end)] }
  }

  private openPeriod(sub: SubscriptionRow, anchor: number, index: number, interval: Interval): void {
    const end = periodAt(anchor, interval, index + 1)
    this.db.all("UPDATE subscriptions SET status = 'active', anchor = ?, period_index = ?, period_start = ?, period_end = ?, next_at = ? WHERE id = ?",
      anchor, index, periodAt(anchor, interval, index), end, end, sub.id)
  }

  private billPeriod(sub: SubscriptionRow, reason: 'start' | 'renewal'): void {
    this.issue(sub, reason, [fullLine(this.priceRow(sub.price_id), sub.quantity, sub.period_start, sub.period_end)])
  }

  /** Finalises an invoice, books it, uses any credit and tries to collect the rest. */
  private issue(sub: SubscriptionRow, reason: Invoice['reason'], lines: InvoiceLine[]): void {
    const customer = this.customerRow(sub.customer_id)
    const now = this.now
    const total = sum(lines)
    const credit = Math.min(customer.credit, Math.max(0, total))
    const due = Math.max(0, total) - credit
    const { id } = this.one<{ id: number }>(`
      INSERT INTO invoices (customer_id, subscription_id, currency, reason, status, lines, total, credit_applied, amount_due, period_start, created_at, paid_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id
    `, customer.id, sub.id, customer.currency, reason, due ? 'open' : 'paid', JSON.stringify(lines), total, credit, due, sub.period_start, now, due ? null : now)!
    const book = (memo: string, debit: LedgerAccount, creditAccount: LedgerAccount, amount: number) =>
      this.post({ customer: customer.id, invoice: id, currency: customer.currency, memo }, [[debit, amount], [creditAccount, -amount]])

    if (total > 0) book('Invoice issued', 'receivable', 'revenue', total)
    if (total < 0) book('Credit for unused time', 'revenue', 'customer_credit', -total)
    if (credit) book('Credit used', 'customer_credit', 'receivable', credit)
    if (credit || total < 0) this.db.all('UPDATE customers SET credit = credit + ? WHERE id = ?', Math.max(0, -total) - credit, customer.id)

    const name = invoiceNumber(id)
    this.event('invoice.created', out('invoice', id), customer.id, total < 0
      ? `${name}: ${formatMoney(-total, customer.currency)} added as credit`
      : `${name} for ${formatMoney(total, customer.currency)}${credit ? `, ${formatMoney(credit, customer.currency)} paid from credit` : ''}`)
    if (due && !this.collect(id)) {
      this.db.all("UPDATE subscriptions SET status = 'past_due' WHERE id = ?", sub.id)
      this.event('subscription.past_due', out('subscription', sub.id), customer.id, 'Payment is overdue')
    }
  }

  private collect(invoiceId: number): boolean {
    const invoice = this.invoiceRow(invoiceId)
    const { card } = this.customerRow(invoice.customer_id)
    const now = this.now
    const failure = card === 'ok' ? null : FAILURES[card]
    this.db.all('INSERT INTO payments (invoice_id, amount, status, card, failure, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      invoice.id, invoice.amount_due, failure ? 'failed' : 'succeeded', card, failure, now)
    const amount = formatMoney(invoice.amount_due, invoice.currency)
    if (failure) {
      this.event('payment.failed', out('invoice', invoice.id), invoice.customer_id, `${amount} failed: ${failure}`)
      return false
    }
    this.db.all("UPDATE invoices SET status = 'paid', paid_at = ? WHERE id = ?", now, invoice.id)
    this.post({ customer: invoice.customer_id, invoice: invoice.id, currency: invoice.currency, memo: 'Payment received' }, [['cash', invoice.amount_due], ['receivable', -invoice.amount_due]])
    this.event('payment.succeeded', out('invoice', invoice.id), invoice.customer_id, `${amount} paid for ${invoiceNumber(invoice.id)}`)
    return true
  }

  private endSubscription(sub: SubscriptionRow): void {
    this.db.all("UPDATE subscriptions SET status = 'canceled', next_at = NULL, cancel_at_period_end = 0, canceled_at = ? WHERE id = ?", this.now, sub.id)
    this.event('subscription.canceled', out('subscription', sub.id), sub.customer_id, 'The subscription ended')
  }

  private post(ref: { customer: number; invoice: number; currency: Currency; memo: string }, entries: [LedgerAccount, number][]): void {
    if (entries.reduce((total, [, amount]) => total + amount, 0) !== 0) throw new Error('A ledger transaction must add up to zero.')
    const tx = this.one<{ tx: number }>('SELECT COALESCE((SELECT tx FROM ledger ORDER BY id DESC LIMIT 1), 0) + 1 AS tx')!.tx
    const now = this.now
    for (const [account, amount] of entries) {
      this.db.all('INSERT INTO ledger (tx, account, amount, currency, customer_id, invoice_id, memo, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        tx, account, amount, ref.currency, ref.customer, ref.invoice, ref.memo, now)
    }
  }

  private event(type: string, objectId: string, customer: number | null, summary: string): void {
    this.db.all('INSERT INTO events (type, object_id, customer_id, summary, created_at) VALUES (?, ?, ?, ?, ?)', type, objectId, customer, summary, this.now)
  }
}

function number(prefix: string, id: string, what: string): number {
  const match = /^([a-z]+)_([1-9]\d{0,14})$/.exec(id)
  if (!match || match[1] !== prefix) throw missing(what)
  return Number(match[2])
}
const into = (kind: Kind, id: string) => number(PREFIX[kind], id, kind)
const out = (kind: Kind, id: number) => `${PREFIX[kind]}_${id}`
const invoiceNumber = (id: number) => `INV-${String(id).padStart(4, '0')}`
const sum = (lines: InvoiceLine[]) => lines.reduce((total, line) => total + line.amount, 0)
const describe = (price: PriceRow, quantity: number) =>
  `${price.product_name} ${price.interval === 'year' ? 'yearly' : 'monthly'}${price.kind === 'seat' ? `, ${quantity} ${quantity === 1 ? 'seat' : 'seats'}` : ''}`
const fullLine = (price: PriceRow, quantity: number, start: number, end: number): InvoiceLine => ({
  description: describe(price, quantity), amount: price.amount * quantity, periodStart: start, periodEnd: end,
  calculation: { kind: 'full', unitAmount: price.amount, quantity },
})

function page<R, T>(rows: R[], view: (row: R) => T): ListPage<T> {
  return { data: rows.slice(0, LIMITS.pageSize).map(view), hasMore: rows.length > LIMITS.pageSize }
}
const priceView = (p: PriceRow): Price => ({
  id: out('price', p.id), productId: out('product', p.product_id), productName: p.product_name, currency: p.currency, amount: p.amount,
  interval: p.interval, kind: p.kind, trialDays: p.trial_days, active: !!p.active, createdAt: p.created_at,
})
const customerView = (c: CustomerRow): Customer => ({ id: out('customer', c.id), name: c.name, email: c.email, currency: c.currency, card: c.card, credit: c.credit, createdAt: c.created_at })
const subscriptionView = (s: SubscriptionRow, price: Price, customerName: string): Subscription => ({
  id: out('subscription', s.id), customerId: out('customer', s.customer_id), customerName, price, quantity: s.quantity, status: s.status,
  periodStart: s.period_start, periodEnd: s.period_end, cancelAtPeriodEnd: !!s.cancel_at_period_end, canceledAt: s.canceled_at, createdAt: s.created_at,
})
const invoiceView = (i: InvoiceRow): Invoice => ({
  id: out('invoice', i.id), number: invoiceNumber(i.id), customerId: out('customer', i.customer_id), customerName: i.customer_name,
  subscriptionId: out('subscription', i.subscription_id), currency: i.currency, reason: i.reason, status: i.status, lines: JSON.parse(i.lines) as InvoiceLine[],
  total: i.total, creditApplied: i.credit_applied, amountDue: i.amount_due, periodStart: i.period_start, createdAt: i.created_at, paidAt: i.paid_at,
})
const ledgerView = (e: LedgerRow): LedgerEntry => ({
  id: `le_${e.id}`, transaction: `txn_${e.tx}`, account: e.account, amount: e.amount, currency: e.currency, customerId: out('customer', e.customer_id),
  invoiceId: out('invoice', e.invoice_id), memo: e.memo, createdAt: e.created_at,
})

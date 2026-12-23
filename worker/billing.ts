// The billing engine. Everything here is synchronous, so callers can wrap each action in one transaction.
import { DAY, LIMITS, RETRY_DAYS } from '../shared/limits'
import { formatMoney, prorate, rate, type Currency } from '../shared/money'
import { periodAt, type Interval } from '../shared/time'
import type {
  ApiKey, BillingEvent, Card, ChangePreview, Clock, Coupon, CreditMethod, CreditNote, Customer, EventType, Invoice, InvoiceDetail, InvoiceLine,
  LedgerAccount, LedgerEntry, ListPage, Overview, Payment, Price, PriceKind, Product, Subscription, SubscriptionStatus, UsageReport, UsageResult,
} from '../shared/types'
import type { Db } from './db'

export class BillingError extends Error {
  constructor(public status: 400 | 402 | 403 | 404 | 409 | 429, public code: string, message: string) { super(message) }
}
const missing = (what: string) => new BillingError(404, 'not_found', `This ${what} does not exist.`)

interface PriceRow { id: number; product_id: number; product_name: string; currency: Currency; amount: number; interval: Interval; kind: PriceKind; per_units: number; included_units: number; trial_days: number; active: number; created_at: number }
interface CouponRow { id: number; code: string; percent_off: number | null; amount_off: number | null; currency: Currency | null; invoices: number | null; active: number; created_at: number }
interface CustomerRow { id: number; name: string; email: string; currency: Currency; card: Card; credit: number; created_at: number }
interface SubscriptionRow {
  id: number; customer_id: number; price_id: number; quantity: number; status: SubscriptionStatus; anchor: number; period_index: number
  period_start: number; period_end: number; next_at: number | null; cancel_at_period_end: number; canceled_at: number | null; created_at: number
  coupon_id: number | null; coupon_left: number | null; period_coupon_id: number | null; usage: number
}
interface InvoiceRow {
  id: number; customer_id: number; customer_name: string; subscription_id: number; currency: Currency; reason: Invoice['reason']; status: Invoice['status']
  lines: string; total: number; credit_applied: number; amount_due: number; period_start: number; created_at: number; paid_at: number | null
  reduced: number; retries: number; next_retry_at: number | null; credited: number
}
interface WorkspaceRow { kind: 'demo' | 'saved'; name: string; clock: number; target: number | null; rows_used: number; rows_day: number; expires_at: number }
interface LedgerRow { id: number; tx: number; account: LedgerAccount; amount: number; currency: Currency; customer_id: number; invoice_id: number; memo: string; created_at: number }

const PREFIX = { product: 'prod', price: 'price', customer: 'cus', subscription: 'sub', invoice: 'inv', coupon: 'cpn' } as const
type Kind = keyof typeof PREFIX

const FAILURES: Record<Exclude<Card, 'ok'>, string> = {
  declined: 'The card was declined.',
  insufficient_funds: 'The card has insufficient funds.',
}

const INVOICE_QUERY = `SELECT invoices.*, customers.name AS customer_name,
  COALESCE((SELECT SUM(amount) FROM credit_notes WHERE invoice_id = invoices.id), 0) AS credited
  FROM invoices JOIN customers ON customers.id = customer_id`

export class Billing {
  /** `onEvent` runs inside the same transaction as the event itself. */
  constructor(private db: Db, private onEvent: (id: number, type: EventType) => void = () => {}) {}

  // ---- Clock --------------------------------------------------------------

  private get now(): number { return this.one<{ clock: number }>('SELECT clock FROM workspace')!.clock }

  clock(): Clock {
    const w = this.one<WorkspaceRow>('SELECT * FROM workspace')!
    const saved = w.kind === 'saved'
    return {
      now: w.clock, target: w.target, nextDue: this.nextDue()?.at ?? null, expiresAt: w.expires_at, saved, name: w.name,
      rowsUsed: saved && w.rows_day !== Math.floor(Date.now() / DAY) ? 0 : w.rows_used, rowsLimit: saved ? LIMITS.savedRows : LIMITS.workspaceRows,
    }
  }

  startClock(to: number): Clock {
    if (to <= this.now) throw new BillingError(400, 'invalid_time', 'The clock can only move forward.')
    if (to - this.now > LIMITS.maxAdvanceDays * DAY) throw new BillingError(400, 'invalid_time', `Move the clock at most ${LIMITS.maxAdvanceDays} days at a time.`)
    this.db.all('UPDATE workspace SET target = ?', to)
    return this.clock()
  }

  /** A retry comes before a renewal at the same moment, so a payment that works keeps the subscription running. */
  private nextDue(): { id: number; at: number; retry: number } | undefined {
    return this.one(`
      SELECT * FROM (SELECT id, next_retry_at AS at, 1 AS retry FROM invoices WHERE next_retry_at IS NOT NULL ORDER BY next_retry_at, id LIMIT 1)
      UNION ALL SELECT * FROM (SELECT id, next_at AS at, 0 AS retry FROM subscriptions WHERE next_at IS NOT NULL ORDER BY next_at, id LIMIT 1)
      ORDER BY at, retry DESC LIMIT 1
    `)
  }

  /** Handles the next due renewal or retry, or finishes the move. Returns true while there is more to do. */
  stepClock(): boolean {
    const { clock: now, target } = this.one<WorkspaceRow>('SELECT * FROM workspace')!
    if (target === null) return false
    const due = this.nextDue()
    if (!due || due.at > target) {
      this.db.all('UPDATE workspace SET clock = ?, target = NULL', target)
      return false
    }
    if (due.at > now) this.db.all('UPDATE workspace SET clock = ?', due.at)
    if (due.retry) this.retry(due.id, due.at)
    else this.renew(due.id, due.at)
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

  createPrice(input: { productId: string; currency: Currency; amount: number; interval: Interval; kind: PriceKind; trialDays: number; perUnits?: number; includedUnits?: number }): Price {
    this.cap('prices', LIMITS.prices, 'prices')
    const product = into('product', input.productId)
    if (!this.one('SELECT 1 AS found FROM products WHERE id = ?', product)) throw missing('product')
    const { id } = this.one<{ id: number }>(
      'INSERT INTO prices (product_id, currency, amount, interval, kind, per_units, included_units, trial_days, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id',
      product, input.currency, input.amount, input.interval, input.kind, input.perUnits ?? 1, input.includedUnits ?? 0, input.trialDays, this.now)!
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

  createCoupon(input: { code: string; percentOff: number | null; amountOff: number | null; currency: Currency | null; invoices: number | null }): Coupon {
    this.cap('coupons', LIMITS.coupons, 'coupons')
    const row = this.one<CouponRow>(`
      INSERT INTO coupons (code, percent_off, amount_off, currency, invoices, created_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (code) DO NOTHING RETURNING *
    `, input.code, input.percentOff, input.amountOff, input.currency, input.invoices, this.now)
    if (!row) throw new BillingError(409, 'code_taken', `There is already a coupon called ${input.code}.`)
    return couponView(row)
  }

  /** Stops new use. Subscriptions that already have it keep it. */
  archiveCoupon(id: string): Coupon {
    const [row] = this.db.all<CouponRow>('UPDATE coupons SET active = 0 WHERE id = ? RETURNING *', into('coupon', id))
    if (!row) throw missing('coupon')
    return couponView(row)
  }

  coupons(): Coupon[] { return this.db.all<CouponRow>('SELECT * FROM coupons ORDER BY id').map(couponView) }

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

  createSubscription(input: { customerId: string; priceId: string; quantity: number; trialDays?: number; coupon?: string }): Subscription {
    const customer = this.customerRow(into('customer', input.customerId))
    const price = this.usablePrice(input.priceId, customer.currency, input.quantity)
    const { n } = this.one<{ n: number }>("SELECT COUNT(*) AS n FROM subscriptions WHERE customer_id = ? AND status <> 'canceled'", customer.id)!
    if (n >= LIMITS.subscriptionsPerCustomer) throw new BillingError(409, 'limit_reached', `A customer can have ${LIMITS.subscriptionsPerCustomer} running subscriptions.`)
    const coupon = input.coupon === undefined ? null : this.usableCoupon(input.coupon, customer.currency)
    const now = this.now
    const trial = input.trialDays ?? price.trial_days
    const end = trial ? now + trial * DAY : periodAt(now, price.interval, 1)
    const { id } = this.one<{ id: number }>(`
      INSERT INTO subscriptions (customer_id, price_id, quantity, status, anchor, period_index, period_start, period_end, next_at, created_at, coupon_id, coupon_left)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id
    `, customer.id, price.id, input.quantity, trial ? 'trialing' : 'active', trial ? end : now, trial ? -1 : 0, now, end, end, now, coupon?.id ?? null, coupon?.invoices ?? null)!
    this.event('subscription.created', out('subscription', id), customer.id,
      `Started ${describe(price, input.quantity)}${trial ? ` with a ${trial}-day trial` : ''}${coupon ? `, coupon ${coupon.code}` : ''}`)
    if (!trial && price.kind !== 'usage') this.billPeriod(this.subscriptionRow(id), 'start')
    return this.subscription(out('subscription', id))
  }

  subscriptions(customerId?: string): Subscription[] {
    const rows = customerId === undefined
      ? this.db.all<SubscriptionRow>('SELECT * FROM subscriptions ORDER BY id DESC')
      : this.db.all<SubscriptionRow>('SELECT * FROM subscriptions WHERE customer_id = ? ORDER BY id DESC', into('customer', customerId))
    const prices = new Map(this.db.all<PriceRow>('SELECT prices.*, products.name AS product_name FROM prices JOIN products ON products.id = product_id').map((p) => [p.id, p]))
    const names = new Map(this.db.all<CustomerRow>('SELECT * FROM customers').map((c) => [c.id, c.name]))
    const coupons = new Map(this.db.all<CouponRow>('SELECT * FROM coupons').map((c) => [c.id, c]))
    return rows.map((s) => subscriptionView(s, prices.get(s.price_id)!, names.get(s.customer_id)!, s.coupon_id === null ? undefined : coupons.get(s.coupon_id)))
  }

  subscription(id: string): Subscription {
    const row = this.subscriptionRow(into('subscription', id))
    return subscriptionView(row, this.priceRow(row.price_id), this.customerRow(row.customer_id).name, this.couponRow(row.coupon_id))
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
    this.db.all('UPDATE subscriptions SET price_id = ?, quantity = ?, anchor = ?, period_index = ?, period_start = ?, period_end = ?, next_at = ?, coupon_left = ?, period_coupon_id = ?, usage = ? WHERE id = ?',
      price.id, input.quantity, change.anchor, change.index, change.start, change.end, change.end, change.couponLeft, change.periodCoupon, change.usage, sub.id)
    this.event('subscription.changed', id, sub.customer_id, `Changed to ${describe(price, input.quantity)}`)
    if (change.lines.length) this.issue({ ...sub, period_start: change.start }, 'change', change.lines)
    return this.subscription(id)
  }

  /** Changes the coupon from the next invoice on. Null removes it. */
  setCoupon(id: string, code: string | null): Subscription {
    const sub = this.subscriptionRow(into('subscription', id))
    if (sub.status === 'canceled') throw new BillingError(409, 'already_canceled', 'This subscription is already cancelled.')
    const coupon = code === null ? null : this.usableCoupon(code, this.customerRow(sub.customer_id).currency)
    this.db.all('UPDATE subscriptions SET coupon_id = ?, coupon_left = ? WHERE id = ?', coupon?.id ?? null, coupon?.invoices ?? null, sub.id)
    this.event('subscription.coupon_updated', id, sub.customer_id, coupon ? `Coupon ${coupon.code} applies from the next invoice` : 'Coupon removed')
    return this.subscription(id)
  }

  /** Counts each report once per subscription, however often it is sent. */
  recordUsage(reports: UsageReport[]): UsageResult {
    const now = this.now
    const added = new Map<number, number>()
    let accepted = 0
    for (const report of reports) {
      const id = into('subscription', report.subscriptionId)
      const [fresh] = this.db.all('INSERT INTO usage_events (subscription_id, key, quantity, created_at) SELECT id, ?, ?, ? FROM subscriptions WHERE id = ? ON CONFLICT DO NOTHING RETURNING key',
        report.id, report.quantity, now, id)
      if (fresh) {
        accepted++
        added.set(id, (added.get(id) ?? 0) + report.quantity)
        continue
      }
      const saved = this.one<{ quantity: number }>('SELECT quantity FROM usage_events WHERE subscription_id = ? AND key = ?', id, report.id)
      if (!saved) throw missing('subscription')
      if (saved.quantity !== report.quantity) throw new BillingError(409, 'usage_mismatch', `Usage ${report.id} was already reported with a different quantity.`)
    }
    for (const [id, quantity] of added) {
      const sub = this.subscriptionRow(id)
      const price = this.priceRow(sub.price_id)
      if (price.kind !== 'usage') throw new BillingError(409, 'not_metered', `${out('subscription', id)} does not have a usage price.`)
      if (sub.status === 'canceled' || sub.status === 'unpaid') throw new BillingError(409, 'not_running', `${out('subscription', id)} is not running.`)
      if (usageCharge(price, sub.usage + quantity) > LIMITS.maxUsageCharge) throw new BillingError(409, 'limit_reached', 'That is more usage than one invoice can hold.')
      this.db.all('UPDATE subscriptions SET usage = ? WHERE id = ?', sub.usage + quantity, id)
    }
    return { accepted, duplicates: reports.length - accepted }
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
    const { interval, kind } = this.priceRow(sub.price_id)
    const index = sub.period_index + 1
    if (sub.status === 'trialing') this.event('subscription.trial_ended', out('subscription', id), sub.customer_id, 'The trial ended')
    this.openPeriod(sub, sub.anchor, index, interval)
    if (kind !== 'usage') this.billPeriod(this.subscriptionRow(id), sub.status === 'trialing' ? 'start' : 'renewal')
    // Usage is billed after the period it happened in, and is free during a trial.
    else if (sub.status !== 'trialing') this.billUsage(sub)
  }

  /** Safe to run twice, like `renew`. */
  retry(invoiceId: number, due: number): void {
    const invoice = this.invoiceRow(invoiceId)
    if (invoice.next_retry_at !== due) return
    const sub = this.subscriptionRow(invoice.subscription_id)
    if (this.collect(invoiceId, true)) return this.recover(sub)
    if (sub.status === 'past_due' && this.invoiceRow(invoiceId).next_retry_at === null) {
      this.db.all("UPDATE subscriptions SET status = 'unpaid', next_at = NULL WHERE id = ?", sub.id)
      this.event('subscription.unpaid', out('subscription', sub.id), sub.customer_id, 'Stopped renewing after the last payment retry')
    }
  }

  // ---- Invoices -----------------------------------------------------------

  invoices(query: { before?: string; customerId?: string; status?: string }): ListPage<Invoice> {
    const where: string[] = []
    const args: (string | number)[] = []
    if (query.before !== undefined) { where.push('invoices.id < ?'); args.push(into('invoice', query.before)) }
    if (query.customerId !== undefined) { where.push('customer_id = ?'); args.push(into('customer', query.customerId)) }
    if (query.status !== undefined) { where.push('status = ?'); args.push(query.status) }
    return page(this.db.all<InvoiceRow>(`${INVOICE_QUERY}
      ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY invoices.id DESC LIMIT ${LIMITS.pageSize + 1}
    `, ...args), invoiceView)
  }

  invoice(id: string): InvoiceDetail {
    const row = this.invoiceRow(into('invoice', id))
    return {
      ...invoiceView(row), creditable: creditable(row, this.refunded(row.id)),
      creditNotes: this.db.all<CreditNoteRow>('SELECT * FROM credit_notes WHERE invoice_id = ? ORDER BY id', row.id).map(creditNoteView),
      payments: this.db.all<{ id: number; amount: number; status: Payment['status']; card: Card; failure: string | null; created_at: number }>(
        'SELECT * FROM payments WHERE invoice_id = ? ORDER BY id', row.id)
        .map((p) => ({ id: `pay_${p.id}`, amount: p.amount, status: p.status, card: p.card, failure: p.failure, createdAt: p.created_at })),
      ledger: this.db.all<LedgerRow>('SELECT * FROM ledger WHERE invoice_id = ? ORDER BY id', row.id).map(ledgerView),
    }
  }

  payInvoice(id: string): InvoiceDetail {
    const invoice = this.invoiceRow(into('invoice', id))
    if (invoice.status !== 'open') throw new BillingError(409, invoice.status === 'paid' ? 'already_paid' : 'voided', invoice.status === 'paid' ? 'This invoice is already paid.' : 'Nothing is owed on this invoice.')
    if (this.collect(invoice.id, false)) this.recover(this.subscriptionRow(invoice.subscription_id))
    return this.invoice(id)
  }

  /** Corrects an invoice without editing it. */
  createCreditNote(input: { invoiceId: string; amount: number; method: CreditMethod; reason: string }): InvoiceDetail {
    const invoice = this.invoiceRow(into('invoice', input.invoiceId))
    const most = creditable(invoice, this.refunded(invoice.id))[input.method]
    if (!most) {
      throw new BillingError(409, 'not_creditable', invoice.status === 'open' ? 'This invoice is not paid yet, so it can only be reduced.'
        : input.method === 'refund' ? 'There is no card payment left to refund.' : 'There is nothing left to credit on this invoice.')
    }
    if (input.amount > most) throw new BillingError(409, 'too_much', `At most ${formatMoney(most, invoice.currency)} can be credited this way.`)
    const { id } = this.one<{ id: number }>('INSERT INTO credit_notes (invoice_id, amount, method, reason, created_at) VALUES (?, ?, ?, ?, ?) RETURNING id',
      invoice.id, input.amount, input.method, input.reason, this.now)!
    const account = ({ reduce: 'receivable', refund: 'cash', credit: 'customer_credit' } as const)[input.method]
    this.post({ customer: invoice.customer_id, invoice: invoice.id, currency: invoice.currency, memo: `Credit note: ${input.reason}` }, [['revenue', input.amount], [account, -input.amount]])
    if (input.method === 'credit') this.db.all('UPDATE customers SET credit = credit + ? WHERE id = ?', input.amount, invoice.customer_id)
    const what = { reduce: 'taken off', refund: 'refunded from', credit: 'credited from' }[input.method]
    this.event('credit_note.created', input.invoiceId, invoice.customer_id, `${creditNoteNumber(id)}: ${formatMoney(input.amount, invoice.currency)} ${what} ${invoiceNumber(invoice.id)}`)
    if (input.method === 'reduce') {
      const settled = input.amount === most
      this.db.all('UPDATE invoices SET reduced = reduced + ?, status = ?, next_retry_at = ? WHERE id = ?', input.amount, settled ? 'void' : 'open', settled ? null : invoice.next_retry_at, invoice.id)
      if (settled) {
        this.event('invoice.voided', input.invoiceId, invoice.customer_id, `Nothing is owed on ${invoiceNumber(invoice.id)} any more`)
        this.recover(this.subscriptionRow(invoice.subscription_id))
      }
    }
    return this.invoice(input.invoiceId)
  }

  creditNotes(): CreditNote[] { return this.db.all<CreditNoteRow>(`SELECT * FROM credit_notes ORDER BY id DESC LIMIT ${LIMITS.pageSize}`).map(creditNoteView) }

  /** Runs once nothing is owed. A subscription is not billed while an invoice is open, so there was only one. */
  private recover(sub: SubscriptionRow): void {
    if (sub.status !== 'past_due' && sub.status !== 'unpaid') return
    this.event('subscription.recovered', out('subscription', sub.id), sub.customer_id, 'Active again, nothing is owed')
    if (this.now < sub.period_end) {
      this.db.all("UPDATE subscriptions SET status = 'active', next_at = period_end WHERE id = ?", sub.id)
      return
    }
    if (sub.cancel_at_period_end) return this.endSubscription(sub)
    // It stopped renewing and the period is over, so a fresh one starts today instead of billing the gap.
    const { interval, kind } = this.priceRow(sub.price_id)
    this.openPeriod(sub, this.now, 0, interval)
    if (kind === 'usage') this.billUsage(sub)
    else this.billPeriod(this.subscriptionRow(sub.id), 'start')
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
    return page(this.db.all<{ id: number; type: EventType; object_id: string; customer_id: number | null; summary: string; created_at: number }>(
      `SELECT * FROM events WHERE id > ? AND id < ?${query.customerId !== undefined ? ' AND customer_id = ?' : ''} ORDER BY id DESC LIMIT ${LIMITS.pageSize + 1}`, ...args),
    (e) => ({ id: `evt_${e.id}`, type: e.type, objectId: e.object_id, customerId: e.customer_id === null ? null : out('customer', e.customer_id), summary: e.summary, createdAt: e.created_at }))
  }

  overview(): Overview {
    const statuses: Overview['statuses'] = { trialing: 0, active: 0, past_due: 0, unpaid: 0, canceled: 0 }
    const mrr = new Map<Currency, number>()
    const upcoming: Overview['upcoming'] = []
    for (const s of this.subscriptions()) {
      statuses[s.status]++
      const amount = s.nextAmount
      // Usage varies, so it is not recurring revenue.
      if (s.price.kind !== 'usage' && (s.status === 'active' || s.status === 'past_due')) {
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
      openInvoices: this.db.all("SELECT currency, SUM(amount_due - reduced) AS amount, COUNT(*) AS count FROM invoices WHERE status = 'open' GROUP BY currency ORDER BY currency"),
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

  private cap(table: 'products' | 'prices' | 'customers' | 'api_keys' | 'coupons', limit: number, label: string): void {
    if (this.one<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table}`)!.n >= limit) throw new BillingError(409, 'limit_reached', `A workspace can have ${limit} ${label}.`)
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
    const row = this.one<InvoiceRow>(`${INVOICE_QUERY} WHERE invoices.id = ?`, id)
    if (!row) throw missing('invoice')
    return row
  }

  private couponRow(id: number | null): CouponRow | undefined { return id === null ? undefined : this.one<CouponRow>('SELECT * FROM coupons WHERE id = ?', id) }
  private refunded(invoiceId: number): number {
    return this.one<{ n: number }>("SELECT COALESCE(SUM(amount), 0) AS n FROM credit_notes WHERE invoice_id = ? AND method = 'refund'", invoiceId)!.n
  }

  private usableCoupon(code: string, currency: Currency): CouponRow {
    const coupon = this.one<CouponRow>('SELECT * FROM coupons WHERE code = ? AND active = 1', code)
    if (!coupon) throw new BillingError(404, 'not_found', `There is no coupon called ${code}.`)
    if (coupon.currency !== null && coupon.currency !== currency) throw new BillingError(409, 'currency_mismatch', `This coupon is for ${coupon.currency}, but the customer pays in ${currency}.`)
    return coupon
  }

  private usablePrice(id: string, currency: Currency, quantity: number): PriceRow {
    const price = this.priceRow(into('price', id))
    if (!price.active) throw new BillingError(409, 'price_archived', 'This price is archived.')
    if (price.currency !== currency) throw new BillingError(409, 'currency_mismatch', `This customer pays in ${currency}, but the price is in ${price.currency}.`)
    if (price.kind !== 'seat' && quantity !== 1) throw new BillingError(400, 'invalid_quantity', 'Only a per-seat price can have a quantity other than 1.')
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
    if (price.kind !== 'seat' && input.quantity !== 1) throw new BillingError(400, 'invalid_quantity', 'Only a per-seat price can have a quantity other than 1.')
    return { sub, customer, price }
  }

  /** Works out a change without writing anything, so a preview and the real change always agree. */
  private planChange(sub: SubscriptionRow, price: PriceRow, quantity: number) {
    const now = this.now
    const keep = { anchor: sub.anchor, index: sub.period_index, start: sub.period_start, end: sub.period_end, couponLeft: sub.coupon_left, periodCoupon: sub.period_coupon_id, usage: 0 }
    if (sub.status === 'trialing') return { ...keep, lines: [] as InvoiceLine[] }

    const old = this.priceRow(sub.price_id)
    const lines: InvoiceLine[] = []
    let left = sub.coupon_left
    const takeCoupon = () => {
      const coupon = left === 0 ? undefined : this.couponRow(sub.coupon_id)
      if (coupon && left !== null) left--
      return coupon
    }
    // The unused part is worth what was really charged for the period, so a discount is not paid out.
    const part = sub.period_end - now
    const whole = sub.period_end - sub.period_start
    const prorated = (p: PriceRow, q: number, coupon: CouponRow | undefined, sign: 1 | -1, text: string): InvoiceLine => {
      const discount = discountOf(coupon, p.amount * q)
      return {
        description: `${text} ${describe(p, q)}`, amount: sign * prorate(p.amount * q - discount, part, whole) || 0, periodStart: now, periodEnd: sub.period_end,
        calculation: { kind: 'prorated', unitAmount: p.amount, quantity: q, discount, part, whole },
      }
    }

    let periodCoupon = this.couponRow(sub.period_coupon_id)
    if (old.kind !== 'usage') lines.push(prorated(old, sub.quantity, periodCoupon, -1, 'Unused time on'))
    else if (sub.usage) {
      const used = usageLine(old, sub.usage, sub.period_start, now)
      lines.push(...discounted(used, used.amount ? takeCoupon() : undefined))
    }

    if (price.interval === old.interval) {
      if (price.kind === 'usage') periodCoupon = undefined
      else {
        if (old.kind === 'usage') periodCoupon = takeCoupon()
        lines.push(prorated(price, quantity, periodCoupon, 1, 'Remaining time on'))
      }
      return { ...keep, couponLeft: left, periodCoupon: periodCoupon?.id ?? null, lines }
    }
    // A different interval cannot share the period, so a new one starts now.
    const end = periodAt(now, price.interval, 1)
    periodCoupon = price.kind === 'usage' ? undefined : takeCoupon()
    if (price.kind !== 'usage') lines.push(...discounted(fullLine(price, quantity, now, end), periodCoupon))
    return { anchor: now, index: 0, start: now, end, couponLeft: left, periodCoupon: periodCoupon?.id ?? null, usage: 0, lines }
  }

  private openPeriod(sub: SubscriptionRow, anchor: number, index: number, interval: Interval): void {
    const end = periodAt(anchor, interval, index + 1)
    this.db.all("UPDATE subscriptions SET status = 'active', anchor = ?, period_index = ?, period_start = ?, period_end = ?, next_at = ?, period_coupon_id = NULL, usage = 0 WHERE id = ?",
      anchor, index, periodAt(anchor, interval, index), end, end, sub.id)
  }

  /** The coupon for this invoice, counted as used. */
  private useCoupon(sub: SubscriptionRow): CouponRow | undefined {
    const coupon = sub.coupon_left === 0 ? undefined : this.couponRow(sub.coupon_id)
    if (coupon && sub.coupon_left !== null) this.db.all('UPDATE subscriptions SET coupon_left = coupon_left - 1 WHERE id = ?', sub.id)
    return coupon
  }

  private billPeriod(sub: SubscriptionRow, reason: 'start' | 'renewal'): void {
    const coupon = this.useCoupon(sub)
    if (coupon) this.db.all('UPDATE subscriptions SET period_coupon_id = ? WHERE id = ?', coupon.id, sub.id)
    this.issue(sub, reason, discounted(fullLine(this.priceRow(sub.price_id), sub.quantity, sub.period_start, sub.period_end), coupon))
  }

  /** Bills the usage held in `sub`, as it was before its period closed. */
  private billUsage(sub: SubscriptionRow): void {
    if (!sub.usage) return
    const line = usageLine(this.priceRow(sub.price_id), sub.usage, sub.period_start, Math.min(this.now, sub.period_end))
    this.issue(sub, 'usage', discounted(line, line.amount ? this.useCoupon(sub) : undefined))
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
    if (due && !this.collect(id, true)
      && this.db.all("UPDATE subscriptions SET status = 'past_due' WHERE id = ? AND status = 'active' RETURNING id", sub.id).length) {
      this.event('subscription.past_due', out('subscription', sub.id), customer.id, 'Payment is overdue')
    }
  }

  /** Charges what is still owed. Only automatic attempts move the retry schedule along. */
  private collect(invoiceId: number, automatic: boolean): boolean {
    const invoice = this.invoiceRow(invoiceId)
    const owed = invoice.amount_due - invoice.reduced
    const { card } = this.customerRow(invoice.customer_id)
    const now = this.now
    const failure = card === 'ok' ? null : FAILURES[card]
    this.db.all('INSERT INTO payments (invoice_id, amount, status, card, failure, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      invoice.id, owed, failure ? 'failed' : 'succeeded', card, failure, now)
    const amount = formatMoney(owed, invoice.currency)
    if (failure) {
      let next = invoice.next_retry_at
      if (automatic) {
        // The first attempt is not a retry.
        const done = next === null ? 0 : invoice.retries + 1
        const days = RETRY_DAYS[done]
        next = days === undefined ? null : invoice.created_at + days * DAY
        this.db.all('UPDATE invoices SET retries = ?, next_retry_at = ? WHERE id = ?', done, next, invoice.id)
      }
      const wait = next === null ? 0 : Math.ceil((next - now) / DAY)
      this.event('payment.failed', out('invoice', invoice.id), invoice.customer_id, `${amount} failed: ${failure}${wait ? ` Trying again in ${wait} ${wait === 1 ? 'day' : 'days'}.` : ''}`)
      return false
    }
    this.db.all("UPDATE invoices SET status = 'paid', paid_at = ?, next_retry_at = NULL WHERE id = ?", now, invoice.id)
    this.post({ customer: invoice.customer_id, invoice: invoice.id, currency: invoice.currency, memo: 'Payment received' }, [['cash', owed], ['receivable', -owed]])
    this.event('payment.succeeded', out('invoice', invoice.id), invoice.customer_id, `${amount} paid for ${invoiceNumber(invoice.id)}`)
    return true
  }

  private endSubscription(sub: SubscriptionRow): void {
    this.db.all("UPDATE subscriptions SET status = 'canceled', next_at = NULL, cancel_at_period_end = 0, canceled_at = ?, usage = 0 WHERE id = ?", this.now, sub.id)
    this.event('subscription.canceled', out('subscription', sub.id), sub.customer_id, 'The subscription ended')
    if (sub.status !== 'trialing') this.billUsage(sub)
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

  private event(type: EventType, objectId: string, customer: number | null, summary: string): void {
    const { id } = this.one<{ id: number }>('INSERT INTO events (type, object_id, customer_id, summary, created_at) VALUES (?, ?, ?, ?, ?) RETURNING id', type, objectId, customer, summary, this.now)!
    this.onEvent(id, type)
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
  `${price.product_name} ${price.kind === 'usage' ? 'usage' : price.interval === 'year' ? 'yearly' : 'monthly'}${price.kind === 'seat' ? `, ${quantity} ${quantity === 1 ? 'seat' : 'seats'}` : ''}`
const fullLine = (price: PriceRow, quantity: number, start: number, end: number): InvoiceLine => ({
  description: describe(price, quantity), amount: price.amount * quantity, periodStart: start, periodEnd: end,
  calculation: { kind: 'full', unitAmount: price.amount, quantity },
})

const discountOf = (coupon: CouponRow | undefined, gross: number): number =>
  !coupon ? 0 : coupon.percent_off !== null ? prorate(gross, coupon.percent_off, 100) : Math.min(coupon.amount_off!, gross)
function discounted(line: InvoiceLine, coupon: CouponRow | undefined): InvoiceLine[] {
  const discount = discountOf(coupon, line.amount)
  return !coupon || !discount ? [line] : [line, {
    description: `Coupon ${coupon.code}`, amount: -discount, periodStart: line.periodStart, periodEnd: line.periodEnd,
    calculation: { kind: 'discount', percentOff: coupon.percent_off, of: line.amount },
  }]
}
const usageCharge = (price: PriceRow, used: number) => rate(price.amount, Math.max(0, used - price.included_units), price.per_units)
const usageLine = (price: PriceRow, used: number, start: number, end: number): InvoiceLine => ({
  description: `${price.product_name} usage`, amount: usageCharge(price, used), periodStart: start, periodEnd: end,
  calculation: { kind: 'usage', unitAmount: price.amount, perUnits: price.per_units, includedUnits: price.included_units, used },
})

interface CreditNoteRow { id: number; invoice_id: number; amount: number; method: CreditMethod; reason: string; created_at: number }
const creditNoteNumber = (id: number) => `CN-${String(id).padStart(4, '0')}`
const creditNoteView = (c: CreditNoteRow): CreditNote => ({
  id: `cn_${c.id}`, number: creditNoteNumber(c.id), invoiceId: out('invoice', c.invoice_id), amount: c.amount, method: c.method, reason: c.reason, createdAt: c.created_at,
})
/** A refund cannot be more than the card paid, and all credit notes together cannot be more than the invoice. */
function creditable(i: InvoiceRow, refunded: number): Record<CreditMethod, number> {
  if (i.status === 'open') return { reduce: i.amount_due - i.reduced, refund: 0, credit: 0 }
  const left = Math.max(0, i.total) - i.credited
  const paid = i.status === 'paid' ? i.amount_due - i.reduced - refunded : 0
  return { reduce: 0, refund: Math.min(left, paid), credit: left }
}

function page<R, T>(rows: R[], view: (row: R) => T): ListPage<T> {
  return { data: rows.slice(0, LIMITS.pageSize).map(view), hasMore: rows.length > LIMITS.pageSize }
}
const priceView = (p: PriceRow): Price => ({
  id: out('price', p.id), productId: out('product', p.product_id), productName: p.product_name, currency: p.currency, amount: p.amount,
  interval: p.interval, kind: p.kind, perUnits: p.per_units, includedUnits: p.included_units, trialDays: p.trial_days, active: !!p.active, createdAt: p.created_at,
})
const couponView = (c: CouponRow): Coupon => ({
  id: out('coupon', c.id), code: c.code, percentOff: c.percent_off, amountOff: c.amount_off, currency: c.currency, invoices: c.invoices, active: !!c.active, createdAt: c.created_at,
})
const customerView = (c: CustomerRow): Customer => ({ id: out('customer', c.id), name: c.name, email: c.email, currency: c.currency, card: c.card, credit: c.credit, createdAt: c.created_at })
const subscriptionView = (s: SubscriptionRow, price: PriceRow, customerName: string, coupon: CouponRow | undefined): Subscription => {
  const gross = price.kind === 'usage' ? (s.status === 'trialing' ? 0 : usageCharge(price, s.usage)) : price.amount * s.quantity
  const live = s.coupon_left === 0 ? undefined : coupon
  return {
  id: out('subscription', s.id), customerId: out('customer', s.customer_id), customerName, price: priceView(price), quantity: s.quantity, status: s.status, usage: s.usage,
  nextAmount: gross - discountOf(live, gross),
  coupon: live ? { code: live.code, percentOff: live.percent_off, amountOff: live.amount_off, invoicesLeft: s.coupon_left } : null,
  periodStart: s.period_start, periodEnd: s.period_end, cancelAtPeriodEnd: !!s.cancel_at_period_end, canceledAt: s.canceled_at, createdAt: s.created_at,
  }
}
const invoiceView = (i: InvoiceRow): Invoice => ({
  id: out('invoice', i.id), number: invoiceNumber(i.id), customerId: out('customer', i.customer_id), customerName: i.customer_name,
  subscriptionId: out('subscription', i.subscription_id), currency: i.currency, reason: i.reason, status: i.status, lines: JSON.parse(i.lines) as InvoiceLine[],
  total: i.total, creditApplied: i.credit_applied, amountDue: i.amount_due, amountOpen: i.status === 'open' ? i.amount_due - i.reduced : 0,
  credited: i.credited, nextRetryAt: i.next_retry_at, periodStart: i.period_start, createdAt: i.created_at, paidAt: i.paid_at,
})
const ledgerView = (e: LedgerRow): LedgerEntry => ({
  id: `le_${e.id}`, transaction: `txn_${e.tx}`, account: e.account, amount: e.amount, currency: e.currency, customerId: out('customer', e.customer_id),
  invoiceId: out('invoice', e.invoice_id), memo: e.memo, createdAt: e.created_at,
})

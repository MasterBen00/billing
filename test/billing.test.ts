import { beforeEach, describe, expect, it } from 'vitest'
import { DAY } from '../shared/limits'
import { formatMoney } from '../shared/money'
import type { Card } from '../shared/types'
import { seed } from '../worker/seed'
import { audit, open, START } from './harness'

let w: ReturnType<typeof open>
let basic: string, pro: string, seats: string, yearly: string
beforeEach(() => {
  w = open()
  const product = w.billing.createProduct({ name: 'Plan', description: '' }).id
  const price = (amount: number, kind: 'flat' | 'seat' = 'flat', interval: 'month' | 'year' = 'month', trialDays = 0) =>
    w.billing.createPrice({ productId: product, currency: 'USD', amount, interval, kind, trialDays }).id
  basic = price(1000); pro = price(3100); seats = price(700, 'seat'); yearly = price(31_000, 'flat', 'year')
})
const customer = (card: Card = 'ok') => w.billing.createCustomer({ name: 'Test', email: 'a@b.co', currency: 'USD', card }).id
const subscribe = (priceId: string, quantity = 1, trialDays?: number, card: Card = 'ok') =>
  w.billing.createSubscription({ customerId: customer(card), priceId, quantity, ...(trialDays === undefined ? {} : { trialDays }) })
const invoices = () => w.billing.invoices({}).data.reverse()
const code = (work: () => unknown) => { try { work(); return 'no error' } catch (e) { return (e as { code?: string }).code } }

describe('a year of renewals', () => {
  it('issues exactly the expected invoices and balances', () => {
    subscribe(basic)
    w.moveTo(Date.UTC(2027, 11, 31))
    expect(invoices().map((i) => [new Date(i.periodStart).getUTCMonth() + 1, i.total, i.status, i.reason])).toEqual(
      Array.from({ length: 12 }, (_, m) => [m + 1, 1000, 'paid', m ? 'renewal' : 'start']))
    expect(w.billing.overview().balances).toEqual([
      { currency: 'USD', account: 'cash', amount: 12_000 }, { currency: 'USD', account: 'receivable', amount: 0 }, { currency: 'USD', account: 'revenue', amount: -12_000 }])
    expect(audit(w)).toEqual([])
  })
  it('gives the same books whether time moves in one jump or day by day', () => {
    const run = (step: number) => {
      w = open()
      seed(w.billing)
      const from = w.billing.clock().now
      for (let day = step; day <= 360; day += step) w.moveTo(from + day * DAY)
      return w.dump()
    }
    expect(run(360)).toBe(run(1))
  })
  it('keeps billing on the 31st after a short month, also after a trial', () => {
    w.moveTo(Date.UTC(2027, 0, 31))
    subscribe(basic)
    w.moveTo(Date.UTC(2027, 1, 14))
    subscribe(pro, 1, 45)
    w.moveTo(Date.UTC(2027, 5, 30))
    const starts = (total: number) => invoices().filter((i) => i.total === total).map((i) => new Date(i.periodStart).toISOString().slice(5, 10))
    expect(starts(1000)).toEqual(['01-31', '02-28', '03-31', '04-30', '05-31', '06-30'])
    expect(starts(3100)).toEqual(['03-31', '04-30', '05-31', '06-30'])
  })
  it('renews at the exact moment, not before', () => {
    const { periodEnd } = subscribe(basic)
    w.moveTo(periodEnd - 1)
    expect(invoices()).toHaveLength(1)
    w.moveTo(periodEnd)
    expect(invoices()).toHaveLength(2)
  })
})

describe('repeats and crashes', () => {
  it('changes nothing when every renewal runs twice', () => {
    seed(w.billing)
    const target = w.billing.clock().now + 360 * DAY
    w.billing.startClock(target)
    for (;;) {
      const due = w.sqlite.prepare(`SELECT * FROM (SELECT id, next_retry_at AS at, 1 AS retry FROM invoices UNION ALL SELECT id, next_at, 0 FROM subscriptions)
        WHERE at <= ? ORDER BY at, retry DESC, id LIMIT 1`).get(target) as { id: number; at: number; retry: number } | undefined
      if (!w.db.transaction(() => w.billing.stepClock())) break
      const before = w.dump()
      if (due) w.db.transaction(() => due.retry ? w.billing.retry(due.id, due.at) : w.billing.renew(due.id, due.at))
      expect(w.dump()).toBe(before)
    }
    expect(audit(w)).toEqual([])
  })
  it('leaves nothing behind when a renewal fails at any statement, then completes', () => {
    subscribe(seats, 3)
    const end = Date.UTC(2027, 1, 1)
    w.billing.startClock(end)
    const before = w.dump()
    const { all } = w.db
    let crashes = 0
    for (let stopAt = 1; ; stopAt++) {
      let n = 0
      w.db.all = (query, ...args) => {
        if (/^\s*(INSERT|UPDATE)/.test(query) && ++n === stopAt) throw new Error('crash')
        return all(query, ...args)
      }
      try {
        w.db.transaction(() => w.billing.stepClock())
        break
      } catch (error) {
        expect((error as Error).message).toBe('crash')
        expect(w.dump()).toBe(before)
        crashes++
      }
    }
    w.db.all = all
    expect(crashes).toBeGreaterThan(8)
    expect(invoices()).toHaveLength(2)
    expect(audit(w)).toEqual([])
  })
  it('lets the database refuse a second invoice for one period and edits to final records', () => {
    subscribe(basic)
    expect(() => w.sqlite.exec('INSERT INTO invoices SELECT 99, customer_id, subscription_id, currency, reason, status, lines, total, credit_applied, amount_due, period_start, created_at, paid_at, 0, 0, NULL FROM invoices')).toThrow(/UNIQUE/)
    expect(() => w.sqlite.exec('UPDATE invoices SET total = 1')).toThrow(/cannot be edited/)
    expect(() => w.sqlite.exec('UPDATE ledger SET amount = 1')).toThrow(/cannot be edited/)
    expect(() => w.sqlite.exec('DELETE FROM ledger')).toThrow(/cannot be deleted/)
  })
})

describe('changing plan', () => {
  it('charges the exact difference for the rest of the period', () => {
    const { id } = subscribe(basic)
    w.moveTo(START + 21 * DAY)
    const preview = w.billing.previewChange(id, { priceId: pro, quantity: 1 })
    // 10 of 31 days left: 1000 × 10/31 = 322.58, 3100 × 10/31 = 1000
    expect(preview.lines.map((l) => l.amount)).toEqual([-323, 1000])
    expect(preview.amountDue).toBe(677)
    w.billing.changeSubscription(id, { priceId: pro, quantity: 1 })
    expect(invoices()[1]).toMatchObject({ total: 677, amountDue: 677, status: 'paid', reason: 'change', lines: preview.lines })
    w.moveTo(Date.UTC(2027, 1, 1))
    expect(invoices()[2]).toMatchObject({ total: 3100, reason: 'renewal' })
    expect(audit(w)).toEqual([])
  })
  it('turns a downgrade into credit and spends it on the next invoice', () => {
    const { id, customerId } = subscribe(seats, 5)
    w.moveTo(START + 15.5 * DAY)
    expect(w.billing.previewChange(id, { priceId: seats, quantity: 1 })).toMatchObject({ total: -1400, amountDue: 0, creditAdded: 1400 })
    w.billing.changeSubscription(id, { priceId: seats, quantity: 1 })
    expect(w.billing.customer(customerId).credit).toBe(1400)
    w.moveTo(Date.UTC(2027, 3, 1))
    expect(invoices().slice(2).map((i) => [i.total, i.creditApplied, i.amountDue, i.status])).toEqual([[700, 700, 0, 'paid'], [700, 700, 0, 'paid'], [700, 0, 700, 'paid']])
    expect(audit(w)).toEqual([])
  })
  it('costs nothing overall to change and change back at the same moment', () => {
    const { id, customerId } = subscribe(basic)
    w.moveTo(START + 10 * DAY + 12_345)
    w.billing.changeSubscription(id, { priceId: pro, quantity: 1 })
    w.billing.changeSubscription(id, { priceId: basic, quantity: 1 })
    expect(invoices()[1]!.total + invoices()[2]!.total).toBe(0)
    expect(w.billing.customer(customerId).credit).toBe(invoices()[1]!.total)
    expect(audit(w)).toEqual([])
  })
  it('starts a new period when the interval changes', () => {
    const { id } = subscribe(pro)
    w.moveTo(START + 21 * DAY)
    const sub = w.billing.changeSubscription(id, { priceId: yearly, quantity: 1 })
    expect(new Date(sub.periodEnd).toISOString().slice(0, 10)).toBe('2028-01-22')
    expect(invoices()[1]).toMatchObject({ total: 31_000 - 1000 })
    w.moveTo(sub.periodEnd)
    expect(invoices().map((i) => i.total)).toEqual([3100, 30_000, 31_000])
    expect(w.billing.subscription(id)).toMatchObject({ periodStart: sub.periodEnd, periodEnd: Date.UTC(2029, 0, 22) })
    expect(audit(w)).toEqual([])
  })
  it('is free during a trial', () => {
    const { id } = subscribe(basic, 1, 10)
    w.billing.changeSubscription(id, { priceId: pro, quantity: 1 })
    expect(invoices()).toEqual([])
    w.moveTo(START + 10 * DAY)
    expect(invoices()).toMatchObject([{ total: 3100, reason: 'start' }])
  })
  it('explains why a change is not possible', () => {
    const { id } = subscribe(basic)
    expect(code(() => w.billing.changeSubscription(id, { priceId: basic, quantity: 1 }))).toBe('no_change')
    expect(code(() => w.billing.changeSubscription(id, { priceId: pro, quantity: 2 }))).toBe('invalid_quantity')
    w.billing.archivePrice(pro)
    expect(code(() => w.billing.changeSubscription(id, { priceId: pro, quantity: 1 }))).toBe('price_archived')
    const overdue = subscribe(basic, 1, undefined, 'declined')
    expect(code(() => w.billing.changeSubscription(overdue.id, { priceId: yearly, quantity: 1 }))).toBe('not_changeable')
  })
})

describe('payments and cancelling', () => {
  it('goes overdue, recovers after the card is fixed and keeps its billing day', () => {
    const { id, customerId } = subscribe(basic)
    w.billing.setCard(customerId, 'declined')
    w.moveTo(Date.UTC(2027, 1, 1))
    expect(w.billing.subscription(id).status).toBe('past_due')
    const invoice = invoices()[1]!
    expect(w.billing.payInvoice(invoice.id)).toMatchObject({ status: 'open', payments: [{ status: 'failed' }, { status: 'failed' }] })
    w.billing.setCard(customerId, 'ok')
    expect(w.billing.payInvoice(invoice.id).status).toBe('paid')
    expect(code(() => w.billing.payInvoice(invoice.id))).toBe('already_paid')
    expect(w.billing.subscription(id)).toMatchObject({ status: 'active', periodEnd: Date.UTC(2027, 2, 1) })
    expect(audit(w)).toEqual([])
  })
  it('retries after 1, 3 and 7 days, then stops and starts fresh when paid', () => {
    const { id, customerId } = subscribe(basic)
    w.billing.setCard(customerId, 'insufficient_funds')
    w.moveTo(Date.UTC(2027, 5, 10))
    expect(w.billing.subscription(id).status).toBe('unpaid')
    expect(invoices()).toHaveLength(2)
    const day = (n: number) => Date.UTC(2027, 1, 1) + n * DAY
    expect(w.billing.invoice(invoices()[1]!.id).payments.map((p) => p.createdAt)).toEqual([day(0), day(1), day(3), day(7)])
    expect(w.billing.events({}).data.find((e) => e.type === 'subscription.unpaid')!.createdAt).toBe(day(7))
    w.billing.setCard(customerId, 'ok')
    w.billing.payInvoice(invoices()[1]!.id)
    expect(w.billing.subscription(id)).toMatchObject({ status: 'active', periodStart: Date.UTC(2027, 5, 10), periodEnd: Date.UTC(2027, 6, 10) })
    expect(invoices()).toHaveLength(3)
    expect(audit(w)).toEqual([])
  })
  it('cancels at the period end unless resumed', () => {
    const { id } = subscribe(basic)
    w.billing.cancelSubscription(id, true)
    w.billing.resumeSubscription(id)
    w.moveTo(Date.UTC(2027, 1, 2))
    expect(w.billing.subscription(id).status).toBe('active')
    w.billing.cancelSubscription(id, true)
    w.moveTo(Date.UTC(2027, 5, 1))
    expect(w.billing.subscription(id)).toMatchObject({ status: 'canceled', canceledAt: Date.UTC(2027, 2, 1) })
    expect(invoices()).toHaveLength(2)
  })
  it('never bills a trial that was cancelled', () => {
    const { id } = subscribe(basic, 1, 7)
    w.billing.cancelSubscription(id, true)
    w.moveTo(START + 60 * DAY)
    expect(w.billing.subscription(id).status).toBe('canceled')
    expect(invoices()).toEqual([])
  })
  it('keeps currencies apart in the overview', () => {
    seed(w.billing)
    expect(w.billing.overview().mrr.map((m) => m.currency).sort()).toEqual(['BDT', 'USD'])
  })
})

describe('sample workspace', () => {
  it('opens with history and a renewal that is about to fail', () => {
    seed(w.billing)
    expect(audit(w)).toEqual([])
    expect(w.billing.overview().statuses).toMatchObject({ trialing: 1, active: 5 })
    w.moveTo(w.billing.clock().now + 17 * DAY)
    expect(w.billing.overview().statuses).toMatchObject({ trialing: 0, past_due: 1 })
    expect(w.billing.events({}).data.some((e) => e.type === 'payment.failed' && e.summary.startsWith(formatMoney(9900, 'USD')))).toBe(true)
  })
})

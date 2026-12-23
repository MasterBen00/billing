import { beforeEach, describe, expect, it } from 'vitest'
import { DAY } from '../shared/limits'
import { rate } from '../shared/money'
import type { Card, CreditMethod } from '../shared/types'
import { audit, open, START } from './harness'

let w: ReturnType<typeof open>
let product: string, basic: string, seats: string, usage: string, usageYear: string
beforeEach(() => {
  w = open()
  product = w.billing.createProduct({ name: 'Plan', description: '' }).id
  const price = (amount: number, kind: 'flat' | 'seat' | 'usage' = 'flat', more: object = {}) =>
    w.billing.createPrice({ productId: product, currency: 'USD', amount, interval: 'month', kind, trialDays: 0, ...more }).id
  basic = price(1000); seats = price(700, 'seat')
  usage = price(200, 'usage', { perUnits: 1000, includedUnits: 10_000 })
  usageYear = price(5, 'usage', { interval: 'year' })
})
const subscribe = (priceId: string, more: { quantity?: number; coupon?: string; trialDays?: number; card?: Card } = {}) => {
  const { card = 'ok', ...rest } = more
  const customerId = w.billing.createCustomer({ name: 'Test', email: 'a@b.co', currency: 'USD', card }).id
  return w.billing.createSubscription({ customerId, priceId, quantity: 1, ...rest })
}
const coupon = (code: string, percentOff: number | null, amountOff: number | null = null, invoices: number | null = null) =>
  w.billing.createCoupon({ code, percentOff, amountOff, currency: amountOff === null ? null : 'USD', invoices })
const invoices = () => w.billing.invoices({}).data.reverse()
const report = (subscriptionId: string, id: string, quantity: number) => w.billing.recordUsage([{ id, subscriptionId, quantity }])
const code = (work: () => unknown) => { try { w.db.transaction(work); return 'no error' } catch (e) { return (e as { code?: string }).code } }
const month = (m: number, day = 1) => Date.UTC(2027, m, day)

describe('payment retries', () => {
  it('recovers by itself once the card works', () => {
    const { id, customerId } = subscribe(basic)
    w.billing.setCard(customerId, 'declined')
    w.moveTo(month(1) + 2 * DAY)
    expect(invoices()[1]).toMatchObject({ status: 'open', nextRetryAt: month(1) + 3 * DAY, amountOpen: 1000 })
    w.billing.setCard(customerId, 'ok')
    w.moveTo(month(1) + 3 * DAY)
    expect(invoices()[1]).toMatchObject({ status: 'paid', nextRetryAt: null, paidAt: month(1) + 3 * DAY, amountOpen: 0 })
    expect(w.billing.subscription(id)).toMatchObject({ status: 'active', periodEnd: month(2) })
    expect(audit(w)).toEqual([])
  })
  it('does not lose or gain a retry when someone tries by hand', () => {
    const { customerId } = subscribe(basic)
    w.billing.setCard(customerId, 'declined')
    w.moveTo(month(1))
    for (let i = 0; i < 5; i++) w.billing.payInvoice(invoices()[1]!.id)
    expect(invoices()[1]!.nextRetryAt).toBe(month(1) + DAY)
    w.moveTo(month(1) + 20 * DAY)
    expect(w.billing.invoice(invoices()[1]!.id).payments).toHaveLength(1 + 5 + 3)
  })
  it('retries a cancelled subscription without bringing it back', () => {
    const { id, customerId } = subscribe(basic)
    w.billing.setCard(customerId, 'declined')
    w.moveTo(month(1))
    w.billing.cancelSubscription(id, false)
    w.billing.setCard(customerId, 'ok')
    w.moveTo(month(1) + DAY)
    expect(invoices()[1]!.status).toBe('paid')
    expect(w.billing.subscription(id).status).toBe('canceled')
    expect(audit(w)).toEqual([])
  })
  it('keeps the billing day when it is paid late but inside the period', () => {
    const { id, customerId } = subscribe(basic)
    w.billing.setCard(customerId, 'declined')
    w.moveTo(month(1) + 12 * DAY)
    expect(w.billing.subscription(id).status).toBe('unpaid')
    w.billing.setCard(customerId, 'ok')
    w.billing.payInvoice(invoices()[1]!.id)
    expect(w.billing.subscription(id)).toMatchObject({ status: 'active', periodEnd: month(2) })
    w.moveTo(month(2))
    expect(invoices().map((i) => i.total)).toEqual([1000, 1000, 1000])
  })
})

describe('usage', () => {
  it('counts a repeated report once', () => {
    const { id } = subscribe(usage)
    expect(report(id, 'a', 12_000)).toEqual({ accepted: 1, duplicates: 0 })
    expect(report(id, 'a', 12_000)).toEqual({ accepted: 0, duplicates: 1 })
    expect(w.billing.recordUsage([{ id: 'b', subscriptionId: id, quantity: 500 }, { id: 'b', subscriptionId: id, quantity: 500 }, { id: 'a', subscriptionId: id, quantity: 12_000 }])).toEqual({ accepted: 1, duplicates: 2 })
    expect(w.billing.subscription(id).usage).toBe(12_500)
    w.moveTo(month(1))
    // 2,500 above the included 10,000, at 200 per 1,000.
    expect(invoices()).toMatchObject([{ reason: 'usage', total: 500, status: 'paid', lines: [{ calculation: { used: 12_500, includedUnits: 10_000 } }] }])
    // Still remembered in the next period.
    expect(report(id, 'a', 12_000)).toEqual({ accepted: 0, duplicates: 1 })
    expect(w.billing.subscription(id).usage).toBe(0)
    expect(audit(w)).toEqual([])
  })
  it('adds up several reports for one subscription in a batch', () => {
    const { id } = subscribe(usage)
    w.billing.recordUsage([1, 20, 300].map((quantity) => ({ id: `r${quantity}`, subscriptionId: id, quantity })))
    expect(w.billing.subscription(id).usage).toBe(321)
  })
  it('keeps nothing from a batch with a mistake', () => {
    const { id } = subscribe(usage)
    report(id, 'a', 5)
    const before = w.dump()
    expect(code(() => w.billing.recordUsage([{ id: 'x', subscriptionId: id, quantity: 1 }, { id: 'a', subscriptionId: id, quantity: 6 }]))).toBe('usage_mismatch')
    expect(code(() => w.billing.recordUsage([{ id: 'x', subscriptionId: id, quantity: 1 }, { id: 'y', subscriptionId: 'sub_99', quantity: 6 }]))).toBe('not_found')
    expect(code(() => w.billing.recordUsage([{ id: 'x', subscriptionId: subscribe(basic).id, quantity: 1 }]))).toBe('not_metered')
    expect(w.dump()).toBe(before)
  })
  it('is free in a trial, billed when cancelled and silent without usage', () => {
    const { id } = subscribe(usage, { trialDays: 5 })
    report(id, 'trial', 50_000)
    w.moveTo(START + 5 * DAY)
    expect(w.billing.subscription(id)).toMatchObject({ status: 'active', usage: 0 })
    w.moveTo(START + 40 * DAY)
    expect(invoices()).toEqual([])
    report(id, 'later', 11_000)
    w.billing.cancelSubscription(id, false)
    expect(invoices()).toMatchObject([{ reason: 'usage', total: 200 }])
    expect(code(() => report(id, 'after', 1))).toBe('not_running')
    expect(audit(w)).toEqual([])
  })
  it('bills what was used so far when the plan changes', () => {
    const { id } = subscribe(usage)
    report(id, 'a', 20_000)
    w.moveTo(START + 21 * DAY)
    w.billing.changeSubscription(id, { priceId: basic, quantity: 1 })
    // 10 × 200, plus 10 of 31 days of the new plan.
    expect(invoices()).toMatchObject([{ reason: 'change', total: 2000 + 323 }])
    w.billing.changeSubscription(id, { priceId: usage, quantity: 1 })
    expect(invoices()[1]!.total).toBe(-323)
    w.moveTo(month(1))
    expect(invoices()).toHaveLength(2)
    w.billing.changeSubscription(id, { priceId: usageYear, quantity: 1 })
    expect(w.billing.subscription(id)).toMatchObject({ periodStart: month(1), periodEnd: Date.UTC(2028, 1, 1) })
    expect(audit(w)).toEqual([])
  })
  it('works out rates exactly', () => {
    expect([rate(200, 2500, 1000), rate(1, 1, 2), rate(1, 1, 3), rate(100_000_000, 1_000_000_000, 1_000_000)]).toEqual([500, 1, 0, 100_000_000_000])
    expect(code(() => report(subscribe(usageYear).id, 'huge', 1_000_000_000 * 30))).toBe('limit_reached')
  })
})

describe('coupons', () => {
  it('applies to the chosen number of invoices', () => {
    coupon('HALF', 50, null, 2)
    subscribe(basic, { coupon: 'HALF' })
    w.moveTo(month(3))
    expect(invoices().map((i) => i.total)).toEqual([500, 500, 1000, 1000])
    expect(invoices()[0]!.lines.map((l) => l.amount)).toEqual([1000, -500])
    expect(audit(w)).toEqual([])
  })
  it('does not count invoices during a trial, and never goes below zero', () => {
    coupon('BIG', null, 5000, 1)
    subscribe(basic, { coupon: 'BIG', trialDays: 10 })
    w.moveTo(START + 45 * DAY)
    expect(invoices().map((i) => [i.total, i.status])).toEqual([[0, 'paid'], [1000, 'paid']])
  })
  it('gives back only what was really charged', () => {
    coupon('FREE', 100, null, 1)
    const { id, customerId } = subscribe(seats, { quantity: 10, coupon: 'FREE' })
    w.moveTo(START + DAY)
    w.billing.changeSubscription(id, { priceId: seats, quantity: 1 })
    expect(invoices().map((i) => i.total)).toEqual([0, 0])
    expect(w.billing.customer(customerId).credit).toBe(0)
    w.moveTo(month(1))
    expect(invoices()[2]!.total).toBe(700)
  })
  it('previews exactly what a change then costs', () => {
    coupon('TEN', 10)
    const { id } = subscribe(seats, { quantity: 3, coupon: 'TEN' })
    w.moveTo(START + 9 * DAY + 77)
    const preview = w.billing.previewChange(id, { priceId: seats, quantity: 8 })
    w.billing.changeSubscription(id, { priceId: seats, quantity: 8 })
    expect(invoices()[1]).toMatchObject({ total: preview.total, lines: preview.lines })
    expect(w.billing.subscription(id).nextAmount).toBe(5040)
    w.moveTo(month(1))
    expect(invoices()[2]!.total).toBe(5040)
  })
  it('counts an invoice for a change to a new period', () => {
    coupon('TWICE', 50, null, 2)
    const { id } = subscribe(basic, { coupon: 'TWICE' })
    const yearly = w.billing.createPrice({ productId: product, currency: 'USD', amount: 9000, interval: 'year', kind: 'flat', trialDays: 0 }).id
    w.billing.changeSubscription(id, { priceId: yearly, quantity: 1 })
    expect(invoices()[1]!.total).toBe(4500 - 500)
    expect(w.billing.subscription(id)).toMatchObject({ coupon: null, nextAmount: 9000 })
    w.moveTo(Date.UTC(2028, 0, 1))
    expect(invoices()[2]!.total).toBe(9000)
  })
  it('can be added, removed and archived', () => {
    const c = coupon('LATER', 25)
    coupon('TAKA', 5)
    const { id } = subscribe(basic)
    w.billing.setCoupon(id, 'LATER')
    w.billing.archiveCoupon(c.id)
    expect(code(() => w.billing.setCoupon(subscribe(basic).id, 'LATER'))).toBe('not_found')
    w.moveTo(month(1))
    w.billing.setCoupon(id, null)
    w.moveTo(month(2))
    expect(invoices().filter((i) => i.subscriptionId === id).map((i) => i.total)).toEqual([1000, 750, 1000])
    expect(code(() => coupon('TAKA', 5))).toBe('code_taken')
  })
})

describe('credit notes', () => {
  const note = (method: CreditMethod, amount: number, invoice = 0) => w.billing.createCreditNote({ invoiceId: invoices()[invoice]!.id, amount, method, reason: 'Test' })
  it('refunds and credits a paid invoice up to its total, without editing it', () => {
    const { customerId } = subscribe(basic)
    const { lines, total } = invoices()[0]!
    expect(note('refund', 300)).toMatchObject({ lines, total, status: 'paid', credited: 300, creditable: { reduce: 0, refund: 700, credit: 700 } })
    note('credit', 600)
    expect(w.billing.customer(customerId).credit).toBe(600)
    expect(code(() => note('refund', 101))).toBe('too_much')
    note('refund', 100)
    expect(code(() => note('credit', 1))).toBe('not_creditable')
    w.moveTo(month(1))
    expect(invoices()[1]).toMatchObject({ creditApplied: 600, amountDue: 400 })
    expect(audit(w)).toEqual([])
  })
  it('cannot refund the part that was paid from credit', () => {
    subscribe(basic)
    note('credit', 600)
    w.moveTo(month(1))
    expect(w.billing.invoice(invoices()[1]!.id).creditable).toEqual({ reduce: 0, refund: 400, credit: 1000 })
  })
  it('reduces an open invoice, and settles it completely when nothing is left', () => {
    const { id, customerId } = subscribe(basic)
    w.billing.setCard(customerId, 'declined')
    w.moveTo(month(1))
    expect(code(() => note('refund', 1, 1))).toBe('not_creditable')
    note('reduce', 400, 1)
    expect(invoices()[1]).toMatchObject({ status: 'open', amountOpen: 600 })
    note('reduce', 600, 1)
    expect(invoices()[1]).toMatchObject({ status: 'void', amountOpen: 0, nextRetryAt: null })
    expect(w.billing.subscription(id).status).toBe('active')
    expect(code(() => w.billing.payInvoice(invoices()[1]!.id))).toBe('voided')
    expect(audit(w)).toEqual([])
  })
  it('charges only what is left after a reduction', () => {
    const { customerId } = subscribe(basic)
    w.billing.setCard(customerId, 'declined')
    w.moveTo(month(1))
    note('reduce', 400, 1)
    w.billing.setCard(customerId, 'ok')
    w.moveTo(month(1) + DAY)
    expect(w.billing.invoice(invoices()[1]!.id).payments.at(-1)).toMatchObject({ amount: 600, status: 'succeeded' })
    expect(audit(w)).toEqual([])
  })
})

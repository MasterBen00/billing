import { describe, expect, it } from 'vitest'
import { DAY } from '../shared/limits'
import { CARDS } from '../shared/types'
import { route } from '../worker/routes'
import { seed } from '../worker/seed'
import { audit, open } from './harness'

/** Small seeded generator, so a failure can be repeated. */
function generator(seedValue: number) {
  let s = seedValue
  return (max: number) => {
    s = (s + 0x6d2b79f5) | 0
    let t = Math.imul(s ^ (s >>> 15), 1 | s)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) % max
  }
}

describe('random use of the API', () => {
  it.each(Array.from({ length: 40 }, (_, i) => i + 1))('keeps every rule, run %i', (run) => {
    const w = open(Date.UTC(2027, 0, 28 + (run % 4), 7, 13))
    seed(w.billing)
    const usage = (amount: number, interval: 'month' | 'year', perUnits: number) => w.billing.createPrice({ productId: 'prod_4', currency: 'USD', amount, interval, kind: 'usage', trialDays: 0, perUnits, includedUnits: 7 })
    usage(3, 'month', 7); usage(333, 'year', 1); usage(1, 'month', 1)
    w.billing.createCoupon({ code: 'FIXED', percentOff: null, amountOff: 1500, currency: 'USD', invoices: null })
    w.billing.createCoupon({ code: 'ALL', percentOff: 100, amountOff: null, currency: null, invoices: 2 })
    w.webhooks.add('https://example.com/hook', [])
    const pick = generator(run)
    let accepted = 0
    const post = (path: string, body: unknown = {}) => {
      const before = w.dump()
      try {
        w.db.transaction(() => route(w, { method: 'POST', path, query: {}, body }))
        accepted++
      } catch (error) {
        if (!(error as { code?: string }).code) throw error
        expect(w.dump()).toBe(before)
      }
    }
    for (let step = 0; step < 150; step++) {
      const sub = `sub_${pick(10) + 1}`
      const plan = { priceId: `price_${pick(9) + 1}`, quantity: pick(3) ? 1 : pick(20) + 1 }
      switch (pick(13)) {
        case 0: post('/customers', { name: 'R', email: 'r@r.co', currency: pick(4) ? 'USD' : 'BDT' }); break
        case 1: post('/subscriptions', { customerId: `cus_${pick(8) + 1}`, ...plan, ...(pick(2) ? {} : { coupon: ['FIXED', 'ALL', 'WELCOME20'][pick(3)] }) }); break
        case 2: case 3: post(`/subscriptions/${sub}/change`, plan); break
        case 4: if (!pick(3)) post(`/subscriptions/${sub}/cancel`, { when: pick(2) ? 'now' : 'period_end' }); else post(`/subscriptions/${sub}/resume`); break
        case 5: post(`/customers/cus_${pick(8) + 1}/card`, { card: CARDS[pick(4)] ?? 'ok' }); break
        case 6: post(`/invoices/inv_${pick(60) + 1}/pay`); break
        case 7: post(`/subscriptions/${sub}/coupon`, { code: [null, 'FIXED', 'ALL', 'WELCOME20'][pick(4)] }); break
        case 8: post('/credit-notes', { invoiceId: `inv_${pick(60) + 1}`, amount: pick(3) ? 1 + pick(3000) : 9900, method: ['reduce', 'refund', 'credit'][pick(3)], reason: 'R' }); break
        case 9: case 10: post('/usage', { data: Array.from({ length: 1 + pick(4) }, () => ({ id: `u${pick(40)}`, subscriptionId: pick(2) ? sub : 'sub_4', quantity: 1 + pick(3) })) }); break
        default: w.moveTo(w.billing.clock().now + 1 + pick(25 * DAY))
      }
      expect(audit(w), `run ${run}, step ${step}`).toEqual([])
    }
    expect(accepted).toBeGreaterThan(20)
    const n = (table: string) => (w.sqlite.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n
    // Every event since the webhook was added has exactly one delivery.
    expect(n('deliveries')).toBe((w.sqlite.prepare('SELECT COUNT(*) AS n FROM events WHERE id >= (SELECT MIN(event_id) FROM deliveries)').get() as { n: number }).n)
  })
})

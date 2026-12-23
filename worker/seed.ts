import { DAY } from '../shared/limits'
import type { Billing } from './billing'

/** How far before today the sample workspace begins, so it opens with some history. */
export const SEED_DAYS = 45

/** Fills a new workspace through the same actions the API uses. All names are invented. */
export function seed(b: Billing): void {
  const start = b.clock().now
  const moveTo = (day: number) => {
    b.startClock(start + day * DAY)
    while (b.stepClock());
  }
  const starter = b.createProduct({ name: 'Starter', description: 'For one person getting going.' })
  const team = b.createProduct({ name: 'Team', description: 'Shared workspaces, priced per seat.' })
  const scale = b.createProduct({ name: 'Scale', description: 'Higher limits and priority support.' })
  const starterUsd = b.createPrice({ productId: starter.id, currency: 'USD', amount: 1900, interval: 'month', kind: 'flat', trialDays: 0 })
  const starterBdt = b.createPrice({ productId: starter.id, currency: 'BDT', amount: 150_000, interval: 'month', kind: 'flat', trialDays: 0 })
  const teamUsd = b.createPrice({ productId: team.id, currency: 'USD', amount: 1200, interval: 'month', kind: 'seat', trialDays: 14 })
  const scaleUsd = b.createPrice({ productId: scale.id, currency: 'USD', amount: 9900, interval: 'month', kind: 'flat', trialDays: 0 })
  b.createPrice({ productId: scale.id, currency: 'USD', amount: 99_000, interval: 'year', kind: 'flat', trialDays: 0 })

  const api = b.createProduct({ name: 'API calls', description: 'Pay for what you use, after the first 10,000 calls.' })
  const calls = b.createPrice({ productId: api.id, currency: 'USD', amount: 200, interval: 'month', kind: 'usage', trialDays: 0, perUnits: 1000, includedUnits: 10_000 })
  b.createCoupon({ code: 'WELCOME20', percentOff: 20, amountOff: null, currency: null, invoices: 3 })

  const harbor = b.createCustomer({ name: 'Harbor Books', email: 'accounts@harborbooks.example', currency: 'USD', card: 'ok' })
  b.createSubscription({ customerId: harbor.id, priceId: scaleUsd.id, quantity: 1 })
  moveTo(4)
  const padma = b.createCustomer({ name: 'Padma Courier', email: 'billing@padmacourier.example', currency: 'BDT', card: 'ok' })
  b.createSubscription({ customerId: padma.id, priceId: starterBdt.id, quantity: 1 })
  moveTo(9)
  const orbit = b.createCustomer({ name: 'Orbit Analytics', email: 'finance@orbit.example', currency: 'USD', card: 'ok' })
  const orbitSub = b.createSubscription({ customerId: orbit.id, priceId: teamUsd.id, quantity: 6, trialDays: 0 })
  const orbitCalls = b.createSubscription({ customerId: orbit.id, priceId: calls.id, quantity: 1 })
  b.recordUsage([{ id: 'calls-week-1', subscriptionId: orbitCalls.id, quantity: 18_400 }])
  moveTo(24)
  b.changeSubscription(orbitSub.id, { priceId: teamUsd.id, quantity: 9 })
  b.recordUsage([{ id: 'calls-week-2', subscriptionId: orbitCalls.id, quantity: 21_250 }])
  moveTo(36)
  const lumen = b.createCustomer({ name: 'Lumen Studio', email: 'hello@lumenstudio.example', currency: 'USD', card: 'ok' })
  b.createSubscription({ customerId: lumen.id, priceId: teamUsd.id, quantity: 4, coupon: 'WELCOME20' })
  moveTo(40)
  const fern = b.createCustomer({ name: 'Fern & Clay', email: 'studio@fernclay.example', currency: 'USD', card: 'ok' })
  b.createSubscription({ customerId: fern.id, priceId: starterUsd.id, quantity: 1 })
  moveTo(SEED_DAYS)
  b.recordUsage([{ id: 'calls-week-5', subscriptionId: orbitCalls.id, quantity: 14_800 }])
  const [first] = b.invoices({ customerId: padma.id }).data.slice(-1)
  b.createCreditNote({ invoiceId: first!.id, amount: 25_000, method: 'credit', reason: 'Service was down for a day' })
  // Their next renewal fails, so there is something to fix after moving the clock.
  b.setCard(harbor.id, 'declined')
}

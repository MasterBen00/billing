import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HOUR, LIMITS } from '../shared/limits'
import { demo, request, SITE, start, workspaceEntry, type Headers } from './cloudflare'

beforeEach(start)
afterEach(() => { vi.useRealTimers() })

async function open(customerId = 'cus_3') {
  const { key, session } = await demo()
  const link = async (id: string, extra: object = {}) => {
    const res = await request('POST', '/v1/portal-sessions', key, { customerId: id, ...extra })
    expect(res.status).toBe(201)
    expect(res.body.url).toMatch(new RegExp(`^${SITE}/portal#[0-9a-f]{20}_[0-9a-f]{48}$`))
    return { Authorization: `Bearer ${res.body.url.split('#')[1]}` } as Headers
  }
  return { key, session, link, who: await link(customerId) }
}

describe('customer portal', () => {
  it('shows one customer their own billing and nothing internal', async () => {
    const { link } = await open()
    const { status, body } = await request('GET', '/api/portal', await link('cus_3', { returnUrl: 'https://shop.example/account' }))
    expect(status).toBe(200)
    expect(body).toMatchObject({ business: 'Ledgerline demo', returnUrl: 'https://shop.example/account', customer: { name: 'Orbit Analytics' } })
    expect(body.subscriptions.every((s: any) => s.customerId === 'cus_3')).toBe(true)
    expect(body.invoices.length).toBeGreaterThan(0)
    expect(body.invoices.every((i: any) => i.customerId === 'cus_3')).toBe(true)
    expect(body.prices.every((p: any) => p.currency === 'USD' && p.active)).toBe(true)
    const invoice = (await request('GET', `/api/portal/invoices/${body.invoices[0].id}`, await link('cus_3'))).body
    expect(invoice.lines.length).toBeGreaterThan(0)
    expect(invoice).not.toHaveProperty('ledger')
    expect(invoice).not.toHaveProperty('creditable')
  })
  it('lets them change seats, card and cancel only at the period end, and logs it as the customer', async () => {
    const { key, session, who } = await open()
    const team = (await request('GET', '/v1/subscriptions?customerId=cus_3', key)).body.data.find((s: any) => s.price.kind === 'seat')
    const plan = { priceId: team.price.id, quantity: 12 }
    const preview = await request('POST', `/api/portal/subscriptions/${team.id}/preview`, who, plan)
    expect(preview.body.amountDue).toBeGreaterThan(0)
    expect((await request('POST', `/api/portal/subscriptions/${team.id}/change`, who, plan)).body.quantity).toBe(12)
    expect((await request('POST', `/api/portal/subscriptions/${team.id}/cancel`, who, { when: 'now' })).body).toMatchObject({ status: 'active', cancelAtPeriodEnd: true })
    expect((await request('POST', `/api/portal/subscriptions/${team.id}/resume`, who)).body.cancelAtPeriodEnd).toBe(false)
    expect((await request('POST', '/api/portal/card', who, { card: 'declined' })).body.card).toBe('declined')
    const log = (await request('GET', '/api/audit', session)).body.data
    expect(log.slice(0, 4).every((e: any) => e.actor === 'Customer Orbit Analytics')).toBe(true)
    expect(log.at(-1)).toMatchObject({ action: 'Created the API key Test' })
    expect(log.at(-2)).toMatchObject({ action: 'Opened a customer portal', objectId: 'cus_3' })
  })
  it('never reaches another customer or anything else in the workspace', async () => {
    const { key, who } = await open()
    const others = (await request('GET', '/v1/subscriptions', key)).body.data.filter((s: any) => s.customerId !== 'cus_3')
    const invoice = (await request('GET', '/v1/invoices', key)).body.data.find((i: any) => i.customerId !== 'cus_3')
    const tries: [string, string, unknown?][] = [
      ...others.flatMap((s: any) => ['preview', 'change', 'cancel', 'resume'].map((a) => ['POST', `/subscriptions/${s.id}/${a}`, { priceId: 'price_1', quantity: 1 }] as [string, string, unknown])),
      ['GET', `/invoices/${invoice.id}`], ['POST', `/invoices/${invoice.id}/pay`], ['GET', '/subscriptions/sub_1'], ['POST', '/subscriptions/sub_1/coupon', { code: null }],
      ['GET', '/customers'], ['POST', '/clock/advance', { by: 'day' }], ['POST', '/customers/cus_1/card', { card: 'ok' }], ['DELETE', '/card'], ['GET', '/subscriptions/sub_999/preview'],
    ]
    for (const [method, path, body] of tries) expect([path, (await request(method, `/api/portal${path}`, who, body)).status]).toEqual([path, 404])
    // The link is not a key, and a key is not a link.
    expect((await request('GET', '/v1/customers', who)).status).toBe(401)
    expect((await request('GET', '/api/portal', key)).status).toBe(401)
  })
  it('stops working after an hour, and old links make room for new ones', async () => {
    const { link, who } = await open()
    vi.useFakeTimers({ now: Date.now() + HOUR - 1000, toFake: ['Date'] })
    expect((await request('GET', '/api/portal', who)).status).toBe(200)
    const newer = await link('cus_1')
    vi.setSystemTime(Date.now() + 2000)
    expect((await request('GET', '/api/portal', who)).body.error.code).toBe('link_expired')
    for (let i = 0; i < LIMITS.portalSessions; i++) { vi.setSystemTime(Date.now() + 1); await link('cus_2') }
    expect((await request('GET', '/api/portal', newer)).status).toBe(401)
  })
  it.each(['javascript:alert(1)', 'http://shop.example', 'https://a:b@shop.example', 'nonsense'])('refuses the return address %s', async (returnUrl) => {
    const { key } = await open()
    expect((await request('POST', '/v1/portal-sessions', key, { customerId: 'cus_1', returnUrl })).status).toBe(400)
  })
  it('works in a workspace made before the portal existed', async () => {
    const { key } = await demo()
    const { object } = workspaceEntry()
    object.ctx.storage.sql.exec('DROP TABLE portal_sessions')
    object.upgraded = false
    expect((await request('POST', '/v1/portal-sessions', key, { customerId: 'cus_1' })).status).toBe(201)
  })
})

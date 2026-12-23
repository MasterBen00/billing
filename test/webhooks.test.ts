import { sign } from '../worker/webhooks'
import { createHmac } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LIMITS } from '../shared/limits'
import { demo, person, request, start, workspaceEntry } from './cloudflare'
import { audit, open } from './harness'

const webhookModule: string = '../worker/webhooks'
const { urlProblem } = await import(/* @vite-ignore */ webhookModule)
const MINUTE = 60_000
const T0 = Date.UTC(2027, 0, 10, 9)
const HOOK = 'https://hooks.example.com/ledgerline'

interface Sent { at: number; url: string; init: RequestInit & { headers: Record<string, string>; body: string } }
let sent: Sent[]
let receiver: () => Response | Promise<Response>
beforeEach(() => {
  start()
  sent = []
  receiver = () => new Response('ok')
  vi.useFakeTimers({ now: T0, toFake: ['Date'] })
  vi.stubGlobal('fetch', async (url: string, init: Sent['init']) => { sent.push({ at: Date.now(), url, init }); return receiver() })
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

/** Lets real time pass, running the alarm whenever it is due. */
async function pass(until: number) {
  const entry = workspaceEntry()
  while (entry.alarm !== null && entry.alarm <= until) {
    vi.setSystemTime(Math.max(Date.now(), entry.alarm))
    entry.alarm = null
    await entry.object.alarm()
  }
  vi.setSystemTime(until)
}
async function setup(types: string[] = []) {
  const { session, key } = await demo()
  const { body: hook, status } = await request('POST', '/v1/webhook-endpoints', key, { url: HOOK, types })
  expect(status).toBe(201)
  const deliveries = async () => (await request('GET', '/v1/deliveries', key)).body.data as any[]
  return { session, key, hook, deliveries }
}

describe('delivery', () => {
  it('reaches a receiver that was down for an hour with every event, once each', async () => {
    const { key, deliveries } = await setup()
    receiver = () => { if (Date.now() < T0 + 60 * MINUTE) throw new TypeError('refused'); return new Response('ok') }
    await request('POST', '/v1/clock/advance', key, { by: 'month' })
    await pass(T0 + 30 * MINUTE)
    await request('POST', '/v1/customers', key, person)
    const events = (await request('GET', '/v1/events', key)).body.data
    const waiting = await deliveries()
    expect(waiting.length).toBeGreaterThan(10)
    expect(waiting.every((d) => d.status === 'pending')).toBe(true)

    await pass(T0 + 4 * 60 * MINUTE)
    const done = await deliveries()
    expect(done.every((d) => d.status === 'delivered')).toBe(true)
    const received = sent.filter((s) => s.at >= T0 + 60 * MINUTE).map((s) => s.init.headers['Ledgerline-Event-Id'])
    expect(new Set(received).size).toBe(received.length)
    expect([...received].sort()).toEqual(events.slice(0, done.length).map((e: any) => e.id).sort())
  })
  it('waits 1, 5, 30, 120 and 720 minutes, then gives up until it is resent', async () => {
    const { key, deliveries } = await setup(['customer.created'])
    receiver = () => new Response('no', { status: 500 })
    await request('POST', '/v1/customers', key, person)
    await pass(T0 + 23 * 60 * MINUTE)
    expect(sent.map((s) => (s.at - T0) / MINUTE)).toEqual([0, 1, 6, 36, 156, 876])
    const [failed] = await deliveries()
    expect(failed).toMatchObject({ status: 'failed', nextAt: null, attempts: Array(6).fill({ status: 500 }).map((a) => expect.objectContaining(a)) })

    receiver = () => new Response(null, { status: 204 })
    expect((await request('POST', `/v1/deliveries/${failed.id}/resend`, key)).body.status).toBe('pending')
    await pass(Date.now())
    expect((await deliveries())[0]).toMatchObject({ status: 'delivered', attempts: { length: 7 } })
    expect(sent.at(-1)!.init.body).toBe(sent[0]!.init.body)
  })
  it('signs the time and the exact body', async () => {
    const { key, hook } = await setup(['customer.created'])
    await request('POST', '/v1/customers', key, person)
    await pass(Date.now())
    const { headers, body, redirect, signal } = sent[0]!.init
    const [, t, v1] = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(headers['Ledgerline-Signature']!)!
    expect(Number(t)).toBe(T0 / 1000)
    expect(createHmac('sha256', hook.secret).update(`${t}.${body}`).digest('hex')).toBe(v1)
    expect(JSON.parse(body)).toMatchObject({ id: headers['Ledgerline-Event-Id'], type: 'customer.created', summary: expect.stringContaining('New') })
    expect(redirect).toBe('manual')
    expect(signal).toBeInstanceOf(AbortSignal)
    expect(JSON.stringify((await request('GET', '/v1/webhook-endpoints', key)).body)).not.toContain(hook.secret)
  })
  it('sends only the chosen events, and nothing while off or after removal', async () => {
    const { key, hook, deliveries } = await setup(['customer.card_updated'])
    await request('POST', '/v1/customers', key, person)
    await request('POST', `/v1/webhook-endpoints/${hook.id}/disable`, key)
    await request('POST', '/v1/customers/cus_1/card', key, { card: 'ok' })
    await pass(Date.now())
    expect(sent).toEqual([])
    await request('POST', `/v1/webhook-endpoints/${hook.id}/enable`, key)
    receiver = () => Response.redirect('https://elsewhere.example', 302)
    await request('POST', '/v1/customers/cus_1/card', key, { card: 'declined' })
    await pass(Date.now())
    expect(sent).toHaveLength(1)
    expect((await deliveries())[0].attempts[0]).toMatchObject({ status: 302, error: expect.stringContaining('redirect') })
    await request('DELETE', `/v1/webhook-endpoints/${hook.id}`, key)
    await pass(T0 + 20 * 60 * MINUTE)
    expect(sent).toHaveLength(1)
    expect((await deliveries())[0]).toMatchObject({ status: 'failed', nextAt: null })
    expect((await request('POST', `/v1/deliveries/${(await deliveries())[0].id}/resend`, key)).status).toBe(409)
  })
  it('stops at the daily limit and carries on the next day', async () => {
    const w = open(T0)
    let now = T0
    const { Webhooks } = await import(/* @vite-ignore */ webhookModule)
    const hooks = new Webhooks(w.db, () => now)
    hooks.add(HOOK, [])
    w.sqlite.exec(`UPDATE workspace SET sends = ${LIMITS.demoSends - 1}, sends_day = ${Math.floor(now / 86_400_000)}`)
    for (let i = 0; i < 3; i++) w.billing.createCustomer({ name: 'C', email: 'c@c.co', currency: 'USD', card: 'ok' })
    for (const e of w.sqlite.prepare('SELECT id FROM events').all() as { id: number }[]) hooks.enqueue(e.id, 'customer.created')
    const [first, ...others] = hooks.due(20)
    expect(others).toEqual([])
    hooks.finish(first.id, { at: now, status: 200, error: null, ms: 1 })
    expect(hooks.due(20)).toEqual([])
    now = hooks.nextAt()
    expect(new Date(now).toISOString()).toBe('2027-01-11T00:00:00.000Z')
    expect(hooks.due(20).length).toBeGreaterThan(0)
    expect(audit(w)).toEqual([])
  })
  it('keeps an event and its delivery together when a change fails', async () => {
    const w = open()
    w.webhooks.add(HOOK, [])
    const before = w.dump()
    const { all } = w.db
    w.db.all = (query, ...args) => { if (query.includes('INSERT INTO deliveries')) throw new Error('crash'); return all(query, ...args) }
    expect(() => w.db.transaction(() => w.billing.createCustomer({ name: 'C', email: 'c@c.co', currency: 'USD', card: 'ok' }))).toThrow('crash')
    w.db.all = all
    expect(w.dump()).toBe(before)
  })
})

describe('addresses', () => {
  it.each(['https://example.com/hook', 'https://a.b.example.co.uk/x?y=1', 'https://ledgerline.workers.dev/'])('allows %s', (url) => expect(urlProblem(url)).toBeNull())
  it.each([
    'http://example.com', 'https://localhost/x', 'https://127.0.0.1/', 'https://10.0.0.1', 'https://2130706433/', 'https://0x7f.1/', 'https://[::1]/', 'https://[::ffff:10.0.0.1]/', 'https://169.254.169.254/latest',
    'https://printer.local', 'https://db.internal/', 'https://localhost./', 'https://intranet/', 'https://user:pass@example.com', 'https://example.com:8080/', 'ftp://example.com', 'not a url', 'https://127.0.0.1.', 'https://foo.localhost',
  ])('refuses %s', (url) => expect(urlProblem(url)).toBeTruthy())
})

/** The same values are in WebhookTest of the Java library, ledgerline-spring-boot-starter. */
it('signs the way the Java starter checks', async () => {
  expect(await sign('whsec_shared', 1_800_000_000, '{"id":"evt_1","summary":"৳99"}')).toBe('t=1800000000,v1=00f6cf576341161a4ee681fd6d92d06f4a9a602693463791a91f9a80f39dcdc7')
})

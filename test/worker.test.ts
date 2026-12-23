import { DatabaseSync } from 'node:sqlite'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { LIMITS } from '../shared/limits'

vi.mock('cloudflare:workers', () => ({ DurableObject: class { constructor(public ctx: unknown, public env: unknown) {} } }))
// The Worker is type-checked by its own tsconfig; these paths keep its global types out of this one.
const workspaceModule: string = '../worker/workspace'
const indexModule: string = '../worker/index'
const { Workspace, Allowance } = await import(/* @vite-ignore */ workspaceModule)
const { default: app } = await import(/* @vite-ignore */ indexModule)

const SITE = 'https://ledgerline.test'
let env: Record<string, unknown>
let objects: Map<string, { object: any; alarm: number | null; wipe(): void }>

/** Real classes on in-memory SQLite, created on first use like Durable Objects. */
function namespace(Class: any) {
  return {
    getByName(name: string) {
      const id = `${Class.name}:${name}`
      if (!objects.has(id)) {
        let sqlite = new DatabaseSync(':memory:')
        const entry = { object: null as any, alarm: null as number | null, wipe() { sqlite = new DatabaseSync(':memory:') } }
        const exec = (query: string, ...args: (string | number | null)[]) => {
          if (query.trim().split(';').length > 2) { sqlite.exec(query); return { toArray: () => [], rowsWritten: 0 } }
          const rows = sqlite.prepare(query).all(...args)
          return { toArray: () => rows, rowsWritten: /^\s*(INSERT|UPDATE|DELETE)/.test(query) ? 1 : 0 }
        }
        const storage = {
          sql: { exec },
          setAlarm: async (at: number) => { entry.alarm = at }, deleteAlarm: async () => { entry.alarm = null }, deleteAll: async () => entry.wipe(),
          transactionSync(work: () => unknown) {
            sqlite.exec('BEGIN')
            try { const v = work(); sqlite.exec('COMMIT'); return v } catch (e) { sqlite.exec('ROLLBACK'); throw e }
          },
        }
        entry.object = new Class({ storage }, env)
        objects.set(id, entry)
      }
      return objects.get(id)!.object
    },
  }
}

beforeEach(() => {
  objects = new Map()
  env = { DEMO_LIMITER: { limit: async () => ({ success: true }) }, API_LIMITER: { limit: async () => ({ success: true }) } }
  env.WORKSPACE = namespace(Workspace)
  env.ALLOWANCE = namespace(Allowance)
})

type Headers = Record<string, string>
const request = async (method: string, path: string, headers: Headers = {}, body?: unknown) => {
  const res: Response = await app.request(SITE + path, { method, headers, ...(body === undefined ? {} : { body: typeof body === 'string' ? body : JSON.stringify(body) }) }, env)
  return { status: res.status, body: await res.json() as any, cookie: res.headers.get('Set-Cookie') }
}
async function demo() {
  const { cookie, status } = await request('POST', '/api/demo', { Origin: SITE })
  expect(status).toBe(201)
  expect(cookie).toMatch(/^__Host-ledgerline=.*HttpOnly; SameSite=Lax; Secure$/)
  const session = { Cookie: cookie!.split(';')[0]!, Origin: SITE }
  const { body } = await request('POST', '/api/keys', session, { name: 'Test' })
  return { session, key: { Authorization: `Bearer ${body.key}` }, secret: body.key as string }
}
const person = { name: 'New', email: 'new@example.com', currency: 'USD' }

describe('access', () => {
  it('refuses missing, wrong and removed keys', async () => {
    const { session, key, secret } = await demo()
    expect((await request('GET', '/v1/overview')).status).toBe(401)
    expect((await request('GET', '/v1/overview', { Authorization: `Bearer ${secret.slice(0, -1)}${secret.endsWith('0') ? '1' : '0'}` })).status).toBe(401)
    expect((await request('GET', '/v1/overview', key)).status).toBe(200)
    expect((await request('DELETE', '/api/keys/key_1', session)).status).toBe(200)
    expect((await request('GET', '/v1/overview', key)).status).toBe(401)
  })
  it('never lets one workspace use another', async () => {
    const a = await demo()
    const b = await demo()
    await request('POST', '/v1/customers', a.key, { ...person, name: 'Only in A' })
    expect(JSON.stringify((await request('GET', '/v1/customers', b.key)).body)).not.toContain('Only in A')
    // A's secret with B's workspace id.
    const mixed = `sk_test_${b.secret.split('_')[2]}_${a.secret.split('_')[3]}`
    expect((await request('GET', '/v1/customers', { Authorization: `Bearer ${mixed}` })).status).toBe(401)
  })
  it('stores no secret and shows a key only once', async () => {
    const { session, secret } = await demo()
    const { body } = await request('GET', '/api/keys', session)
    expect(body.data).toEqual([{ id: 'key_1', name: 'Test', lastFour: secret.slice(-4), createdAt: expect.any(Number) }])
  })
  it('refuses session changes from other sites and key management with an API key', async () => {
    const { session, key } = await demo()
    expect((await request('POST', '/v1/customers', { ...session, Origin: 'https://evil.test' }, person)).status).toBe(403)
    expect((await request('POST', '/v1/customers', { Cookie: session.Cookie }, person)).status).toBe(403)
    expect((await request('GET', '/api/keys', key)).status).toBe(401)
    expect((await request('POST', '/api/demo')).status).toBe(403)
  })
  it('ends for good after deletion or a day', async () => {
    const { session } = await demo()
    expect((await request('DELETE', '/api/demo', session)).status).toBe(200)
    expect((await request('GET', '/v1/overview', session)).status).toBe(401)

    const { key } = await demo()
    const entry = [...objects.values()].filter((o) => o.object instanceof Workspace).at(-1)!
    vi.useFakeTimers({ now: entry.alarm! })
    await entry.object.alarm()
    vi.useRealTimers()
    expect((await request('GET', '/v1/overview', key)).status).toBe(401)
  })
})

describe('requests', () => {
  it('answers a repeated request once', async () => {
    const { key } = await demo()
    const headers = { ...key, 'Idempotency-Key': 'order-1' }
    const [first, second] = await Promise.all([request('POST', '/v1/customers', headers, person), request('POST', '/v1/customers', headers, person)])
    expect(first.status).toBe(201)
    expect(second.body).toEqual(first.body)
    expect((await request('GET', '/v1/customers', key)).body.data.filter((c: any) => c.name === 'New')).toHaveLength(1)
    expect(await request('POST', '/v1/customers', headers, { ...person, name: 'Else' })).toMatchObject({ status: 409, body: { error: { code: 'idempotency_mismatch' } } })
    expect((await request('POST', '/v1/products', headers, { name: 'P' })).status).toBe(409)
  })
  it('does not remember a failed request', async () => {
    const { key } = await demo()
    const headers = { ...key, 'Idempotency-Key': 'retry' }
    expect((await request('POST', '/v1/customers/cus_99/card', headers, { card: 'ok' })).status).toBe(404)
    expect((await request('POST', '/v1/customers', headers, person)).status).toBe(201)
  })
  it.each([
    ['/v1/customers', '{'], ['/v1/customers', []], ['/v1/customers', { ...person, email: 'x' }], ['/v1/customers', { ...person, card: '4242424242424242' }],
    ['/v1/customers', { ...person, extra: 1 }], ['/v1/prices', { productId: 'prod_1', currency: 'USD', amount: 9.5, interval: 'month' }],
    ['/v1/prices', { productId: 'prod_1', currency: 'USD', amount: -1, interval: 'month' }], ['/v1/subscriptions', { customerId: 'cus_1', priceId: 'price_1', quantity: 0 }],
    ['/v1/clock/advance', {}], ['/v1/clock/advance', { to: 'soon' }], ['/v1/clock/advance', { to: '2001-01-01T00:00:00Z' }],
  ])('explains invalid input to %s: %j', async (path, body) => {
    const { key } = await demo()
    const res = await request('POST', path, key, body)
    expect(res.status).toBe(400)
    expect(res.body.error.message).toBeTruthy()
  })
  it('answers unknown addresses and methods', async () => {
    const { key } = await demo()
    expect((await request('GET', '/v1/nothing', key)).status).toBe(404)
    expect((await request('DELETE', '/v1/customers', key)).status).toBe(405)
    expect((await request('POST', '/v1/customers', key, 'x'.repeat(LIMITS.bodyBytes + 1))).status).toBe(413)
  })
})

describe('clock and limits', () => {
  it('finishes a long move through the alarm and refuses changes meanwhile', async () => {
    const { key } = await demo()
    const entry = [...objects.values()].find((o) => o.object instanceof Workspace)!
    const started = await request('POST', '/v1/clock/advance', key, { to: new Date(Date.now() + 360 * 86_400_000).toISOString() })
    expect(started.body.target).not.toBeNull()
    expect((await request('POST', '/v1/customers', key, person)).body.error.code).toBe('clock_moving')
    for (let i = 0; i < 10 && (await request('GET', '/v1/clock', key)).body.target !== null; i++) await entry.object.alarm()
    expect((await request('GET', '/v1/clock', key)).body.target).toBeNull()
    expect(entry.alarm).toBeGreaterThan(Date.now())
    expect((await request('POST', '/v1/customers', key, person)).status).toBe(201)
  })
  it('stops cleanly when the shared daily allowance is used up', async () => {
    const { key } = await demo()
    await (env.ALLOWANCE as any).getByName('all').reserve(Math.floor(Date.now() / 86_400_000), LIMITS.dailyRows - LIMITS.demoRows - 3 * LIMITS.leaseRows)
    const entry = [...objects.values()].find((o) => o.object instanceof Workspace)!
    await request('POST', '/v1/clock/advance', key, { by: 'month' })
    let last = 201
    for (let i = 0; i < 400 && last < 400; i++) {
      last = (await request('POST', '/v1/customers/cus_1/card', key, { card: i % 2 ? 'ok' : 'declined' })).status
    }
    expect(last).toBe(429)
    expect((await request('GET', '/v1/clock', key)).body.target).toBeNull()
    expect((await request('GET', '/v1/overview', key)).status).toBe(200)
    expect((await request('POST', '/api/demo', { Origin: SITE })).body.error.code).toBe('daily_limit')
    expect(entry.alarm).toBeGreaterThan(Date.now())
  })
})

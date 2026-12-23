import { pbkdf2Sync } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DAY, LIMITS } from '../shared/limits'
import { demo, env, person, PasswordHasher, request, SITE, start, workspaceEntry, type Headers } from './cloudflare'

beforeEach(start)
afterEach(() => { vi.useRealTimers() })
const PASSWORD = 'four quite random words'
const cookieOf = (cookie: string | null) => cookie!.split(';')[0]!

async function account(username: string): Promise<Headers> {
  const res = await request('POST', '/api/accounts', { Origin: SITE, 'CF-Connecting-IP': username }, { username, password: PASSWORD })
  expect(res.status).toBe(201)
  expect(res.cookie).toMatch(/^__Host-ledgerline-account=[0-9a-f]{64}; Path=\/; Max-Age=2592000; HttpOnly; SameSite=Lax; Secure$/)
  return { Cookie: cookieOf(res.cookie), Origin: SITE }
}
async function team() {
  const owner = await account('Olga')
  const { body } = await request('POST', '/api/workspaces', owner, { name: 'Acme', sample: true })
  const inside = (who: Headers) => ({ ...who, 'Ledgerline-Workspace': body.id as string })
  const join = async (name: string, role: string) => {
    const who = await account(name)
    const invite = await request('POST', '/api/team/invites', inside(owner), { role })
    expect(invite.status).toBe(201)
    expect((await request('POST', '/api/invites/read', { Origin: SITE }, { token: invite.body.token })).body).toEqual({ name: 'Acme', role })
    expect((await request('POST', '/api/invites/accept', who, { token: invite.body.token })).status).toBe(200)
    return { who: inside(who), token: invite.body.token as string }
  }
  return { owner: inside(owner), id: body.id as string, inside, join }
}

describe('accounts', () => {
  it('signs up, out and in again', async () => {
    const session = await account('Rafi_1')
    expect((await request('GET', '/api/me', session)).body).toMatchObject({ account: { username: 'Rafi_1' }, workspaces: [], demo: false })
    await request('DELETE', '/api/session', session)
    expect((await request('GET', '/api/me', session)).body.account).toBeNull()
    expect((await request('POST', '/api/session', { Origin: SITE }, { username: 'rafi_1', password: PASSWORD })).status).toBe(200)
    expect((await request('POST', '/api/accounts', { Origin: SITE }, { username: 'RAFI_1', password: PASSWORD })).body.error.code).toBe('username_taken')
  })
  it('gives the same answer for a wrong password and an unknown name, and slows guessing', async () => {
    await account('rafi')
    const attempt = (username: string, password: string, ip: string) => request('POST', '/api/session', { Origin: SITE, 'CF-Connecting-IP': ip }, { username, password })
    const wrong = await attempt('rafi', 'x', '1')
    expect(wrong).toMatchObject({ status: 401, cookie: null })
    expect((await attempt('nobody', 'x', '1')).body).toEqual(wrong.body)
    for (let i = 0; i < 9; i++) await attempt('rafi', 'x', `ip${i}`)
    expect((await attempt('rafi', PASSWORD, 'new')).status).toBe(429)
    vi.useFakeTimers({ now: Date.now() + 16 * 60_000, toFake: ['Date'] })
    expect((await attempt('rafi', PASSWORD, 'new')).status).toBe(200)
  })
  it('refuses weak sign-ups and requests from other sites', async () => {
    for (const [username, password] of [['ab', PASSWORD], ['a b c', PASSWORD], ['fine', 'short'], ['fine', 'x'.repeat(129)]]) {
      expect((await request('POST', '/api/accounts', { Origin: SITE }, { username, password })).status).toBe(400)
    }
    expect((await request('POST', '/api/accounts', { Origin: 'https://evil.test' }, { username: 'fine', password: PASSWORD })).status).toBe(403)
    expect((await request('POST', '/api/session', {}, { username: 'fine', password: PASSWORD })).status).toBe(403)
  })
  it('changes the password and ends the other sessions', async () => {
    const one = await account('rafi')
    const two = { Origin: SITE, Cookie: cookieOf((await request('POST', '/api/session', { Origin: SITE }, { username: 'rafi', password: PASSWORD })).cookie) }
    expect((await request('POST', '/api/account/password', one, { current: 'wrong', next: 'another fine password' })).status).toBe(403)
    expect((await request('POST', '/api/account/password', one, { current: PASSWORD, next: 'another fine password' })).status).toBe(200)
    expect((await request('GET', '/api/me', one)).body.account).not.toBeNull()
    expect((await request('GET', '/api/me', two)).body.account).toBeNull()
    expect((await request('POST', '/api/session', { Origin: SITE }, { username: 'rafi', password: PASSWORD })).status).toBe(401)
  })
  it('hashes passwords with real PBKDF2-SHA256', async () => {
    const hash = await new PasswordHasher({}, env).hash('påss word', '000102030405060708090a0b0c0d0e0f')
    expect(hash).toBe(pbkdf2Sync('påss word', Buffer.from('000102030405060708090a0b0c0d0e0f', 'hex'), 600_000, 32, 'sha256').toString('hex'))
  })
})

describe('teams and roles', () => {
  it('lets each role do only what it should', async () => {
    const { owner, id, join } = await team()
    const { who: developer } = await join('Dev', 'developer')
    const { who: viewer } = await join('Vera', 'viewer')
    const status = async (who: Headers, method: string, path: string, body?: unknown) => (await request(method, path, who, body)).status
    const table: [method: string, path: string, body: unknown, owner: number, developer: number, viewer: number][] = [
      ['GET', '/v1/customers', undefined, 200, 200, 200],
      ['GET', '/api/keys', undefined, 200, 200, 200],
      ['GET', '/api/audit', undefined, 200, 200, 200],
      ['GET', '/api/team', undefined, 200, 200, 200],
      ['POST', '/v1/subscriptions/sub_1/preview', { priceId: 'price_5', quantity: 1 }, 200, 200, 200],
      ['POST', '/v1/customers', person, 201, 201, 403],
      ['POST', '/v1/webhook-endpoints', { url: 'https://example.com' }, 201, 201, 403],
      ['POST', '/v1/clock/advance', { by: 'day' }, 200, 200, 403],
      ['POST', '/api/keys', { name: 'K' }, 201, 201, 403],
      ['POST', '/api/workspace', { name: 'New name' }, 200, 403, 403],
      ['POST', '/api/team/invites', { role: 'viewer' }, 201, 403, 403],
      ['DELETE', '/api/workspace', undefined, 0, 403, 403],
    ]
    for (const [method, path, body, o, d, v] of table) {
      const label = `${method} ${path}`
      expect([label, await status(viewer, method, path, body)]).toEqual([label, v])
      expect([label, await status(developer, method, path, body)]).toEqual([label, d])
      if (o) expect([label, await status(owner, method, path, body)]).toEqual([label, o])
    }
    expect((await request('GET', '/api/me', owner)).body.workspaces).toEqual([{ id, name: 'New name', role: 'owner' }])
    expect((await request('GET', '/v1/clock', owner)).body).toMatchObject({ name: 'New name', saved: true })
    expect((await request('GET', '/api/team', developer)).body.invites).toEqual([])
  })
  it('never lets anyone outside the team in', async () => {
    const { owner, id, inside } = await team()
    // Having a workspace of their own must not help.
    const other = await account('Stranger')
    expect((await request('POST', '/api/workspaces', other, { name: 'Other' })).status).toBe(201)
    const stranger = inside(other)
    const visitor = await demo()
    for (const who of [stranger, { Origin: SITE, 'Ledgerline-Workspace': id }, { ...visitor.session, 'Ledgerline-Workspace': id }]) {
      for (const [method, path] of [['GET', '/v1/customers'], ['POST', '/v1/customers'], ['GET', '/api/keys'], ['GET', '/api/team'], ['GET', '/api/audit'], ['DELETE', '/api/workspace']] as const) {
        expect((await request(method, path, who, method === 'POST' ? person : undefined)).status).toBe(401)
      }
    }
    const asMember = await workspaceEntry().object.call({ method: 'GET', path: '/customers', query: {}, body: {}, caller: { via: 'member', username: 'x', role: 'owner' } })
    expect(asMember.status).toBe(401)
    // A demo has no team, and a team cookie from another site changes nothing.
    expect((await request('GET', '/api/team', visitor.session)).status).toBe(409)
    expect((await request('POST', '/v1/customers', { ...owner, Origin: 'https://evil.test' }, person)).status).toBe(403)
  })
  it('uses an invitation once, and stops access the moment someone is removed', async () => {
    const { owner, join, inside } = await team()
    const { who, token } = await join('Dev', 'developer')
    expect((await request('POST', '/api/invites/accept', inside(await account('Late')), { token })).body.error.code).toBe('invite_gone')
    const { body } = await request('GET', '/api/team', owner)
    const dev = body.members.find((m: any) => m.username === 'Dev').id
    const olga = body.members.find((m: any) => m.you).id
    expect((await request('DELETE', `/api/team/members/${olga}`, owner)).body.error.code).toBe('last_owner')
    expect((await request('DELETE', `/api/team/members/${olga}`, who)).status).toBe(403)
    expect((await request('DELETE', `/api/team/members/${dev}`, owner)).status).toBe(200)
    expect((await request('GET', '/v1/customers', who)).status).toBe(401)
  })
  it('lets an invitation expire', async () => {
    const { owner } = await team()
    const { body } = await request('POST', '/api/team/invites', owner, { role: 'viewer' })
    const late = await account('Late')
    vi.useFakeTimers({ now: Date.now() + 8 * DAY, toFake: ['Date'] })
    expect((await request('POST', '/api/invites/accept', late, { token: body.token })).status).toBe(404)
  })
  it('writes down who changed what, together with the change', async () => {
    const { owner, join } = await team()
    const { who: developer } = await join('Dev', 'developer')
    await request('POST', '/v1/customers', developer, person)
    await request('POST', '/v1/customers', developer, { ...person, email: 'bad' })
    const { body: key } = await request('POST', '/api/keys', owner, { name: 'Server' })
    const headers = { Authorization: `Bearer ${key.key}`, 'Idempotency-Key': 'once' }
    for (let i = 0; i < 2; i++) await request('POST', '/v1/coupons', headers, { code: 'spring', percentOff: 10 })
    const { data } = (await request('GET', '/api/audit', owner)).body
    expect(data.map((e: any) => [e.actor, e.action, e.objectId])).toEqual([
      ['API key Server', 'Added a coupon', 'cpn_2'], ['Olga', 'Created the API key Server', 'key_1'], ['Dev', 'Added a customer', 'cus_6'],
      ['Dev', 'Joined the team', null], ['Olga', 'Created an invitation as developer', null]])
  })
})

describe('saved workspaces', () => {
  it('limits how many one person can own, and frees the place on deletion', async () => {
    const owner = await account('Olga')
    const ids: string[] = []
    for (let i = 0; i < LIMITS.workspacesPerAccount; i++) ids.push((await request('POST', '/api/workspaces', owner, { name: `W${i}` })).body.id)
    expect((await request('POST', '/api/workspaces', owner, { name: 'More' })).status).toBe(409)
    expect((await request('DELETE', '/api/account', owner, { password: PASSWORD })).body.error.code).toBe('last_owner')
    for (const id of ids) expect((await request('DELETE', '/api/workspace', { ...owner, 'Ledgerline-Workspace': id })).status).toBe(200)
    expect((await request('GET', '/v1/clock', { ...owner, 'Ledgerline-Workspace': ids[0]! })).status).toBe(401)
    expect((await request('GET', '/api/me', owner)).body.workspaces).toEqual([])
    expect((await request('DELETE', '/api/account', owner, { password: PASSWORD })).status).toBe(200)
    expect((await request('GET', '/api/me', owner)).body.account).toBeNull()
  })
  it('stays while it is used and is deleted after 90 idle days', async () => {
    const owner = await account('Olga')
    const { body } = await request('POST', '/api/workspaces', owner, { name: 'W' })
    const key = (await request('POST', '/api/keys', { ...owner, 'Ledgerline-Workspace': body.id }, { name: 'K' })).body.key
    const bearer = { Authorization: `Bearer ${key}` }
    const entry = workspaceEntry()
    const t0 = Date.now()
    vi.useFakeTimers({ now: t0 + 60 * DAY, toFake: ['Date'] })
    expect((await request('GET', '/v1/clock', bearer)).status).toBe(200)
    vi.setSystemTime(entry.alarm! + 1)
    await entry.object.alarm()
    expect((await request('GET', '/v1/clock', bearer)).status).toBe(200)
    vi.setSystemTime(Date.now() + 91 * DAY)
    await entry.object.alarm()
    expect((await request('GET', '/v1/clock', bearer)).status).toBe(401)
  })
  it('starts its change limit again each day', async () => {
    const owner = await account('Olga')
    const { body } = await request('POST', '/api/workspaces', owner, { name: 'W' })
    const inside = { ...owner, 'Ledgerline-Workspace': body.id }
    workspaceEntry().object.db.all('UPDATE workspace SET rows_used = ?', LIMITS.savedRows)
    expect((await request('POST', '/v1/customers', inside, person)).body.error.code).toBe('workspace_limit')
    vi.useFakeTimers({ now: Date.now() + DAY, toFake: ['Date'] })
    expect((await request('POST', '/v1/customers', inside, person)).status).toBe(201)
    expect((await request('GET', '/v1/clock', inside)).body.rowsUsed).toBeLessThan(20)
  })
  it('ends demos made before this version instead of failing', async () => {
    const { key } = await demo()
    const entry = workspaceEntry()
    entry.object.ctx.storage.sql.exec('DROP TABLE workspace')
    entry.object.ctx.storage.sql.exec('CREATE TABLE workspace (id INTEGER)')
    expect((await request('GET', '/v1/clock', key)).status).toBe(401)
    await entry.object.alarm()
    expect(entry.alarm).toBeNull()
  })
})

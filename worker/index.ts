//   /api/...   demos, accounts, teams and keys, for the browser only
//   /api/portal the page of one customer, with a short-lived link
//   /v1/...    the billing API, with an API key or a browser session
// A browser is either in its demo, or in the saved workspace named by the Ledgerline-Workspace header.
// Everything else is the Vue app.
import { Hono, type Context } from 'hono'
import { HOUR, LIMITS, DAY } from '../shared/limits'
import { ROLES } from '../shared/types'
import type { Access } from './accounts'
import { hex } from './password'
import { failure, type ApiResult } from './routes'
import type { Action, Caller } from './workspace'

export { Accounts } from './accounts'
export { PasswordHasher } from './password'
export { Allowance, Workspace } from './workspace'

type C = Context<{ Bindings: Env }>
const app = new Hono<{ Bindings: Env }>()

app.use('*', async (c, next) => {
  await next()
  c.header('Cache-Control', 'no-store')
  c.header('X-Content-Type-Options', 'nosniff')
  c.header('X-Robots-Tag', 'noindex')
})

const random = (size: number) => hex(crypto.getRandomValues(new Uint8Array(size)))
const sha256 = async (value: string) => hex(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))))
const send = (c: C, { status, body }: ApiResult) => c.json(body as object, status as 200)

const DEMO = 'ledgerline'
const ACCOUNT = 'ledgerline-account'
const cookieName = (name: string, url: URL) => (url.protocol === 'https:' ? `__Host-${name}` : name)
function setCookie(c: C, name: string, value: string, maxAge: number) {
  const url = new URL(c.req.url)
  c.header('Set-Cookie', `${cookieName(name, url)}=${value}; Path=/; Max-Age=${maxAge}; HttpOnly; SameSite=Lax${url.protocol === 'https:' ? '; Secure' : ''}`, { append: true })
}
function cookie(c: C, name: string): string {
  const start = `${cookieName(name, new URL(c.req.url))}=`
  return c.req.header('Cookie')?.split(';').map((p) => p.trim()).find((p) => p.startsWith(start))?.slice(start.length) ?? ''
}
const accountSession = (c: C) => /^[0-9a-f]{64}$/.exec(cookie(c, ACCOUNT))?.[0] ?? null
const accounts = (env: Env) => env.ACCOUNTS.getByName('all')
const clientIp = (c: C) => c.req.header('CF-Connecting-IP') ?? 'local'

interface Login { workspace: string; caller: Caller; browser: boolean; account?: Access }
/** Works out which workspace a request is for and who is asking. Every request to workspace data starts here. */
async function login(c: C): Promise<Login | null> {
  const header = c.req.header('Authorization')
  if (header !== undefined) {
    const key = /^Bearer sk_test_([0-9a-f]{20})_([0-9a-f]{48})$/.exec(header)
    return key ? { workspace: key[1]!, caller: { via: 'secret', hash: await sha256(key[2]!) }, browser: false } : null
  }
  const saved = c.req.header('Ledgerline-Workspace')
  if (saved !== undefined) {
    const session = accountSession(c)
    if (!session || !/^[0-9a-f]{20}$/.test(saved)) return null
    const account = await accounts(c.env).access(await sha256(session), saved)
    return account && { workspace: saved, caller: { via: 'member', username: account.username, role: account.role }, browser: true, account }
  }
  const demo = /^([0-9a-f]{20})\.([0-9a-f]{48})$/.exec(cookie(c, DEMO))
  return demo ? { workspace: demo[1]!, caller: { via: 'secret', hash: await sha256(demo[2]!) }, browser: true } : null
}
/** A browser session may only be used by this site's own pages. */
const sameSite = (c: C) => c.req.header('Origin') === new URL(c.req.url).origin
const workspace = (env: Env, id: string) => env.WORKSPACE.getByName(id)

async function readBody(c: C): Promise<string | null> {
  const reader = c.req.raw.body?.getReader()
  if (!reader) return ''
  const decoder = new TextDecoder()
  let size = 0
  let text = ''
  for (;;) {
    const { done, value } = await reader.read()
    if (done) return text + decoder.decode()
    size += value.byteLength
    if (size > LIMITS.bodyBytes) {
      await reader.cancel()
      return null
    }
    text += decoder.decode(value, { stream: true })
  }
}
function parse(text: string): { value: unknown } | null {
  try { return { value: text ? JSON.parse(text) : {} } } catch { return null }
}

app.post('/api/demo', async (c) => {
  if (!sameSite(c)) return c.json(failure('forbidden', 'Start the demo from the Ledgerline site.'), 403)
  if (!(await c.env.DEMO_LIMITER.limit({ key: clientIp(c) })).success) return c.json(failure('too_many_demos', 'Too many new demos. Wait a minute and try again.'), 429)
  if (!await c.env.ALLOWANCE.getByName('all').reserve(Math.floor(Date.now() / DAY), LIMITS.demoRows)) {
    return c.json(failure('daily_limit', "Today's free demo allowance is used up. Please come back after midnight UTC."), 429)
  }
  const id = random(10)
  const secret = random(24)
  const { expiresAt } = await workspace(c.env, id).create({ kind: 'demo', sessionHash: await sha256(secret) })
  setCookie(c, DEMO, `${id}.${secret}`, LIMITS.demoHours * HOUR / 1000)
  return c.json({ expiresAt }, 201)
})

// ---- The current workspace --------------------------------------------------

/** Signed in through the browser, with changes only accepted from this site. Otherwise the refusal to send. */
async function person(c: C): Promise<Login | Response> {
  if (c.req.method !== 'GET' && !sameSite(c)) return c.json(failure('forbidden', 'This request came from another site.'), 403)
  const session = await login(c)
  return session?.browser ? session : c.json(failure('unauthorized', 'Start a demo or sign in first.'), 401)
}
async function manage(c: C, action: Action): Promise<ApiResult | Response> {
  const session = await person(c)
  if (session instanceof Response) return session
  return await workspace(c.env, session.workspace).manage(session.caller, action) as ApiResult
}
const answer = (c: C, result: ApiResult | Response) => (result instanceof Response ? result : send(c, result))

app.delete('/api/demo', async (c) => {
  if (c.req.header('Ledgerline-Workspace') !== undefined) return c.json(failure('invalid_request', 'This is not a demo.'), 400)
  const result = answer(c, await manage(c, { type: 'delete' }))
  if (result.ok) setCookie(c, DEMO, '', 0)
  return result
})
app.get('/api/keys', async (c) => answer(c, await manage(c, { type: 'keys' })))
app.delete('/api/keys/:id', async (c) => answer(c, await manage(c, { type: 'remove-key', id: c.req.param('id') })))
app.post('/api/keys', async (c) => {
  const name = textField(await jsonBody(c), 'name', 40)
  if (!name) return c.json(failure('invalid_request', 'Give the key a name of up to 40 characters.'), 400)
  const session = await person(c)
  if (session instanceof Response) return session
  const secret = random(24)
  const result = await workspace(c.env, session.workspace).manage(session.caller, { type: 'add-key', name, hash: await sha256(secret), lastFour: secret.slice(-4) }) as ApiResult
  if (result.status !== 201) return send(c, result)
  // The full key is shown once. Only its hash is stored.
  return c.json({ ...result.body as object, key: `sk_test_${session.workspace}_${secret}` }, 201)
})
app.get('/api/audit', async (c) => {
  const before = c.req.query('before')
  return answer(c, await manage(c, { type: 'audit', ...(before === undefined ? {} : { before }) }))
})

// ---- Accounts ---------------------------------------------------------------

async function jsonBody(c: C): Promise<Record<string, unknown>> {
  const value = parse(await readBody(c) ?? '!')?.value
  return typeof value === 'object' && value !== null ? value as Record<string, unknown> : {}
}
function textField(body: Record<string, unknown>, name: string, max: number): string {
  const value = typeof body[name] === 'string' ? body[name].trim() : ''
  return value.length <= max ? value : ''
}
/** Passwords are taken exactly as typed. */
const passwordField = (body: Record<string, unknown>, name: string) => {
  const value = body[name]
  return typeof value === 'string' && value.length <= 128 ? value : ''
}
const slowDown = async (c: C) => ((await c.env.AUTH_LIMITER.limit({ key: clientIp(c) })).success ? null : c.json(failure('rate_limited', 'Too many requests. Wait a minute and try again.'), 429))
const foreign = (c: C) => (sameSite(c) ? null : c.json(failure('forbidden', 'This request came from another site.'), 403))

for (const [path, create] of [['/api/accounts', true], ['/api/session', false]] as const) {
  app.post(path, async (c) => {
    const refused = foreign(c) ?? await slowDown(c)
    if (refused) return refused
    const body = await jsonBody(c)
    const username = textField(body, 'username', 32)
    const password = passwordField(body, 'password')
    if (create && !/^[A-Za-z0-9_-]{3,32}$/.test(username)) return c.json(failure('invalid_username', 'Use 3 to 32 letters, numbers, hyphens or underscores for the username.'), 400)
    if (create && password.length < 15) return c.json(failure('weak_password', 'Use a password of 15 to 128 characters. A few random words work well.'), 400)
    if (!username || !password) return c.json(failure('invalid_request', 'Enter your username and password.'), 400)
    const token = random(32)
    const hash = await sha256(token)
    const result: ApiResult = create ? await accounts(c.env).register(username, password, clientIp(c), hash) : await accounts(c.env).signIn(username, password, clientIp(c), hash)
    if (result.status < 300) setCookie(c, ACCOUNT, token, 30 * DAY / 1000)
    return send(c, result)
  })
}
app.delete('/api/session', async (c) => {
  const refused = foreign(c)
  if (refused) return refused
  const session = accountSession(c)
  if (session) await accounts(c.env).signOut(await sha256(session))
  setCookie(c, ACCOUNT, '', 0)
  return c.json({ ok: true })
})
app.get('/api/me', async (c) => {
  const session = accountSession(c)
  const me = session ? await accounts(c.env).me(await sha256(session)) : { account: null, workspaces: [] }
  return c.json({ ...me, demo: cookie(c, DEMO) !== '' })
})

/** Checks shared by every change to an account. */
async function signedIn(c: C): Promise<string | Response> {
  const refused = foreign(c) ?? await slowDown(c)
  if (refused) return refused
  const session = accountSession(c)
  return session ? sha256(session) : c.json(failure('signed_out', 'Sign in to continue.'), 401)
}
app.post('/api/account/password', async (c) => {
  const session = await signedIn(c)
  if (session instanceof Response) return session
  const body = await jsonBody(c)
  const next = passwordField(body, 'next')
  if (next.length < 15) return c.json(failure('weak_password', 'Use a password of 15 to 128 characters. A few random words work well.'), 400)
  return send(c, await accounts(c.env).changePassword(session, passwordField(body, 'current'), next))
})
app.delete('/api/account', async (c) => {
  const session = await signedIn(c)
  if (session instanceof Response) return session
  const result: ApiResult = await accounts(c.env).deleteAccount(session, passwordField(await jsonBody(c), 'password'))
  if (result.status === 200) setCookie(c, ACCOUNT, '', 0)
  return send(c, result)
})

// ---- Workspaces and teams ---------------------------------------------------

app.post('/api/workspaces', async (c) => {
  const session = await signedIn(c)
  if (session instanceof Response) return session
  const body = await jsonBody(c)
  const name = textField(body, 'name', 40)
  if (!name) return c.json(failure('invalid_request', 'Give the workspace a name of up to 40 characters.'), 400)
  if (!await c.env.ALLOWANCE.getByName('all').reserve(Math.floor(Date.now() / DAY), LIMITS.demoRows)) {
    return c.json(failure('daily_limit', "Today's free allowance is used up. Please come back after midnight UTC."), 429)
  }
  const id = random(10)
  const result: ApiResult = await accounts(c.env).addWorkspace(session, id, name)
  if (result.status !== 201) return send(c, result)
  try {
    await workspace(c.env, id).create({ kind: 'saved', id, name, sample: body.sample === true })
  } catch (error) {
    await accounts(c.env).removeWorkspace(id)
    throw error
  }
  return send(c, result)
})
app.post('/api/workspace', async (c) => {
  const name = textField(await jsonBody(c), 'name', 40)
  if (!name) return c.json(failure('invalid_request', 'Give the workspace a name of up to 40 characters.'), 400)
  const result = await manage(c, { type: 'rename', name })
  if (!(result instanceof Response) && result.status === 200) await accounts(c.env).renameWorkspace(c.req.header('Ledgerline-Workspace')!, name)
  return answer(c, result)
})
app.delete('/api/workspace', async (c) => {
  if (c.req.header('Ledgerline-Workspace') === undefined) return c.json(failure('invalid_request', 'Choose a saved workspace first.'), 400)
  return answer(c, await manage(c, { type: 'delete' }))
})

async function member(c: C, owner: boolean): Promise<Access | Response> {
  const session = await person(c)
  if (session instanceof Response) return session
  if (!session.account) return c.json(failure('no_team', 'A demo has no team. Create an account to invite people.'), 409)
  if (owner && session.account.role !== 'owner') return c.json(failure('owner_needed', 'Only an owner can do this.'), 403)
  return session.account
}
const roleField = (body: Record<string, unknown>) => ROLES.find((r) => r === body.role) ?? null

app.get('/api/team', async (c) => {
  const me = await member(c, false)
  return me instanceof Response ? me : c.json(await accounts(c.env).team(me))
})
app.post('/api/team/invites', async (c) => {
  const me = await member(c, true)
  if (me instanceof Response) return me
  const refused = await slowDown(c)
  if (refused) return refused
  const role = roleField(await jsonBody(c))
  if (!role) return c.json(failure('invalid_request', `role must be one of: ${ROLES.join(', ')}.`), 400)
  const token = random(24)
  const result: ApiResult = await accounts(c.env).invite(me.workspace, role, await sha256(token))
  if (result.status !== 201) return send(c, result)
  await workspace(c.env, me.workspace).record(me.username, `Created an invitation as ${role}`, null)
  // Shown once, like a key.
  return c.json({ ...result.body as object, token }, 201)
})
app.delete('/api/team/invites/:id', async (c) => {
  const me = await member(c, true)
  if (me instanceof Response) return me
  const result: ApiResult = await accounts(c.env).removeInvite(me.workspace, c.req.param('id'))
  if (result.status === 200) await workspace(c.env, me.workspace).record(me.username, 'Withdrew an invitation', null)
  return send(c, result)
})
app.post('/api/team/members/:id', async (c) => {
  const me = await member(c, true)
  if (me instanceof Response) return me
  const role = roleField(await jsonBody(c))
  if (!role) return c.json(failure('invalid_request', `role must be one of: ${ROLES.join(', ')}.`), 400)
  const result: ApiResult = await accounts(c.env).setRole(me.workspace, c.req.param('id'), role)
  if (result.status === 200) await workspace(c.env, me.workspace).record(me.username, `Made ${(result.body as { username: string }).username} ${role}`, null)
  return send(c, result)
})
app.delete('/api/team/members/:id', async (c) => {
  // Anyone may leave. Only an owner may remove someone else.
  const me = await member(c, false)
  if (me instanceof Response) return me
  const id = c.req.param('id')
  if (id !== me.account && me.role !== 'owner') return c.json(failure('owner_needed', 'Only an owner can do this.'), 403)
  const result: ApiResult = await accounts(c.env).setRole(me.workspace, id, null)
  if (result.status === 200) await workspace(c.env, me.workspace).record(me.username, id === me.account ? 'Left the team' : `Removed ${(result.body as { username: string }).username}`, null)
  return send(c, result)
})
/** The token comes in the body, so it never ends up in a log of addresses. */
app.post('/api/invites/read', async (c) => {
  const refused = foreign(c) ?? await slowDown(c)
  if (refused) return refused
  return send(c, await accounts(c.env).readInvite(await sha256(textField(await jsonBody(c), 'token', 100))))
})
app.post('/api/invites/accept', async (c) => {
  const session = await signedIn(c)
  if (session instanceof Response) return session
  const result: ApiResult = await accounts(c.env).acceptInvite(session, await sha256(textField(await jsonBody(c), 'token', 100)))
  if (result.status === 200) {
    const { account } = await accounts(c.env).me(session)
    await workspace(c.env, (result.body as { id: string }).id).record(account?.username ?? 'Someone', 'Joined the team', null)
  }
  return send(c, result)
})

// ---- The customer portal ----------------------------------------------------

app.all('/api/portal/*', portal)
app.all('/api/portal', portal)
async function portal(c: C) {
  const link = /^Bearer ([0-9a-f]{20})_([0-9a-f]{48})$/.exec(c.req.header('Authorization') ?? '')
  if (!link) return c.json(failure('link_expired', 'This link is not complete. Go back and open the page again.'), 401)
  if (!(await c.env.API_LIMITER.limit({ key: link[1]! })).success) return c.json(failure('rate_limited', 'Too many requests. Wait a minute and try again.'), 429)
  const text = c.req.method === 'GET' ? '' : await readBody(c)
  const body = text === null ? null : parse(text)
  if (!body) return c.json(failure('invalid_request', 'The request is not valid JSON.'), 400)
  const path = new URL(c.req.url).pathname.slice('/api/portal'.length)
  return send(c, await workspace(c.env, link[1]!).visit(await sha256(link[2]!), { method: c.req.method, path, query: {}, body: body.value }) as ApiResult)
}

// ---- The API ----------------------------------------------------------------

app.all('/v1/*', async (c) => {
  const session = await login(c)
  if (!session) return c.json(failure('unauthorized', 'Send your key as "Authorization: Bearer sk_test_...".'), 401)
  const { method } = c.req
  if (session.browser && method !== 'GET' && !sameSite(c)) return c.json(failure('forbidden', 'This request came from another site.'), 403)
  if (!(await c.env.API_LIMITER.limit({ key: session.workspace })).success) return c.json(failure('rate_limited', 'Too many requests. Wait a minute and try again.'), 429)

  const url = new URL(c.req.url)
  const path = url.pathname.slice('/v1'.length)
  const text = method === 'GET' ? '' : await readBody(c)
  if (text === null) return c.json(failure('too_large', 'The request is too large.'), 413)
  const body = parse(text)
  if (!body) return c.json(failure('invalid_request', 'The request is not valid JSON.'), 400)
  const key = method === 'POST' ? c.req.header('Idempotency-Key') : undefined
  if (key !== undefined && !/^[\x21-\x7e]{1,100}$/.test(key)) return c.json(failure('invalid_request', 'Idempotency-Key must be 1 to 100 characters without spaces.'), 400)

  return send(c, await workspace(c.env, session.workspace).call({
    method, path, query: Object.fromEntries(url.searchParams), body: body.value, caller: session.caller,
    // The secret goes after the #, so it is never sent to a server as part of an address.
    portalLink: `${url.origin}/portal#${session.workspace}_`,
    ...(key === undefined ? {} : { idempotency: { key, requestHash: await sha256(`${path}\n${text}`) } }),
  }))
})

app.all('*', (c) => c.json(failure('not_found', 'This address does not exist.'), 404))

export default app

//   /api/demo, /api/keys   the browser session of a demo workspace
//   /v1/...                the billing API, with an API key or that session
// Everything else is the Vue app.
import { Hono, type Context } from 'hono'
import { HOUR, LIMITS, DAY } from '../shared/limits'
import { failure, type ApiResult } from './routes'

export { Allowance, Workspace } from './workspace'

type C = Context<{ Bindings: Env }>
const app = new Hono<{ Bindings: Env }>()

app.use('*', async (c, next) => {
  await next()
  c.header('Cache-Control', 'no-store')
  c.header('X-Content-Type-Options', 'nosniff')
  c.header('X-Robots-Tag', 'noindex')
})

const hex = (bytes: Uint8Array) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
const random = (size: number) => hex(crypto.getRandomValues(new Uint8Array(size)))
const sha256 = async (value: string) => hex(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))))
const send = (c: C, { status, body }: ApiResult) => c.json(body as object, status as 200)

const cookieName = (url: URL) => (url.protocol === 'https:' ? '__Host-ledgerline' : 'ledgerline')
function setCookie(c: C, value: string, maxAge: number) {
  const url = new URL(c.req.url)
  c.header('Set-Cookie', `${cookieName(url)}=${value}; Path=/; Max-Age=${maxAge}; HttpOnly; SameSite=Lax${url.protocol === 'https:' ? '; Secure' : ''}`)
}

interface Login { workspace: string; secret: string; viaCookie: boolean }
function login(c: C): Login | null {
  const header = c.req.header('Authorization')
  if (header !== undefined) {
    const key = /^Bearer sk_test_([0-9a-f]{20})_([0-9a-f]{48})$/.exec(header)
    return key ? { workspace: key[1]!, secret: key[2]!, viaCookie: false } : null
  }
  const name = cookieName(new URL(c.req.url))
  const pair = c.req.header('Cookie')?.split(';').map((p) => p.trim()).find((p) => p.startsWith(`${name}=`))
  const session = /^([0-9a-f]{20})\.([0-9a-f]{48})$/.exec(pair?.slice(name.length + 1) ?? '')
  return session ? { workspace: session[1]!, secret: session[2]!, viaCookie: true } : null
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
  const ip = c.req.header('CF-Connecting-IP') ?? 'local'
  if (!(await c.env.DEMO_LIMITER.limit({ key: ip })).success) return c.json(failure('too_many_demos', 'Too many new demos. Wait a minute and try again.'), 429)
  if (!await c.env.ALLOWANCE.getByName('all').reserve(Math.floor(Date.now() / DAY), LIMITS.demoRows)) {
    return c.json(failure('daily_limit', "Today's free demo allowance is used up. Please come back after midnight UTC."), 429)
  }
  const id = random(10)
  const secret = random(24)
  const { expiresAt } = await workspace(c.env, id).create(await sha256(secret))
  setCookie(c, `${id}.${secret}`, LIMITS.demoHours * HOUR / 1000)
  return c.json({ expiresAt }, 201)
})

async function manage(c: C, action: Parameters<import('./workspace').Workspace['manage']>[1]): Promise<Response> {
  const session = login(c)
  if (!session?.viaCookie) return c.json(failure('unauthorized', 'Start a demo first.'), 401)
  if (c.req.method !== 'GET' && !sameSite(c)) return c.json(failure('forbidden', 'This request came from another site.'), 403)
  return send(c, await workspace(c.env, session.workspace).manage(await sha256(session.secret), action))
}

app.delete('/api/demo', async (c) => {
  const response = await manage(c, { type: 'delete' })
  if (response.ok) setCookie(c, '', 0)
  return response
})
app.get('/api/keys', (c) => manage(c, { type: 'keys' }))
app.delete('/api/keys/:id', (c) => manage(c, { type: 'remove-key', id: c.req.param('id') }))
app.post('/api/keys', async (c) => {
  const body = parse(await readBody(c) ?? '!')?.value as { name?: unknown } | null | undefined
  const name = typeof body?.name === 'string' ? body.name.trim() : ''
  if (!name || name.length > 40) return c.json(failure('invalid_request', 'Give the key a name of up to 40 characters.'), 400)
  const session = login(c)
  const secret = random(24)
  const response = await manage(c, { type: 'add-key', name, hash: await sha256(secret), lastFour: secret.slice(-4) })
  if (!response.ok) return response
  // The full key is shown once. Only its hash is stored.
  return c.json({ ...await response.json<object>(), key: `sk_test_${session!.workspace}_${secret}` }, 201)
})

app.all('/v1/*', async (c) => {
  const session = login(c)
  if (!session) return c.json(failure('unauthorized', 'Send your key as "Authorization: Bearer sk_test_...".'), 401)
  const { method } = c.req
  if (session.viaCookie && method !== 'GET' && !sameSite(c)) return c.json(failure('forbidden', 'This request came from another site.'), 403)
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
    method, path, query: Object.fromEntries(url.searchParams), body: body.value, secretHash: await sha256(session.secret),
    ...(key === undefined ? {} : { idempotency: { key, requestHash: await sha256(`${path}\n${text}`) } }),
  }))
})

app.all('*', (c) => c.json(failure('not_found', 'This address does not exist.'), 404))

export default app

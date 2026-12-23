// Maps API requests to billing actions and validates their input. No Workers APIs, so tests run it directly.
import { DAY, LIMITS } from '../shared/limits'
import { CURRENCIES } from '../shared/money'
import { INTERVALS, periodAt } from '../shared/time'
import { CARDS } from '../shared/types'
import { BillingError, type Billing } from './billing'

export interface ApiRequest { method: string; path: string; query: Record<string, string>; body: unknown }
export interface ApiResult { status: number; body: unknown }

type Fields = Record<string, unknown>
const invalid = (message: string) => new BillingError(400, 'invalid_request', message)

function fields(body: unknown, allowed: string[]): Fields {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) throw invalid('Send a JSON object.')
  const unknown = Object.keys(body).find((key) => !allowed.includes(key))
  if (unknown !== undefined) throw invalid(`Unknown field: ${unknown.slice(0, 40)}.`)
  return body as Fields
}
function text(f: Fields, name: string, max: number, optional = false): string {
  const value = f[name]
  if (value === undefined && optional) return ''
  if (typeof value !== 'string' || value.length > max || (!optional && !value.trim())) throw invalid(`${name} must be text of up to ${max} characters.`)
  return value.trim()
}
function whole(f: Fields, name: string, min: number, max: number, fallback?: number): number {
  const value = f[name] === undefined ? fallback : f[name]
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) throw invalid(`${name} must be a whole number from ${min} to ${max}.`)
  return value
}
function choice<T extends string>(f: Fields, name: string, options: readonly T[], fallback?: T): T {
  const value = f[name] === undefined ? fallback : f[name]
  if (!options.includes(value as T)) throw invalid(`${name} must be one of: ${options.join(', ')}.`)
  return value as T
}

function email(f: Fields): string {
  const value = text(f, 'email', 200)
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) throw invalid('email must be an email address.')
  return value
}

function clockTarget(f: Fields, now: number): number {
  if ((f.to === undefined) === (f.by === undefined)) throw invalid('Send either to or by.')
  if (f.by !== undefined) {
    const by = choice(f, 'by', ['day', 'week', 'month'] as const)
    return by === 'day' ? now + DAY : by === 'week' ? now + 7 * DAY : periodAt(now, 'month', 1)
  }
  const to = typeof f.to === 'number' ? f.to : typeof f.to === 'string' && /^\d{4}-\d\d-\d\dT.*Z$/.test(f.to) ? Date.parse(f.to) : NaN
  if (!Number.isSafeInteger(to) || to <= 0) throw invalid('to must be a UTC time such as 2027-01-31T00:00:00Z.')
  return to
}

type Handler = (b: Billing, id: string, req: ApiRequest) => unknown
const change = (body: unknown) => {
  const f = fields(body, ['priceId', 'quantity'])
  return { priceId: text(f, 'priceId', 40), quantity: whole(f, 'quantity', 1, LIMITS.maxQuantity, 1) }
}

/** `:id` matches one path segment. Changes answer 201 when they create something. */
const ROUTES: [method: string, path: string, handler: Handler, status?: number][] = [
  ['GET', '/overview', (b) => b.overview()],
  ['GET', '/clock', (b) => b.clock()],
  ['POST', '/clock/advance', (b, _, { body }) => b.startClock(clockTarget(fields(body, ['to', 'by']), b.clock().now))],

  ['GET', '/products', (b) => ({ data: b.products() })],
  ['POST', '/products', (b, _, { body }) => {
    const f = fields(body, ['name', 'description'])
    return b.createProduct({ name: text(f, 'name', 80), description: text(f, 'description', 300, true) })
  }, 201],
  ['GET', '/prices', (b) => ({ data: b.prices() })],
  ['POST', '/prices', (b, _, { body }) => {
    const f = fields(body, ['productId', 'currency', 'amount', 'interval', 'kind', 'trialDays'])
    return b.createPrice({
      productId: text(f, 'productId', 40), currency: choice(f, 'currency', CURRENCIES), amount: whole(f, 'amount', 0, LIMITS.maxAmount),
      interval: choice(f, 'interval', INTERVALS), kind: choice(f, 'kind', ['flat', 'seat'] as const, 'flat'), trialDays: whole(f, 'trialDays', 0, LIMITS.maxTrialDays, 0),
    })
  }, 201],
  ['POST', '/prices/:id/archive', (b, id) => b.archivePrice(id)],

  ['GET', '/customers', (b) => ({ data: b.customers() })],
  ['POST', '/customers', (b, _, { body }) => {
    const f = fields(body, ['name', 'email', 'currency', 'card'])
    return b.createCustomer({ name: text(f, 'name', 80), email: email(f), currency: choice(f, 'currency', CURRENCIES), card: choice(f, 'card', CARDS, 'ok') })
  }, 201],
  ['GET', '/customers/:id', (b, id) => b.customer(id)],
  ['POST', '/customers/:id/card', (b, id, { body }) => b.setCard(id, choice(fields(body, ['card']), 'card', CARDS))],

  ['GET', '/subscriptions', (b, _, { query }) => ({ data: b.subscriptions(query.customerId) })],
  ['POST', '/subscriptions', (b, _, { body }) => {
    const f = fields(body, ['customerId', 'priceId', 'quantity', 'trialDays'])
    return b.createSubscription({
      customerId: text(f, 'customerId', 40), priceId: text(f, 'priceId', 40), quantity: whole(f, 'quantity', 1, LIMITS.maxQuantity, 1),
      ...(f.trialDays === undefined ? {} : { trialDays: whole(f, 'trialDays', 0, LIMITS.maxTrialDays) }),
    })
  }, 201],
  ['GET', '/subscriptions/:id', (b, id) => b.subscription(id)],
  ['POST', '/subscriptions/:id/preview', (b, id, { body }) => b.previewChange(id, change(body))],
  ['POST', '/subscriptions/:id/change', (b, id, { body }) => b.changeSubscription(id, change(body))],
  ['POST', '/subscriptions/:id/cancel', (b, id, { body }) => b.cancelSubscription(id, choice(fields(body, ['when']), 'when', ['now', 'period_end'] as const, 'period_end') === 'period_end')],
  ['POST', '/subscriptions/:id/resume', (b, id) => b.resumeSubscription(id)],

  ['GET', '/invoices', (b, _, { query }) => {
    if (query.status !== undefined && query.status !== 'open' && query.status !== 'paid') throw invalid('status must be open or paid.')
    return b.invoices(query)
  }],
  ['GET', '/invoices/:id', (b, id) => b.invoice(id)],
  ['POST', '/invoices/:id/pay', (b, id) => b.payInvoice(id)],
  ['GET', '/ledger', (b, _, { query }) => b.ledger(query.before)],
  ['GET', '/events', (b, _, { query }) => b.events(query)],
]

const COMPILED = ROUTES.map(([method, path, handler, status = 200]) =>
  ({ method, pattern: new RegExp(`^${path.replace(':id', '([a-z]+_\\d+)')}$`), handler, status }))

export function route(billing: Billing, req: ApiRequest): ApiResult {
  let known = false
  for (const { method, pattern, handler, status } of COMPILED) {
    const match = pattern.exec(req.path)
    if (!match) continue
    known = true
    if (method === req.method) return { status, body: handler(billing, match[1] ?? '', req) }
  }
  return known
    ? { status: 405, body: failure('method_not_allowed', 'This address does not support that method.') }
    : { status: 404, body: failure('not_found', 'This address does not exist.') }
}

export const failure = (code: string, message: string) => ({ error: { code, message } })

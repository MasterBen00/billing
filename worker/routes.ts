// Maps API requests to billing actions and validates their input. No Workers APIs, so tests run it directly.
import { DAY, LIMITS } from '../shared/limits'
import { CURRENCIES } from '../shared/money'
import { INTERVALS, periodAt } from '../shared/time'
import { CARDS, EVENT_TYPES, type EventType, type UsageReport } from '../shared/types'
import { BillingError, type Billing } from './billing'
import { checkReturnUrl, type Portal } from './portal'
import type { Webhooks } from './webhooks'

export interface ApiRequest { method: string; path: string; query: Record<string, string>; body: unknown; /** Where a customer portal link starts. */ portalLink?: string }
export interface ApiResult { status: number; body: unknown }
export interface Services { billing: Billing; webhooks: Webhooks; portal: Portal }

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

type Handler = (b: Billing, id: string, req: ApiRequest, w: Webhooks, p: Portal) => unknown
const optionalWhole = (f: Fields, name: string, min: number, max: number) => (f[name] === undefined || f[name] === null ? null : whole(f, name, min, max))
const code = (f: Fields, name: string) => {
  const value = text(f, name, 20).toUpperCase()
  if (!/^[A-Z0-9_-]{3,20}$/.test(value)) throw invalid(`${name} must be 3 to 20 letters, numbers, hyphens or underscores.`)
  return value
}

function eventTypes(f: Fields): EventType[] {
  const value = f.types ?? []
  if (!Array.isArray(value) || value.length > EVENT_TYPES.length || value.some((t) => !EVENT_TYPES.includes(t))) throw invalid(`types must be a list of: ${EVENT_TYPES.join(', ')}. Leave it empty for all.`)
  return [...new Set(value as EventType[])]
}

function usage(body: unknown): UsageReport[] {
  const { data } = fields(body, ['data'])
  if (!Array.isArray(data) || !data.length || data.length > LIMITS.usageBatch) throw invalid(`data must be a list of 1 to ${LIMITS.usageBatch} usage reports.`)
  return data.map((item) => {
    const f = fields(item, ['id', 'subscriptionId', 'quantity'])
    return { id: text(f, 'id', 100), subscriptionId: text(f, 'subscriptionId', 40), quantity: whole(f, 'quantity', 1, 1_000_000_000) }
  })
}
const change = (body: unknown) => {
  const f = fields(body, ['priceId', 'quantity'])
  return { priceId: text(f, 'priceId', 40), quantity: whole(f, 'quantity', 1, LIMITS.maxQuantity, 1) }
}

/**
 * `:id` matches one path segment. Every change says what it did, for the audit log.
 * A POST without that text only reads.
 */
const ROUTES: [method: string, path: string, handler: Handler, action?: string, status?: number][] = [
  ['GET', '/overview', (b) => b.overview()],
  ['GET', '/clock', (b) => b.clock()],
  ['POST', '/clock/advance', (b, _, { body }) => b.startClock(clockTarget(fields(body, ['to', 'by']), b.clock().now)), 'Moved the clock'],

  ['GET', '/products', (b) => ({ data: b.products() })],
  ['POST', '/products', (b, _, { body }) => {
    const f = fields(body, ['name', 'description'])
    return b.createProduct({ name: text(f, 'name', 80), description: text(f, 'description', 300, true) })
  }, 'Added a plan', 201],
  ['GET', '/prices', (b) => ({ data: b.prices() })],
  ['POST', '/prices', (b, _, { body }) => {
    const f = fields(body, ['productId', 'currency', 'amount', 'interval', 'kind', 'trialDays', 'perUnits', 'includedUnits'])
    const kind = choice(f, 'kind', ['flat', 'seat', 'usage'] as const, 'flat')
    if (kind !== 'usage' && (f.perUnits !== undefined || f.includedUnits !== undefined)) throw invalid('perUnits and includedUnits are only for usage prices.')
    return b.createPrice({
      productId: text(f, 'productId', 40), currency: choice(f, 'currency', CURRENCIES), amount: whole(f, 'amount', 0, LIMITS.maxAmount),
      interval: choice(f, 'interval', INTERVALS), kind, trialDays: whole(f, 'trialDays', 0, LIMITS.maxTrialDays, 0),
      perUnits: whole(f, 'perUnits', 1, 1_000_000, 1), includedUnits: whole(f, 'includedUnits', 0, 1_000_000_000, 0),
    })
  }, 'Added a price', 201],
  ['POST', '/prices/:id/archive', (b, id) => b.archivePrice(id), 'Archived a price'],
  ['GET', '/coupons', (b) => ({ data: b.coupons() })],
  ['POST', '/coupons', (b, _, { body }) => {
    const f = fields(body, ['code', 'percentOff', 'amountOff', 'currency', 'invoices'])
    const percentOff = optionalWhole(f, 'percentOff', 1, 100)
    const amountOff = optionalWhole(f, 'amountOff', 1, LIMITS.maxAmount)
    if ((percentOff === null) === (amountOff === null)) throw invalid('Send either percentOff or amountOff.')
    return b.createCoupon({ code: code(f, 'code'), percentOff, amountOff, currency: amountOff === null ? null : choice(f, 'currency', CURRENCIES), invoices: optionalWhole(f, 'invoices', 1, 120) })
  }, 'Added a coupon', 201],
  ['POST', '/coupons/:id/archive', (b, id) => b.archiveCoupon(id), 'Archived a coupon'],

  ['GET', '/customers', (b) => ({ data: b.customers() })],
  ['POST', '/customers', (b, _, { body }) => {
    const f = fields(body, ['name', 'email', 'currency', 'card'])
    return b.createCustomer({ name: text(f, 'name', 80), email: email(f), currency: choice(f, 'currency', CURRENCIES), card: choice(f, 'card', CARDS, 'ok') })
  }, 'Added a customer', 201],
  ['GET', '/customers/:id', (b, id) => b.customer(id)],
  ['POST', '/customers/:id/card', (b, id, { body }) => b.setCard(id, choice(fields(body, ['card']), 'card', CARDS)), 'Changed a test card'],

  ['POST', '/portal-sessions', (_b, _, { body, portalLink }, _w, p) => {
    const f = fields(body, ['customerId', 'returnUrl'])
    return p.open(text(f, 'customerId', 40), f.returnUrl === undefined ? null : checkReturnUrl(text(f, 'returnUrl', 500)), portalLink ?? '')
  }, 'Opened a customer portal', 201],

  ['GET', '/subscriptions', (b, _, { query }) => ({ data: b.subscriptions(query.customerId) })],
  ['POST', '/subscriptions', (b, _, { body }) => {
    const f = fields(body, ['customerId', 'priceId', 'quantity', 'trialDays', 'coupon'])
    return b.createSubscription({
      customerId: text(f, 'customerId', 40), priceId: text(f, 'priceId', 40), quantity: whole(f, 'quantity', 1, LIMITS.maxQuantity, 1),
      ...(f.trialDays === undefined ? {} : { trialDays: whole(f, 'trialDays', 0, LIMITS.maxTrialDays) }),
      ...(f.coupon === undefined ? {} : { coupon: code(f, 'coupon') }),
    })
  }, 'Started a subscription', 201],
  ['GET', '/subscriptions/:id', (b, id) => b.subscription(id)],
  ['POST', '/subscriptions/:id/preview', (b, id, { body }) => b.previewChange(id, change(body))],
  ['POST', '/subscriptions/:id/change', (b, id, { body }) => b.changeSubscription(id, change(body)), 'Changed a plan'],
  ['POST', '/subscriptions/:id/coupon', (b, id, { body }) => {
    const f = fields(body, ['code'])
    return b.setCoupon(id, f.code === null ? null : code(f, 'code'))
  }, 'Changed a coupon'],
  ['POST', '/usage', (b, _, { body }) => b.recordUsage(usage(body)), 'Reported usage'],
  ['POST', '/subscriptions/:id/cancel', (b, id, { body }) => b.cancelSubscription(id, choice(fields(body, ['when']), 'when', ['now', 'period_end'] as const, 'period_end') === 'period_end'), 'Cancelled a subscription'],
  ['POST', '/subscriptions/:id/resume', (b, id) => b.resumeSubscription(id), 'Resumed a subscription'],

  ['GET', '/invoices', (b, _, { query }) => {
    if (query.status !== undefined && !['open', 'paid', 'void'].includes(query.status)) throw invalid('status must be open, paid or void.')
    return b.invoices(query)
  }],
  ['GET', '/invoices/:id', (b, id) => b.invoice(id)],
  ['POST', '/invoices/:id/pay', (b, id) => b.payInvoice(id), 'Tried a payment'],
  ['GET', '/credit-notes', (b) => ({ data: b.creditNotes() })],
  ['POST', '/credit-notes', (b, _, { body }) => {
    const f = fields(body, ['invoiceId', 'amount', 'method', 'reason'])
    return b.createCreditNote({ invoiceId: text(f, 'invoiceId', 40), amount: whole(f, 'amount', 1, LIMITS.maxUsageCharge), method: choice(f, 'method', ['reduce', 'refund', 'credit'] as const), reason: text(f, 'reason', 120) })
  }, 'Issued a credit note', 201],
  ['GET', '/ledger', (b, _, { query }) => b.ledger(query.before)],
  ['GET', '/events', (b, _, { query }) => b.events(query)],

  ['GET', '/webhook-endpoints', (_b, _, _r, w) => ({ data: w.endpoints() })],
  ['POST', '/webhook-endpoints', (_b, _, { body }, w) => {
    const f = fields(body, ['url', 'types'])
    return w.add(text(f, 'url', 500), eventTypes(f))
  }, 'Added a webhook', 201],
  ['POST', '/webhook-endpoints/:id/enable', (_b, id, _r, w) => w.enable(id, true), 'Turned a webhook on'],
  ['POST', '/webhook-endpoints/:id/disable', (_b, id, _r, w) => w.enable(id, false), 'Turned a webhook off'],
  ['DELETE', '/webhook-endpoints/:id', (_b, id, _r, w) => w.remove(id), 'Removed a webhook'],
  ['GET', '/deliveries', (_b, _, { query }, w) => w.deliveries(query)],
  ['POST', '/deliveries/:id/resend', (_b, id, _r, w) => w.resend(id), 'Resent a webhook'],
]

export const ADDRESSES = ROUTES.map(([method, path]) => `${method} ${path}`)
const COMPILED = ROUTES.map(([method, path, handler, action, status = 200]) =>
  ({ method, action, pattern: new RegExp(`^${path.replace(':id', '([a-z]+_\\d+)')}$`), handler, status }))

/** What a request would change, or null if it only reads or matches nothing. */
export function changes({ method, path }: ApiRequest): string | null {
  return COMPILED.find((r) => r.method === method && r.pattern.test(path))?.action ?? null
}

export function route({ billing, webhooks, portal }: Services, req: ApiRequest): ApiResult {
  let known = false
  for (const { method, pattern, handler, status } of COMPILED) {
    const match = pattern.exec(req.path)
    if (!match) continue
    known = true
    if (method === req.method) return { status, body: handler(billing, match[1] ?? '', req, webhooks, portal) }
  }
  return known
    ? { status: 405, body: failure('method_not_allowed', 'This address does not support that method.') }
    : { status: 404, body: failure('not_found', 'This address does not exist.') }
}

export const failure = (code: string, message: string) => ({ error: { code, message } })

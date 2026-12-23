// Webhook endpoints and deliveries. Times are real, because the receiving app is real.
import { DAY, LIMITS, WEBHOOK_RETRY_MINUTES } from '../shared/limits'
import type { BillingEvent, Delivery, DeliveryAttempt, EventType, ListPage, WebhookEndpoint } from '../shared/types'
import { BillingError } from './billing'
import type { Db } from './db'

interface EndpointRow { id: number; url: string; types: string; secret: string; enabled: number; created_at: number }
interface DeliveryRow {
  id: number; endpoint_id: number; url: string; secret: string; removed: number; status: Delivery['status']; tries: number; attempts: string; next_at: number | null; created_at: number
  event_id: number; type: EventType; object_id: string; customer_id: number | null; summary: string; event_at: number
}
export interface Outgoing { id: number; url: string; secret: string; eventId: string; body: string }

const QUERY = `SELECT deliveries.*, url, secret, removed, events.type, object_id, customer_id, summary, events.created_at AS event_at
  FROM deliveries JOIN endpoints ON endpoints.id = endpoint_id JOIN events ON events.id = event_id`
const missing = (what: string) => new BillingError(404, 'not_found', `This ${what} does not exist.`)
function into(prefix: string, id: string, what: string): number {
  const match = /^([a-z]+)_([1-9]\d{0,14})$/.exec(id)
  if (match?.[1] !== prefix) throw missing(what)
  return Number(match[2])
}

export class Webhooks {
  constructor(private db: Db, private wall: () => number = () => Date.now()) {}

  endpoints(): WebhookEndpoint[] { return this.db.all<EndpointRow>('SELECT * FROM endpoints WHERE removed = 0 ORDER BY id').map(endpointView) }

  /** The secret is only in this answer. */
  add(url: string, types: EventType[]): WebhookEndpoint & { secret: string } {
    const problem = urlProblem(url)
    if (problem) throw new BillingError(400, 'invalid_url', problem)
    if (this.db.all<{ n: number }>('SELECT COUNT(*) AS n FROM endpoints WHERE removed = 0')[0]!.n >= LIMITS.endpoints) throw new BillingError(409, 'limit_reached', `A workspace can have ${LIMITS.endpoints} webhooks.`)
    const secret = `whsec_${Array.from(crypto.getRandomValues(new Uint8Array(24)), (b) => b.toString(16).padStart(2, '0')).join('')}`
    const [row] = this.db.all<EndpointRow>('INSERT INTO endpoints (url, types, secret, created_at) VALUES (?, ?, ?, ?) RETURNING *', new URL(url).href, JSON.stringify(types), secret, this.wall())
    return { ...endpointView(row!), secret }
  }

  enable(id: string, enabled: boolean): WebhookEndpoint {
    const [row] = this.db.all<EndpointRow>('UPDATE endpoints SET enabled = ? WHERE id = ? AND removed = 0 RETURNING *', enabled ? 1 : 0, into('we', id, 'webhook'))
    if (!row) throw missing('webhook')
    return endpointView(row)
  }

  remove(id: string): { ok: true } {
    if (!this.db.all("UPDATE endpoints SET removed = 1, enabled = 0, secret = '' WHERE id = ? AND removed = 0 RETURNING id", into('we', id, 'webhook')).length) throw missing('webhook')
    return { ok: true }
  }

  /** Called in the transaction that saves the event, so neither can exist without the other. */
  enqueue(eventId: number, type: EventType): void {
    for (const endpoint of this.db.all<EndpointRow>('SELECT * FROM endpoints WHERE enabled = 1')) {
      const types = JSON.parse(endpoint.types) as EventType[]
      if (types.length && !types.includes(type)) continue
      const now = this.wall()
      this.db.all("INSERT INTO deliveries (endpoint_id, event_id, status, next_at, created_at) VALUES (?, ?, 'pending', ?, ?)", endpoint.id, eventId, now, now)
    }
  }

  deliveries(query: { before?: string; endpointId?: string }): ListPage<Delivery> {
    const args = [query.before === undefined ? Number.MAX_SAFE_INTEGER : into('dlv', query.before, 'delivery')]
    if (query.endpointId !== undefined) args.push(into('we', query.endpointId, 'webhook'))
    const rows = this.db.all<DeliveryRow>(`${QUERY} WHERE deliveries.id < ?${query.endpointId === undefined ? '' : ' AND endpoint_id = ?'} ORDER BY deliveries.id DESC LIMIT ${LIMITS.pageSize + 1}`, ...args)
    return { data: rows.slice(0, LIMITS.pageSize).map(deliveryView), hasMore: rows.length > LIMITS.pageSize }
  }

  /** Sends it again now, with a full set of retries. */
  resend(id: string): Delivery {
    const row = into('dlv', id, 'delivery')
    const [endpoint] = this.db.all<{ enabled: number; removed: number }>('SELECT enabled, removed FROM endpoints JOIN deliveries ON endpoint_id = endpoints.id WHERE deliveries.id = ?', row)
    if (!endpoint) throw missing('delivery')
    if (endpoint.removed) throw new BillingError(409, 'webhook_removed', 'This webhook was removed.')
    if (!endpoint.enabled) throw new BillingError(409, 'webhook_off', 'Turn the webhook on first.')
    this.db.all("UPDATE deliveries SET status = 'pending', tries = 0, next_at = ? WHERE id = ?", this.wall(), row)
    return deliveryView(this.db.all<DeliveryRow>(`${QUERY} WHERE deliveries.id = ?`, row)[0]!)
  }

  /** When the next delivery should go out, taking today's limit into account. */
  nextAt(): number | null {
    const [next] = this.db.all<{ next_at: number }>('SELECT next_at FROM deliveries JOIN endpoints ON endpoints.id = endpoint_id WHERE next_at IS NOT NULL AND enabled = 1 ORDER BY next_at LIMIT 1')
    if (!next) return null
    return this.left() > 0 ? next.next_at : Math.max(next.next_at, (Math.floor(this.wall() / DAY) + 1) * DAY)
  }

  due(limit: number): Outgoing[] {
    const most = Math.min(limit, this.left())
    if (most <= 0) return []
    return this.db.all<DeliveryRow>(`${QUERY} WHERE next_at <= ? AND enabled = 1 ORDER BY next_at, deliveries.id LIMIT ?`, this.wall(), most).map((d) => {
      const event = eventView(d)
      return {
        id: d.id, url: d.url, secret: d.secret, eventId: event.id,
        body: JSON.stringify({ id: event.id, type: event.type, createdAt: new Date(event.createdAt).toISOString(), objectId: event.objectId, customerId: event.customerId, summary: event.summary }),
      }
    })
  }

  finish(id: number, attempt: DeliveryAttempt): void {
    const day = Math.floor(this.wall() / DAY)
    this.db.all('UPDATE workspace SET sends = CASE WHEN sends_day = ? THEN sends + 1 ELSE 1 END, sends_day = ?', day, day)
    const row = this.db.all<{ tries: number; attempts: string }>('SELECT tries, attempts FROM deliveries WHERE id = ?', id)[0]!
    const attempts = JSON.stringify([...JSON.parse(row.attempts) as DeliveryAttempt[], attempt].slice(-12))
    const delivered = attempt.status !== null && attempt.status >= 200 && attempt.status < 300
    const minutes = WEBHOOK_RETRY_MINUTES[row.tries]
    const next = delivered || minutes === undefined ? null : attempt.at + minutes * 60_000
    this.db.all('UPDATE deliveries SET status = ?, tries = tries + 1, attempts = ?, next_at = ? WHERE id = ?', delivered ? 'delivered' : next === null ? 'failed' : 'pending', attempts, next, id)
  }

  private left(): number {
    const [w] = this.db.all<{ kind: string; sends: number; sends_day: number }>('SELECT kind, sends, sends_day FROM workspace')
    return (w!.kind === 'saved' ? LIMITS.savedSends : LIMITS.demoSends) - (w!.sends_day === Math.floor(this.wall() / DAY) ? w!.sends : 0)
  }
}

/** HMAC-SHA256 over the time and the exact body, so a copy cannot be changed or replayed later. */
export async function sign(secret: string, timestamp: number, body: string): Promise<string> {
  const text = new TextEncoder()
  const key = await crypto.subtle.importKey('raw', text.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, text.encode(`${timestamp}.${body}`)))
  return `t=${timestamp},v1=${Array.from(mac, (b) => b.toString(16).padStart(2, '0')).join('')}`
}

export async function deliver(d: Outgoing): Promise<DeliveryAttempt> {
  const at = Date.now()
  try {
    const response = await fetch(d.url, {
      method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(LIMITS.webhookTimeout), body: d.body,
      headers: {
        'Content-Type': 'application/json', 'User-Agent': 'Ledgerline-Webhooks/1', 'Ledgerline-Event-Id': d.eventId,
        'Ledgerline-Signature': await sign(d.secret, Math.floor(at / 1000), d.body),
      },
    })
    await response.body?.cancel()
    const { status } = response
    return { at, status, error: status >= 300 && status < 400 ? 'It answered with a redirect, which is not followed.' : null, ms: Date.now() - at }
  } catch (error) {
    return { at, status: null, error: error instanceof Error && error.name === 'TimeoutError' ? `No answer within ${LIMITS.webhookTimeout / 1000} seconds.` : 'Could not connect.', ms: Date.now() - at }
  }
}

/** Only public HTTPS addresses with a name. Raw IP addresses are never needed, so none are allowed. */
export function urlProblem(raw: string): string | null {
  let url: URL
  try { url = new URL(raw) } catch { return 'Enter a full address, such as https://example.com/webhooks.' }
  if (url.protocol !== 'https:') return 'The address must start with https://.'
  if (url.username || url.password) return 'The address cannot contain a username or password.'
  if (url.port) return 'The address cannot have a port number.'
  const host = url.hostname.toLowerCase().replace(/\.$/, '')
  const last = host.split('.').at(-1)!
  if (!host.includes('.') || host.includes(':') || !/^([a-z]{2,}|xn--[a-z0-9-]+)$/.test(last)
    || ['local', 'localhost', 'internal', 'intranet', 'lan', 'corp', 'private', 'home', 'arpa', 'test', 'invalid', 'onion'].includes(last)) return 'The address must be on the public internet.'
  return null
}

const endpointView = (e: EndpointRow): WebhookEndpoint => ({ id: `we_${e.id}`, url: e.url, types: JSON.parse(e.types) as EventType[], enabled: !!e.enabled, createdAt: e.created_at })
const eventView = (d: DeliveryRow): BillingEvent => ({
  id: `evt_${d.event_id}`, type: d.type, objectId: d.object_id, customerId: d.customer_id === null ? null : `cus_${d.customer_id}`, summary: d.summary, createdAt: d.event_at,
})
const deliveryView = (d: DeliveryRow): Delivery => ({
  id: `dlv_${d.id}`, endpointId: `we_${d.endpoint_id}`, url: d.url, event: eventView(d),
  // Nothing more is sent once the webhook is removed.
  status: d.status === 'pending' && d.removed ? 'failed' : d.status,
  attempts: JSON.parse(d.attempts) as DeliveryAttempt[], nextAt: d.removed ? null : d.next_at, createdAt: d.created_at,
})

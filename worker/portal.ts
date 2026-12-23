// The page a customer uses themselves. A link to it works for an hour and only ever reaches that one customer.
import { sha256 } from '@noble/hashes/sha2.js'
import { HOUR, LIMITS } from '../shared/limits'
import type { PortalHome, PortalSession } from '../shared/types'
import { BillingError, type Billing } from './billing'
import type { Db } from './db'
import type { ApiRequest } from './routes'

const hex = (bytes: Uint8Array) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
export interface Visitor { customerId: string; returnUrl: string | null; expiresAt: number }

export class Portal {
  constructor(private db: Db, private billing: Billing, private wall: () => number = () => Date.now()) {}

  /** `link` is the address of the page, ending where the secret belongs. */
  open(customerId: string, returnUrl: string | null, link: string): PortalSession {
    this.billing.customer(customerId)
    const now = this.wall()
    this.db.all('DELETE FROM portal_sessions WHERE expires_at <= ?', now)
    // An app may open many of these. The oldest makes room.
    this.db.all('DELETE FROM portal_sessions WHERE hash IN (SELECT hash FROM portal_sessions ORDER BY expires_at DESC LIMIT -1 OFFSET ?)', LIMITS.portalSessions - 1)
    const secret = hex(crypto.getRandomValues(new Uint8Array(24)))
    const expiresAt = now + HOUR
    this.db.all('INSERT INTO portal_sessions (hash, customer_id, return_url, expires_at) VALUES (?, ?, ?, ?)', hash(secret), customerId, returnUrl, expiresAt)
    return { url: link + secret, customerId, expiresAt }
  }

  visitor(secretHash: string): Visitor | null {
    const [row] = this.db.all<{ customer_id: string; return_url: string | null; expires_at: number }>('SELECT * FROM portal_sessions WHERE hash = ? AND expires_at > ?', secretHash, this.wall())
    return row ? { customerId: row.customer_id, returnUrl: row.return_url, expiresAt: row.expires_at } : null
  }

  home({ customerId, returnUrl, expiresAt }: Visitor): PortalHome {
    const { name, email, currency, card, credit } = this.billing.customer(customerId)
    const { now, name: business, saved } = this.billing.clock()
    return {
      business: saved ? business : 'Ledgerline demo', now, returnUrl, expiresAt,
      customer: { name, email, currency, card, credit },
      subscriptions: this.billing.subscriptions(customerId),
      invoices: this.billing.invoices({ customerId }).data.slice(0, 24),
      prices: this.billing.prices().filter((p) => p.active && p.currency === currency),
    }
  }

  /** The API request behind a portal request, or a 404 for anything that is not this customer's own. */
  translate({ method, path, body }: ApiRequest, { customerId }: Visitor): ApiRequest {
    const request = (to: string, content: unknown = {}): ApiRequest => ({ method, path: to, query: {}, body: content })
    if (method === 'POST' && path === '/card') return request(`/customers/${customerId}/card`, body)
    const [, kind, id, action] = /^\/(subscriptions|invoices)\/([a-z]+_\d+)(?:\/([a-z]+))?$/.exec(path) ?? []
    if (kind === 'subscriptions' && method === 'POST' && this.billing.subscription(id!).customerId === customerId) {
      if (action === 'preview' || action === 'change') return request(path, body)
      if (action === 'resume') return request(path)
      // A customer keeps what they paid for.
      if (action === 'cancel') return request(path, { when: 'period_end' })
    }
    if (kind === 'invoices' && (method === 'POST' ? action === 'pay' : method === 'GET' && action === undefined) && this.billing.invoice(id!).customerId === customerId) return request(path)
    throw new BillingError(404, 'not_found', 'This does not exist.')
  }
}

const hash = (secret: string) => hex(sha256(new TextEncoder().encode(secret)))

export function checkReturnUrl(raw: string): string {
  let url: URL | null = null
  try { url = new URL(raw) } catch { /* handled below */ }
  if (!url || url.username || url.password || !(url.protocol === 'https:' || (url.protocol === 'http:' && url.hostname === 'localhost'))) {
    throw new BillingError(400, 'invalid_request', 'returnUrl must be an https address, or http://localhost.')
  }
  return url.href
}

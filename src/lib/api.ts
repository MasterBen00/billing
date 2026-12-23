import type {
  ApiFailure, ApiKey, AuditEntry, BillingEvent, Card, ChangePreview, Clock, Coupon, CreditMethod, Customer, Delivery, EventType, Invoice, InvoiceDetail, LedgerEntry, ListPage,
  Me, Overview, PortalHome, PortalInvoice, PortalSession, Price, Product, Role, Subscription, Team, WebhookEndpoint, WorkspaceSummary,
} from '../../shared/types'

export class ApiError extends Error {
  constructor(message: string, public status: number, public code: string) { super(message) }
}

const STORED = 'ledgerline-workspace'
const stored = () => { try { return localStorage.getItem(STORED) } catch { return null } }
/** The saved workspace this tab is in. Null means the demo. */
export let current = stored()
export function chooseWorkspace(id: string | null) {
  current = id
  try { if (id) localStorage.setItem(STORED, id); else localStorage.removeItem(STORED) } catch { /* private mode */ }
}

async function call<T>(method: string, path: string, body?: unknown, workspace = current, bearer?: string): Promise<T> {
  let res: Response
  try {
    res = await fetch(path, {
      method, headers: { ...(bearer === undefined ? {} : { Authorization: `Bearer ${bearer}` }), ...(workspace ? { 'Ledgerline-Workspace': workspace } : {}), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
  } catch {
    throw new ApiError('Could not reach Ledgerline. Check your connection and try again.', 0, 'network')
  }
  const data = await res.json().catch(() => null) as T | ApiFailure | null
  if (!res.ok || data === null) {
    const error = (data as ApiFailure | null)?.error
    throw new ApiError(error?.message ?? 'Something went wrong. Please try again.', res.status, error?.code ?? 'unknown')
  }
  return data as T
}
const get = <T>(path: string, query: Record<string, string | undefined> = {}) => {
  const search = new URLSearchParams(Object.entries(query).filter((q): q is [string, string] => q[1] !== undefined)).toString()
  return call<T>('GET', `/v1${path}${search ? `?${search}` : ''}`)
}
const post = <T>(path: string, body: unknown = {}) => call<T>('POST', `/v1${path}`, body)
const list = <T>(path: string, query?: Record<string, string | undefined>) => get<{ data: T[] }>(path, query).then((r) => r.data)

export type PlanChoice = { priceId: string; quantity: number }
export type Login = { username: string; password: string }

export const api = {
  startDemo: () => call<{ expiresAt: number }>('POST', '/api/demo', undefined, null),
  /** Answers with an error when this browser has no demo. */
  demoClock: () => call<Clock>('GET', '/v1/clock', undefined, null),
  endDemo: () => call('DELETE', '/api/demo'),
  keys: () => call<{ data: ApiKey[] }>('GET', '/api/keys').then((r) => r.data),
  addKey: (name: string) => call<ApiKey & { key: string }>('POST', '/api/keys', { name }),
  removeKey: (id: string) => call('DELETE', `/api/keys/${id}`),

  audit: (before?: string) => call<ListPage<AuditEntry>>('GET', `/api/audit${before ? `?before=${before}` : ''}`),

  me: () => call<Me>('GET', '/api/me'),
  signUp: (login: Login) => call('POST', '/api/accounts', login),
  signIn: (login: Login) => call('POST', '/api/session', login),
  signOut: () => call('DELETE', '/api/session'),
  changePassword: (current: string, next: string) => call('POST', '/api/account/password', { current, next }),
  deleteAccount: (password: string) => call('DELETE', '/api/account', { password }),
  createWorkspace: (name: string, sample: boolean) => call<WorkspaceSummary>('POST', '/api/workspaces', { name, sample }),
  renameWorkspace: (name: string) => call('POST', '/api/workspace', { name }),
  deleteWorkspace: () => call('DELETE', '/api/workspace'),
  team: () => call<Team>('GET', '/api/team'),
  invite: (role: Role) => call<{ token: string }>('POST', '/api/team/invites', { role }),
  removeInvite: (id: string) => call('DELETE', `/api/team/invites/${id}`),
  setRole: (id: string, role: Role) => call('POST', `/api/team/members/${id}`, { role }),
  removeMember: (id: string) => call('DELETE', `/api/team/members/${id}`),
  readInvite: (token: string) => call<{ name: string; role: Role }>('POST', '/api/invites/read', { token }),
  acceptInvite: (token: string) => call<WorkspaceSummary>('POST', '/api/invites/accept', { token }),

  overview: () => get<Overview>('/overview'),
  clock: () => get<Clock>('/clock'),
  advance: (move: { by: 'day' | 'week' | 'month' } | { to: number }) => post<Clock>('/clock/advance', move),
  products: () => list<Product>('/products'),
  createProduct: (input: { name: string; description: string }) => post<Product>('/products', input),
  prices: () => list<Price>('/prices'),
  createPrice: (input: Pick<Price, 'productId' | 'currency' | 'amount' | 'interval' | 'kind' | 'trialDays'> & Partial<Pick<Price, 'perUnits' | 'includedUnits'>>) => post<Price>('/prices', input),
  archivePrice: (id: string) => post<Price>(`/prices/${id}/archive`),
  coupons: () => list<Coupon>('/coupons'),
  createCoupon: (input: Partial<Pick<Coupon, 'percentOff' | 'amountOff' | 'currency' | 'invoices'>> & { code: string }) => post<Coupon>('/coupons', input),
  archiveCoupon: (id: string) => post<Coupon>(`/coupons/${id}/archive`),
  customers: () => list<Customer>('/customers'),
  customer: (id: string) => get<Customer>(`/customers/${id}`),
  createCustomer: (input: Pick<Customer, 'name' | 'email' | 'currency' | 'card'>) => post<Customer>('/customers', input),
  setCard: (id: string, card: Card) => post<Customer>(`/customers/${id}/card`, { card }),
  openPortal: (customerId: string, returnUrl?: string) => post<PortalSession>('/portal-sessions', { customerId, returnUrl }),
  subscriptions: (customerId?: string) => list<Subscription>('/subscriptions', { customerId }),
  subscribe: (input: PlanChoice & { customerId: string; coupon?: string }) => post<Subscription>('/subscriptions', input),
  preview: (id: string, plan: PlanChoice) => post<ChangePreview>(`/subscriptions/${id}/preview`, plan),
  change: (id: string, plan: PlanChoice) => post<Subscription>(`/subscriptions/${id}/change`, plan),
  cancel: (id: string, when: 'now' | 'period_end') => post<Subscription>(`/subscriptions/${id}/cancel`, { when }),
  resume: (id: string) => post<Subscription>(`/subscriptions/${id}/resume`),
  setCoupon: (id: string, code: string | null) => post<Subscription>(`/subscriptions/${id}/coupon`, { code }),
  reportUsage: (subscriptionId: string, id: string, quantity: number) => post<{ accepted: number; duplicates: number }>('/usage', { data: [{ id, subscriptionId, quantity }] }),
  invoices: (query: { before?: string; customerId?: string; status?: string } = {}) => get<ListPage<Invoice>>('/invoices', query),
  invoice: (id: string) => get<InvoiceDetail>(`/invoices/${id}`),
  pay: (id: string) => post<InvoiceDetail>(`/invoices/${id}/pay`),
  credit: (input: { invoiceId: string; amount: number; method: CreditMethod; reason: string }) => post<InvoiceDetail>('/credit-notes', input),
  ledger: (before?: string) => get<ListPage<LedgerEntry>>('/ledger', { before }),
  events: (query: { after?: string; before?: string; customerId?: string } = {}) => get<ListPage<BillingEvent>>('/events', query),
  webhooks: () => list<WebhookEndpoint>('/webhook-endpoints'),
  addWebhook: (url: string, types: EventType[]) => post<WebhookEndpoint & { secret: string }>('/webhook-endpoints', { url, types }),
  setWebhook: (id: string, on: boolean) => post<WebhookEndpoint>(`/webhook-endpoints/${id}/${on ? 'enable' : 'disable'}`),
  removeWebhook: (id: string) => call('DELETE', `/v1/webhook-endpoints/${id}`),
  deliveries: (before?: string) => get<ListPage<Delivery>>('/deliveries', { before }),
  resend: (id: string) => post<Delivery>(`/deliveries/${id}/resend`),
}

/** What a customer can do with a portal link. */
export function portalApi(token: string) {
  const to = <T>(method: string, path: string, body?: unknown) => call<T>(method, `/api/portal${path}`, body, null, token)
  return {
    home: () => to<PortalHome>('GET', ''),
    setCard: (card: Card) => to<Customer>('POST', '/card', { card }),
    preview: (id: string, plan: PlanChoice) => to<ChangePreview>('POST', `/subscriptions/${id}/preview`, plan),
    change: (id: string, plan: PlanChoice) => to<Subscription>('POST', `/subscriptions/${id}/change`, plan),
    cancel: (id: string) => to<Subscription>('POST', `/subscriptions/${id}/cancel`, {}),
    resume: (id: string) => to<Subscription>('POST', `/subscriptions/${id}/resume`, {}),
    invoice: (id: string) => to<PortalInvoice>('GET', `/invoices/${id}`),
    pay: (id: string) => to<PortalInvoice>('POST', `/invoices/${id}/pay`, {}),
  }
}

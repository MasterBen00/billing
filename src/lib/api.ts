import type { ApiFailure, ApiKey, BillingEvent, Card, ChangePreview, Clock, Customer, Invoice, InvoiceDetail, LedgerEntry, ListPage, Overview, Price, Product, Subscription } from '../../shared/types'

export class ApiError extends Error {
  constructor(message: string, public status: number, public code: string) { super(message) }
}

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  let res: Response
  try {
    res = await fetch(path, { method, ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }) })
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

export const api = {
  startDemo: () => call<{ expiresAt: number }>('POST', '/api/demo'),
  endDemo: () => call('DELETE', '/api/demo'),
  keys: () => call<{ data: ApiKey[] }>('GET', '/api/keys').then((r) => r.data),
  addKey: (name: string) => call<ApiKey & { key: string }>('POST', '/api/keys', { name }),
  removeKey: (id: string) => call('DELETE', `/api/keys/${id}`),

  overview: () => get<Overview>('/overview'),
  clock: () => get<Clock>('/clock'),
  advance: (move: { by: 'day' | 'week' | 'month' } | { to: number }) => post<Clock>('/clock/advance', move),
  products: () => list<Product>('/products'),
  createProduct: (input: { name: string; description: string }) => post<Product>('/products', input),
  prices: () => list<Price>('/prices'),
  createPrice: (input: Pick<Price, 'productId' | 'currency' | 'amount' | 'interval' | 'kind' | 'trialDays'>) => post<Price>('/prices', input),
  archivePrice: (id: string) => post<Price>(`/prices/${id}/archive`),
  customers: () => list<Customer>('/customers'),
  customer: (id: string) => get<Customer>(`/customers/${id}`),
  createCustomer: (input: Pick<Customer, 'name' | 'email' | 'currency' | 'card'>) => post<Customer>('/customers', input),
  setCard: (id: string, card: Card) => post<Customer>(`/customers/${id}/card`, { card }),
  subscriptions: (customerId?: string) => list<Subscription>('/subscriptions', { customerId }),
  subscribe: (input: PlanChoice & { customerId: string }) => post<Subscription>('/subscriptions', input),
  preview: (id: string, plan: PlanChoice) => post<ChangePreview>(`/subscriptions/${id}/preview`, plan),
  change: (id: string, plan: PlanChoice) => post<Subscription>(`/subscriptions/${id}/change`, plan),
  cancel: (id: string, when: 'now' | 'period_end') => post<Subscription>(`/subscriptions/${id}/cancel`, { when }),
  resume: (id: string) => post<Subscription>(`/subscriptions/${id}/resume`),
  invoices: (query: { before?: string; customerId?: string; status?: string } = {}) => get<ListPage<Invoice>>('/invoices', query),
  invoice: (id: string) => get<InvoiceDetail>(`/invoices/${id}`),
  pay: (id: string) => post<InvoiceDetail>(`/invoices/${id}/pay`),
  ledger: (before?: string) => get<ListPage<LedgerEntry>>('/ledger', { before }),
  events: (query: { after?: string; before?: string; customerId?: string } = {}) => get<ListPage<BillingEvent>>('/events', query),
}

import type { Currency } from './money'
import type { Interval } from './time'

export const CARDS = ['ok', 'declined', 'insufficient_funds'] as const
/** Test behaviours. No field anywhere accepts a card number. */
export type Card = (typeof CARDS)[number]
export type PriceKind = 'flat' | 'seat'
export type SubscriptionStatus = 'trialing' | 'active' | 'past_due' | 'unpaid' | 'canceled'
export type InvoiceStatus = 'open' | 'paid'
export type LedgerAccount = 'receivable' | 'cash' | 'revenue' | 'customer_credit'

export interface Product { id: string; name: string; description: string; createdAt: number }
export interface Price {
  id: string
  productId: string
  productName: string
  currency: Currency
  amount: number
  interval: Interval
  kind: PriceKind
  trialDays: number
  active: boolean
  createdAt: number
}
export interface Customer {
  id: string
  name: string
  email: string
  currency: Currency
  card: Card
  /** What we owe the customer. Used up by later invoices. */
  credit: number
  createdAt: number
}
export interface Subscription {
  id: string
  customerId: string
  customerName: string
  price: Price
  quantity: number
  status: SubscriptionStatus
  periodStart: number
  periodEnd: number
  cancelAtPeriodEnd: boolean
  canceledAt: number | null
  createdAt: number
}

/** How a line's amount was worked out. `part` and `whole` are milliseconds. */
export type Calculation =
  | { kind: 'full'; unitAmount: number; quantity: number }
  | { kind: 'prorated'; unitAmount: number; quantity: number; part: number; whole: number }
export interface InvoiceLine {
  description: string
  amount: number
  periodStart: number
  periodEnd: number
  calculation: Calculation
}
export interface Payment { id: string; amount: number; status: 'succeeded' | 'failed'; card: Card; failure: string | null; createdAt: number }
export interface Invoice {
  id: string
  number: string
  customerId: string
  customerName: string
  subscriptionId: string
  currency: Currency
  reason: 'start' | 'renewal' | 'change'
  status: InvoiceStatus
  lines: InvoiceLine[]
  total: number
  creditApplied: number
  amountDue: number
  periodStart: number
  createdAt: number
  paidAt: number | null
}
export interface InvoiceDetail extends Invoice { payments: Payment[]; ledger: LedgerEntry[] }

/** Debits are positive and credits negative, so every transaction adds up to zero. */
export interface LedgerEntry {
  id: string
  transaction: string
  account: LedgerAccount
  amount: number
  currency: Currency
  customerId: string
  invoiceId: string
  memo: string
  createdAt: number
}
export interface BillingEvent { id: string; type: string; objectId: string; customerId: string | null; summary: string; createdAt: number }

export interface Clock {
  now: number
  /** Set while the clock is still moving. */
  target: number | null
  nextRenewal: number | null
  rowsUsed: number
  rowsLimit: number
  expiresAt: number
}
export interface ChangePreview {
  lines: InvoiceLine[]
  total: number
  creditApplied: number
  amountDue: number
  creditAdded: number
  periodStart: number
  periodEnd: number
  currency: Currency
}
export interface Overview {
  mrr: { currency: Currency; amount: number }[]
  statuses: Record<SubscriptionStatus, number>
  openInvoices: { currency: Currency; amount: number; count: number }[]
  upcoming: { subscriptionId: string; customerId: string; customerName: string; at: number; amount: number; currency: Currency; trialEnds: boolean; cancels: boolean }[]
  balances: { currency: Currency; account: LedgerAccount; amount: number }[]
}
export interface ApiKey { id: string; name: string; lastFour: string; createdAt: number }
export interface ListPage<T> { data: T[]; hasMore: boolean }
export interface ApiFailure { error: { code: string; message: string } }

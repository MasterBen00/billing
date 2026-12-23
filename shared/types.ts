import type { Currency } from './money'
import type { Interval } from './time'

export const CARDS = ['ok', 'declined', 'insufficient_funds'] as const
/** Test behaviours. No field anywhere accepts a card number. */
export type Card = (typeof CARDS)[number]
export type PriceKind = 'flat' | 'seat' | 'usage'
export type SubscriptionStatus = 'trialing' | 'active' | 'past_due' | 'unpaid' | 'canceled'
export type InvoiceStatus = 'open' | 'paid' | 'void'
export type Role = 'owner' | 'developer' | 'viewer'
export const ROLES = ['owner', 'developer', 'viewer'] as const

export const EVENT_TYPES = [
  'customer.created', 'customer.card_updated',
  'subscription.created', 'subscription.changed', 'subscription.coupon_updated', 'subscription.trial_ended', 'subscription.cancel_scheduled', 'subscription.resumed',
  'subscription.past_due', 'subscription.recovered', 'subscription.unpaid', 'subscription.canceled',
  'invoice.created', 'invoice.voided', 'payment.succeeded', 'payment.failed', 'credit_note.created',
] as const
export type EventType = (typeof EVENT_TYPES)[number]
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
  /** Usage prices only: `amount` buys this many units, after the included ones. */
  perUnits: number
  includedUnits: number
  trialDays: number
  active: boolean
  createdAt: number
}
export interface Coupon {
  id: string
  code: string
  percentOff: number | null
  amountOff: number | null
  /** Set for a fixed amount. */
  currency: Currency | null
  /** How many invoices it applies to. Null means every one. */
  invoices: number | null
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
  coupon: { code: string; percentOff: number | null; amountOff: number | null; invoicesLeft: number | null } | null
  /** Units reported in this period, for usage prices. */
  usage: number
  /** What the next invoice would come to today, before any credit. */
  nextAmount: number
  periodStart: number
  periodEnd: number
  cancelAtPeriodEnd: boolean
  canceledAt: number | null
  createdAt: number
}

/** How a line's amount was worked out. `part` and `whole` are milliseconds. */
export type Calculation =
  | { kind: 'full'; unitAmount: number; quantity: number }
  /** `discount` is what the coupon takes off a full period. */
  | { kind: 'prorated'; unitAmount: number; quantity: number; discount: number; part: number; whole: number }
  | { kind: 'usage'; unitAmount: number; perUnits: number; includedUnits: number; used: number }
  | { kind: 'discount'; percentOff: number | null; of: number }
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
  reason: 'start' | 'renewal' | 'change' | 'usage'
  status: InvoiceStatus
  lines: InvoiceLine[]
  total: number
  creditApplied: number
  amountDue: number
  /** Still to be paid, after any credit note. */
  amountOpen: number
  /** Total of its credit notes. */
  credited: number
  nextRetryAt: number | null
  periodStart: number
  createdAt: number
  paidAt: number | null
}
/** `reduce` lowers an open invoice, `refund` returns a payment and `credit` keeps it for later invoices. */
export type CreditMethod = 'reduce' | 'refund' | 'credit'
export interface CreditNote { id: string; number: string; invoiceId: string; amount: number; method: CreditMethod; reason: string; createdAt: number }
export interface InvoiceDetail extends Invoice {
  payments: Payment[]
  creditNotes: CreditNote[]
  ledger: LedgerEntry[]
  /** The most that can still be credited each way. */
  creditable: Record<CreditMethod, number>
}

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
export interface BillingEvent { id: string; type: EventType; objectId: string; customerId: string | null; summary: string; createdAt: number }

export interface Clock {
  now: number
  /** Set while the clock is still moving. */
  target: number | null
  /** The next renewal, trial end or payment retry. */
  nextDue: number | null
  rowsUsed: number
  rowsLimit: number
  expiresAt: number
  saved: boolean
  name: string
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
export interface UsageReport { id: string; subscriptionId: string; quantity: number }
export interface UsageResult { accepted: number; duplicates: number }

export interface WebhookEndpoint { id: string; url: string; types: EventType[]; enabled: boolean; createdAt: number }
export interface DeliveryAttempt { at: number; status: number | null; error: string | null; ms: number }
export interface Delivery {
  id: string
  endpointId: string
  url: string
  event: BillingEvent
  status: 'pending' | 'delivered' | 'failed'
  attempts: DeliveryAttempt[]
  nextAt: number | null
  createdAt: number
}
export interface PortalSession { url: string; customerId: string; expiresAt: number }
export interface PortalHome {
  business: string
  now: number
  returnUrl: string | null
  expiresAt: number
  customer: Pick<Customer, 'name' | 'email' | 'currency' | 'card' | 'credit'>
  subscriptions: Subscription[]
  invoices: Invoice[]
  /** What they can switch to. */
  prices: Price[]
}
/** An invoice as its customer sees it, without the books behind it. */
export type PortalInvoice = Omit<InvoiceDetail, 'ledger' | 'creditable'>
export interface AuditEntry { id: string; actor: string; action: string; objectId: string | null; at: number; clock: number }

export interface WorkspaceSummary { id: string; name: string; role: Role }
export interface Me { account: { id: string; username: string } | null; workspaces: WorkspaceSummary[]; demo: boolean }
export interface Team {
  members: { id: string; username: string; role: Role; you: boolean }[]
  invites: { id: string; role: Role; expiresAt: number }[]
}
export interface ApiKey { id: string; name: string; lastFour: string; createdAt: number }
export interface ListPage<T> { data: T[]; hasMore: boolean }
export interface ApiFailure { error: { code: string; message: string } }

export const HOUR = 3_600_000
export const DAY = 24 * HOUR

export const LIMITS = {
  demoHours: 24,
  customers: 10,
  products: 10,
  prices: 30,
  subscriptionsPerCustomer: 3,
  apiKeys: 5,
  coupons: 10,
  endpoints: 3,
  portalSessions: 50,
  maxAmount: 100_000_000,
  maxQuantity: 10_000,
  maxTrialDays: 90,
  maxAdvanceDays: 366,
  /** Usage reports in one request. */
  usageBatch: 100,
  /** The most a single usage invoice may come to. */
  maxUsageCharge: 100_000_000_000,
  /** Webhook sends per UTC day. */
  demoSends: 200,
  savedSends: 500,
  webhookTimeout: 5_000,
  /** A saved workspace is deleted after this long without anyone using it. */
  idleDays: 90,
  accounts: 2_000,
  workspacesPerAccount: 3,
  members: 10,
  bodyBytes: 16 * 1024,
  pageSize: 100,
  /** Rows one demo may write in its lifetime. */
  workspaceRows: 6_000,
  /** Rows a saved workspace may write per UTC day. */
  savedRows: 5_000,
  /** Rows all demos together may reserve per UTC day. Cloudflare's free plan allows 100,000. */
  dailyRows: 85_000,
  /** Rows a workspace reserves at a time. */
  leaseRows: 400,
  /** Set aside for creating a demo, which writes about 140. */
  demoRows: 300,
  /** More than any single request or renewal writes. */
  reserveRows: 150,
  /** Renewals handled per invocation while the clock moves. */
  renewalsPerStep: 40,
} as const

/** Days after an invoice is issued when a failed payment is tried again. */
export const RETRY_DAYS = [1, 3, 7] as const
/** Minutes between attempts to deliver a webhook. After the last one it is marked as failed. */
export const WEBHOOK_RETRY_MINUTES = [1, 5, 30, 120, 720] as const

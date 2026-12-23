export const HOUR = 3_600_000
export const DAY = 24 * HOUR

export const LIMITS = {
  demoHours: 24,
  customers: 10,
  products: 10,
  prices: 30,
  subscriptionsPerCustomer: 3,
  apiKeys: 5,
  maxAmount: 100_000_000,
  maxQuantity: 10_000,
  maxTrialDays: 90,
  maxAdvanceDays: 366,
  bodyBytes: 16 * 1024,
  pageSize: 100,
  /** Rows one demo may write in its lifetime. */
  workspaceRows: 6_000,
  /** Rows all demos together may reserve per UTC day. Cloudflare's free plan allows 100,000. */
  dailyRows: 85_000,
  /** Rows a workspace reserves at a time. */
  leaseRows: 300,
  /** Set aside for creating a demo, which writes about 140. */
  demoRows: 200,
  /** More than any single request or renewal writes. */
  reserveRows: 100,
  /** Renewals handled per invocation while the clock moves. */
  renewalsPerStep: 40,
} as const

export const INTERVALS = ['month', 'year'] as const
export type Interval = (typeof INTERVALS)[number]

/**
 * The start of period `n`, counted from the anchor. Always counting from the anchor keeps the billing day:
 * 31 January, 28 February, 31 March (not 28 March).
 */
export function periodAt(anchor: number, interval: Interval, n: number): number {
  const a = new Date(anchor)
  const month = a.getUTCMonth() + n * (interval === 'year' ? 12 : 1)
  const lastDay = new Date(Date.UTC(a.getUTCFullYear(), month + 1, 0)).getUTCDate()
  return Date.UTC(
    a.getUTCFullYear(), month, Math.min(a.getUTCDate(), lastDay),
    a.getUTCHours(), a.getUTCMinutes(), a.getUTCSeconds(), a.getUTCMilliseconds(),
  )
}

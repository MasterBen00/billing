import type { InvoiceLine, Price } from '../../shared/types'
import { formatMoney } from '../../shared/money'
import { DAY } from '../../shared/limits'

const date = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
const time = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'UTC' })
export const formatDate = (at: number) => date.format(at)
export const formatDateTime = (at: number) => `${date.format(at)}, ${time.format(at)}`
export const money = formatMoney

export const seats = (n: number) => `${n} ${n === 1 ? 'seat' : 'seats'}`
export const priceText = (p: Price) => `${formatMoney(p.amount, p.currency)}${p.kind === 'seat' ? ' per seat' : ''} / ${p.interval}`

const days = (ms: number) => {
  const n = Number((ms / DAY).toFixed(2))
  return `${n} ${n === 1 ? 'day' : 'days'}`
}
/** The sum behind a line, in words. The stored calculation is exact to the millisecond. */
export function explain({ calculation: c, amount }: InvoiceLine, currency: string): string {
  const base = `${formatMoney(c.unitAmount, currency)}${c.quantity > 1 ? ` × ${seats(c.quantity)}` : ''}`
  if (c.kind === 'full') return `${base} for a full period`
  return `${base} × ${days(c.part)} left ÷ ${days(c.whole)} in the period = ${formatMoney(Math.abs(amount), currency)}${amount < 0 ? ', given back' : ''}`
}

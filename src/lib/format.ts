import type { Coupon, InvoiceLine, Price, Role } from '../../shared/types'
import { formatMoney } from '../../shared/money'
import { DAY } from '../../shared/limits'

const date = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
const time = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'UTC' })
export const formatDate = (at: number) => date.format(at)
export const formatDateTime = (at: number) => `${date.format(at)}, ${time.format(at)}`
export const money = formatMoney

export const seats = (n: number) => `${n} ${n === 1 ? 'seat' : 'seats'}`
export const units = (n: number) => n.toLocaleString('en-US')
export const ROLE_NAMES: Record<Role, string> = { owner: 'Owner', developer: 'Developer', viewer: 'Read-only' }
export const priceText = (p: Price) => p.kind === 'usage'
  ? `${formatMoney(p.amount, p.currency)} per ${p.perUnits === 1 ? 'unit' : `${units(p.perUnits)} units`}${p.includedUnits ? ` after ${units(p.includedUnits)} included` : ''} / ${p.interval}`
  : `${formatMoney(p.amount, p.currency)}${p.kind === 'seat' ? ' per seat' : ''} / ${p.interval}`

export const discountText = (c: Pick<Coupon, 'percentOff' | 'amountOff'>, currency: string) => (c.percentOff !== null ? `${c.percentOff}% off` : `${formatMoney(c.amountOff!, currency)} off`)
/** Reads "29" or "29.50" as cents. Null if it is not an amount. A decimal number could change it on the way. */
export function readAmount(value: string): number | null {
  const match = /^(\d{1,8})(?:\.(\d{1,2}))?$/.exec(value.trim())
  return match && Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'))
}

const days = (ms: number) => {
  const n = Number((ms / DAY).toFixed(2))
  return `${n} ${n === 1 ? 'day' : 'days'}`
}
/** The sum behind a line, in words. The stored calculation is exact to the millisecond. */
export function explain({ calculation: c, amount }: InvoiceLine, currency: string): string {
  if (c.kind === 'discount') return `${c.percentOff !== null ? `${c.percentOff}% of` : 'Fixed amount off'} ${formatMoney(c.of, currency)}`
  if (c.kind === 'usage') {
    const charged = Math.max(0, c.used - c.includedUnits)
    return `${units(c.used)} used${c.includedUnits ? ` − ${units(c.includedUnits)} included = ${units(charged)}` : ''}. ${formatMoney(c.unitAmount, currency)} for every ${units(c.perUnits)}`
  }
  const base = `${formatMoney(c.unitAmount, currency)}${c.quantity > 1 ? ` × ${seats(c.quantity)}` : ''}`
  if (c.kind === 'full') return `${base} for a full period`
  const price = c.discount ? `(${base} − ${formatMoney(c.discount, currency)} discount)` : base
  return `${price} × ${days(c.part)} left ÷ ${days(c.whole)} in the period = ${formatMoney(Math.abs(amount), currency)}${amount < 0 ? ', given back' : ''}`
}

// Money is always a whole number of the smallest unit (cents, paisa).

export const CURRENCIES = ['USD', 'BDT'] as const
export type Currency = (typeof CURRENCIES)[number]

/** amount × part ÷ whole, rounded half up. BigInt keeps large products exact. */
export function prorate(amount: number, part: number, whole: number): number {
  if (!Number.isSafeInteger(amount) || amount < 0) throw new RangeError('amount must be a whole number of at least 0')
  if (!Number.isSafeInteger(part) || !Number.isSafeInteger(whole) || whole <= 0 || part < 0 || part > whole) {
    throw new RangeError('part must be between 0 and whole')
  }
  const w = BigInt(whole)
  return Number((BigInt(amount) * BigInt(part) * 2n + w) / (w * 2n))
}

/** amount for every `per` units × units, rounded half up. */
export function rate(amount: number, units: number, per: number): number {
  if (![amount, units, per].every(Number.isSafeInteger) || amount < 0 || units < 0 || per <= 0) throw new RangeError('rate needs whole numbers')
  const p = BigInt(per)
  return Number((BigInt(amount) * BigInt(units) * 2n + p) / (p * 2n))
}

export function formatMoney(amount: number, currency: string): string {
  const abs = Math.abs(amount)
  const units = Math.floor(abs / 100).toLocaleString('en-US')
  const text = `${units}.${String(abs % 100).padStart(2, '0')}`
  return `${amount < 0 ? '−' : ''}${currency === 'USD' ? '$' : currency === 'BDT' ? '৳' : `${currency} `}${text}`
}

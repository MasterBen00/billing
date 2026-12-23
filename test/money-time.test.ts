import { describe, expect, it } from 'vitest'
import { formatMoney, prorate } from '../shared/money'
import { periodAt } from '../shared/time'

const at = (text: string) => Date.parse(`${text}T09:30:00Z`)
const days = (anchor: string, interval: 'month' | 'year', count: number) =>
  Array.from({ length: count }, (_, n) => new Date(periodAt(at(anchor), interval, n)).toISOString().slice(0, 10))

describe('money', () => {
  it('rounds half up and never uses fractions', () => {
    expect(prorate(1000, 1, 3)).toBe(333)
    expect(prorate(1000, 2, 3)).toBe(667)
    expect(prorate(5, 1, 2)).toBe(3)
    expect(prorate(9900, 0, 31)).toBe(0)
    expect(prorate(9900, 31, 31)).toBe(9900)
  })
  it('stays exact past the safe multiplication range', () => {
    expect(prorate(999_999_999_999, 31_535_999_999, 31_536_000_000)).toBe(999_999_999_967)
  })
  it('refuses fractions and impossible parts', () => {
    expect(() => prorate(1.5, 1, 2)).toThrow()
    expect(() => prorate(100, 3, 2)).toThrow()
    expect(() => prorate(100, 1, 0)).toThrow()
  })
  it('formats without rounding', () => {
    expect(formatMoney(123_456_789, 'USD')).toBe('$1,234,567.89')
    expect(formatMoney(-5, 'BDT')).toBe('−৳0.05')
  })
})

describe('billing periods', () => {
  it('keeps the 31st after short months', () => {
    expect(days('2027-01-31', 'month', 5)).toEqual(['2027-01-31', '2027-02-28', '2027-03-31', '2027-04-30', '2027-05-31'])
  })
  it('handles leap years', () => {
    expect(days('2028-01-30', 'month', 3)).toEqual(['2028-01-30', '2028-02-29', '2028-03-30'])
    expect(days('2028-02-29', 'year', 5)).toEqual(['2028-02-29', '2029-02-28', '2030-02-28', '2031-02-28', '2032-02-29'])
  })
  it('keeps the time of day and crosses the year', () => {
    expect(new Date(periodAt(at('2027-12-15'), 'month', 1)).toISOString()).toBe('2028-01-15T09:30:00.000Z')
  })
})

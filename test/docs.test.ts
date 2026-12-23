import { expect, it } from 'vitest'
import { DAY } from '../shared/limits'
import { GROUPS, type Endpoint } from '../shared/docs'
import { ADDRESSES, route } from '../worker/routes'
import { seed } from '../worker/seed'
import { audit, open } from './harness'

const endpoints = GROUPS.flatMap((g) => g.endpoints)
const name = (e: Endpoint) => `${e.method} ${e.path}`

it('documents every address once and nothing else', () => {
  expect(endpoints.map(name).sort()).toEqual([...ADDRESSES].sort())
})

it('shows examples that really happen', async () => {
  const w = open(Date.UTC(2026, 11, 1, 9))
  seed(w.billing)
  // Late enough for one payment to have failed.
  w.moveTo(w.billing.clock().now + 18 * DAY)
  const examples: Record<string, unknown> = {}
  const [unpaid] = w.billing.invoices({ status: 'open' }).data
  expect(endpoints.find((e) => e.path === '/invoices/:id/pay')!.id).toBe(unpaid!.id)
  for (const e of endpoints) {
    if (e.fields && e.method === 'POST') {
      const allowed = e.fields.map(([field]) => field.split('[')[0])
      expect(allowed, name(e)).toEqual(expect.arrayContaining(Object.keys(e.body as object)))
    }
    const { status, body } = w.db.transaction(() => route(w, {
      method: e.method, path: e.path.replace(':id', e.id ?? ''), query: {}, body: e.body ?? {}, portalLink: 'https://ledgerline.itsbaniamin.workers.dev/portal#a1b2c3d4e5f6a7b8c9d0_',
    }))
    expect(status, name(e)).toBeLessThan(300)
    const answer = JSON.parse(JSON.stringify(body), (key, value) => {
      if (key === 'secret') return `whsec_${'0'.repeat(48)}`
      if (key === 'url' && String(value).includes('/portal#')) return String(value).replace(/[0-9a-f]{48}$/, '0'.repeat(48))
      // One of each is enough to read.
      return Array.isArray(value) && key !== 'lines' && key !== 'types' && key !== 'ledger' ? value.slice(0, 1) : value
    })
    examples[name(e)] = answer
    // Something to deliver.
    if (name(e) === 'POST /webhook-endpoints') w.billing.payInvoice(unpaid!.id)
  }
  expect(audit(w)).toEqual([])
  await expect(`${JSON.stringify(examples, null, 2)}\n`).toMatchFileSnapshot('../src/lib/examples.json')
})

import { ref, watch } from 'vue'
import type { Router } from 'vue-router'
import { api } from './api'
import { act, happened, moveClock } from './state'

const STORED = 'ledgerline-tour'
const read = () => { try { const n = sessionStorage.getItem(STORED); return n === null ? null : Number(n) } catch { return null } }
/** The step on screen, or null when there is no tour. */
export const tour = ref<number | null>(read())
watch(tour, (n) => { try { if (n === null) sessionStorage.removeItem(STORED); else sessionStorage.setItem(STORED, String(n)) } catch { /* private mode */ } })

export interface Step { title: string; text: string; button: string; run?: (router: Router) => Promise<boolean> }
const HARBOR = 'cus_1'
const ORBIT = 'cus_3'
/** The tour shows the result itself, so the list of what happened would only push it away. */
async function move(to: Parameters<typeof moveClock>[0]) { await moveClock(to); happened.value = null }

export const STEPS: Step[] = [
  {
    title: 'A renewal is about to fail', button: 'Move to the renewal',
    text: 'You run a small software company. Harbor Books pays you $99 a month, but its card no longer works. Move the clock to the renewal and see.',
    async run(router) {
      const subscription = await act(async () => {
        await api.setCard(HARBOR, 'declined')
        return (await api.subscriptions(HARBOR)).find((s) => s.status === 'active')
      })
      if (!subscription) return false
      await move({ to: subscription.periodEnd })
      await router.push(`/app/customers/${HARBOR}`)
      return true
    },
  },
  {
    title: 'The card was declined', button: 'Fix the card and wait a day',
    text: 'The subscription is overdue. Nobody has to chase it: the payment is tried again after 1, 3 and 7 days. Say the customer gets a new card today.',
    async run() {
      if (!await act(() => api.setCard(HARBOR, 'ok'))) return false
      await move({ by: 'day' })
      return true
    },
  },
  {
    title: 'Paid by the retry', button: 'Show a plan change',
    text: 'The second try worked and the subscription is active again, on its usual billing day. Next, where an unusual amount comes from.',
    async run(router) {
      const invoices = await act(() => api.invoices({ customerId: ORBIT }))
      const change = invoices?.data.find((i) => i.reason === 'change')
      if (!change) return false
      await router.push(`/app/invoices/${change.id}`)
      return true
    },
  },
  {
    title: 'Every amount is explained', button: 'Send usage twice',
    text: 'Orbit Analytics went from 6 to 9 seats partway through a month. Each line shows its sum, and the ledger entries always balance. Next, the same usage report sent twice, as a flaky network would.',
    async run(router) {
      const id = `tour-${Date.now().toString(36)}`
      const result = await act(async () => {
        const metered = (await api.subscriptions(ORBIT)).find((s) => s.price.kind === 'usage')!
        await api.reportUsage(metered.id, id, 5000)
        return api.reportUsage(metered.id, id, 5000)
      })
      if (result?.duplicates !== 1) return false
      await router.push(`/app/customers/${ORBIT}`)
      return true
    },
  },
  {
    title: 'Counted once', button: 'See the customer’s page',
    text: 'Two reports of 5,000 calls arrived and only one was counted, because they had the same id. Last, what Orbit Analytics sees when it manages its own plan.',
    async run() {
      const session = await act(() => api.openPortal(ORBIT, `${location.origin}/app`))
      if (!session) return false
      tour.value = STEPS.length - 1
      location.assign(session.url)
      return true
    },
  },
  { title: 'That is the tour', button: 'Keep exploring', text: 'Everything you saw also works through the API. Add a webhook to have these events sent to your own app, or read how to connect one.' },
]

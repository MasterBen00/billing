<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { DAY, RETRY_DAYS } from '../../shared/limits'
import { prorate } from '../../shared/money'
import type { InvoiceLine } from '../../shared/types'
import { api, ApiError, chooseWorkspace } from '../lib/api'
import { reset } from '../lib/state'
import { tour } from '../lib/tour'
import InvoiceLines from '../components/InvoiceLines.vue'
import LogoMark from '../components/LogoMark.vue'
import StatusPill from '../components/StatusPill.vue'
import ThemeToggle from '../components/ThemeToggle.vue'

const router = useRouter()
const busy = ref(false)
const problem = ref('')
const running = ref(false)
onMounted(async () => { try { await api.demoClock(); running.value = true } catch { /* no demo yet */ } })
async function start() {
  if (running.value && !confirm('Start again with fresh sample data? You will not be able to return to your current demo.')) return
  busy.value = true
  problem.value = ''
  try {
    await api.startDemo()
    chooseWorkspace(null)
    reset()
    tour.value = 0
    router.push('/app')
  } catch (error) { problem.value = error instanceof ApiError ? error.message : 'The demo could not start. Please try again.' }
  busy.value = false
}

function resume() { chooseWorkspace(null); reset(); router.push('/app') }

// A real calculation with the same code the service uses.
const from = Date.UTC(2027, 0, 16)
const to = Date.UTC(2027, 1, 1)
const line = (quantity: number, sign: number, text: string): InvoiceLine => ({
  description: `${text} Team monthly, ${quantity} seats`, amount: sign * prorate(1200 * quantity, to - from, 31 * DAY), periodStart: from, periodEnd: to,
  calculation: { kind: 'prorated', unitAmount: 1200, quantity, discount: 0, part: to - from, whole: 31 * DAY },
})
const lines = [line(6, -1, 'Unused time on'), line(9, 1, 'Remaining time on')]
const total = lines[0]!.amount + lines[1]!.amount
// The words are those on the buttons and fields of the dashboard.
const steps = [
  { title: 'Open a sample customer', before: 'Go to Customers and choose', label: 'Harbor Books', after: '.' },
  { title: 'Set their test card to decline', before: 'Under Test card, choose', label: 'The card is declined', after: '.' },
  { title: 'Advance the billing clock', before: 'On the Test clock, press', label: '+1 month', after: '.' },
]
const retryDays = new Intl.ListFormat('en-GB').format(RETRY_DAYS.map(String))
</script>

<template>
  <div class="mx-auto max-w-6xl px-4 pb-16 sm:px-6">
    <header class="flex flex-wrap items-center justify-between gap-3 py-5"><span class="flex items-center gap-2 sm:gap-3"><LogoMark /><span class="font-display font-semibold sm:text-lg">Ledgerline</span></span><span class="flex items-center gap-3 whitespace-nowrap sm:gap-4"><RouterLink to="/docs" class="link text-sm max-sm:hidden">API docs</RouterLink><RouterLink to="/account" class="link text-sm">Sign in</RouterLink><ThemeToggle /></span></header>
    <main>
      <div class="grid items-center gap-12 py-10 lg:grid-cols-[1.1fr_1fr] lg:py-20">
        <div>
          <h1 class="text-4xl leading-[1.08] font-semibold sm:text-6xl">Test a month of subscription billing in minutes.</h1>
          <p class="mt-5 max-w-xl text-lg leading-relaxed text-muted">Start with a sample customer, set their test card to decline, and fast-forward the billing clock. See the renewal invoice, the failed payment, and what happens after the retries.</p>
          <div class="mt-8 flex flex-wrap gap-3">
            <button v-if="running" class="btn btn-primary" @click="resume">Continue your demo</button>
            <button :key="String(running)" class="btn" :class="running ? 'btn-ghost' : 'btn-primary'" :disabled="busy" @click="start">{{ busy ? 'Preparing sample data…' : running ? 'Start a new one' : 'Start the demo' }}</button>
          </div>
          <p v-if="problem" class="mt-4 text-sm text-danger" role="alert">{{ problem }}</p>
          <p class="mt-4 text-sm text-muted">No account required. All payments are simulated.</p>
        </div>
        <section class="card p-6" aria-labelledby="failed-renewal">
          <h2 id="failed-renewal" class="text-lg font-semibold">Try this first: a renewal that fails</h2>
          <ol class="mt-5 grid gap-5">
            <li v-for="(step, i) in steps" :key="step.title" class="flex gap-4">
              <span class="grid size-7 shrink-0 place-items-center rounded-full bg-raised text-sm font-semibold" aria-hidden="true">{{ i + 1 }}</span>
              <div><h3 class="font-semibold">{{ step.title }}</h3><p class="mt-1 text-sm leading-relaxed text-muted">{{ step.before }} <strong class="font-semibold text-fg">{{ step.label }}</strong>{{ step.after }}</p></div>
            </li>
          </ol>
          <div class="mt-6 border-t border-line pt-5">
            <h3 class="text-sm font-semibold">What you will see</h3>
            <dl class="mt-3 grid gap-3 text-sm">
              <div class="flex items-center justify-between gap-4"><dt class="text-muted">The renewal invoice</dt><dd><StatusPill status="open" /></dd></div>
              <div class="flex items-center justify-between gap-4"><dt class="text-muted">The payment, and the retries after {{ retryDays }} days</dt><dd><StatusPill status="failed" /></dd></div>
              <div class="flex items-center justify-between gap-4"><dt class="text-muted">The subscription, after the last retry</dt><dd><StatusPill status="unpaid" /></dd></div>
            </dl>
          </div>
          <p class="mt-5 text-sm text-muted">A guided tour opens with the demo and can do these steps for you.</p>
        </section>
      </div>
      <section class="flex flex-wrap items-center justify-between gap-x-12 gap-y-6 border-t border-line py-10" aria-labelledby="spring-boot">
        <div class="max-w-2xl">
          <h2 id="spring-boot" class="text-2xl font-semibold">Building a Spring Boot app?</h2>
          <p class="mt-2 leading-relaxed text-muted">Use the open-source starter to call the Ledgerline API, receive signed webhooks, and test how your app responds when a subscription becomes unpaid.</p>
        </div>
        <a href="https://github.com/MasterBen00/ledgerline-spring-boot-starter" class="btn btn-ghost">View Spring Boot starter</a>
      </section>
      <section class="grid items-center gap-8 border-t border-line py-10 lg:grid-cols-2 lg:gap-12" aria-labelledby="plan-change">
        <div>
          <h2 id="plan-change" class="text-2xl font-semibold">Every invoice shows the sum behind each line</h2>
          <p class="mt-2 max-w-xl leading-relaxed text-muted">Here a customer adds three seats halfway through January. The unused time on the old plan is taken off, and the rest of the month is charged at the new one.</p>
        </div>
        <div class="card p-6"><InvoiceLines :lines="lines" currency="USD" :total="total" :credit-applied="0" :amount-due="total" /></div>
      </section>
      <section class="grid gap-8 border-t border-line pt-10 sm:grid-cols-2 lg:grid-cols-4">
        <div><h2 class="text-lg font-semibold">Billed once, always</h2><p class="mt-2 text-sm leading-relaxed text-muted">A renewal that runs twice changes nothing. The database itself refuses a second invoice for the same period.</p></div>
        <div><h2 class="text-lg font-semibold">Books that balance</h2><p class="mt-2 text-sm leading-relaxed text-muted">Each invoice, payment and credit is a double entry in a ledger that cannot be edited afterwards.</p></div>
        <div><h2 class="text-lg font-semibold">Safe to retry</h2><p class="mt-2 text-sm leading-relaxed text-muted">Send a request again with the same key and you get the first answer back, not a second charge. Usage reported twice counts once.</p></div>
        <div><h2 class="text-lg font-semibold">Webhooks that arrive</h2><p class="mt-2 text-sm leading-relaxed text-muted">Each event is signed and sent to your app. If it is down, Ledgerline tries again for up to 15 hours.</p></div>
      </section>
      <p class="mt-10 text-sm text-muted">Your demo is private to this browser and deleted after a day. <RouterLink to="/account" class="link">Create an account</RouterLink> to keep a workspace and share it with a team.</p>
    </main>
    <footer class="mt-16 flex flex-wrap justify-between gap-4 border-t border-line pt-6 text-sm text-muted"><span>Made by <a href="https://baniamin.com" class="link">Baniamin Shams</a></span><RouterLink to="/docs" class="link">API docs</RouterLink></footer>
  </div>
</template>

<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { DAY } from '../../shared/limits'
import { prorate } from '../../shared/money'
import type { InvoiceLine } from '../../shared/types'
import { api, ApiError, chooseWorkspace } from '../lib/api'
import { reset } from '../lib/state'
import { tour } from '../lib/tour'
import InvoiceLines from '../components/InvoiceLines.vue'
import LogoMark from '../components/LogoMark.vue'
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
</script>

<template>
  <div class="mx-auto max-w-6xl px-4 pb-16 sm:px-6">
    <header class="flex items-center justify-between gap-4 py-5"><span class="flex items-center gap-3"><LogoMark /><span class="font-display text-lg font-semibold">Ledgerline</span></span><span class="flex items-center gap-4"><RouterLink to="/docs" class="link text-sm">API docs</RouterLink><RouterLink to="/account" class="link text-sm">Sign in</RouterLink><ThemeToggle /></span></header>
    <main>
      <div class="grid items-center gap-12 py-10 lg:grid-cols-[1.1fr_1fr] lg:py-20">
        <div>
          <h1 class="text-4xl leading-[1.08] font-semibold sm:text-6xl">Subscription billing you can fast-forward</h1>
          <p class="mt-5 max-w-xl text-lg leading-relaxed text-muted">Move the clock a month ahead and watch renewals run, a failed card being retried and the books stay balanced. It is a working billing service in test mode, so no real money moves.</p>
          <div class="mt-8 flex flex-wrap gap-3">
            <button v-if="running" class="btn btn-primary" @click="resume">Continue your demo</button>
            <button :key="String(running)" class="btn" :class="running ? 'btn-ghost' : 'btn-primary'" :disabled="busy" @click="start">{{ busy ? 'Preparing sample data…' : running ? 'Start a new one' : 'Start the demo' }}</button>
          </div>
          <p v-if="problem" class="mt-4 text-sm text-danger" role="alert">{{ problem }}</p>
          <p class="mt-4 text-sm text-muted">It starts with a two-minute tour. No sign-up. Your demo is private to this browser and deleted after a day. <RouterLink to="/account" class="link">Create an account</RouterLink> to keep a workspace and share it with a team.</p>
        </div>
        <section class="card p-6" aria-label="Example of a plan change">
          <h2 class="text-lg font-semibold">Three more seats, halfway through January</h2>
          <p class="mt-1 mb-4 text-sm text-muted">Every invoice shows the sum behind each line.</p>
          <InvoiceLines :lines="lines" currency="USD" :total="total" :credit-applied="0" :amount-due="total" />
        </section>
      </div>
      <section class="grid gap-8 border-t border-line pt-10 sm:grid-cols-2 lg:grid-cols-4">
        <div><h2 class="text-lg font-semibold">Billed once, always</h2><p class="mt-2 text-sm leading-relaxed text-muted">A renewal that runs twice changes nothing. The database itself refuses a second invoice for the same period.</p></div>
        <div><h2 class="text-lg font-semibold">Books that balance</h2><p class="mt-2 text-sm leading-relaxed text-muted">Each invoice, payment and credit is a double entry in a ledger that cannot be edited afterwards.</p></div>
        <div><h2 class="text-lg font-semibold">Safe to retry</h2><p class="mt-2 text-sm leading-relaxed text-muted">Send a request again with the same key and you get the first answer back, not a second charge. Usage reported twice counts once.</p></div>
        <div><h2 class="text-lg font-semibold">Webhooks that arrive</h2><p class="mt-2 text-sm leading-relaxed text-muted">Each event is signed and sent to your app. If it is down, Ledgerline tries again for up to 15 hours.</p></div>
      </section>
    </main>
    <footer class="mt-16 border-t border-line pt-6 text-sm text-muted">Made by <a href="https://baniamin.com" class="link">Baniamin Shams</a></footer>
  </div>
</template>

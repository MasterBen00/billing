<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue'
import type { Card, ChangePreview, PortalInvoice, Subscription } from '../../shared/types'
import { ApiError, portalApi } from '../lib/api'
import { discountText, formatDate, money, priceText, seats, units } from '../lib/format'
import { notify } from '../lib/toast'
import InvoiceLines from '../components/InvoiceLines.vue'
import Modal from '../components/Modal.vue'
import StatusPill from '../components/StatusPill.vue'
import ThemeToggle from '../components/ThemeToggle.vue'

const STORED = 'ledgerline-portal'
/** Taken out of the address at once, so it is not left in the history or copied by accident. */
function takeToken(): string {
  const fresh = location.hash.slice(1)
  try {
    if (fresh) sessionStorage.setItem(STORED, fresh)
    else return sessionStorage.getItem(STORED) ?? ''
  } catch { /* private mode */ }
  history.replaceState(history.state, '', '/portal')
  return fresh
}
const api = portalApi(takeToken())
const data = ref<Awaited<ReturnType<typeof api.home>> | null>(null)
const problem = ref('')
const busy = ref(false)
async function load() { try { data.value = await api.home() } catch (error) { problem.value = error instanceof ApiError ? error.message : 'Something went wrong. Please try again.' } }
onMounted(load)
async function run<T>(work: () => Promise<T>, done?: string): Promise<T | null> {
  busy.value = true
  try {
    const result = await work()
    if (done) notify(done)
    return result
  } catch (error) {
    notify(error instanceof ApiError ? error.message : 'Something went wrong. Please try again.', 'error')
    return null
  } finally {
    await load()
    busy.value = false
  }
}
const live = computed(() => data.value?.subscriptions.filter((s) => s.status !== 'canceled') ?? [])
const unpaid = computed(() => data.value?.invoices.find((i) => i.status === 'open'))
const back = computed(() => (data.value?.returnUrl ? new URL(data.value.returnUrl).host : ''))
async function pay() {
  const invoice = await run(() => api.pay(unpaid.value!.id))
  if (invoice) notify(invoice.status === 'paid' ? 'Paid. Thank you.' : `Payment failed. ${invoice.payments.at(-1)?.failure ?? ''}`, invoice.status === 'paid' ? 'ok' : 'error')
}
const when = (s: Subscription) => s.status === 'unpaid' ? 'Stopped until the open invoice is paid' : s.status === 'past_due' ? 'Waiting for payment'
  : `${s.cancelAtPeriodEnd ? 'Ends' : s.status === 'trialing' ? 'Trial ends' : 'Renews'} ${formatDate(s.periodEnd)}`

const changeModal = ref<InstanceType<typeof Modal>>()
const editing = ref<Subscription>()
const form = reactive({ priceId: '', quantity: 1 })
const preview = ref<ChangePreview | null>(null)
const refused = ref('')
const options = computed(() => data.value?.prices ?? [])
const plan = computed(() => ({ priceId: form.priceId, quantity: options.value.find((p) => p.id === form.priceId)?.kind === 'seat' ? Math.floor(Number(form.quantity)) || 1 : 1 }))
const same = computed(() => !!editing.value && editing.value.price.id === plan.value.priceId && editing.value.quantity === plan.value.quantity)
function edit(s: Subscription) { editing.value = s; Object.assign(form, { priceId: s.price.id, quantity: s.quantity }); changeModal.value?.open() }
let turn = 0
watch([() => plan.value.priceId, () => plan.value.quantity, editing], async () => {
  const mine = ++turn
  preview.value = null
  refused.value = ''
  if (!editing.value || same.value) return
  await new Promise((resolve) => setTimeout(resolve, 250))
  if (mine !== turn) return
  try {
    const result = await api.preview(editing.value.id, plan.value)
    if (mine === turn) preview.value = result
  } catch (error) { if (mine === turn) refused.value = error instanceof ApiError ? error.message : 'The cost could not be worked out.' }
})
async function change() { if (await run(() => api.change(editing.value!.id, plan.value), 'Plan changed')) { changeModal.value?.close(); editing.value = undefined } }

const invoiceModal = ref<InstanceType<typeof Modal>>()
const invoice = ref<PortalInvoice | null>(null)
async function show(id: string) { invoice.value = await run(() => api.invoice(id)); if (invoice.value) invoiceModal.value?.open() }
</script>

<template>
  <div class="mx-auto max-w-3xl px-4 pb-16 sm:px-6">
    <header class="flex items-center justify-between gap-4 py-5">
      <a v-if="data?.returnUrl" :href="data.returnUrl" class="link text-sm" rel="noopener">Back to {{ back }}</a><span v-else class="font-display font-semibold">{{ data?.business }}</span>
      <ThemeToggle />
    </header>
    <main v-if="data" class="mt-6">
      <p v-if="data.returnUrl" class="text-sm text-muted">{{ data.business }}</p>
      <h1 class="text-3xl font-semibold">Billing for {{ data.customer.name }}</h1>
      <p class="mt-1 text-sm text-muted">{{ data.customer.email }}<template v-if="data.customer.credit"> · {{ money(data.customer.credit, data.customer.currency) }} credit for your next invoice</template></p>

      <div v-if="unpaid" class="mt-6 flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-danger/40 bg-danger/10 p-4">
        <p class="text-sm"><strong>{{ money(unpaid.amountOpen, unpaid.currency) }} could not be charged.</strong> Choose a working card below, then pay.</p>
        <button class="btn btn-primary btn-sm" :disabled="busy" @click="pay">Pay now</button>
      </div>

      <section class="mt-8">
        <h2 class="mb-3 text-lg font-semibold">Your plan</h2>
        <div class="grid gap-3">
          <article v-for="s in live" :key="s.id" class="card p-5">
            <div class="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h3 class="font-semibold">{{ s.price.productName }}<template v-if="s.price.kind === 'seat'">, {{ seats(s.quantity) }}</template></h3>
                <p class="mt-1 text-sm text-muted">{{ priceText(s.price) }}</p>
                <p v-if="s.price.kind === 'usage'" class="mt-1 text-sm">{{ units(s.usage) }} used, {{ money(s.nextAmount, s.price.currency) }} so far</p>
                <p v-if="s.coupon" class="mt-1 text-sm">{{ discountText(s.coupon, s.price.currency) }} with {{ s.coupon.code }}</p>
                <p class="mt-1 text-sm text-muted">{{ when(s) }}</p>
              </div>
              <StatusPill :status="s.status" />
            </div>
            <div class="mt-4 flex flex-wrap gap-2">
              <button v-if="s.status === 'active' || s.status === 'trialing'" class="btn btn-ghost btn-sm" :disabled="busy" @click="edit(s)">Change plan</button>
              <button v-if="s.cancelAtPeriodEnd" class="btn btn-ghost btn-sm" :disabled="busy" @click="run(() => api.resume(s.id), 'Your plan continues')">Keep my plan</button>
              <button v-else-if="s.status !== 'unpaid'" class="btn btn-danger btn-sm" :disabled="busy" @click="run(() => api.cancel(s.id), `You can use it until ${formatDate(s.periodEnd)}`)">Cancel plan</button>
            </div>
          </article>
          <p v-if="!live.length" class="card p-5 text-sm text-muted">You have no plan at the moment.</p>
        </div>
      </section>

      <section class="mt-8">
        <h2 class="mb-3 text-lg font-semibold">Payment card</h2>
        <div class="card p-5"><label><span class="label">This is a test, so pick how the card behaves. Never enter a real card number.</span>
          <select class="field" :value="data.customer.card" :disabled="busy" @change="run(() => api.setCard(($event.target as HTMLSelectElement).value as Card), 'Card changed')"><option value="ok">Test card that works</option><option value="declined">Test card that is declined</option><option value="insufficient_funds">Test card without enough money</option></select>
        </label></div>
      </section>

      <section class="mt-8">
        <h2 class="mb-3 text-lg font-semibold">Invoices</h2>
        <ul v-if="data.invoices.length" class="card px-5">
          <li v-for="i in data.invoices" :key="i.id" class="flex items-center justify-between gap-4 border-t border-line py-3 text-sm first:border-t-0">
            <span><button class="link" :disabled="busy" @click="show(i.id)">{{ i.number }}</button><span class="block text-xs text-muted">{{ formatDate(i.createdAt) }}</span></span>
            <span class="flex flex-wrap items-center justify-end gap-x-4 gap-y-1"><StatusPill :status="i.status" /><span class="money">{{ money(i.total, i.currency) }}</span></span>
          </li>
        </ul>
        <p v-else class="card p-5 text-sm text-muted">No invoices yet.</p>
      </section>
      <p class="mt-10 text-xs text-muted">Test mode by Ledgerline. No real money moves. This link stops working after an hour.</p>
    </main>
    <main v-else-if="problem" class="card mx-auto mt-16 max-w-md p-8 text-center"><h1 class="text-2xl font-semibold">This page is closed</h1><p class="mt-2 text-muted">{{ problem }}</p></main>

    <Modal ref="changeModal" title="Change your plan">
      <form class="grid gap-4" @submit.prevent="change">
        <label><span class="label">Plan</span><select v-model="form.priceId" class="field"><option v-if="editing && !options.some((p) => p.id === editing!.price.id)" :value="editing.price.id">{{ editing.price.productName }}, {{ priceText(editing.price) }}</option><option v-for="p in options" :key="p.id" :value="p.id">{{ p.productName }}, {{ priceText(p) }}</option></select></label>
        <label v-if="options.find((p) => p.id === form.priceId)?.kind === 'seat'"><span class="label">Seats</span><input v-model.number="form.quantity" class="field" type="number" min="1" max="10000" step="1" required /></label>
        <div v-if="preview" class="rounded-xl bg-raised p-4">
          <InvoiceLines v-if="preview.lines.length" :lines="preview.lines" :currency="preview.currency" :total="preview.total" :credit-applied="preview.creditApplied" :amount-due="preview.amountDue" />
          <p v-else class="text-sm">Nothing is charged now. Your next date is {{ formatDate(preview.periodEnd) }}.</p>
        </div>
        <p v-if="refused" class="text-sm text-danger" role="alert">{{ refused }}</p>
        <button class="btn btn-primary" :disabled="busy || same || !preview">{{ same ? 'Choose a different plan or number of seats' : 'Confirm change' }}</button>
      </form>
    </Modal>
    <Modal ref="invoiceModal" :title="invoice?.number ?? 'Invoice'">
      <template v-if="invoice">
        <InvoiceLines :lines="invoice.lines" :currency="invoice.currency" :total="invoice.total" :credit-applied="invoice.creditApplied" :amount-due="invoice.amountDue" />
        <p v-for="n in invoice.creditNotes" :key="n.id" class="mt-3 text-sm text-muted">{{ n.number }}: {{ money(n.amount, invoice.currency) }} credited. {{ n.reason }}</p>
      </template>
    </Modal>
  </div>
</template>

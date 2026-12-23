<script setup lang="ts">
import { computed, reactive, ref } from 'vue'
import { useRoute } from 'vue-router'
import type { Card, Subscription } from '../../shared/types'
import { api } from '../lib/api'
import { discountText, formatDate, money, priceText, seats, units } from '../lib/format'
import { act, canEdit, useData } from '../lib/state'
import CopyButton from '../components/CopyButton.vue'
import EventList from '../components/EventList.vue'
import Modal from '../components/Modal.vue'
import PlanForm from '../components/PlanForm.vue'
import StatusPill from '../components/StatusPill.vue'

const id = useRoute().params.id as string
const { data, error } = useData(async () => {
  const [customer, subscriptions, invoices, events, prices, coupons] = await Promise.all([api.customer(id), api.subscriptions(id), api.invoices({ customerId: id }), api.events({ customerId: id }), api.prices(), api.coupons()])
  return { customer, subscriptions, invoices: invoices.data, events: events.data, prices, coupons: coupons.filter((c) => c.active) }
})
const open = computed(() => data.value?.invoices.find((i) => i.status === 'open'))
const modal = ref<InstanceType<typeof Modal>>()
const editing = ref<Subscription>()
const formKey = ref(0)
const busy = ref(false)
function edit(subscription?: Subscription) { editing.value = subscription; formKey.value++; modal.value?.open() }
async function run(work: () => Promise<unknown>, done?: string) { busy.value = true; await act(work, done); busy.value = false }
async function addCoupon(s: Subscription, select: HTMLSelectElement) { const code = select.value; select.value = ''; await run(() => api.setCoupon(s.id, code), 'Applies from the next invoice') }
async function pay() {
  busy.value = true
  const invoice = await act(() => api.pay(open.value!.id))
  busy.value = false
  if (invoice) (await import('../lib/toast')).notify(invoice.status === 'paid' ? 'Invoice paid' : `Payment failed. ${invoice.payments.at(-1)?.failure ?? ''}`, invoice.status === 'paid' ? 'ok' : 'error')
}
const portal = ref('')
const portalModal = ref<InstanceType<typeof Modal>>()
async function openPortal() {
  busy.value = true
  const session = await act(() => api.openPortal(id))
  busy.value = false
  if (session) { portal.value = session.url; portalModal.value?.open() }
}
const usage = reactive({ id: '', subscription: '', quantity: 1000 })
const usageModal = ref<InstanceType<typeof Modal>>()
function openUsage(s: Subscription) { Object.assign(usage, { subscription: s.id, id: `report-${Date.now().toString(36)}` }); usageModal.value?.open() }
async function sendUsage() {
  busy.value = true
  const result = await act(() => api.reportUsage(usage.subscription, usage.id, usage.quantity))
  busy.value = false
  if (result) (await import('../lib/toast')).notify(result.accepted ? `Counted ${units(usage.quantity)}` : 'Already counted, so nothing was added')
}
const when = (s: Subscription) => s.status === 'canceled' ? `Ended ${formatDate(s.canceledAt!)}`
  : s.status === 'unpaid' ? 'Stopped after the last payment retry. It continues once the open invoice is settled.'
    : s.status === 'past_due' ? open.value?.nextRetryAt ? `Payment is tried again ${formatDate(open.value.nextRetryAt)}` : 'Waiting for payment'
      : `${s.cancelAtPeriodEnd ? 'Cancels' : s.status === 'trialing' ? 'Trial ends' : 'Renews'} ${formatDate(s.periodEnd)}`
</script>

<template>
  <p v-if="error" class="text-danger">{{ error }}</p>
  <template v-if="data">
    <RouterLink to="/app/customers" class="link text-sm">All customers</RouterLink>
    <div class="mt-2 flex flex-wrap items-center justify-between gap-3"><h1 class="text-3xl font-semibold">{{ data.customer.name }}</h1><button v-if="canEdit" class="btn btn-ghost btn-sm" :disabled="busy" @click="openPortal">Open customer portal</button></div>
    <p class="mt-1 text-sm text-muted">{{ data.customer.email }}<template v-if="data.customer.credit"> · {{ money(data.customer.credit, data.customer.currency) }} credit for the next invoice</template></p>

    <div v-if="open" class="mt-5 flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-danger/40 bg-danger/10 p-4">
      <p class="text-sm"><strong>{{ money(open.amountOpen, open.currency) }} is not paid.</strong> {{ open.nextRetryAt ? `It is tried again automatically on ${formatDate(open.nextRetryAt)}.` : 'There are no automatic retries left.' }} {{ data.customer.card === 'ok' ? 'The test card works now.' : 'Switch the test card to one that works to see it succeed.' }}</p>
      <div class="flex gap-2"><RouterLink :to="`/app/invoices/${open.id}`" class="btn btn-ghost btn-sm">See invoice</RouterLink><button v-if="canEdit" class="btn btn-primary btn-sm" :disabled="busy" @click="pay">Try payment</button></div>
    </div>

    <div class="mt-6 grid grid-cols-1 gap-8 lg:grid-cols-[1.35fr_1fr]">
      <div class="grid min-w-0 grid-cols-1 content-start gap-8">
        <section>
          <div class="mb-3 flex items-center justify-between gap-4"><h2 class="text-lg font-semibold">Subscriptions</h2><button v-if="canEdit" class="btn btn-ghost btn-sm" @click="edit()">Start new</button></div>
          <div class="grid gap-3">
            <article v-for="s in data.subscriptions" :key="s.id" class="card p-5">
              <div class="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h3 class="font-semibold">{{ s.price.productName }}<template v-if="s.price.kind === 'seat'">, {{ seats(s.quantity) }}</template></h3>
                  <p class="mt-1 text-sm text-muted">{{ priceText(s.price) }}</p>
                  <p class="mt-1 text-sm text-muted">{{ when(s) }}</p>
                  <p v-if="s.price.kind === 'usage' && s.status !== 'canceled'" class="mt-1 text-sm">{{ units(s.usage) }} used this period, {{ money(s.nextAmount, s.price.currency) }} so far</p>
                  <p v-if="s.coupon && s.status !== 'canceled'" class="mt-1 text-sm">{{ s.coupon.code }}, {{ discountText(s.coupon, s.price.currency) }}{{ s.coupon.invoicesLeft === null ? '' : `, ${s.coupon.invoicesLeft} more ${s.coupon.invoicesLeft === 1 ? 'invoice' : 'invoices'}` }}</p>
                </div>
                <StatusPill :status="s.status" />
              </div>
              <div v-if="s.status !== 'canceled' && canEdit" class="mt-4 flex flex-wrap gap-2">
                <button v-if="s.status === 'active' || s.status === 'trialing'" class="btn btn-ghost btn-sm" :disabled="busy" @click="edit(s)">Change plan</button>
                <button v-if="s.price.kind === 'usage' && s.status !== 'unpaid'" class="btn btn-ghost btn-sm" :disabled="busy" @click="openUsage(s)">Report usage</button>
                <button v-if="s.coupon" class="btn btn-ghost btn-sm" :disabled="busy" @click="run(() => api.setCoupon(s.id, null), 'Coupon removed')">Remove coupon</button>
                <select v-else-if="data.coupons.length" class="btn btn-ghost btn-sm" aria-label="Add a coupon" :disabled="busy" @change="addCoupon(s, $event.target as HTMLSelectElement)"><option value="">Add coupon</option><option v-for="c in data.coupons" :key="c.id" :value="c.code">{{ c.code }}</option></select>
                <button v-if="s.cancelAtPeriodEnd" class="btn btn-ghost btn-sm" :disabled="busy" @click="run(() => api.resume(s.id), 'It will keep renewing')">Keep renewing</button>
                <button v-else-if="s.status !== 'unpaid'" class="btn btn-ghost btn-sm" :disabled="busy" @click="run(() => api.cancel(s.id, 'period_end'), 'Cancels at the end of this period')">Cancel at period end</button>
                <button class="btn btn-danger btn-sm" :disabled="busy" @click="run(() => api.cancel(s.id, 'now'), 'Subscription cancelled')">Cancel now</button>
              </div>
            </article>
            <p v-if="!data.subscriptions.length" class="card p-5 text-sm text-muted">No subscription yet.</p>
          </div>
        </section>
        <section>
          <h2 class="mb-3 text-lg font-semibold">Invoices</h2>
          <div v-if="data.invoices.length" class="card overflow-x-auto">
            <table class="table"><thead><tr><th>Invoice</th><th>Date</th><th>Status</th><th class="right">Total</th></tr></thead>
              <tbody><tr v-for="i in data.invoices" :key="i.id"><td><RouterLink :to="`/app/invoices/${i.id}`" class="link">{{ i.number }}</RouterLink></td><td class="whitespace-nowrap">{{ formatDate(i.createdAt) }}</td><td><StatusPill :status="i.status" /></td><td class="right money">{{ money(i.total, i.currency) }}</td></tr></tbody></table>
          </div>
          <p v-else class="card p-5 text-sm text-muted">No invoices yet.</p>
        </section>
      </div>
      <div class="grid min-w-0 grid-cols-1 content-start gap-8">
        <section>
          <h2 class="mb-3 text-lg font-semibold">Test card</h2>
          <div class="card p-5">
            <label><span class="label">What happens when this customer is charged</span>
              <select class="field" :value="data.customer.card" :disabled="busy || !canEdit" @change="run(() => api.setCard(id, ($event.target as HTMLSelectElement).value as Card), 'Test card changed')">
                <option value="ok">The payment works</option><option value="declined">The card is declined</option><option value="insufficient_funds">There are insufficient funds</option>
              </select>
            </label>
          </div>
        </section>
        <section><h2 class="mb-3 text-lg font-semibold">Timeline</h2><div class="card max-h-[36rem] overflow-auto px-5"><EventList :events="data.events" /></div></section>
      </div>
    </div>
    <Modal ref="modal" :title="editing ? 'Change plan' : 'Start a subscription'"><PlanForm v-if="formKey" :key="formKey" :customer="data.customer" :prices="data.prices" :coupons="data.coupons" :subscription="editing" @done="modal?.close()" /></Modal>
    <Modal ref="portalModal" title="Customer portal">
      <p class="text-sm text-muted">This is the page {{ data.customer.name }} would use to change plan, update the card or cancel. The link works for an hour.</p>
      <div class="mt-5 flex flex-wrap gap-2"><a :href="portal" target="_blank" rel="noopener" class="btn btn-primary" @click="portalModal?.close()">Open it</a><CopyButton :text="portal" label="Copy link" :small="false" /></div>
    </Modal>
    <Modal ref="usageModal" title="Report usage">
      <form class="grid gap-4" @submit.prevent="sendUsage">
        <p class="text-sm text-muted">Your app would send this through the API. Send the same report twice and it still counts once.</p>
        <label><span class="label">Report id</span><input v-model="usage.id" class="field font-mono" required maxlength="100" /></label>
        <label><span class="label">Units used</span><input v-model.number="usage.quantity" class="field" type="number" min="1" max="1000000000" step="1" required /></label>
        <button class="btn btn-primary" :disabled="busy">Send report</button>
      </form>
    </Modal>
  </template>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import { useRoute } from 'vue-router'
import type { Card, Subscription } from '../../shared/types'
import { api } from '../lib/api'
import { formatDate, money, priceText, seats } from '../lib/format'
import { act, useData } from '../lib/state'
import EventList from '../components/EventList.vue'
import Modal from '../components/Modal.vue'
import PlanForm from '../components/PlanForm.vue'
import StatusPill from '../components/StatusPill.vue'

const id = useRoute().params.id as string
const { data, error } = useData(async () => {
  const [customer, subscriptions, invoices, events, prices] = await Promise.all([api.customer(id), api.subscriptions(id), api.invoices({ customerId: id }), api.events({ customerId: id }), api.prices()])
  return { customer, subscriptions, invoices: invoices.data, events: events.data, prices }
})
const open = computed(() => data.value?.invoices.find((i) => i.status === 'open'))
const modal = ref<InstanceType<typeof Modal>>()
const editing = ref<Subscription>()
const formKey = ref(0)
const busy = ref(false)
function edit(subscription?: Subscription) { editing.value = subscription; formKey.value++; modal.value?.open() }
async function run(work: () => Promise<unknown>, done?: string) { busy.value = true; await act(work, done); busy.value = false }
async function pay() {
  busy.value = true
  const invoice = await act(() => api.pay(open.value!.id))
  busy.value = false
  if (invoice) (await import('../lib/toast')).notify(invoice.status === 'paid' ? 'Invoice paid' : `Payment failed. ${invoice.payments.at(-1)?.failure ?? ''}`, invoice.status === 'paid' ? 'ok' : 'error')
}
const when = (s: Subscription) => s.status === 'canceled' ? `Ended ${formatDate(s.canceledAt!)}`
  : s.status === 'unpaid' ? 'Stopped renewing. Paying the open invoice starts a new period.'
    : s.status === 'past_due' ? `Stops ${formatDate(s.periodEnd)} unless it is paid`
      : `${s.cancelAtPeriodEnd ? 'Cancels' : s.status === 'trialing' ? 'Trial ends' : 'Renews'} ${formatDate(s.periodEnd)}`
</script>

<template>
  <p v-if="error" class="text-danger">{{ error }}</p>
  <template v-if="data">
    <RouterLink to="/app/customers" class="link text-sm">All customers</RouterLink>
    <h1 class="mt-2 text-3xl font-semibold">{{ data.customer.name }}</h1>
    <p class="mt-1 text-sm text-muted">{{ data.customer.email }}<template v-if="data.customer.credit"> · {{ money(data.customer.credit, data.customer.currency) }} credit for the next invoice</template></p>

    <div v-if="open" class="mt-5 flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-danger/40 bg-danger/10 p-4">
      <p class="text-sm"><strong>{{ money(open.amountDue, open.currency) }} is not paid.</strong> {{ data.customer.card === 'ok' ? 'The test card works now, so you can try again.' : 'Switch the test card to one that works, then try again.' }}</p>
      <div class="flex gap-2"><RouterLink :to="`/app/invoices/${open.id}`" class="btn btn-ghost btn-sm">See invoice</RouterLink><button class="btn btn-primary btn-sm" :disabled="busy" @click="pay">Try payment</button></div>
    </div>

    <div class="mt-6 grid grid-cols-1 gap-8 lg:grid-cols-[1.35fr_1fr]">
      <div class="grid min-w-0 grid-cols-1 content-start gap-8">
        <section>
          <div class="mb-3 flex items-center justify-between gap-4"><h2 class="text-lg font-semibold">Subscriptions</h2><button class="btn btn-ghost btn-sm" @click="edit()">Start new</button></div>
          <div class="grid gap-3">
            <article v-for="s in data.subscriptions" :key="s.id" class="card p-5">
              <div class="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h3 class="font-semibold">{{ s.price.productName }}<template v-if="s.price.kind === 'seat'">, {{ seats(s.quantity) }}</template></h3>
                  <p class="mt-1 text-sm text-muted">{{ priceText(s.price) }}</p>
                  <p class="mt-1 text-sm text-muted">{{ when(s) }}</p>
                </div>
                <StatusPill :status="s.status" />
              </div>
              <div v-if="s.status !== 'canceled'" class="mt-4 flex flex-wrap gap-2">
                <button v-if="s.status === 'active' || s.status === 'trialing'" class="btn btn-ghost btn-sm" :disabled="busy" @click="edit(s)">Change plan</button>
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
              <select class="field" :value="data.customer.card" :disabled="busy" @change="run(() => api.setCard(id, ($event.target as HTMLSelectElement).value as Card), 'Test card changed')">
                <option value="ok">The payment works</option><option value="declined">The card is declined</option><option value="insufficient_funds">There are insufficient funds</option>
              </select>
            </label>
          </div>
        </section>
        <section><h2 class="mb-3 text-lg font-semibold">Timeline</h2><div class="card max-h-[36rem] overflow-auto px-5"><EventList :events="data.events" /></div></section>
      </div>
    </div>
    <Modal ref="modal" :title="editing ? 'Change plan' : 'Start a subscription'"><PlanForm v-if="formKey" :key="formKey" :customer="data.customer" :prices="data.prices" :subscription="editing" @done="modal?.close()" /></Modal>
  </template>
</template>

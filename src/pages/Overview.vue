<script setup lang="ts">
import { computed, inject, type Ref } from 'vue'
import { api } from '../lib/api'
import { formatDate, money } from '../lib/format'
import { useData } from '../lib/state'
import EventList from '../components/EventList.vue'

const names = inject<Ref<Map<string, string>>>('names')!
const { data, error } = useData(async () => {
  const [overview, events] = await Promise.all([api.overview(), api.events()])
  return { overview, events: events.data.slice(0, 8) }
})
const o = computed(() => data.value?.overview)
const overdue = computed(() => (o.value ? o.value.statuses.past_due + o.value.statuses.unpaid : 0))
</script>

<template>
  <h1 class="text-3xl font-semibold">Overview</h1>
  <p v-if="error" class="mt-4 text-danger">{{ error }}</p>
  <template v-if="data && o">
    <div class="mt-5 grid gap-4 md:grid-cols-3">
      <section class="card p-5">
        <h2 class="text-sm font-medium text-muted">Monthly recurring revenue</h2>
        <p v-for="m in o.mrr" :key="m.currency" class="mt-2 text-2xl font-semibold tabular-nums">{{ money(m.amount, m.currency) }}</p>
        <p v-if="!o.mrr.length" class="mt-2 text-2xl font-semibold">None yet</p>
      </section>
      <section class="card p-5">
        <h2 class="text-sm font-medium text-muted">Subscriptions</h2>
        <p class="mt-2 text-2xl font-semibold">{{ o.statuses.active }} active</p>
        <p class="mt-1 text-sm text-muted">{{ o.statuses.trialing }} in trial · {{ o.statuses.canceled }} cancelled</p>
      </section>
      <section class="card p-5">
        <h2 class="text-sm font-medium text-muted">Waiting for payment</h2>
        <template v-if="o.openInvoices.length">
          <p v-for="i in o.openInvoices" :key="i.currency" class="mt-2 text-2xl font-semibold text-danger tabular-nums">{{ money(i.amount, i.currency) }}</p>
          <p class="mt-1 text-sm"><RouterLink to="/app/invoices?status=open" class="link">{{ overdue ? `${overdue} overdue, see invoices` : 'See invoices' }}</RouterLink></p>
        </template>
        <p v-else class="mt-2 text-2xl font-semibold">Nothing</p>
      </section>
    </div>

    <div class="mt-8 grid gap-8 lg:grid-cols-2">
      <section>
        <h2 class="mb-3 text-lg font-semibold">Coming up</h2>
        <ul class="card px-5">
          <li v-for="u in o.upcoming" :key="u.subscriptionId" class="flex items-center justify-between gap-4 border-t border-line py-3 text-sm first:border-t-0">
            <span>
              <RouterLink :to="`/app/customers/${u.customerId}`" class="font-medium hover:underline">{{ u.customerName }}</RouterLink>
              <span class="mt-0.5 block text-xs text-muted">{{ formatDate(u.at) }} · {{ u.cancels ? 'cancels' : u.trialEnds ? 'trial ends' : 'renews' }}</span>
            </span>
            <span v-if="!u.cancels" class="money">{{ money(u.amount, u.currency) }}</span>
          </li>
          <li v-if="!o.upcoming.length" class="py-6 text-sm text-muted">No renewals are scheduled.</li>
        </ul>
      </section>
      <section>
        <h2 class="mb-3 text-lg font-semibold">Latest activity</h2>
        <div class="card px-5"><EventList :events="data.events" :names="names" /></div>
      </section>
    </div>
  </template>
</template>

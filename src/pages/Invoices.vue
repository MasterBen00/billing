<script setup lang="ts">
import { ref } from 'vue'
import { useRoute } from 'vue-router'
import type { Invoice } from '../../shared/types'
import { api } from '../lib/api'
import { formatDate, money } from '../lib/format'
import { act, useData } from '../lib/state'
import StatusPill from '../components/StatusPill.vue'

const route = useRoute()
const status = () => (route.query.status === 'open' ? 'open' : undefined)
const older = ref<Invoice[]>([])
const more = ref(false)
const { data, error } = useData(async () => {
  const page = await api.invoices({ status: status() })
  older.value = []
  more.value = page.hasMore
  return page.data
}, status)
async function loadMore() {
  const last = older.value.at(-1) ?? data.value?.at(-1)
  try {
    const page = await api.invoices({ status: status(), before: last?.id })
    older.value = [...older.value, ...page.data]
    more.value = page.hasMore
  } catch (e) { await act(() => Promise.reject(e)) }
}
const reasons = { start: 'New period', renewal: 'Renewal', change: 'Plan change', usage: 'Usage' }
</script>

<template>
  <div class="flex flex-wrap items-center justify-between gap-4">
    <h1 class="text-3xl font-semibold">Invoices</h1>
    <div class="flex gap-2">
      <RouterLink to="/app/invoices" class="btn btn-sm" :class="status() ? 'btn-ghost' : 'btn-primary'">All</RouterLink>
      <RouterLink to="/app/invoices?status=open" class="btn btn-sm" :class="status() ? 'btn-primary' : 'btn-ghost'">Not paid</RouterLink>
    </div>
  </div>
  <p v-if="error" class="mt-4 text-danger">{{ error }}</p>
  <div v-if="data?.length" class="card mt-5 overflow-x-auto">
    <table class="table">
      <thead><tr><th>Invoice</th><th>Customer</th><th>Date</th><th>For</th><th>Status</th><th class="right">Total</th></tr></thead>
      <tbody><tr v-for="i in [...data, ...older]" :key="i.id">
        <td><RouterLink :to="`/app/invoices/${i.id}`" class="link">{{ i.number }}</RouterLink></td><td class="whitespace-nowrap">{{ i.customerName }}</td><td class="whitespace-nowrap">{{ formatDate(i.createdAt) }}</td>
        <td class="whitespace-nowrap">{{ reasons[i.reason] }}</td><td><StatusPill :status="i.status" /></td><td class="right money">{{ money(i.total, i.currency) }}</td>
      </tr></tbody>
    </table>
  </div>
  <p v-else-if="data" class="card mt-5 p-8 text-center text-muted">{{ status() ? 'Every invoice is paid.' : 'No invoices yet.' }}</p>
  <button v-if="more" class="btn btn-ghost mt-4" @click="loadMore">Show older</button>
</template>
